import { Test, TestingModule } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { repositoryToken } from '../../../common/testing/repository-token';
import { dataSourceDouble } from '../../../common/testing/data-source.double';
import { SETTINGS_DATA_SOURCE } from '../../../data-sources';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { ErrorKeys } from '@app/shared/constants';
import type { IfMatchCondition } from '@app/shared/utils/if-match';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { AuditService } from '../../audit/audit.service';
import type { AuditLogParams } from '../../audit/audit.service';
import { FeatureFlagService } from './feature-flag.service';
import { AttributeRegistryService } from './attribute-registry.service';
import { FeatureFlag } from '../entities/feature-flag.entity';
import { FeatureFlagRule } from '../entities/feature-flag-rule.entity';
import { MetricsService } from '../../core/metrics/metrics.service';
import {
  AbilityBuilder,
  createMongoAbility,
  SYSTEM_ABILITY,
  type AppAbility
} from '../../auth/casl/app-ability';
import { AccessRefusalService } from '../../audit/access-refusal.service';
import { SettingsChangeLogService } from '../../core/settings-change-log/settings-change-log.service';

interface QueryBuilderMock {
  update: jest.Mock;
  set: jest.Mock;
  where: jest.Mock;
  execute: jest.Mock;
}

function createQueryBuilder(affected: number): QueryBuilderMock {
  const qb: QueryBuilderMock = {
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue({ affected })
  };

  return qb;
}

/** The If-Match condition of one strong version tag. */
const version = (v: number): IfMatchCondition => ({
  any: false,
  versions: [v]
});

describe('FeatureFlagService', () => {
  let service: FeatureFlagService;
  let flagRepo: {
    find: jest.Mock;
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
    remove: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let ruleRepo: { find: jest.Mock };
  // One fake manager serves the regional and the settings transaction of a
  // write; the counts of `dataSource.transaction` stay the counts of writes.
  let dataSource: { transaction: jest.Mock; manager: { find: jest.Mock } };
  let settingsSource: { createQueryRunner: jest.Mock };
  let settingsChangeLog: {
    applyPending: jest.Mock;
    assertWritesSettings: jest.Mock;
  };
  let attributeRegistry: AttributeRegistryService;
  let configService: { getOrThrow: jest.Mock };
  let auditService: {
    log: jest.Mock;
    logFireAndForget: jest.Mock;
    openSettingsWrite: jest.Mock<Promise<string>, [AuditLogParams]>;
    closeSettingsWrite: jest.Mock;
    discardSettingsWrite: jest.Mock;
  };
  /** The row is committed before the write, then closed as applied. */
  const expectAppliedAuditRow = (params: unknown) => {
    expect(auditService.openSettingsWrite).toHaveBeenCalledWith(params);
    expect(auditService.closeSettingsWrite).toHaveBeenCalledWith('audit-1', {
      outcome: 'applied',
      params
    });
    expect(auditService.log).not.toHaveBeenCalled();
  };
  /** A refused settings write deletes the row that it committed first. */
  const expectDiscardedAuditRow = () => {
    expect(auditService.discardSettingsWrite).toHaveBeenCalledWith('audit-1');
    expect(auditService.closeSettingsWrite).not.toHaveBeenCalled();
    expect(auditService.log).not.toHaveBeenCalled();
  };
  /** The id that `create` gives the flag before the write. */
  const createdId = () => {
    const [[{ targetId }]] = auditService.openSettingsWrite.mock.calls;

    if (!targetId) throw new Error('The audit row names no flag');

    return targetId;
  };
  let metricsService: { recordPermissionDenied: jest.Mock };

  const actor = {
    actorId: 'actor-1',
    actorEmail: 'a@b.com',
    context: { ip: '127.0.0.1', requestId: 'req-1' }
  };
  const auditFields = {
    actorId: 'actor-1',
    actorEmail: 'a@b.com',
    targetType: 'FeatureFlag',
    context: { ip: '127.0.0.1', requestId: 'req-1' }
  };

  const sampleFlag: FeatureFlag = {
    id: 'flag-1',
    key: 'new-dashboard',
    description: null,
    enabled: false,
    environments: [],
    public: false,
    version: 1,
    updatedByUserId: null,
    rules: [],
    createdAt: new Date(),
    updatedAt: new Date()
  };

  beforeEach(async () => {
    flagRepo = {
      find: jest.fn(),
      findOne: jest.fn(),
      create: jest.fn(),
      save: jest.fn(),
      update: jest.fn(),
      remove: jest.fn(),
      createQueryBuilder: jest.fn()
    };
    ruleRepo = { find: jest.fn().mockResolvedValue([]) };
    dataSource = {
      transaction: jest.fn(),
      manager: { find: jest.fn().mockResolvedValue([]) }
    };
    settingsSource = { createQueryRunner: jest.fn() };
    settingsChangeLog = {
      applyPending: jest.fn().mockResolvedValue(undefined),
      assertWritesSettings: jest.fn()
    };
    attributeRegistry = new AttributeRegistryService();
    configService = {
      getOrThrow: jest.fn((key: string) =>
        key === 'ENVIRONMENT' ? 'production' : undefined
      )
    };
    auditService = {
      log: jest.fn().mockResolvedValue(undefined),
      logFireAndForget: jest.fn(),
      openSettingsWrite: jest
        .fn<Promise<string>, [AuditLogParams]>()
        .mockResolvedValue('audit-1'),
      closeSettingsWrite: jest.fn(),
      discardSettingsWrite: jest.fn()
    };
    metricsService = { recordPermissionDenied: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FeatureFlagService,
        { provide: repositoryToken(FeatureFlag), useValue: flagRepo },
        { provide: repositoryToken(FeatureFlagRule), useValue: ruleRepo },
        { provide: DataSource, useValue: dataSource },
        {
          provide: getDataSourceToken(SETTINGS_DATA_SOURCE),
          useValue: settingsSource
        },
        { provide: AttributeRegistryService, useValue: attributeRegistry },
        { provide: ConfigService, useValue: configService },
        { provide: AuditService, useValue: auditService },
        { provide: MetricsService, useValue: metricsService },
        AccessRefusalService,
        { provide: SettingsChangeLogService, useValue: settingsChangeLog }
      ]
    }).compile();

    service = module.get(FeatureFlagService);
  });

  describe('getAttributeCustomKeys', () => {
    it('reports the registered custom keys, sorted, without the built-ins', () => {
      attributeRegistry.registerAttribute('tier', () => 'pro');
      attributeRegistry.registerAttribute('billingConfigured', () => true);

      expect(service.getAttributeCustomKeys()).toEqual({
        customKeys: ['billingConfigured', 'tier']
      });
    });

    it('reports an empty list when no module registered an attribute', () => {
      expect(service.getAttributeCustomKeys()).toEqual({ customKeys: [] });
    });
  });

  describe('findOne', () => {
    it('returns the flag with rules ordered by createdAt', async () => {
      flagRepo.findOne.mockResolvedValue(sampleFlag);
      const rule = {
        id: 'r1',
        flagId: 'flag-1',
        payload: { type: 'role', roleNames: ['editor'] }
      };

      ruleRepo.find.mockResolvedValueOnce([rule]);
      const result = await service.findOne('flag-1', SYSTEM_ABILITY);

      expect(result).toBe(sampleFlag);
      expect(result.rules).toEqual([rule]);
      expect(flagRepo.findOne).toHaveBeenCalledWith({
        where: { id: 'flag-1' }
      });
      expect(ruleRepo.find).toHaveBeenCalledWith({
        where: { flagId: 'flag-1' },
        order: { createdAt: 'ASC', id: 'ASC' }
      });
    });

    it('throws NotFound when flag is missing', async () => {
      flagRepo.findOne.mockResolvedValue(null);
      await expect(
        service.findOne('missing', SYSTEM_ABILITY)
      ).rejects.toThrow();
    });
  });

  interface MockEm {
    query: jest.Mock;
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    delete: jest.Mock;
    createQueryBuilder: jest.Mock;
  }

  function mockTransaction(overrides: Partial<MockEm> = {}): MockEm {
    const em: MockEm = {
      query: jest.fn().mockResolvedValue([]),
      findOne: jest.fn((_e: unknown, options: unknown): unknown =>
        flagRepo.findOne(options)
      ),
      create: jest.fn((_e: unknown, v: unknown) => v),
      save: jest.fn((_e: unknown, v: unknown) => Promise.resolve(v)),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
      createQueryBuilder: jest.fn(),
      ...overrides
    };

    const source = dataSourceDouble(em);

    dataSource.transaction.mockImplementation(source.transaction);
    settingsSource.createQueryRunner.mockImplementation(
      source.createQueryRunner
    );

    return em;
  }

  const percentRule = (percent: number) => ({
    effect: 'include' as const,
    payload: { type: 'percentage' as const, percent }
  });

  describe('create', () => {
    it('rejects duplicate key with 409', async () => {
      flagRepo.findOne.mockResolvedValueOnce(sampleFlag);
      await expect(
        service.create({ key: sampleFlag.key }, SYSTEM_ABILITY, actor)
      ).rejects.toMatchObject({ status: 409 });
    });

    it('persists with defaults and returns the saved flag', async () => {
      flagRepo.findOne
        .mockResolvedValueOnce(null) // duplicate check
        .mockResolvedValueOnce({ ...sampleFlag, id: 'new-id', rules: [] }); // findOne after save
      const em = mockTransaction();
      const result = await service.create(
        { key: 'beta-export', enabled: true },
        SYSTEM_ABILITY,
        actor
      );
      const id = createdId();

      expect(result.id).toBe('new-id');
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      expect(em.create).toHaveBeenCalledWith(
        FeatureFlag,
        expect.objectContaining({
          id,
          key: 'beta-export',
          enabled: true,
          version: 1,
          updatedByUserId: 'actor-1'
        })
      );
      expect(flagRepo.findOne).toHaveBeenLastCalledWith({ where: { id } });
      expect(em.delete).not.toHaveBeenCalled();
      expectAppliedAuditRow({
        ...auditFields,
        action: AuditAction.FEATURE_FLAG_CREATE,
        targetId: id,
        details: { key: 'beta-export', flagId: id }
      });
    });

    it('fails the create before the write when the audit row cannot be written', async () => {
      flagRepo.findOne.mockResolvedValueOnce(null);
      mockTransaction();
      auditService.openSettingsWrite.mockRejectedValueOnce(
        new Error('audit down')
      );

      await expect(
        service.create({ key: 'beta-export' }, SYSTEM_ABILITY, actor)
      ).rejects.toThrow('audit down');
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('writes the rules in the same transaction as the flag', async () => {
      flagRepo.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ ...sampleFlag, id: 'new-id' });
      const em = mockTransaction();

      await service.create(
        { key: 'beta-export', rules: [percentRule(25), percentRule(50)] },
        SYSTEM_ABILITY,
        actor
      );
      const id = createdId();

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(auditService.openSettingsWrite).toHaveBeenCalledWith(
        expect.objectContaining({
          details: { key: 'beta-export', flagId: id, ruleCount: 2 }
        })
      );
      expect(em.delete).toHaveBeenCalledWith(FeatureFlagRule, {
        flagId: id
      });
      expect(em.create).toHaveBeenCalledWith(FeatureFlagRule, {
        flagId: id,
        ...percentRule(50)
      });
      expect(em.save).toHaveBeenCalledTimes(3);
    });

    it('rejects an invalid rule payload before the transaction opens', async () => {
      flagRepo.findOne.mockResolvedValueOnce(null);
      await expect(
        service.create(
          { key: 'beta-export', rules: [percentRule(150)] },
          SYSTEM_ABILITY,
          actor
        )
      ).rejects.toMatchObject({
        status: 422,
        response: { errorKey: ErrorKeys.FEATURE_FLAGS.INVALID_RULE }
      });
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('maps a lost duplicate-key race to 409 with the flag-specific key', async () => {
      flagRepo.findOne.mockResolvedValueOnce(null); // duplicate check passes
      mockTransaction({
        save: jest.fn().mockRejectedValue({ code: '23505' })
      });

      await expect(
        service.create({ key: sampleFlag.key }, SYSTEM_ABILITY, actor)
      ).rejects.toMatchObject({
        status: 409,
        response: { errorKey: ErrorKeys.FEATURE_FLAGS.KEY_EXISTS }
      });
      expectDiscardedAuditRow();
    });

    it('reads the unique-violation code from a wrapped driver error', async () => {
      flagRepo.findOne.mockResolvedValueOnce(null);
      mockTransaction({
        save: jest.fn().mockRejectedValue({ driverError: { code: '23505' } })
      });

      await expect(
        service.create({ key: sampleFlag.key }, SYSTEM_ABILITY, actor)
      ).rejects.toMatchObject({ status: 409 });
    });

    it('rethrows non-unique database errors untouched', async () => {
      flagRepo.findOne.mockResolvedValueOnce(null);
      mockTransaction({
        save: jest.fn().mockRejectedValue(new Error('connection reset'))
      });

      await expect(
        service.create({ key: sampleFlag.key }, SYSTEM_ABILITY, actor)
      ).rejects.toThrow('connection reset');
      expect(auditService.closeSettingsWrite).toHaveBeenCalledWith(
        'audit-1',
        expect.objectContaining({ outcome: 'not_applied' })
      );
      expect(auditService.discardSettingsWrite).not.toHaveBeenCalled();
    });
  });

  describe('update — optimistic lock', () => {
    beforeEach(() => {
      flagRepo.findOne.mockResolvedValue({ ...sampleFlag });
    });

    it('returns 412 before the write when the stored flag is not at the expected version', async () => {
      await expect(
        service.update(
          'flag-1',
          { enabled: true },
          { ifMatch: version(2), ability: SYSTEM_ABILITY, actor }
        )
      ).rejects.toMatchObject({
        status: 412,
        response: { errorKey: ErrorKeys.FEATURE_FLAGS.VERSION_CONFLICT }
      });
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('returns 412 for a condition that names no version, such as a weak tag', async () => {
      await expect(
        service.update(
          'flag-1',
          { enabled: true },
          {
            ifMatch: { any: false, versions: [] },
            ability: SYSTEM_ABILITY,
            actor
          }
        )
      ).rejects.toMatchObject({ status: 412 });
    });

    it('writes under If-Match * against the version it read', async () => {
      flagRepo.findOne
        .mockResolvedValueOnce({ ...sampleFlag })
        .mockResolvedValueOnce({ ...sampleFlag, enabled: true, version: 2 });
      const qb = createQueryBuilder(1);

      mockTransaction({ createQueryBuilder: jest.fn().mockReturnValue(qb) });

      await service.update(
        'flag-1',
        { enabled: true },
        { ifMatch: { any: true }, ability: SYSTEM_ABILITY, actor }
      );

      expect(qb.where).toHaveBeenCalledWith(
        'id = :id AND version = :expected',
        { id: 'flag-1', expected: sampleFlag.version }
      );
    });

    it('reports a bad rule payload before a version mismatch, as the mock does', async () => {
      await expect(
        service.update(
          'flag-1',
          { rules: [percentRule(150)] },
          { ifMatch: version(2), ability: SYSTEM_ABILITY, actor }
        )
      ).rejects.toMatchObject({ status: 422 });
    });

    it('returns 409 when the version-checked write matches no row (affected = 0)', async () => {
      const em = mockTransaction({
        createQueryBuilder: jest.fn().mockReturnValue(createQueryBuilder(0))
      });

      await expect(
        service.update(
          'flag-1',
          { enabled: true, rules: [percentRule(25)] },
          { ifMatch: version(1), ability: SYSTEM_ABILITY, actor }
        )
      ).rejects.toMatchObject({
        status: 412,
        response: { errorKey: ErrorKeys.FEATURE_FLAGS.VERSION_CONFLICT }
      });
      expect(flagRepo.findOne).toHaveBeenCalledTimes(1);
      expect(em.delete).not.toHaveBeenCalled();
      expect(em.save).not.toHaveBeenCalled();
      expectDiscardedAuditRow();
    });

    it('updates and increments version when match (affected = 1)', async () => {
      flagRepo.findOne
        .mockResolvedValueOnce({ ...sampleFlag })
        .mockResolvedValueOnce({ ...sampleFlag, enabled: true, version: 2 });
      const qb = createQueryBuilder(1);
      const em = mockTransaction({
        createQueryBuilder: jest.fn().mockReturnValue(qb)
      });
      const result = await service.update(
        'flag-1',
        { enabled: true },
        { ifMatch: version(1), ability: SYSTEM_ABILITY, actor }
      );

      expect(qb.where).toHaveBeenCalledWith(
        'id = :id AND version = :expected',
        { id: 'flag-1', expected: 1 }
      );
      expect(result.version).toBe(2);
      expect(flagRepo.findOne).toHaveBeenCalledTimes(2);
      expect(em.delete).not.toHaveBeenCalled();
      expectAppliedAuditRow({
        ...auditFields,
        action: AuditAction.FEATURE_FLAG_UPDATE,
        targetId: 'flag-1',
        details: { changedFields: ['enabled'] }
      });
    });

    it('replaces the rules after the version-checked write', async () => {
      flagRepo.findOne.mockResolvedValue(sampleFlag);
      const qb = createQueryBuilder(1);
      const em = mockTransaction({
        createQueryBuilder: jest.fn().mockReturnValue(qb)
      });

      await service.update(
        'flag-1',
        { rules: [] },
        { ifMatch: version(1), ability: SYSTEM_ABILITY, actor }
      );
      expect(qb.execute).toHaveBeenCalledTimes(1);
      expect(em.delete).toHaveBeenCalledWith(FeatureFlagRule, {
        flagId: 'flag-1'
      });
      expect(em.save).not.toHaveBeenCalled();
    });

    it('audits a rule set as a count, not as a changed field', async () => {
      flagRepo.findOne.mockResolvedValue(sampleFlag);
      mockTransaction({
        createQueryBuilder: jest.fn().mockReturnValue(createQueryBuilder(1))
      });

      await service.update(
        'flag-1',
        { enabled: true, rules: [percentRule(25)] },
        { ifMatch: version(1), ability: SYSTEM_ABILITY, actor }
      );
      expect(auditService.openSettingsWrite).toHaveBeenCalledWith(
        expect.objectContaining({
          details: { changedFields: ['enabled'], ruleCount: 1 }
        })
      );
    });

    it('fails the update before the write when the audit row cannot be written', async () => {
      flagRepo.findOne.mockResolvedValue(sampleFlag);
      mockTransaction({
        createQueryBuilder: jest.fn().mockReturnValue(createQueryBuilder(1))
      });
      auditService.openSettingsWrite.mockRejectedValueOnce(
        new Error('audit down')
      );

      await expect(
        service.update(
          'flag-1',
          { enabled: true },
          { ifMatch: version(1), ability: SYSTEM_ABILITY, actor }
        )
      ).rejects.toThrow('audit down');
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('rejects an invalid rule payload before the transaction opens', async () => {
      await expect(
        service.update(
          'flag-1',
          { rules: [percentRule(150)] },
          { ifMatch: version(1), ability: SYSTEM_ABILITY, actor }
        )
      ).rejects.toMatchObject({
        status: 422,
        response: { errorKey: ErrorKeys.FEATURE_FLAGS.INVALID_RULE }
      });
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });
  });

  describe('instance check of a conditional grant', () => {
    // A grant on flags of the `production` environment only.
    const scoped = (() => {
      const builder = new AbilityBuilder<AppAbility>(createMongoAbility);

      for (const action of ['read', 'create', 'update', 'delete']) {
        builder.can(action, 'FeatureFlag', {
          environments: { $all: ['production'] }
        });
      }

      return builder.build();
    })();
    const refused = {
      status: 403,
      response: { errorKey: ErrorKeys.GENERAL.INSUFFICIENT_PERMISSIONS }
    };
    const inScope = { ...sampleFlag, environments: ['production'] };

    it('refuses a delete of a flag that left the grant before the lock, and deletes nothing', async () => {
      flagRepo.findOne
        .mockResolvedValueOnce({ ...inScope })
        .mockResolvedValue({ ...sampleFlag });
      const em = mockTransaction();

      await expect(
        service.delete('flag-1', scoped, actor)
      ).rejects.toMatchObject(refused);
      expect(em.findOne).toHaveBeenCalledWith(
        FeatureFlag,
        expect.objectContaining({ lock: { mode: 'pessimistic_write' } })
      );
      expect(em.delete).not.toHaveBeenCalled();
      expectDiscardedAuditRow();
    });

    it('refuses a read of a flag outside the grant and audits the actor', async () => {
      flagRepo.findOne.mockResolvedValue({ ...sampleFlag });

      await expect(
        service.findOne('flag-1', scoped, 'actor-1')
      ).rejects.toMatchObject(refused);
      expect(auditService.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({ actorId: 'actor-1', targetId: 'flag-1' })
      );
      expect(metricsService.recordPermissionDenied).toHaveBeenCalledWith(
        'instance',
        'read',
        'FeatureFlag'
      );
    });

    it('reads a flag inside the grant', async () => {
      flagRepo.findOne.mockResolvedValue({ ...inScope });

      await expect(service.findOne('flag-1', scoped)).resolves.toMatchObject({
        id: 'flag-1'
      });
    });

    it('refuses a create of a flag outside the grant before any read', async () => {
      await expect(
        service.create({ key: 'beta-export' }, scoped, actor)
      ).rejects.toMatchObject(refused);
      expect(flagRepo.findOne).not.toHaveBeenCalled();
    });

    it('checks a create with the defaults that the service writes', async () => {
      const disabledOnly = createMongoAbility<AppAbility>([
        {
          action: 'create',
          subject: 'FeatureFlag',
          conditions: { enabled: false }
        }
      ]);

      flagRepo.findOne.mockResolvedValue({ ...sampleFlag });

      await expect(
        service.create(
          { key: 'beta-export', enabled: true },
          disabledOnly,
          actor
        )
      ).rejects.toMatchObject(refused);
      // The default `enabled: false` is inside the grant; the duplicate check
      // then answers, so the create check passed.
      await expect(
        service.create({ key: 'beta-export' }, disabledOnly, actor)
      ).rejects.toMatchObject({ status: 409 });
    });

    it('refuses an update that moves the flag out of the grant', async () => {
      flagRepo.findOne.mockResolvedValue({ ...inScope });

      await expect(
        service.update(
          'flag-1',
          { environments: [] },
          { ifMatch: version(1), ability: scoped, actor }
        )
      ).rejects.toMatchObject(refused);
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('refuses a delete of a flag outside the grant', async () => {
      flagRepo.findOne.mockResolvedValue({ ...sampleFlag });

      await expect(
        service.delete('flag-1', scoped, actor)
      ).rejects.toMatchObject(refused);
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('requires the ability argument and fails closed without it', async () => {
      flagRepo.findOne.mockResolvedValue({ ...inScope });
      await expect(
        // @ts-expect-error the ability is required: a skipped check is written as SYSTEM_ABILITY
        service.findOne('flag-1')
      ).rejects.toThrow(TypeError);
    });
  });

  describe('preview', () => {
    const previewRule: FeatureFlagRule = {
      id: 'r1',
      flagId: 'flag-1',
      flag: sampleFlag,
      effect: 'include',
      payload: { type: 'role', roleNames: ['beta'] },
      createdAt: new Date(),
      updatedAt: new Date()
    };
    const previewFlag: FeatureFlag = {
      ...sampleFlag,
      enabled: true,
      environments: ['production'],
      rules: [previewRule]
    };

    it('evaluates against synthetic role context and returns included-by-rule', () => {
      const result = service.preview(previewFlag, { roles: ['beta'] });

      expect(result.result).toBe(true);
      expect(result.reason).toBe('included-by-rule');
      expect(result.matchedRule).toEqual({
        index: 0,
        type: 'role',
        effect: 'include'
      });
    });

    it('returns env-mismatch when synthetic env does not match the flag', () => {
      const result = service.preview(previewFlag, {
        roles: ['beta'],
        env: 'staging'
      });

      expect(result).toEqual({
        result: false,
        reason: 'env-mismatch',
        matchedRule: null
      });
    });

    it('falls back to ConfigService ENVIRONMENT when ctx.env is omitted', () => {
      service.preview(previewFlag, { roles: ['beta'] });
      expect(configService.getOrThrow).toHaveBeenCalledWith('ENVIRONMENT');
    });

    it('reads nothing and writes nothing', () => {
      service.preview(previewFlag, { roles: ['beta'] });
      expect(flagRepo.findOne).not.toHaveBeenCalled();
      expect(ruleRepo.find).not.toHaveBeenCalled();
      expect(flagRepo.save).not.toHaveBeenCalled();
      expect(flagRepo.update).not.toHaveBeenCalled();
      expect(flagRepo.remove).not.toHaveBeenCalled();
      expect(flagRepo.createQueryBuilder).not.toHaveBeenCalled();
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('evaluates a supplied rule set instead of the persisted one', () => {
      const result = service.preview(previewFlag, {
        roles: ['beta'],
        rules: [
          {
            effect: 'include',
            payload: { type: 'role', roleNames: ['gamma'] }
          }
        ]
      });

      expect(result.result).toBe(false);
      expect(result.matchedRule).toBeNull();
    });

    it('matches a supplied rule the persisted set does not contain', () => {
      const result = service.preview(
        { ...previewFlag, rules: [] },
        {
          roles: ['gamma'],
          rules: [
            {
              effect: 'include',
              payload: { type: 'role', roleNames: ['gamma'] }
            }
          ]
        }
      );

      expect(result.result).toBe(true);
      expect(result.reason).toBe('included-by-rule');
      expect(result.matchedRule).toEqual({
        index: 0,
        type: 'role',
        effect: 'include'
      });
    });

    it('rejects a supplied rule payload the save path also rejects', () => {
      let error: unknown;

      try {
        service.preview(previewFlag, {
          rules: [
            {
              effect: 'include',
              // @ts-expect-error probing the runtime validator with a bad payload
              payload: { type: 'user', userIds: 'not-an-array' }
            }
          ]
        });
      } catch (e: unknown) {
        error = e;
      }

      expect(error).toMatchObject({
        status: 422,
        response: {
          message: 'user rule requires userIds: an array of up to 100 UUIDs'
        }
      });
    });

    it('evaluates a supplied enabled flag state instead of the stored one', () => {
      const result = service.preview(previewFlag, {
        roles: ['beta'],
        enabled: false
      });

      expect(result).toEqual({
        result: false,
        reason: 'disabled',
        matchedRule: null
      });
    });

    it('evaluates a supplied environment list instead of the stored one', () => {
      const result = service.preview(previewFlag, {
        roles: ['beta'],
        environments: ['staging']
      });

      expect(result).toEqual({
        result: false,
        reason: 'env-mismatch',
        matchedRule: null
      });
    });
  });

  describe('apply of the settings change log', () => {
    const lockCalls = (em: MockEm) =>
      (em.query.mock.calls as [string][]).filter(([sql]) =>
        sql.includes('pg_advisory_xact_lock')
      );

    it('takes the log lock first and applies after the commit of a delete', async () => {
      flagRepo.findOne.mockResolvedValue(sampleFlag);
      const em = mockTransaction();

      em.delete.mockImplementation(() => {
        expect(lockCalls(em)).toHaveLength(1);
        expect(settingsChangeLog.applyPending).not.toHaveBeenCalled();

        return Promise.resolve({ affected: 1 });
      });

      await service.delete('flag-1', SYSTEM_ABILITY, actor);

      expect(settingsChangeLog.applyPending).toHaveBeenCalledTimes(1);
    });

    it('takes the log lock first and applies after the commit of a create', async () => {
      flagRepo.findOne.mockResolvedValueOnce(null);
      flagRepo.findOne.mockResolvedValue(sampleFlag);
      const em = mockTransaction();

      em.save.mockImplementation((_e: unknown, v: unknown) => {
        expect(lockCalls(em)).toHaveLength(1);

        return Promise.resolve({ ...sampleFlag, ...(v as object) });
      });

      await service.create({ key: 'new-dashboard' }, SYSTEM_ABILITY, actor);

      expect(settingsChangeLog.applyPending).toHaveBeenCalledTimes(1);
    });

    it('applies nothing when the write fails', async () => {
      flagRepo.findOne.mockResolvedValue(sampleFlag);
      mockTransaction({ delete: jest.fn().mockResolvedValue({ affected: 0 }) });

      await expect(
        service.delete('flag-1', SYSTEM_ABILITY, actor)
      ).rejects.toMatchObject({ errorKey: ErrorKeys.FEATURE_FLAGS.NOT_FOUND });
      expect(settingsChangeLog.applyPending).not.toHaveBeenCalled();
    });
  });

  describe('delete', () => {
    it('removes the flag and audits its key, committed before the delete', async () => {
      flagRepo.findOne.mockResolvedValue(sampleFlag);
      const em = mockTransaction();

      await service.delete('flag-1', SYSTEM_ABILITY, actor);
      const [open] = auditService.openSettingsWrite.mock.invocationCallOrder;
      const [remove] = em.delete.mock.invocationCallOrder;

      expect(em.delete).toHaveBeenCalledWith(FeatureFlag, { id: 'flag-1' });
      expect(open).toBeLessThan(remove);
      expect(em.query).toHaveBeenCalledWith('SELECT set_config($1, $2, true)', [
        'nexus.audit_id',
        'audit-1'
      ]);
      expectAppliedAuditRow({
        ...auditFields,
        action: AuditAction.FEATURE_FLAG_DELETE,
        targetId: 'flag-1',
        details: { key: sampleFlag.key }
      });
    });

    it('answers FEATURE_FLAGS.NOT_FOUND and deletes its audit row when a concurrent delete won', async () => {
      flagRepo.findOne.mockResolvedValue(sampleFlag);
      mockTransaction({ delete: jest.fn().mockResolvedValue({ affected: 0 }) });

      await expect(
        service.delete('flag-1', SYSTEM_ABILITY, actor)
      ).rejects.toMatchObject({ errorKey: ErrorKeys.FEATURE_FLAGS.NOT_FOUND });
      expectDiscardedAuditRow();
    });

    it('fails the delete before the write when the audit row cannot be written', async () => {
      flagRepo.findOne.mockResolvedValue(sampleFlag);
      mockTransaction();
      auditService.openSettingsWrite.mockRejectedValueOnce(
        new Error('audit down')
      );

      await expect(
        service.delete('flag-1', SYSTEM_ABILITY, actor)
      ).rejects.toThrow('audit down');
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });
  });
});
