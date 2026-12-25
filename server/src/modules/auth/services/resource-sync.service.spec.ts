import { Test, TestingModule } from '@nestjs/testing';
import { Logger } from '@nestjs/common';
import { repositoryToken } from '../../../common/testing/repository-token';
import { DiscoveryService, Reflector } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { poolLockDataSource } from '../../../common/testing/pool-lock.mock';
import { SettingsChangeLogService } from '../../core/settings-change-log/settings-change-log.service';
import { RegionService } from '../../core/region/region.service';
import { MetricsService } from '../../core/metrics/metrics.service';
import { ResourceSyncService } from './resource-sync.service';
import { ResourceService } from './resource.service';
import { ResourceRegistryService } from './resource-registry.service';
import { Resource } from '../entities/resource.entity';
import { Permission } from '../entities/permission.entity';
import { Action } from '../entities/action.entity';
import { RESOURCE_METADATA_KEY } from '../decorators/register-resource.decorator';

function makeController(ctrlName: string) {
  class Ctrl {}
  Object.defineProperty(Ctrl, 'name', { value: ctrlName, configurable: true });

  return { metatype: Ctrl };
}

describe('ResourceSyncService', () => {
  let service: ResourceSyncService;
  let discoveryServiceMock: { getControllers: jest.Mock };
  let reflectorMock: { get: jest.Mock };
  let resourceServiceMock: { upsertResource: jest.Mock };
  let settingsChangeLog: { applyPending: jest.Mock };
  let resourceRegistryMock: { register: jest.Mock; isRegistered: jest.Mock };
  let resourceRepoMock: {
    find: jest.Mock;
    findOne: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
  };
  let permissionRepoMock: {
    find: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
  };
  let actionRepoMock: { find: jest.Mock; create: jest.Mock; save: jest.Mock };
  let region: { writesSettings: boolean };
  let poolLock: ReturnType<typeof poolLockDataSource>;
  let metrics: { startPermissionDenials: jest.Mock };

  const usersMeta = {
    name: 'users',
    subject: 'User',
    displayName: 'Users',
    description: 'Users management',
    actions: ['read', 'search'],
    conditionalActions: ['read']
  };
  const rolesMeta = {
    name: 'roles',
    subject: 'Role',
    displayName: 'Roles',
    description: 'Roles management',
    actions: ['assign'],
    conditionalActions: []
  };

  beforeEach(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'debug').mockImplementation();

    discoveryServiceMock = { getControllers: jest.fn().mockReturnValue([]) };
    region = { writesSettings: true };
    poolLock = poolLockDataSource();
    metrics = { startPermissionDenials: jest.fn() };

    reflectorMock = { get: jest.fn().mockReturnValue(undefined) };

    resourceServiceMock = {
      upsertResource: jest.fn().mockResolvedValue({ id: 'res-1' })
    };
    settingsChangeLog = {
      applyPending: jest.fn().mockResolvedValue(undefined)
    };

    resourceRegistryMock = {
      register: jest.fn(),
      isRegistered: jest.fn().mockReturnValue(false)
    };

    resourceRepoMock = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue(null),
      save: jest.fn().mockResolvedValue(undefined),
      update: jest.fn().mockResolvedValue({ affected: 1 })
    };

    permissionRepoMock = {
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockImplementation((data: object) => data),
      save: jest.fn().mockResolvedValue(undefined)
    };

    actionRepoMock = {
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockImplementation((data: object) => data),
      save: jest
        .fn()
        .mockImplementation((rows: { name: string }[]) =>
          Promise.resolve(
            rows.map((row) => ({ id: `act-${row.name}`, ...row }))
          )
        )
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ResourceSyncService,
        { provide: DiscoveryService, useValue: discoveryServiceMock },
        { provide: Reflector, useValue: reflectorMock },
        { provide: ResourceService, useValue: resourceServiceMock },
        {
          provide: ResourceRegistryService,
          useValue: resourceRegistryMock
        },
        { provide: repositoryToken(Resource), useValue: resourceRepoMock },
        {
          provide: repositoryToken(Permission),
          useValue: permissionRepoMock
        },
        { provide: repositoryToken(Action), useValue: actionRepoMock },
        { provide: DataSource, useValue: poolLock },
        { provide: SettingsChangeLogService, useValue: settingsChangeLog },
        { provide: RegionService, useValue: region },
        { provide: MetricsService, useValue: metrics }
      ]
    }).compile();

    service = module.get<ResourceSyncService>(ResourceSyncService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  // ── onApplicationBootstrap ────────────────────────────────────────

  describe('onApplicationBootstrap', () => {
    it('should sync, then apply the settings change log', async () => {
      resourceRegistryMock.register.mockImplementation(() => {
        expect(settingsChangeLog.applyPending).not.toHaveBeenCalled();
      });

      await service.onApplicationBootstrap();

      expect(resourceRegistryMock.register).toHaveBeenCalled();
      expect(settingsChangeLog.applyPending).toHaveBeenCalledTimes(1);
    });

    it('starts the denial series of every declared action and subject', async () => {
      discoveryServiceMock.getControllers.mockReturnValue([
        makeController('UsersController'),
        makeController('RolesController')
      ]);
      reflectorMock.get
        .mockReturnValueOnce(usersMeta)
        .mockReturnValueOnce(rolesMeta);

      await service.onApplicationBootstrap();

      expect(metrics.startPermissionDenials).toHaveBeenCalledWith([
        { action: 'read', subject: 'User' },
        { action: 'search', subject: 'User' },
        { action: 'assign', subject: 'Role' }
      ]);
    });

    it('should catch errors and log them as a fault instead of crashing', async () => {
      const fault = new Error('Table does not exist');

      discoveryServiceMock.getControllers.mockImplementation(() => {
        throw fault;
      });
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation();

      await expect(service.onApplicationBootstrap()).resolves.not.toThrow();
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Resource sync failed'),
        fault
      );
      errorSpy.mockRestore();
    });

    it('should handle non-Error throws gracefully', async () => {
      discoveryServiceMock.getControllers.mockImplementation(() => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw 'string error';
      });

      await expect(service.onApplicationBootstrap()).resolves.not.toThrow();
    });
  });

  // ── syncResources — controller discovery ─────────────────────────

  describe('syncResources — controller discovery', () => {
    it('should skip controllers without metatype', async () => {
      discoveryServiceMock.getControllers.mockReturnValue([
        { metatype: undefined },
        { metatype: null }
      ]);

      await service.onApplicationBootstrap();

      expect(resourceServiceMock.upsertResource).not.toHaveBeenCalled();
    });

    it('should skip controllers without @RegisterResource decorator (non-Health/Auth/OAuth)', async () => {
      const ctrl = makeController('UsersController');

      discoveryServiceMock.getControllers.mockReturnValue([ctrl]);
      reflectorMock.get.mockReturnValue(undefined);

      await service.onApplicationBootstrap();

      expect(resourceServiceMock.upsertResource).not.toHaveBeenCalled();
    });

    it('should not log debug for Health/Auth/OAuth controllers without decorator', async () => {
      const healthCtrl = makeController('HealthController');
      const authCtrl = makeController('AuthController');
      const oauthCtrl = makeController('OAuthController');

      discoveryServiceMock.getControllers.mockReturnValue([
        healthCtrl,
        authCtrl,
        oauthCtrl
      ]);
      reflectorMock.get.mockReturnValue(undefined);
      const debugSpy = jest.spyOn(Logger.prototype, 'debug');

      await service.onApplicationBootstrap();

      expect(debugSpy).not.toHaveBeenCalled();
    });

    it('should log debug for undecorated non-system controllers', async () => {
      const ctrl = makeController('ReportController');

      discoveryServiceMock.getControllers.mockReturnValue([ctrl]);
      reflectorMock.get.mockReturnValue(undefined);
      const debugSpy = jest.spyOn(Logger.prototype, 'debug');

      await service.onApplicationBootstrap();

      expect(debugSpy).toHaveBeenCalledWith(
        expect.stringContaining('ReportController')
      );
    });
  });

  // ── syncResources — upsert & permissions ─────────────────────────

  describe('syncResources — upsert and permission creation', () => {
    it('should upsert resource with its declared actions', async () => {
      const ctrl = makeController('RbacController');

      discoveryServiceMock.getControllers.mockReturnValue([ctrl]);
      reflectorMock.get.mockImplementation((key: string) => {
        if (key === RESOURCE_METADATA_KEY) return usersMeta;

        return undefined;
      });

      await service.onApplicationBootstrap();

      expect(resourceServiceMock.upsertResource).toHaveBeenCalledWith({
        name: 'users',
        subject: 'User',
        displayName: 'Users',
        description: 'Users management',
        actionNames: ['read', 'search'],
        conditionalActionNames: ['read']
      });
    });

    it('creates permissions only for the declared actions', async () => {
      const ctrl = makeController('RbacController');

      discoveryServiceMock.getControllers.mockReturnValue([ctrl]);
      reflectorMock.get.mockReturnValue(usersMeta);
      resourceServiceMock.upsertResource.mockResolvedValue({ id: 'res-1' });
      actionRepoMock.find.mockResolvedValue([
        { id: 'act-read', name: 'read' },
        { id: 'act-write', name: 'write' }
      ]);
      permissionRepoMock.find.mockResolvedValue([]);

      await service.onApplicationBootstrap();

      expect(permissionRepoMock.save).toHaveBeenCalledTimes(1);
      expect(permissionRepoMock.save).toHaveBeenCalledWith([
        { resourceId: 'res-1', actionId: 'act-read' },
        { resourceId: 'res-1', actionId: 'act-search' }
      ]);
      expect(permissionRepoMock.find).toHaveBeenCalledWith({
        where: { resourceId: 'res-1' }
      });
    });

    it('should not create permission if it already exists', async () => {
      const ctrl = makeController('RbacController');

      discoveryServiceMock.getControllers.mockReturnValue([ctrl]);
      reflectorMock.get.mockReturnValue({ ...usersMeta, actions: ['read'] });
      resourceServiceMock.upsertResource.mockResolvedValue({ id: 'res-1' });
      actionRepoMock.find.mockResolvedValue([{ id: 'act-1', name: 'read' }]);
      permissionRepoMock.find.mockResolvedValue([
        { id: 'perm-1', actionId: 'act-1' }
      ]);

      await service.onApplicationBootstrap();

      expect(actionRepoMock.save).not.toHaveBeenCalled();
      expect(permissionRepoMock.create).not.toHaveBeenCalled();
      expect(permissionRepoMock.save).not.toHaveBeenCalled();
    });

    it('creates a row for each declared action that has none', async () => {
      const ctrl = makeController('RbacController');

      discoveryServiceMock.getControllers.mockReturnValue([ctrl]);
      reflectorMock.get.mockReturnValue(usersMeta);
      actionRepoMock.find.mockResolvedValue([{ id: 'act-read', name: 'read' }]);

      await service.onApplicationBootstrap();

      expect(actionRepoMock.save).toHaveBeenCalledWith([{ name: 'search' }]);
    });

    it('never creates a reserved CASL action', async () => {
      const ctrl = makeController('RbacController');

      discoveryServiceMock.getControllers.mockReturnValue([ctrl]);
      reflectorMock.get.mockReturnValue({
        ...usersMeta,
        actions: ['manage'],
        conditionalActions: []
      });
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation();

      await service.onApplicationBootstrap();

      expect(actionRepoMock.save).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('"manage" is a reserved CASL keyword')
      );
    });

    it('syncs the first of two resources with one name and logs an error for the second', async () => {
      const ctrl1 = makeController('ControllerA');
      const ctrl2 = makeController('ControllerB');

      discoveryServiceMock.getControllers.mockReturnValue([ctrl1, ctrl2]);
      reflectorMock.get.mockImplementation(
        (_key: string, target: { name: string }) =>
          target.name === 'ControllerA'
            ? usersMeta
            : { ...usersMeta, subject: 'ProbeThing' }
      );
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation();

      await service.onApplicationBootstrap();

      expect(resourceServiceMock.upsertResource).toHaveBeenCalledTimes(1);
      expect(resourceServiceMock.upsertResource).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'users', subject: 'User' })
      );
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          '"users" on controller "ControllerB" is already registered by "ControllerA"'
        )
      );
    });

    it('should process multiple distinct resources', async () => {
      const ctrl1 = makeController('UsersController');
      const ctrl2 = makeController('RolesController');

      discoveryServiceMock.getControllers.mockReturnValue([ctrl1, ctrl2]);
      reflectorMock.get.mockImplementation(
        (_key: string, target: { name: string }) => {
          if (target.name === 'UsersController') return usersMeta;

          if (target.name === 'RolesController') return rolesMeta;

          return undefined;
        }
      );

      await service.onApplicationBootstrap();

      expect(resourceServiceMock.upsertResource).toHaveBeenCalledTimes(2);
      expect(resourceServiceMock.upsertResource).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'users' })
      );
      expect(resourceServiceMock.upsertResource).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'roles' })
      );
    });
  });

  // ── syncResources — subject casing ───────────────────────────────

  describe('syncResources — subject casing', () => {
    it('should warn when subject does not start with uppercase', async () => {
      const ctrl = makeController('PostsController');

      discoveryServiceMock.getControllers.mockReturnValue([ctrl]);
      reflectorMock.get.mockReturnValue({
        name: 'posts',
        subject: 'post',
        displayName: 'Posts',
        actions: ['read'],
        conditionalActions: []
      });
      const warnSpy = jest.spyOn(Logger.prototype, 'warn');

      await service.onApplicationBootstrap();

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('"post"'));
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('PostsController')
      );
    });

    it('should not warn when subject is already PascalCase', async () => {
      const ctrl = makeController('UsersController');

      discoveryServiceMock.getControllers.mockReturnValue([ctrl]);
      reflectorMock.get.mockReturnValue(usersMeta);
      const warnSpy = jest.spyOn(Logger.prototype, 'warn');

      await service.onApplicationBootstrap();

      expect(warnSpy).not.toHaveBeenCalled();
    });
  });

  // ── syncResources — orphan detection ─────────────────────────────

  describe('syncResources — orphaned resource detection', () => {
    it('should warn and write nothing for a resource that is not registered', async () => {
      discoveryServiceMock.getControllers.mockReturnValue([]);
      const legacy = { id: 'old-res', name: 'legacy', isOrphaned: false };

      resourceRepoMock.find.mockResolvedValue([legacy]);
      const warnSpy = jest.spyOn(Logger.prototype, 'warn');

      await service.onApplicationBootstrap();

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('"legacy" has no controller in this build')
      );
      expect(resourceRepoMock.update).not.toHaveBeenCalled();
      expect(resourceRepoMock.save).not.toHaveBeenCalled();
    });

    it('should warn (without a write) when resource was already orphaned', async () => {
      discoveryServiceMock.getControllers.mockReturnValue([]);
      resourceRepoMock.find.mockResolvedValue([
        { id: 'old-res', name: 'legacy', isOrphaned: true }
      ]);
      const warnSpy = jest.spyOn(Logger.prototype, 'warn');

      await service.onApplicationBootstrap();

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('"legacy"'));
      expect(resourceRepoMock.update).not.toHaveBeenCalled();
    });

    it('should not warn for resources that are registered', async () => {
      const ctrl = makeController('UsersController');

      discoveryServiceMock.getControllers.mockReturnValue([ctrl]);
      reflectorMock.get.mockReturnValue(usersMeta);
      resourceRepoMock.find.mockResolvedValue([
        { id: 'res-1', name: 'users', isOrphaned: false }
      ]);
      const warnSpy = jest.spyOn(Logger.prototype, 'warn');

      await service.onApplicationBootstrap();

      expect(warnSpy).not.toHaveBeenCalled();
    });
  });

  describe('on a pool that is not the home pool', () => {
    it('registers the declared names, writes no settings row and takes no sync lock', async () => {
      region.writesSettings = false;
      discoveryServiceMock.getControllers.mockReturnValue([
        makeController('UsersController')
      ]);
      reflectorMock.get.mockReturnValue(usersMeta);
      resourceRepoMock.find.mockResolvedValue([
        { id: 'old-res', name: 'legacy', isOrphaned: false }
      ]);

      await service.onApplicationBootstrap();

      expect(resourceRegistryMock.register).toHaveBeenCalledWith(['users']);
      expect(settingsChangeLog.applyPending).toHaveBeenCalledTimes(1);
      expect(poolLock.transaction).not.toHaveBeenCalled();
      expect(resourceServiceMock.upsertResource).not.toHaveBeenCalled();
      expect(resourceRepoMock.update).not.toHaveBeenCalled();
      expect(permissionRepoMock.save).not.toHaveBeenCalled();
      expect(actionRepoMock.save).not.toHaveBeenCalled();
    });
  });

  // ── syncResources — settings change log ──────────────────────────

  describe('syncResources — settings change log', () => {
    it('should apply the log even when no controllers are registered', async () => {
      discoveryServiceMock.getControllers.mockReturnValue([]);

      await service.onApplicationBootstrap();

      expect(settingsChangeLog.applyPending).toHaveBeenCalledTimes(1);
    });
  });

  // ── syncResources — registry ─────────────────────────────────────

  describe('syncResources — resource registry', () => {
    it('should register discovered resource names in the registry', async () => {
      const ctrl = makeController('UsersController');

      discoveryServiceMock.getControllers.mockReturnValue([ctrl]);
      reflectorMock.get.mockReturnValue(usersMeta);

      await service.onApplicationBootstrap();

      expect(resourceRegistryMock.register).toHaveBeenCalledWith(
        expect.arrayContaining(['users'])
      );
    });

    it('should register empty array when no controllers are decorated', async () => {
      discoveryServiceMock.getControllers.mockReturnValue([]);

      await service.onApplicationBootstrap();

      expect(resourceRegistryMock.register).toHaveBeenCalledWith([]);
    });
  });
});
