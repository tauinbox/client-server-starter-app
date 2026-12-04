import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { DiscoveryService, Reflector } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { SETTINGS_DATA_SOURCE } from '../../../data-sources';
import {
  POOL_LOCK_KEYS,
  runSerializedInPool
} from '../../../common/utils/pool-lock.util';
import {
  RESOURCE_METADATA_KEY,
  ResourceMetadata
} from '../decorators/register-resource.decorator';
import { Resource } from '../entities/resource.entity';
import { Permission } from '../entities/permission.entity';
import { Action } from '../entities/action.entity';
import { ResourceService } from './resource.service';
import { ResourceRegistryService } from './resource-registry.service';
import { CASL_RESERVED_ACTION_NAMES } from '@app/shared/constants';
import { SettingsChangeLogService } from '../../core/settings-change-log/settings-change-log.service';
import { RegionService } from '../../core/region/region.service';
import { MetricsService } from '../../core/metrics/metrics.service';

interface DeclaredResource {
  meta: ResourceMetadata;
  controllerName: string;
}

@Injectable()
export class ResourceSyncService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ResourceSyncService.name);

  constructor(
    private readonly discoveryService: DiscoveryService,
    private readonly reflector: Reflector,
    private readonly resourceService: ResourceService,
    private readonly resourceRegistry: ResourceRegistryService,
    @InjectRepository(Resource, SETTINGS_DATA_SOURCE)
    private readonly resourceRepository: Repository<Resource>,
    @InjectRepository(Permission, SETTINGS_DATA_SOURCE)
    private readonly permissionRepository: Repository<Permission>,
    @InjectRepository(Action, SETTINGS_DATA_SOURCE)
    private readonly actionRepository: Repository<Action>,
    private readonly dataSource: DataSource,
    private readonly settingsChangeLog: SettingsChangeLogService,
    private readonly region: RegionService,
    private readonly metricsService: MetricsService
  ) {}

  // Serialized: two concurrent syncs insert one new action twice. The lock
  // holds a regional connection, so the small settings pool stays free.
  // Another pool reads the rows that the home pool wrote when it deployed.
  async onApplicationBootstrap(): Promise<void> {
    try {
      const declared = this.discoverResources();

      this.metricsService.startPermissionDenials(
        declared.flatMap(({ meta }) =>
          meta.actions.map((action) => ({ action, subject: meta.subject }))
        )
      );

      if (this.region.writesSettings) {
        await runSerializedInPool(
          this.dataSource,
          POOL_LOCK_KEYS.resourceSync,
          () => this.syncResources(declared)
        );
      }

      this.resourceRegistry.register(declared.map(({ meta }) => meta.name));
      // After the sync lock is free: the apply takes a lock of its own.
      await this.settingsChangeLog.applyPending();
    } catch (error) {
      this.logger.warn(
        'Resource sync skipped — tables may not exist yet. Run migrations first.',
        error
      );
    }
  }

  private discoverResources(): DeclaredResource[] {
    const controllers = this.discoveryService.getControllers();
    const declared: DeclaredResource[] = [];

    for (const wrapper of controllers) {
      const metatype = wrapper.metatype as
        (new (...args: unknown[]) => unknown) | undefined;

      if (!metatype) continue;

      const meta = this.reflector.get<ResourceMetadata | undefined>(
        RESOURCE_METADATA_KEY,
        metatype
      );

      if (!meta) {
        const { name } = metatype;

        if (
          !name.includes('Health') &&
          !name.includes('Auth') &&
          !name.includes('OAuth') &&
          !name.includes('Prometheus')
        ) {
          this.logger.debug(
            `Controller ${name} has no @RegisterResource decorator`
          );
        }

        continue;
      }

      const owner = declared.find(({ meta: m }) => m.name === meta.name);

      if (owner) {
        this.logger.error(
          `@RegisterResource name "${meta.name}" on controller "${metatype.name}" is already registered by "${owner.controllerName}" - skipped, so its permissions cannot be granted. Give the resource its own name.`
        );
        continue;
      }

      declared.push({ meta, controllerName: metatype.name });
    }

    return declared;
  }

  private async syncResources(declared: DeclaredResource[]): Promise<void> {
    const registeredNames = new Set<string>(
      declared.map(({ meta }) => meta.name)
    );
    const actions = await this.ensureDeclaredActions(
      declared.flatMap(({ meta }) => meta.actions)
    );

    for (const { meta, controllerName } of declared) {
      // Warn early if subject is not PascalCase — upsertResource auto-normalizes,
      // but this surfaces decorator misconfiguration to developers at startup
      if (meta.subject.charAt(0) !== meta.subject.charAt(0).toUpperCase()) {
        this.logger.warn(
          `@RegisterResource subject "${meta.subject}" on controller "${controllerName}" is not PascalCase — auto-normalizing. Fix the decorator to suppress this warning.`
        );
      }

      // Check orphaned status before upserting so we can warn if needed
      const existing = await this.resourceRepository.findOne({
        where: { name: meta.name }
      });

      if (existing?.isOrphaned) {
        this.logger.warn(
          `Resource "${meta.name}" was previously orphaned and its controller is back. Permissions remain disabled until an admin explicitly restores it via POST /api/v1/rbac/resources/${existing.id}/restore`
        );
      }

      const resource = await this.resourceService.upsertResource({
        name: meta.name,
        subject: meta.subject,
        displayName: meta.displayName,
        description: meta.description,
        isSystem: true,
        actionNames: [...meta.actions],
        conditionalActionNames: [...meta.conditionalActions]
      });

      // A permission row exists only for a pair the code checks
      const declaredActions = actions.filter((action) =>
        meta.actions.includes(action.name)
      );

      if (declaredActions.length > 0) {
        const existingPermissions = await this.permissionRepository.find({
          where: { resourceId: resource.id }
        });
        const existingActionIds = new Set(
          existingPermissions.map((permission) => permission.actionId)
        );
        const missingActions = declaredActions.filter(
          (action) => !existingActionIds.has(action.id)
        );

        if (missingActions.length > 0) {
          await this.permissionRepository.save(
            missingActions.map((action) =>
              this.permissionRepository.create({
                resourceId: resource.id,
                actionId: action.id
              })
            )
          );

          for (const action of missingActions) {
            this.logger.log(`Created permission: ${meta.name}:${action.name}`);
          }
        }
      }

      this.logger.log(`Synced resource: ${meta.name} → ${meta.subject}`);
    }

    // A node of the previous build, in this pool or another one, can still
    // serve the resource, so the boot does not orphan it: the last step of
    // the deploy does (`scripts/orphan-resources.sql`).
    const allResources = await this.resourceRepository.find();

    for (const resource of allResources) {
      if (registeredNames.has(resource.name)) continue;

      this.logger.warn(
        resource.isOrphaned
          ? `Resource "${resource.name}" is orphaned - no controller registered it. Permissions for this resource are disabled.`
          : `Resource "${resource.name}" has no controller in this build. The last step of the deploy orphans it.`
      );
    }
  }

  /**
   * Actions exist because code checks them, so a declared action that has no
   * row yet gets one here. Its label is a client translation keyed by name. A
   * reserved CASL keyword is never stored: `check:permissions` rejects it, and
   * a row named `manage` would let a grant read as full access.
   */
  private async ensureDeclaredActions(names: string[]): Promise<Action[]> {
    const existing = await this.actionRepository.find();
    const known = new Set(existing.map((action) => action.name));
    const missing = [...new Set(names)].filter((name) => {
      if (CASL_RESERVED_ACTION_NAMES.includes(name)) {
        this.logger.error(
          `Declared action "${name}" is a reserved CASL keyword - not created`
        );

        return false;
      }

      return !known.has(name);
    });

    if (missing.length === 0) return existing;

    const created = await this.actionRepository.save(
      missing.map((name) => this.actionRepository.create({ name }))
    );

    for (const action of created) {
      this.logger.log(`Created action: ${action.name}`);
    }

    return [...existing, ...created];
  }
}
