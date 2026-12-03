import { Test, TestingModule } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { repositoryToken } from '../../../common/testing/repository-token';
import { dataSourceDouble } from '../../../common/testing/data-source.double';
import { SETTINGS_DATA_SOURCE } from '../../../data-sources';
import { HttpException } from '@nestjs/common';
import { ApiError } from '../../../common/errors/api-error';
import { AbilityBuilder, createMongoAbility } from '@casl/ability';
import { ErrorKeys } from '@app/shared/constants';
import { RoleService } from './role.service';
import { Role } from '../entities/role.entity';
import { Permission } from '../entities/permission.entity';
import { RolePermission } from '../entities/role-permission.entity';
import { PermissionService } from './permission.service';
import { SYSTEM_ABILITY } from '../casl/app-ability';
import type { AppAbility } from '../casl/app-ability';
import { User } from '../../users/entities/user.entity';
import { AuditService } from '../../audit/audit.service';
import type { AuditLogParams } from '../../audit/audit.service';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { MetricsService } from '../../core/metrics/metrics.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { RoleRenamedEvent } from '../events/role-renamed.event';
import { RoleDeletedEvent } from '../events/role-deleted.event';
import { SettingsChangeLogService } from '../../core/settings-change-log/settings-change-log.service';
import { AccessRefusalService } from '../../audit/access-refusal.service';
import { addUserRole } from '../../users/utils/user-roles';

jest.mock('../../users/utils/user-roles', () =>
  jest
    .requireActual<{
      userRolesDouble: () => object;
    }>('../../users/testing/user-roles.double')
    .userRolesDouble()
);

// Every action offered and evaluated, so a fixture tests the grant rules alone.
const OFFERS_ALL = {
  actionNames: ['create', 'read', 'update', 'delete', 'search', 'assign'],
  allowedActionNames: null,
  conditionalActionNames: ['create', 'read', 'update', 'delete', 'search']
};

describe('RoleService', () => {
  let service: RoleService;
  let mockRoleRepo: {
    find: jest.Mock;
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    delete: jest.Mock;
    update: jest.Mock;
    findOneByOrFail: jest.Mock;
    manager: {
      createQueryBuilder: jest.Mock;
      update: jest.Mock;
      findOne: jest.Mock;
      find: jest.Mock;
      transaction: jest.Mock;
    };
    createQueryBuilder: jest.Mock;
  };
  let mockPermissionRepo: { find: jest.Mock };
  let regionalSource: object;
  let settingsSource: object;
  let mockRolePermissionRepo: {
    find: jest.Mock;
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    delete: jest.Mock;
    lockRole: jest.Mock;
    manager: { transaction: jest.Mock };
  };
  let mockRoleRepoQB: {
    innerJoin: jest.Mock;
    where: jest.Mock;
    getMany: jest.Mock;
  };
  let mockPermissionService: { invalidateUserCache: jest.Mock };
  let mockSettingsChangeLog: {
    applyPending: jest.Mock;
    assertWritesSettings: jest.Mock;
  };
  let mockSettingsLogQuery: jest.Mock<Promise<unknown[]>, [string, unknown[]?]>;
  /** A refused settings write deletes the row that it committed first. */
  const expectDiscardedAuditRow = () => {
    expect(mockAuditService.openSettingsWrite).toHaveBeenCalled();
    expect(mockAuditService.discardSettingsWrite).toHaveBeenCalledWith(
      'audit-1'
    );
    expect(mockAuditService.closeSettingsWrite).not.toHaveBeenCalled();
  };
  const expectAppliedAuditRow = (params: unknown) =>
    expect(mockAuditService.closeSettingsWrite).toHaveBeenCalledWith(
      'audit-1',
      { outcome: 'applied', params }
    );
  let mockAuditService: {
    log: jest.Mock;
    logFireAndForget: jest.Mock;
    openSettingsWrite: jest.Mock<Promise<string>, [AuditLogParams]>;
    closeSettingsWrite: jest.Mock;
    discardSettingsWrite: jest.Mock;
  };
  let mockMetricsService: { recordPermissionDenied: jest.Mock };
  let mockEventEmitter: { emit: jest.Mock; emitAsync: jest.Mock };
  let mockRelationQueryBuilder: {
    delete: jest.Mock;
    from: jest.Mock;
    where: jest.Mock;
    execute: jest.Mock;
  };
  let mockUserQueryBuilder: {
    select: jest.Mock;
    innerJoin: jest.Mock;
    where: jest.Mock;
    getMany: jest.Mock;
  };

  const systemRole: Role = {
    id: 'role-1',
    name: 'admin',
    description: 'Admin role',
    isSystem: true,
    isSuper: true,
    rolePermissions: [],
    createdAt: new Date(),
    updatedAt: new Date()
  };

  const customRole: Role = {
    id: 'role-2',
    name: 'editor',
    description: 'Editor role',
    isSystem: false,
    isSuper: false,
    rolePermissions: [],
    createdAt: new Date(),
    updatedAt: new Date()
  };

  beforeEach(async () => {
    mockSettingsLogQuery = jest
      .fn<Promise<unknown[]>, [string, unknown[]?]>()
      .mockResolvedValue([]);
    mockSettingsChangeLog = {
      applyPending: jest.fn().mockResolvedValue(undefined),
      assertWritesSettings: jest.fn()
    };
    mockRoleRepoQB = {
      innerJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([])
    };

    jest.mocked(addUserRole).mockClear();

    mockRelationQueryBuilder = {
      delete: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 1 })
    };

    mockUserQueryBuilder = {
      select: jest.fn().mockReturnThis(),
      innerJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([])
    };

    mockRoleRepo = {
      find: jest.fn(),
      findOne: jest.fn(),
      create: jest
        .fn()
        .mockImplementation((data: Record<string, unknown>) => data),
      save: jest
        .fn()
        .mockImplementation((data: Record<string, unknown>) =>
          Promise.resolve({ id: 'new-role', ...data })
        ),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      // The custom role with the columns of the last update applied.
      findOneByOrFail: jest.fn().mockImplementation(() =>
        Promise.resolve({
          ...customRole,
          ...((
            mockRoleRepo.update.mock.lastCall as unknown[] | undefined
          )?.[1] as Partial<Role>)
        })
      ),
      manager: {
        createQueryBuilder: jest
          .fn()
          .mockImplementation((...args: unknown[]) =>
            args.length > 0 ? mockUserQueryBuilder : mockRelationQueryBuilder
          ),
        update: jest.fn().mockResolvedValue(undefined),
        // Role membership writes now resolve the target user first, so the
        // default is an existing row; absence is opted into per test.
        findOne: jest.fn().mockResolvedValue({ id: 'user-1' }),
        find: jest.fn((target: unknown, options: unknown): unknown =>
          target === Permission
            ? (mockPermissionRepo.find(options) as unknown)
            : (mockRolePermissionRepo.find(options) as unknown)
        ),
        // The writes inside the transaction land on the repository mocks, so
        // a test asserts them in one place whether or not a transaction ran.
        transaction: jest.fn()
      },
      createQueryBuilder: jest.fn().mockReturnValue(mockRoleRepoQB)
    };
    const roleRepo = mockRoleRepo;

    // A grant write runs in the same transaction kind as a role write, so the
    // grant rows land on the role-permission mock. The regional and the
    // settings transaction of one write share this manager, which routes by
    // the entity.
    const txManager = {
      query: mockSettingsLogQuery,
      create: (_target: unknown, data: unknown) => data,
      save: (target: unknown, entity: unknown): unknown =>
        target === RolePermission
          ? (mockRolePermissionRepo.save(entity) as unknown)
          : (roleRepo.save(entity) as unknown),
      delete: (target: unknown, criteria: unknown): unknown =>
        target === RolePermission
          ? (mockRolePermissionRepo.delete(criteria) as unknown)
          : (roleRepo.delete(criteria) as unknown),
      update: (_target: unknown, criteria: unknown, set: unknown): unknown =>
        roleRepo.update(criteria, set) as unknown,
      findOneByOrFail: (_target: unknown, where: unknown): unknown =>
        roleRepo.findOneByOrFail(where) as unknown,
      // The locked user is the one the test resolves for the target.
      findOne: (target: unknown, options: unknown): unknown =>
        target === User
          ? (roleRepo.manager.findOne(target, options) as unknown)
          : (mockRolePermissionRepo.lockRole(options) as unknown),
      find: (target: unknown, options: unknown): unknown =>
        target === Permission
          ? (mockPermissionRepo.find(options) as unknown)
          : (mockRolePermissionRepo.find(options) as unknown),
      createQueryBuilder: (...args: unknown[]): unknown =>
        roleRepo.manager.createQueryBuilder(...args) as unknown
    };

    // One regional transaction for each write, as before the split, so the
    // counts of `manager.transaction` below stay the counts of writes.
    roleRepo.manager.transaction.mockImplementation(
      (cb: (em: unknown) => Promise<unknown>) => cb(txManager)
    );
    regionalSource = {
      manager: roleRepo.manager,
      transaction: roleRepo.manager.transaction
    };
    settingsSource = {
      ...dataSourceDouble(txManager),
      manager: roleRepo.manager
    };

    mockPermissionRepo = {
      find: jest.fn().mockResolvedValue([])
    };

    mockRolePermissionRepo = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue(null),
      create: jest
        .fn()
        .mockImplementation((data: Record<string, unknown>) => data),
      save: jest.fn(),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
      // The locked row is the role that the first lookup of the test read.
      lockRole: jest.fn(
        async () =>
          ((await mockRoleRepo.findOne.mock.results[0]?.value) as
            Role | undefined) ?? { id: 'role-1' }
      ),
      manager: { transaction: jest.fn() }
    };
    const rolePermissionRepo = mockRolePermissionRepo;

    // As for roles: the writes inside the transaction land on the repository
    // mocks.
    rolePermissionRepo.manager.transaction.mockImplementation(
      (cb: (em: unknown) => Promise<unknown>) =>
        cb({
          findOne: (_target: unknown, options: unknown): unknown =>
            rolePermissionRepo.lockRole(options) as unknown,
          find: (_target: unknown, options: unknown): unknown =>
            rolePermissionRepo.find(options) as unknown,
          delete: (_target: unknown, criteria: unknown): unknown =>
            rolePermissionRepo.delete(criteria) as unknown,
          create: (_target: unknown, data: unknown) => data,
          save: (_target: unknown, entity: unknown): unknown =>
            rolePermissionRepo.save(entity) as unknown
        })
    );

    mockPermissionService = {
      invalidateUserCache: jest.fn()
    };

    mockAuditService = {
      log: jest.fn(),
      logFireAndForget: jest.fn(),
      openSettingsWrite: jest
        .fn<Promise<string>, [AuditLogParams]>()
        .mockResolvedValue('audit-1'),
      closeSettingsWrite: jest.fn(),
      discardSettingsWrite: jest.fn()
    };

    mockMetricsService = {
      recordPermissionDenied: jest.fn()
    };

    mockEventEmitter = {
      emit: jest.fn(),
      emitAsync: jest.fn().mockResolvedValue([])
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RoleService,
        { provide: repositoryToken(Role), useValue: mockRoleRepo },
        {
          provide: repositoryToken(Permission),
          useValue: mockPermissionRepo
        },
        {
          provide: repositoryToken(RolePermission),
          useValue: mockRolePermissionRepo
        },
        { provide: DataSource, useValue: regionalSource },
        {
          provide: getDataSourceToken(SETTINGS_DATA_SOURCE),
          useValue: settingsSource
        },
        { provide: PermissionService, useValue: mockPermissionService },
        { provide: AuditService, useValue: mockAuditService },
        { provide: MetricsService, useValue: mockMetricsService },
        AccessRefusalService,
        { provide: EventEmitter2, useValue: mockEventEmitter },
        { provide: SettingsChangeLogService, useValue: mockSettingsChangeLog }
      ]
    }).compile();

    service = module.get<RoleService>(RoleService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('findAll', () => {
    it('should return all roles', async () => {
      mockRoleRepo.find.mockResolvedValue([systemRole, customRole]);
      const result = await service.findAll();

      expect(result).toHaveLength(2);
    });
  });

  describe('findOne', () => {
    it('should return a role by id', async () => {
      mockRoleRepo.findOne.mockResolvedValue(systemRole);
      const result = await service.findOne('role-1', SYSTEM_ABILITY);

      expect(result.name).toBe('admin');
    });

    it('should throw HttpException if not found', async () => {
      mockRoleRepo.findOne.mockResolvedValue(null);
      await expect(service.findOne('bad-id', SYSTEM_ABILITY)).rejects.toThrow(
        HttpException
      );
    });
  });

  describe('create', () => {
    it('should create a new role', async () => {
      mockRoleRepo.findOne.mockResolvedValue(null);
      const result = await service.create(
        { name: 'viewer', description: 'View only' },
        { ability: SYSTEM_ABILITY }
      );

      expect(result.name).toBe('viewer');
    });

    it('should throw if name already exists', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      await expect(
        service.create({ name: 'editor' }, { ability: SYSTEM_ABILITY })
      ).rejects.toThrow(HttpException);
    });

    it('should answer nameExists when the unique index refuses a name that a concurrent request took', async () => {
      mockRoleRepo.findOne.mockResolvedValue(null);
      mockRoleRepo.save.mockRejectedValueOnce({ code: '23505' });
      const audit = jest.fn(() => ({ action: AuditAction.ROLE_CREATE }));

      await expect(
        service.create(
          { name: 'viewer' },
          { ability: SYSTEM_ABILITY, actorId: 'a', audit }
        )
      ).rejects.toMatchObject({
        status: 409,
        response: { errorKey: ErrorKeys.ROLES.NAME_EXISTS }
      });
      expectDiscardedAuditRow();
    });

    it('should pass on a save error that is not a unique violation', async () => {
      mockRoleRepo.findOne.mockResolvedValue(null);
      const failure = new Error('db down');

      mockRoleRepo.save.mockRejectedValueOnce(failure);

      await expect(
        service.create({ name: 'viewer' }, { ability: SYSTEM_ABILITY })
      ).rejects.toBe(failure);
    });

    it('should always create role with isSuper false regardless of input', async () => {
      mockRoleRepo.findOne.mockResolvedValue(null);
      await service.create({ name: 'viewer' }, { ability: SYSTEM_ABILITY });
      expect(mockRoleRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ isSuper: false })
      );
    });
  });

  describe('update', () => {
    it('should throw if role is system', async () => {
      mockRoleRepo.findOne.mockResolvedValue(systemRole);
      await expect(
        service.update(
          'role-1',
          { name: 'superadmin' },
          { ability: SYSTEM_ABILITY }
        )
      ).rejects.toThrow(HttpException);
    });

    it('should update a custom role', async () => {
      mockRoleRepo.findOne.mockResolvedValueOnce(customRole);
      mockRoleRepo.findOne.mockResolvedValueOnce(null); // no name conflict

      const result = await service.update(
        'role-2',
        { description: 'Updated' },
        { ability: SYSTEM_ABILITY }
      );

      expect(result.description).toBe('Updated');
      expect(mockRoleRepo.update).toHaveBeenCalledWith(
        { id: 'role-2' },
        { description: 'Updated' }
      );
    });

    it('answers not found and writes no audit row when a concurrent delete won', async () => {
      mockRoleRepo.findOne.mockResolvedValueOnce({ ...customRole });
      mockRoleRepo.findOne.mockResolvedValueOnce(null);
      mockRoleRepo.update.mockResolvedValueOnce({ affected: 0 });

      await expect(
        service.update(
          'role-2',
          { name: 'senior-editor' },
          {
            ability: SYSTEM_ABILITY,
            audit: () => ({
              action: AuditAction.ROLE_UPDATE,
              targetId: 'role-2'
            })
          }
        )
      ).rejects.toMatchObject({
        response: { errorKey: ErrorKeys.ROLES.NOT_FOUND }
      });
      expectDiscardedAuditRow();
      expect(mockEventEmitter.emitAsync).not.toHaveBeenCalled();
      expect(mockSettingsChangeLog.applyPending).not.toHaveBeenCalled();
    });

    it('should save a rename and emit RoleRenamedEvent in one transaction, then apply the log', async () => {
      mockRoleRepo.findOne.mockResolvedValueOnce({ ...customRole });
      mockRoleRepo.findOne.mockResolvedValueOnce(null);

      await service.update(
        'role-2',
        { name: 'senior-editor' },
        { ability: SYSTEM_ABILITY }
      );

      expect(mockRoleRepo.manager.transaction).toHaveBeenCalledTimes(1);
      expect(mockEventEmitter.emitAsync).toHaveBeenCalledWith(
        RoleRenamedEvent.name,
        expect.objectContaining({ oldName: 'editor', newName: 'senior-editor' })
      );
      const [save] = mockRoleRepo.update.mock.invocationCallOrder;
      const [emit] = mockEventEmitter.emitAsync.mock.invocationCallOrder;
      const [apply] =
        mockSettingsChangeLog.applyPending.mock.invocationCallOrder;

      expect(save).toBeLessThan(emit);
      expect(emit).toBeLessThan(apply);
    });

    it('should fail the rename and skip the apply when a listener fails', async () => {
      mockRoleRepo.findOne.mockResolvedValueOnce({ ...customRole });
      mockRoleRepo.findOne.mockResolvedValueOnce(null);
      mockEventEmitter.emitAsync.mockRejectedValueOnce(new Error('db down'));

      await expect(
        service.update(
          'role-2',
          { name: 'senior-editor' },
          { ability: SYSTEM_ABILITY }
        )
      ).rejects.toThrow('db down');
      expect(mockSettingsChangeLog.applyPending).not.toHaveBeenCalled();
    });

    it('should answer nameExists when the unique index refuses a rename that a concurrent request took', async () => {
      mockRoleRepo.findOne.mockResolvedValueOnce({ ...customRole });
      mockRoleRepo.findOne.mockResolvedValueOnce(null);
      mockRoleRepo.update.mockRejectedValueOnce({ code: '23505' });

      await expect(
        service.update(
          'role-2',
          { name: 'senior-editor' },
          { ability: SYSTEM_ABILITY }
        )
      ).rejects.toMatchObject({
        status: 409,
        response: { errorKey: ErrorKeys.ROLES.NAME_EXISTS }
      });
      expect(mockEventEmitter.emitAsync).not.toHaveBeenCalled();
      expect(mockSettingsChangeLog.applyPending).not.toHaveBeenCalled();
    });

    it('should not map a unique violation of a rename listener to nameExists', async () => {
      mockRoleRepo.findOne.mockResolvedValueOnce({ ...customRole });
      mockRoleRepo.findOne.mockResolvedValueOnce(null);
      const failure = { code: '23505' };

      mockEventEmitter.emitAsync.mockRejectedValueOnce(failure);

      await expect(
        service.update(
          'role-2',
          { name: 'senior-editor' },
          { ability: SYSTEM_ABILITY }
        )
      ).rejects.toBe(failure);
    });

    it('should not emit a rename when the name stays the same, and still apply the log', async () => {
      mockRoleRepo.findOne.mockResolvedValueOnce({ ...customRole });
      mockRoleRepo.findOne.mockResolvedValueOnce({ ...customRole });

      await service.update(
        'role-2',
        { name: 'editor', description: 'New' },
        { ability: SYSTEM_ABILITY }
      );

      expect(mockRoleRepo.update).toHaveBeenCalledWith(
        { id: 'role-2' },
        { name: 'editor', description: 'New' }
      );
      expect(mockEventEmitter.emitAsync).not.toHaveBeenCalled();
      expect(mockSettingsChangeLog.applyPending).toHaveBeenCalledTimes(1);
    });
  });

  describe('audit row committed before the settings write', () => {
    const audit = { action: AuditAction.ROLE_UPDATE, targetId: 'role-2' };

    it('create commits a row that names the id of the role before the save', async () => {
      mockRoleRepo.findOne.mockResolvedValue(null);

      await service.create(
        { name: 'editor' },
        {
          ability: SYSTEM_ABILITY,
          audit: (role) => ({
            action: AuditAction.ROLE_CREATE,
            targetId: role.id
          })
        }
      );

      const [[draft]] = mockAuditService.openSettingsWrite.mock.calls;
      const [open] =
        mockAuditService.openSettingsWrite.mock.invocationCallOrder;
      const [write] = mockRoleRepo.manager.transaction.mock.invocationCallOrder;

      expect(draft.action).toBe(AuditAction.ROLE_CREATE);
      expect(draft.targetId).toMatch(/^[0-9a-f-]{36}$/);
      expect(mockRoleRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ id: draft.targetId })
      );
      expect(open).toBeLessThan(write);
      expectAppliedAuditRow({
        action: AuditAction.ROLE_CREATE,
        targetId: draft.targetId
      });
    });

    it('an update without a rename closes the row as applied', async () => {
      mockRoleRepo.findOne.mockResolvedValue({ ...customRole });

      await service.update(
        'role-2',
        { description: 'New' },
        { ability: SYSTEM_ABILITY, audit: () => audit }
      );

      expect(mockAuditService.openSettingsWrite).toHaveBeenCalledWith(audit);
      expectAppliedAuditRow(audit);
      expect(mockAuditService.log).not.toHaveBeenCalled();
    });

    it('a rename closes the row after the transaction of the event listeners', async () => {
      mockRoleRepo.findOne.mockResolvedValueOnce({ ...customRole });
      mockRoleRepo.findOne.mockResolvedValueOnce(null);

      await service.update(
        'role-2',
        { name: 'renamed' },
        { ability: SYSTEM_ABILITY, audit: () => audit }
      );

      const [emit] = mockEventEmitter.emitAsync.mock.invocationCallOrder;
      const [close] =
        mockAuditService.closeSettingsWrite.mock.invocationCallOrder;

      expect(mockRoleRepo.manager.transaction).toHaveBeenCalledTimes(1);
      expect(emit).toBeLessThan(close);
      expectAppliedAuditRow(audit);
    });

    it('a row that cannot be committed fails the delete before the write', async () => {
      mockRoleRepo.findOne.mockResolvedValue({ ...customRole });
      mockAuditService.openSettingsWrite.mockRejectedValue(
        new Error('audit down')
      );

      await expect(
        service.delete('role-2', {
          ability: SYSTEM_ABILITY,
          audit: () => audit
        })
      ).rejects.toThrow('audit down');
      expect(mockRoleRepo.manager.transaction).not.toHaveBeenCalled();
      expect(mockSettingsChangeLog.applyPending).not.toHaveBeenCalled();
    });

    it('a role assignment is not a settings write: its row is in its transaction', async () => {
      mockRoleRepo.findOne.mockResolvedValue({ ...customRole });

      await service.assignRoleToUser('user-1', 'role-2', {
        ability: SYSTEM_ABILITY,
        actorId: 'a',
        audit
      });
      expect(addUserRole).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ roleId: 'role-2' })
      );
      expect(mockAuditService.log).toHaveBeenCalledWith(
        audit,
        expect.anything()
      );

      mockAuditService.log.mockRejectedValue(new Error('audit down'));
      mockPermissionService.invalidateUserCache.mockClear();
      await expect(
        service.removeRoleFromUser('user-1', 'role-2', {
          ability: SYSTEM_ABILITY,
          actorId: 'a',
          audit
        })
      ).rejects.toThrow('audit down');
      expect(mockPermissionService.invalidateUserCache).not.toHaveBeenCalled();
    });

    it('a permission write commits its row before the grants and closes it after', async () => {
      mockRoleRepo.findOne.mockResolvedValue({ ...customRole });

      await service.setPermissionsForRole('role-2', [], {
        ability: SYSTEM_ABILITY,
        actorId: 'a',
        audit
      });
      await service.assignPermissionsToRole(
        'role-2',
        { permissionIds: [] },
        { ability: SYSTEM_ABILITY, actorId: 'a', audit }
      );
      await service.removePermissionFromRole('role-2', 'perm-1', {
        ability: SYSTEM_ABILITY,
        actorId: 'a',
        audit
      });

      expect(mockRoleRepo.manager.transaction).toHaveBeenCalledTimes(3);
      expect(mockAuditService.openSettingsWrite).toHaveBeenCalledTimes(3);
      expect(mockAuditService.closeSettingsWrite).toHaveBeenCalledTimes(3);
      expectAppliedAuditRow(audit);
      expect(mockAuditService.log).not.toHaveBeenCalled();
    });

    it('writes no row without audit params', async () => {
      mockRoleRepo.findOne.mockResolvedValue({ ...customRole });

      await service.removePermissionFromRole('role-2', 'perm-1', {
        ability: SYSTEM_ABILITY
      });

      expect(mockAuditService.openSettingsWrite).not.toHaveBeenCalled();
      expect(mockAuditService.closeSettingsWrite).not.toHaveBeenCalled();
      expect(mockAuditService.log).not.toHaveBeenCalled();
    });
  });

  describe('delete', () => {
    it('should throw if role is system', async () => {
      mockRoleRepo.findOne.mockResolvedValue(systemRole);
      await expect(
        service.delete('role-1', { ability: SYSTEM_ABILITY })
      ).rejects.toThrow(HttpException);
    });

    it('should delete a custom role, then apply the log', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      await service.delete('role-2', { ability: SYSTEM_ABILITY });
      const [remove] = mockRoleRepo.delete.mock.invocationCallOrder;
      const [apply] =
        mockSettingsChangeLog.applyPending.mock.invocationCallOrder;

      expect(mockRoleRepo.delete).toHaveBeenCalledWith({ id: customRole.id });
      expect(remove).toBeLessThan(apply);
    });

    it('leaves the membership rows to the apply of the log', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      await service.delete('role-2', { ability: SYSTEM_ABILITY });

      expect(mockUserQueryBuilder.getMany).not.toHaveBeenCalled();
      expect(mockRelationQueryBuilder.execute).not.toHaveBeenCalled();
    });

    it('answers ROLES.NOT_FOUND with no event and no apply when a concurrent delete won', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRolePermissionRepo.lockRole.mockResolvedValue(null);

      await expect(
        service.delete('role-2', { ability: SYSTEM_ABILITY })
      ).rejects.toMatchObject({ errorKey: ErrorKeys.ROLES.NOT_FOUND });
      expect(mockRoleRepo.delete).not.toHaveBeenCalled();
      expect(mockEventEmitter.emitAsync).not.toHaveBeenCalled();
      expect(mockSettingsChangeLog.applyPending).not.toHaveBeenCalled();
    });

    it('should emit RoleDeletedEvent in the transaction of the delete', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);

      await service.delete('role-2', { ability: SYSTEM_ABILITY });

      expect(mockRoleRepo.manager.transaction).toHaveBeenCalledTimes(1);
      expect(mockEventEmitter.emitAsync).toHaveBeenCalledWith(
        RoleDeletedEvent.name,
        expect.objectContaining({ name: 'editor' })
      );
      const [remove] = mockRoleRepo.delete.mock.invocationCallOrder;
      const [emit] = mockEventEmitter.emitAsync.mock.invocationCallOrder;

      expect(remove).toBeLessThan(emit);
    });

    it('should fail the delete and skip the apply when a listener fails', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockEventEmitter.emitAsync.mockRejectedValueOnce(new Error('db down'));

      await expect(
        service.delete('role-2', { ability: SYSTEM_ABILITY })
      ).rejects.toThrow('db down');
      expect(mockSettingsChangeLog.applyPending).not.toHaveBeenCalled();
    });
  });

  describe('assignPermissionsToRole', () => {
    it('should save permissions, then apply the log', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRolePermissionRepo.save.mockResolvedValue([]);

      await service.assignPermissionsToRole(
        'role-2',
        { permissionIds: ['perm-1', 'perm-2'] },
        { ability: SYSTEM_ABILITY }
      );

      const [save] = mockRolePermissionRepo.save.mock.invocationCallOrder;
      const [apply] =
        mockSettingsChangeLog.applyPending.mock.invocationCallOrder;

      expect(save).toBeLessThan(apply);
    });
  });

  describe('removePermissionFromRole', () => {
    it('answers 404 with no audit row and no cache invalidation when the role does not hold the permission', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRolePermissionRepo.delete.mockResolvedValue({ affected: 0 });
      const audit = { action: AuditAction.PERMISSION_UNASSIGN, actorId: 'a' };

      await expect(
        service.removePermissionFromRole('role-2', 'perm-1', {
          ability: SYSTEM_ABILITY,
          actorId: 'a',
          audit
        })
      ).rejects.toMatchObject({
        status: 404,
        response: { errorKey: ErrorKeys.ROLES.PERMISSION_NOT_ASSIGNED }
      });
      expectDiscardedAuditRow();
      expect(mockSettingsChangeLog.applyPending).not.toHaveBeenCalled();
    });

    it('should remove the permission, then apply the log', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRolePermissionRepo.delete.mockResolvedValue({ affected: 1 });

      await service.removePermissionFromRole('role-2', 'perm-1', {
        ability: SYSTEM_ABILITY
      });

      expect(mockRolePermissionRepo.delete).toHaveBeenCalledWith({
        roleId: 'role-2',
        permissionId: 'perm-1'
      });
      expect(mockSettingsChangeLog.applyPending).toHaveBeenCalledTimes(1);
    });
  });

  function assignAbility(roleName: string): AppAbility {
    const builder = new AbilityBuilder<AppAbility>(createMongoAbility);

    builder.can('update', 'User');
    builder.can('assign', 'Role', { name: roleName });

    return builder.build();
  }

  describe('assignRoleToUser', () => {
    it('refuses a role outside a conditional assign grant', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRoleRepo.manager.findOne.mockResolvedValue({
        id: 'user-1',
        roles: []
      });

      await expect(
        service.assignRoleToUser('user-1', 'role-2', {
          ability: assignAbility('support'),
          actorId: 'actor-1'
        })
      ).rejects.toThrow(ApiError);
      expect(addUserRole).not.toHaveBeenCalled();
      expect(mockAuditService.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: 'actor-1',
          targetId: 'role-2',
          targetType: 'Role'
        })
      );
    });

    it('assigns a role inside a conditional assign grant', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRoleRepo.manager.findOne.mockResolvedValue({
        id: 'user-1',
        roles: []
      });
      mockRolePermissionRepo.find.mockResolvedValue([]);

      await service.assignRoleToUser('user-1', 'role-2', {
        ability: assignAbility('editor')
      });

      expect(addUserRole).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ roleId: 'role-2' })
      );
    });

    it('answers 422 for a role id in the body that names no role', async () => {
      mockRoleRepo.findOne.mockResolvedValue(null);

      await expect(
        service.assignRoleToUser('user-1', 'role-missing', {
          ability: SYSTEM_ABILITY
        })
      ).rejects.toMatchObject({
        status: 422,
        response: { errorKey: ErrorKeys.ROLES.UNKNOWN_ROLE }
      });
      expect(addUserRole).not.toHaveBeenCalled();
    });

    it('should assign role and invalidate cache', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      await service.assignRoleToUser('user-1', 'role-2', {
        ability: SYSTEM_ABILITY
      });

      expect(addUserRole).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ roleId: 'role-2' })
      );
      expect(mockPermissionService.invalidateUserCache).toHaveBeenCalledWith(
        'user-1'
      );
    });

    it('should throw ApiError when assigning a super role with ability', async () => {
      mockRoleRepo.findOne.mockResolvedValue(systemRole);
      // @ts-expect-error partial mock — only `can` is needed for instance-level tests
      const ability: AppAbility = { can: jest.fn().mockReturnValue(true) };

      const refusal = service.assignRoleToUser('user-1', 'role-1', {
        ability,
        actorId: 'actor-1'
      });

      await expect(refusal).rejects.toThrow(ApiError);
      await expect(refusal).rejects.toMatchObject({
        response: {
          message: 'Cannot assign super roles',
          errorKey: ErrorKeys.ROLES.SUPER_ROLE_ASSIGN_FORBIDDEN
        }
      });
      expect(mockAuditService.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.PERMISSION_CHECK_FAILURE,
          actorId: 'actor-1',
          targetId: 'role-1',
          targetType: 'Role',
          details: { deniedAction: 'assign', subject: 'Role', superRole: true }
        })
      );
    });

    it('should throw ApiError when ability denies update on target user', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      const targetUser = { id: 'user-99' } as User;

      mockRoleRepo.manager.findOne.mockResolvedValue(targetUser);
      const canSpy = jest.fn().mockReturnValue(false);
      // @ts-expect-error partial mock — only `can` is needed for instance-level tests
      const ability: AppAbility = { can: canSpy };

      await expect(
        service.assignRoleToUser('user-99', 'role-2', { ability })
      ).rejects.toThrow(ApiError);
      expect(canSpy).toHaveBeenCalledWith('update', targetUser);
    });

    it('should proceed when ability allows update on target user', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      const targetUser = { id: 'user-1' } as User;

      mockRoleRepo.manager.findOne.mockResolvedValue(targetUser);
      mockRolePermissionRepo.find.mockResolvedValue([]);
      const canSpy = jest.fn().mockReturnValue(true);
      // @ts-expect-error partial mock — only `can` is needed for instance-level tests
      const ability: AppAbility = { can: canSpy };

      await service.assignRoleToUser('user-1', 'role-2', { ability });

      expect(canSpy).toHaveBeenCalledWith('update', targetUser);
      expect(addUserRole).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ roleId: 'role-2' })
      );
    });

    it('should throw 404 without writing membership when the target user is unknown or soft-deleted', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRoleRepo.manager.findOne.mockResolvedValue(null);
      const canSpy = jest.fn().mockReturnValue(false);
      // @ts-expect-error partial mock — only `can` is needed for instance-level tests
      const ability: AppAbility = { can: canSpy };

      await expect(
        service.assignRoleToUser('user-99', 'role-2', { ability })
      ).rejects.toMatchObject({
        status: 404,
        response: { errorKey: ErrorKeys.USERS.NOT_FOUND }
      });

      // The lookup must stay scoped to live rows so a soft-deleted account
      // cannot be modified without being restored first.
      expect(mockRoleRepo.manager.findOne).toHaveBeenCalledWith(User, {
        where: { id: 'user-99' }
      });
      expect(addUserRole).not.toHaveBeenCalled();
      expect(mockPermissionService.invalidateUserCache).not.toHaveBeenCalled();
    });
  });

  function expectRoleRemoved(userId: string, roleId: string): void {
    expect(mockRelationQueryBuilder.from).toHaveBeenCalledWith('user_roles');
    expect(mockRelationQueryBuilder.where).toHaveBeenCalledWith(
      'user_id = :userId AND role_id = :roleId',
      { userId, roleId }
    );
    expect(mockRelationQueryBuilder.execute).toHaveBeenCalled();
  }

  describe('removeRoleFromUser', () => {
    it('answers 404 with no audit row and no cache invalidation when the user does not hold the role', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRelationQueryBuilder.execute.mockResolvedValue({ affected: 0 });
      const audit = { action: AuditAction.ROLE_UNASSIGN, actorId: 'a' };

      await expect(
        service.removeRoleFromUser('user-1', 'role-2', {
          ability: SYSTEM_ABILITY,
          actorId: 'a',
          audit
        })
      ).rejects.toMatchObject({
        status: 404,
        response: { errorKey: ErrorKeys.ROLES.ROLE_NOT_ASSIGNED }
      });
      expect(mockAuditService.log).not.toHaveBeenCalled();
      expect(mockPermissionService.invalidateUserCache).not.toHaveBeenCalled();
    });

    it('refuses a role outside a conditional assign grant', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRoleRepo.manager.findOne.mockResolvedValue({
        id: 'user-1',
        roles: []
      });

      await expect(
        service.removeRoleFromUser('user-1', 'role-2', {
          ability: assignAbility('support')
        })
      ).rejects.toThrow(ApiError);
      expect(mockRelationQueryBuilder.execute).not.toHaveBeenCalled();
    });

    it('removes a role inside a conditional assign grant', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRoleRepo.manager.findOne.mockResolvedValue({
        id: 'user-1',
        roles: []
      });
      mockRolePermissionRepo.find.mockResolvedValue([]);

      await service.removeRoleFromUser('user-1', 'role-2', {
        ability: assignAbility('editor')
      });

      expectRoleRemoved('user-1', 'role-2');
    });

    it('should remove role and invalidate cache', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);

      await service.removeRoleFromUser('user-1', 'role-2', {
        ability: SYSTEM_ABILITY
      });

      expectRoleRemoved('user-1', 'role-2');
      expect(mockPermissionService.invalidateUserCache).toHaveBeenCalledWith(
        'user-1'
      );
      expect(mockRoleRepo.manager.update).not.toHaveBeenCalled();
    });

    it('should throw ApiError when removing a super role with ability', async () => {
      mockRoleRepo.findOne.mockResolvedValue(systemRole);
      // @ts-expect-error partial mock — only `can` is needed for instance-level tests
      const ability: AppAbility = { can: jest.fn().mockReturnValue(true) };

      const refusal = service.removeRoleFromUser('user-1', 'role-1', {
        ability
      });

      await expect(refusal).rejects.toThrow(ApiError);
      await expect(refusal).rejects.toMatchObject({
        response: {
          message: 'Cannot remove super roles',
          errorKey: ErrorKeys.ROLES.SUPER_ROLE_REMOVE_FORBIDDEN
        }
      });
    });

    it('should throw ApiError when ability denies update on target user', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      const targetUser = { id: 'user-99' } as User;

      mockRoleRepo.manager.findOne.mockResolvedValue(targetUser);
      const canSpy = jest.fn().mockReturnValue(false);
      // @ts-expect-error partial mock — only `can` is needed for instance-level tests
      const ability: AppAbility = { can: canSpy };

      await expect(
        service.removeRoleFromUser('user-99', 'role-2', { ability })
      ).rejects.toThrow(ApiError);
      expect(canSpy).toHaveBeenCalledWith('update', targetUser);
    });

    it('records the denying actor on the denial audit row', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRoleRepo.manager.findOne.mockResolvedValue({ id: 'user-99' });
      // @ts-expect-error partial mock — only `can` is needed for instance-level tests
      const ability: AppAbility = { can: jest.fn().mockReturnValue(false) };

      await expect(
        service.removeRoleFromUser('user-99', 'role-2', {
          ability,
          actorId: 'actor-1'
        })
      ).rejects.toThrow(ApiError);

      expect(mockAuditService.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'PERMISSION_CHECK_FAILURE',
          actorId: 'actor-1',
          targetId: 'user-99',
          targetType: 'User'
        })
      );
    });

    it('should proceed when ability allows update on target user', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      const targetUser = { id: 'user-1' } as User;

      mockRoleRepo.manager.findOne.mockResolvedValue(targetUser);
      const canSpy = jest.fn().mockReturnValue(true);
      // @ts-expect-error partial mock — only `can` is needed for instance-level tests
      const ability: AppAbility = { can: canSpy };

      await service.removeRoleFromUser('user-1', 'role-2', { ability });

      expect(canSpy).toHaveBeenCalledWith('update', targetUser);
      expectRoleRemoved('user-1', 'role-2');
    });

    it('should throw 404 without writing membership when the target user is unknown or soft-deleted', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRoleRepo.manager.findOne.mockResolvedValue(null);
      const canSpy = jest.fn().mockReturnValue(false);
      // @ts-expect-error partial mock — only `can` is needed for instance-level tests
      const ability: AppAbility = { can: canSpy };

      await expect(
        service.removeRoleFromUser('user-99', 'role-2', { ability })
      ).rejects.toMatchObject({
        status: 404,
        response: { errorKey: ErrorKeys.USERS.NOT_FOUND }
      });

      expect(mockRoleRepo.manager.findOne).toHaveBeenCalledWith(User, {
        where: { id: 'user-99' }
      });
      expect(mockRelationQueryBuilder.execute).not.toHaveBeenCalled();
      expect(mockPermissionService.invalidateUserCache).not.toHaveBeenCalled();
    });

    it('should remove super role and invalidate cache (token revocation handled by listener)', async () => {
      mockRoleRepo.findOne.mockResolvedValue(systemRole);

      await service.removeRoleFromUser('user-1', 'role-1', {
        ability: SYSTEM_ABILITY
      });

      expectRoleRemoved('user-1', 'role-1');
      expect(mockPermissionService.invalidateUserCache).toHaveBeenCalledWith(
        'user-1'
      );
    });
  });

  describe('findAllPermissions', () => {
    it('should return all permissions', async () => {
      const permissions = [{ id: 'p1', resource: 'users', action: 'read' }];

      mockPermissionRepo.find.mockResolvedValue(permissions);
      const result = await service.findAllPermissions();

      expect(result).toEqual(permissions);
    });
  });

  describe('update — additional branches', () => {
    it('should throw HttpException when updating name to an existing name', async () => {
      const conflictRole: Role = {
        ...customRole,
        id: 'role-99',
        name: 'viewer'
      };

      mockRoleRepo.findOne
        .mockResolvedValueOnce(customRole) // findOne(id) call
        .mockResolvedValueOnce(conflictRole); // findOne({ name }) conflict check
      await expect(
        service.update(
          'role-2',
          { name: 'viewer' },
          { ability: SYSTEM_ABILITY }
        )
      ).rejects.toThrow(HttpException);
    });

    it('should allow renaming to the same name (no conflict)', async () => {
      mockRoleRepo.findOne
        .mockResolvedValueOnce(customRole) // findOne(id)
        .mockResolvedValueOnce(customRole); // same id → no conflict
      const result = await service.update(
        'role-2',
        { name: 'editor' },
        { ability: SYSTEM_ABILITY }
      );

      expect(result.name).toBe('editor');
    });
  });

  describe('getPermissionsForRole', () => {
    it('should return permissions for a role', async () => {
      const perms = [{ id: 'rp-1', roleId: 'role-2', permissionId: 'perm-1' }];

      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRolePermissionRepo.find.mockResolvedValue(perms);

      const result = await service.getPermissionsForRole(
        'role-2',
        SYSTEM_ABILITY
      );

      expect(mockRolePermissionRepo.find).toHaveBeenCalledWith({
        where: { roleId: 'role-2' },
        relations: { permission: true }
      });
      expect(result).toEqual(perms);
    });

    it('should throw HttpException when role does not exist', async () => {
      mockRoleRepo.findOne.mockResolvedValue(null);
      await expect(
        service.getPermissionsForRole('bad-id', SYSTEM_ABILITY)
      ).rejects.toThrow(HttpException);
    });
  });

  describe('setPermissionsForRole', () => {
    it('should delete existing and save new permissions inside a transaction', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      const items = [{ permissionId: 'perm-1' }, { permissionId: 'perm-2' }];

      await service.setPermissionsForRole('role-2', items, {
        ability: SYSTEM_ABILITY
      });

      expect(mockRoleRepo.manager.transaction).toHaveBeenCalledTimes(1);
      expect(mockRolePermissionRepo.delete).toHaveBeenCalledWith({
        roleId: 'role-2'
      });
      expect(mockRolePermissionRepo.save).toHaveBeenCalledWith([
        { roleId: 'role-2', permissionId: 'perm-1', conditions: null },
        { roleId: 'role-2', permissionId: 'perm-2', conditions: null }
      ]);
    });

    it('locks the role row before it deletes the old grants', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);

      await service.setPermissionsForRole(
        'role-2',
        [{ permissionId: 'perm-1' }],
        { ability: SYSTEM_ABILITY }
      );

      expect(mockRolePermissionRepo.lockRole).toHaveBeenCalledWith({
        where: { id: 'role-2' },
        lock: { mode: 'pessimistic_write' }
      });
      const [lock] = mockRolePermissionRepo.lockRole.mock.invocationCallOrder;
      const [remove] = mockRolePermissionRepo.delete.mock.invocationCallOrder;

      expect(lock).toBeLessThan(remove);
    });

    it('answers ROLES.NOT_FOUND and writes no grant when the role went before the lock', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRolePermissionRepo.lockRole.mockResolvedValue(null);

      await expect(
        service.setPermissionsForRole('role-2', [{ permissionId: 'perm-1' }], {
          ability: SYSTEM_ABILITY
        })
      ).rejects.toMatchObject({ errorKey: ErrorKeys.ROLES.NOT_FOUND });
      expect(mockRolePermissionRepo.delete).not.toHaveBeenCalled();
      expect(mockRolePermissionRepo.save).not.toHaveBeenCalled();
    });

    it('should skip save when items array is empty', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);

      await service.setPermissionsForRole('role-2', [], {
        ability: SYSTEM_ABILITY
      });

      expect(mockRoleRepo.manager.transaction).toHaveBeenCalledTimes(1);
      expect(mockRolePermissionRepo.delete).toHaveBeenCalledWith({
        roleId: 'role-2'
      });
      expect(mockRolePermissionRepo.save).not.toHaveBeenCalled();
    });

    it('should apply the log after setting permissions', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);

      await service.setPermissionsForRole(
        'role-2',
        [{ permissionId: 'perm-1' }],
        { ability: SYSTEM_ABILITY }
      );

      expect(mockSettingsChangeLog.applyPending).toHaveBeenCalledTimes(1);
    });
  });

  describe('findRoleByName', () => {
    it('should return role when found by name', async () => {
      mockRoleRepo.findOne.mockResolvedValue(systemRole);
      const result = await service.findRoleByName('admin');

      expect(result).toBe(systemRole);
      expect(mockRoleRepo.findOne).toHaveBeenCalledWith({
        where: { name: 'admin' }
      });
    });

    it('should throw HttpException when role not found', async () => {
      mockRoleRepo.findOne.mockResolvedValue(null);
      await expect(service.findRoleByName('nonexistent')).rejects.toThrow(
        HttpException
      );
    });
  });

  describe('identity-bound conditions on a create grant', () => {
    const permCreateUser = {
      id: 'perm-create-user',
      action: { name: 'create' },
      resource: { subject: 'User', ...OFFERS_ALL }
    };
    const permUpdateUser = {
      id: 'perm-update-user',
      action: { name: 'update' },
      resource: { subject: 'User', ...OFFERS_ALL }
    };

    // Super callers bypass the can-grant check, so the rejection must not live
    // behind it: an ownership branch on `create` is dead for everyone.
    // @ts-expect-error partial mock - only `can` is reached before the rejection
    const superAbility: AppAbility = { can: jest.fn().mockReturnValue(true) };

    it('rejects ownership on a create grant with 422 and leaves the set untouched', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockPermissionRepo.find.mockResolvedValue([permCreateUser]);

      await expect(
        service.setPermissionsForRole(
          'role-2',
          [
            {
              permissionId: 'perm-create-user',
              conditions: { ownership: { userField: 'createdBy' } }
            }
          ],
          { ability: superAbility, actorId: 'actor-1' }
        )
      ).rejects.toMatchObject({
        status: 422,
        response: { errorKey: ErrorKeys.ROLES.CONDITION_NOT_APPLICABLE }
      });

      expect(mockRoleRepo.manager.transaction).not.toHaveBeenCalled();
    });

    it('rejects userAttr on a create grant with 422 without saving', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockPermissionRepo.find.mockResolvedValue([permCreateUser]);

      await expect(
        service.assignPermissionsToRole(
          'role-2',
          {
            permissionIds: ['perm-create-user'],
            conditions: { userAttr: { ownerId: 'id' } }
          },
          { ability: superAbility, actorId: 'actor-1' }
        )
      ).rejects.toMatchObject({
        status: 422,
        response: { errorKey: ErrorKeys.ROLES.CONDITION_NOT_APPLICABLE }
      });

      expect(mockRolePermissionRepo.save).not.toHaveBeenCalled();
    });

    it('accepts ownership on an update grant', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockPermissionRepo.find.mockResolvedValue([permUpdateUser]);
      mockRolePermissionRepo.save.mockResolvedValue([]);

      await service.assignPermissionsToRole(
        'role-2',
        {
          permissionIds: ['perm-update-user'],
          conditions: { ownership: { userField: 'id' } }
        },
        { ability: superAbility, actorId: 'actor-1' }
      );

      expect(mockRolePermissionRepo.save).toHaveBeenCalled();
    });

    it('rejects a condition on an action whose checks never read the record', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockPermissionRepo.find.mockResolvedValue([
        {
          ...permUpdateUser,
          resource: { ...permUpdateUser.resource, conditionalActionNames: [] }
        }
      ]);

      await expect(
        service.setPermissionsForRole(
          'role-2',
          [
            {
              permissionId: 'perm-update-user',
              conditions: { fieldMatch: { locale: ['ru'] } }
            }
          ],
          { ability: superAbility, actorId: 'actor-1' }
        )
      ).rejects.toMatchObject({
        status: 422,
        response: { errorKey: ErrorKeys.ROLES.CONDITION_NOT_SUPPORTED }
      });
      expect(mockRoleRepo.manager.transaction).not.toHaveBeenCalled();
    });

    it('rejects an allow on an action the resource does not offer', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockPermissionRepo.find.mockResolvedValue([
        {
          ...permUpdateUser,
          resource: { ...permUpdateUser.resource, allowedActionNames: ['read'] }
        }
      ]);

      await expect(
        service.assignPermissionsToRole(
          'role-2',
          { permissionIds: ['perm-update-user'] },
          { ability: superAbility, actorId: 'actor-1' }
        )
      ).rejects.toMatchObject({
        status: 422,
        response: { errorKey: ErrorKeys.ROLES.ACTION_NOT_GRANTABLE }
      });
      expect(mockRolePermissionRepo.save).not.toHaveBeenCalled();
    });

    it('accepts a plain deny on an action the resource does not offer', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockPermissionRepo.find.mockResolvedValue([
        {
          ...permUpdateUser,
          resource: { ...permUpdateUser.resource, allowedActionNames: ['read'] }
        }
      ]);
      mockRolePermissionRepo.save.mockResolvedValue([]);

      await service.assignPermissionsToRole(
        'role-2',
        { permissionIds: ['perm-update-user'], conditions: { effect: 'deny' } },
        { ability: superAbility, actorId: 'actor-1' }
      );

      expect(mockRolePermissionRepo.save).toHaveBeenCalled();
    });

    describe('the ceiling of the user role', () => {
      const userRole: Role = {
        ...customRole,
        id: 'role-user',
        name: 'user',
        isSystem: true
      };
      const permUsersUpdate = {
        ...permUpdateUser,
        resource: { ...permUpdateUser.resource, name: 'users' }
      };

      it.each([
        ['an unconditional allow', null],
        ['an allow with another condition', { fieldMatch: { name: ['x'] } }]
      ])('refuses %s of a pair inside the ceiling', async (_, conditions) => {
        mockRoleRepo.findOne.mockResolvedValue(userRole);
        mockPermissionRepo.find.mockResolvedValue([permUsersUpdate]);

        await expect(
          service.setPermissionsForRole(
            'role-user',
            [{ permissionId: 'perm-update-user', conditions }],
            { ability: superAbility, actorId: 'actor-1' }
          )
        ).rejects.toMatchObject({
          status: 422,
          response: { errorKey: ErrorKeys.ROLES.GRANT_OUTSIDE_USER_ROLE }
        });
        expect(
          mockRolePermissionRepo.manager.transaction
        ).not.toHaveBeenCalled();
      });

      it('accepts the ownership allow of the ceiling and a deny', async () => {
        mockRoleRepo.findOne.mockResolvedValue(userRole);
        mockPermissionRepo.find.mockResolvedValue([permUsersUpdate]);
        mockRolePermissionRepo.save.mockResolvedValue([]);

        await service.assignPermissionsToRole(
          'role-user',
          {
            permissionIds: ['perm-update-user'],
            conditions: { ownership: { userField: 'id' } }
          },
          { ability: superAbility, actorId: 'actor-1' }
        );
        await service.assignPermissionsToRole(
          'role-user',
          {
            permissionIds: ['perm-update-user'],
            conditions: { effect: 'deny' }
          },
          { ability: superAbility, actorId: 'actor-1' }
        );

        expect(mockRolePermissionRepo.save).toHaveBeenCalledTimes(2);
      });

      it('applies no ceiling to another role', async () => {
        mockRoleRepo.findOne.mockResolvedValue(customRole);
        mockPermissionRepo.find.mockResolvedValue([permUsersUpdate]);
        mockRolePermissionRepo.save.mockResolvedValue([]);

        await service.assignPermissionsToRole(
          'role-2',
          { permissionIds: ['perm-update-user'] },
          { ability: superAbility, actorId: 'actor-1' }
        );

        expect(mockRolePermissionRepo.save).toHaveBeenCalled();
      });
    });
  });

  // ── RBAC-SEC-1: grant-escalation block ────────────────────────────

  describe('grantRefusalOf (via service)', () => {
    const permCreateRole = {
      id: 'perm-create-role',
      action: { name: 'create' },
      resource: { subject: 'Role', ...OFFERS_ALL }
    };
    const permUpdateUser = {
      id: 'perm-update-user',
      action: { name: 'update' },
      resource: { subject: 'User', ...OFFERS_ALL }
    };

    function abilityMock(opts: {
      manageAll?: boolean;
      canMatrix?: Record<string, boolean>;
      rulesMatrix?: Record<
        string,
        { conditions?: unknown; inverted?: boolean }[]
      >;
    }) {
      const can = jest.fn((action: string, subject: unknown) => {
        if (opts.manageAll && action === 'manage' && subject === 'all')
          return true;

        if (opts.manageAll) return true;

        if (typeof subject === 'object' && subject !== null) {
          // entity-instance check (ability.can('update', userEntity))
          return opts.canMatrix?.[`${action}:*`] ?? false;
        }

        const key = `${action}:${String(subject)}`;

        return opts.canMatrix?.[key] ?? false;
      });
      const rulesFor = jest.fn((action: string, subject: unknown) => {
        const key = `${action}:${String(subject)}`;

        return opts.rulesMatrix?.[key] ?? [];
      });
      // @ts-expect-error partial mock — only can/rulesFor are exercised
      const ability: AppAbility = { can, rulesFor };

      return { ability, can, rulesFor };
    }

    it('super (manage:all) bypasses can-grant check and writes permissions', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRolePermissionRepo.save.mockResolvedValue([]);
      mockPermissionRepo.find.mockResolvedValue([permCreateRole]);
      const { ability } = abilityMock({ manageAll: true });

      await service.assignPermissionsToRole(
        'role-2',
        { permissionIds: ['perm-create-role'] },
        { ability, actorId: 'actor-1' }
      );

      // Existence is still validated for super callers; only the can-grant
      // escalation check is bypassed.
      expect(mockPermissionRepo.find).toHaveBeenCalled();
      expect(mockRolePermissionRepo.save).toHaveBeenCalled();
      expect(mockAuditService.logFireAndForget).not.toHaveBeenCalled();
    });

    it('super caller granting an unknown permission id gets 422 without saving', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockPermissionRepo.find.mockResolvedValue([]);
      const { ability } = abilityMock({ manageAll: true });

      await expect(
        service.assignPermissionsToRole(
          'role-2',
          { permissionIds: ['perm-missing'] },
          { ability, actorId: 'actor-1' }
        )
      ).rejects.toMatchObject({
        status: 422,
        response: { errorKey: ErrorKeys.ROLES.UNKNOWN_PERMISSION }
      });

      expect(mockRolePermissionRepo.save).not.toHaveBeenCalled();
    });

    it('super caller setting an unknown permission id gets 422 without touching the set', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockPermissionRepo.find.mockResolvedValue([]);
      const { ability } = abilityMock({ manageAll: true });

      await expect(
        service.setPermissionsForRole(
          'role-2',
          [{ permissionId: 'perm-missing', conditions: null }],
          { ability, actorId: 'actor-1' }
        )
      ).rejects.toMatchObject({
        status: 422,
        response: { errorKey: ErrorKeys.ROLES.UNKNOWN_PERMISSION }
      });

      expect(mockRoleRepo.manager.transaction).not.toHaveBeenCalled();
    });

    it('rejects with 403 CANNOT_GRANT_PERMISSION and audits when caller lacks the permission', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockPermissionRepo.find.mockResolvedValue([permCreateRole]);
      const { ability } = abilityMock({
        canMatrix: { 'update:*': true, 'create:Role': false }
      });

      await expect(
        service.assignPermissionsToRole(
          'role-2',
          { permissionIds: ['perm-create-role'] },
          { ability, actorId: 'actor-1' }
        )
      ).rejects.toMatchObject({
        status: 403,
        response: { errorKey: ErrorKeys.ROLES.CANNOT_GRANT_PERMISSION }
      });

      expect(mockRolePermissionRepo.save).not.toHaveBeenCalled();
      expect(mockAuditService.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'PERMISSION_GRANT_DENIED',
          actorId: 'actor-1',
          targetId: 'role-2',
          targetType: 'Role'
        })
      );
      expect(mockMetricsService.recordPermissionDenied).toHaveBeenCalledWith(
        'instance',
        'create',
        'Role'
      );
    });

    it('rejects condition escalation: caller has only conditional rule, body omits conditions', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockPermissionRepo.find.mockResolvedValue([permUpdateUser]);
      const { ability } = abilityMock({
        canMatrix: { 'update:*': true, 'update:User': true },
        rulesMatrix: {
          'update:User': [{ conditions: { id: 'caller-1' } }]
        }
      });

      await expect(
        service.assignPermissionsToRole(
          'role-2',
          { permissionIds: ['perm-update-user'] },
          { ability, actorId: 'actor-1' }
        )
      ).rejects.toMatchObject({
        status: 403,
        response: { errorKey: ErrorKeys.ROLES.CANNOT_GRANT_PERMISSION }
      });

      expect(mockAuditService.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'PERMISSION_GRANT_DENIED',
          details: expect.objectContaining({
            reason: 'condition-escalation'
          }) as Record<string, unknown>
        })
      );
    });

    it('rejects a condition broader than the one the caller holds', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockPermissionRepo.find.mockResolvedValue([permUpdateUser]);
      const { ability } = abilityMock({
        canMatrix: { 'update:*': true, 'update:User': true },
        rulesMatrix: {
          'update:User': [{ conditions: { id: 'actor-1' } }]
        }
      });

      await expect(
        service.assignPermissionsToRole(
          'role-2',
          {
            permissionIds: ['perm-update-user'],
            conditions: { fieldMatch: { isActive: [true] } }
          },
          { ability, actorId: 'actor-1' }
        )
      ).rejects.toMatchObject({
        status: 403,
        response: { errorKey: ErrorKeys.ROLES.CONDITION_BROADER_THAN_CALLER }
      });

      expect(mockRolePermissionRepo.save).not.toHaveBeenCalled();
      expect(mockAuditService.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'PERMISSION_GRANT_DENIED',
          details: expect.objectContaining({
            reason: 'condition-broader-than-caller'
          }) as Record<string, unknown>
        })
      );
    });

    it('allows a grant that keeps the caller condition and adds a restriction', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRolePermissionRepo.save.mockResolvedValue([]);
      mockPermissionRepo.find.mockResolvedValue([permUpdateUser]);
      const { ability } = abilityMock({
        canMatrix: { 'update:*': true, 'update:User': true },
        rulesMatrix: {
          'update:User': [{ conditions: { id: 'actor-1' } }]
        }
      });

      await service.assignPermissionsToRole(
        'role-2',
        {
          permissionIds: ['perm-update-user'],
          conditions: {
            ownership: { userField: 'id' },
            fieldMatch: { isActive: [true] }
          }
        },
        { ability, actorId: 'actor-1' }
      );

      expect(mockRolePermissionRepo.save).toHaveBeenCalled();
    });

    it('allows grant when caller has matching unconditional rule', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRolePermissionRepo.save.mockResolvedValue([]);
      mockPermissionRepo.find.mockResolvedValue([permCreateRole]);
      const { ability } = abilityMock({
        canMatrix: { 'update:*': true, 'create:Role': true },
        rulesMatrix: { 'create:Role': [{ conditions: undefined }] }
      });

      await service.assignPermissionsToRole(
        'role-2',
        { permissionIds: ['perm-create-role'] },
        { ability, actorId: 'actor-1' }
      );

      expect(mockRolePermissionRepo.save).toHaveBeenCalled();
      expect(mockAuditService.logFireAndForget).not.toHaveBeenCalled();
    });

    it('setPermissionsForRole runs the same check', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockPermissionRepo.find.mockResolvedValue([permCreateRole]);
      const { ability } = abilityMock({ canMatrix: { 'update:*': true } });

      await expect(
        service.setPermissionsForRole(
          'role-2',
          [{ permissionId: 'perm-create-role', conditions: null }],
          { ability, actorId: 'actor-1' }
        )
      ).rejects.toMatchObject({
        status: 403,
        response: { errorKey: ErrorKeys.ROLES.CANNOT_GRANT_PERMISSION }
      });
    });

    it('assignRoleToUser blocks indirect escalation via role permissions', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRoleRepo.manager.findOne.mockResolvedValue({
        id: 'user-1',
        roles: []
      });
      mockRolePermissionRepo.find.mockResolvedValue([
        { permissionId: 'perm-create-role', conditions: null }
      ]);
      mockPermissionRepo.find.mockResolvedValue([permCreateRole]);
      const { ability } = abilityMock({
        // can update the target user and assign the role, but not create:Role
        canMatrix: { 'update:*': true, 'assign:*': true }
      });

      await expect(
        service.assignRoleToUser('user-1', 'role-2', {
          ability,
          actorId: 'actor-1'
        })
      ).rejects.toMatchObject({ status: 403 });

      expect(addUserRole).not.toHaveBeenCalled();
      expect(mockAuditService.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'PERMISSION_GRANT_DENIED' })
      );
    });
  });

  // ── Instance-level update:Role on permission-set mutations ────────

  describe('instance-level update:Role check', () => {
    // Real CASL ability: the route-level @Authorize check passes for any
    // `update:Role` rule, so only an instance check catches a caller whose
    // grant is scoped to a different role.
    function abilityForRoleNamed(name: string): AppAbility {
      const builder = new AbilityBuilder<AppAbility>(createMongoAbility);

      builder.can('update', 'Role', { name });

      return builder.build();
    }

    function expectDenialRecorded(): void {
      expect(mockAuditService.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'PERMISSION_CHECK_FAILURE',
          actorId: 'actor-1',
          targetId: 'role-2',
          targetType: 'Role'
        })
      );
      expect(mockMetricsService.recordPermissionDenied).toHaveBeenCalledWith(
        'instance',
        'update',
        'Role'
      );
    }

    beforeEach(() => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRolePermissionRepo.save.mockResolvedValue([]);
      mockRolePermissionRepo.delete.mockResolvedValue({ affected: 1 });
    });

    it('setPermissionsForRole rejects a role outside the caller scope', async () => {
      await expect(
        service.setPermissionsForRole('role-2', [], {
          ability: abilityForRoleNamed('viewer'),
          actorId: 'actor-1'
        })
      ).rejects.toBeInstanceOf(ApiError);

      expect(mockRoleRepo.manager.transaction).not.toHaveBeenCalled();
      expectDenialRecorded();
    });

    it('setPermissionsForRole proceeds when the condition matches the role', async () => {
      await service.setPermissionsForRole('role-2', [], {
        ability: abilityForRoleNamed('editor'),
        actorId: 'actor-1'
      });

      expect(mockRoleRepo.manager.transaction).toHaveBeenCalled();
      expect(mockAuditService.logFireAndForget).not.toHaveBeenCalled();
    });

    it('assignPermissionsToRole rejects a role outside the caller scope', async () => {
      await expect(
        service.assignPermissionsToRole(
          'role-2',
          { permissionIds: [] },
          { ability: abilityForRoleNamed('viewer'), actorId: 'actor-1' }
        )
      ).rejects.toBeInstanceOf(ApiError);

      expect(mockRolePermissionRepo.save).not.toHaveBeenCalled();
      expectDenialRecorded();
    });

    it('assignPermissionsToRole proceeds when the condition matches the role', async () => {
      await service.assignPermissionsToRole(
        'role-2',
        { permissionIds: [] },
        { ability: abilityForRoleNamed('editor'), actorId: 'actor-1' }
      );

      expect(mockRolePermissionRepo.save).toHaveBeenCalled();
      expect(mockAuditService.logFireAndForget).not.toHaveBeenCalled();
    });

    it('removePermissionFromRole rejects a role outside the caller scope', async () => {
      await expect(
        service.removePermissionFromRole('role-2', 'perm-1', {
          ability: abilityForRoleNamed('viewer'),
          actorId: 'actor-1'
        })
      ).rejects.toBeInstanceOf(ApiError);

      expect(mockRolePermissionRepo.delete).not.toHaveBeenCalled();
      expectDenialRecorded();
    });

    it('removePermissionFromRole proceeds when the condition matches the role', async () => {
      await service.removePermissionFromRole('role-2', 'perm-1', {
        ability: abilityForRoleNamed('editor'),
        actorId: 'actor-1'
      });

      expect(mockRolePermissionRepo.delete).toHaveBeenCalledWith({
        roleId: 'role-2',
        permissionId: 'perm-1'
      });
      expect(mockAuditService.logFireAndForget).not.toHaveBeenCalled();
    });
  });

  // ── RBAC-SEC-3: system-role lock on permission mutations ──────────

  describe('isSystem permission-mutation guard', () => {
    // Allows the instance-level update:Role check (subject instance) while
    // failing `manage:all` (plain string subject), so these cases exercise the
    // system-role guard rather than the ABAC re-check that now precedes it.
    function nonSuperAbility(): AppAbility {
      const can = jest.fn(
        (_action: string, subj: unknown) => typeof subj === 'object'
      );
      // @ts-expect-error partial mock — only `can` is exercised
      const ability: AppAbility = { can };

      return ability;
    }

    it('setPermissionsForRole rejects on system role for non-super caller', async () => {
      mockRoleRepo.findOne.mockResolvedValue(systemRole);
      const ability = nonSuperAbility();

      await expect(
        service.setPermissionsForRole('role-1', [], {
          ability,
          actorId: 'actor-1'
        })
      ).rejects.toMatchObject({
        status: 403,
        response: { errorKey: ErrorKeys.ROLES.CANNOT_MODIFY_SYSTEM }
      });
      expect(mockAuditService.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.PERMISSION_CHECK_FAILURE,
          actorId: 'actor-1',
          targetId: systemRole.id,
          targetType: 'Role',
          details: { deniedAction: 'update', subject: 'Role', systemRole: true }
        })
      );
      expect(mockMetricsService.recordPermissionDenied).toHaveBeenCalledWith(
        'instance',
        'update',
        'Role'
      );
    });

    it('assignPermissionsToRole rejects on system role for non-super caller', async () => {
      mockRoleRepo.findOne.mockResolvedValue(systemRole);
      const ability = nonSuperAbility();

      await expect(
        service.assignPermissionsToRole(
          'role-1',
          { permissionIds: ['perm-1'] },
          { ability, actorId: 'actor-1' }
        )
      ).rejects.toMatchObject({
        status: 403,
        response: { errorKey: ErrorKeys.ROLES.CANNOT_MODIFY_SYSTEM }
      });
    });

    it('removePermissionFromRole rejects on system role for non-super caller', async () => {
      mockRoleRepo.findOne.mockResolvedValue(systemRole);
      const ability = nonSuperAbility();

      await expect(
        service.removePermissionFromRole('role-1', 'perm-1', { ability })
      ).rejects.toMatchObject({
        status: 403,
        response: { errorKey: ErrorKeys.ROLES.CANNOT_MODIFY_SYSTEM }
      });
    });

    it('super (manage:all) can mutate system-role permissions', async () => {
      mockRoleRepo.findOne.mockResolvedValue(systemRole);
      mockRolePermissionRepo.delete.mockResolvedValue({ affected: 1 });
      // @ts-expect-error partial mock
      const ability: AppAbility = { can: jest.fn().mockReturnValue(true) };

      await service.removePermissionFromRole('role-1', 'perm-1', { ability });

      expect(mockRolePermissionRepo.delete).toHaveBeenCalledWith({
        roleId: 'role-1',
        permissionId: 'perm-1'
      });
    });

    it('blocks isSystem mutation under SYSTEM_ABILITY too (defense in depth)', async () => {
      mockRoleRepo.findOne.mockResolvedValue(systemRole);

      await expect(
        service.removePermissionFromRole('role-1', 'perm-1', {
          ability: SYSTEM_ABILITY
        })
      ).rejects.toMatchObject({
        status: 403,
        response: { errorKey: ErrorKeys.ROLES.CANNOT_MODIFY_SYSTEM }
      });
      expect(mockAuditService.logFireAndForget).not.toHaveBeenCalled();
    });
  });

  describe('lifting a deny restriction', () => {
    const permUpdateUser = {
      id: 'perm-update-user',
      action: { name: 'update' },
      resource: { subject: 'User', ...OFFERS_ALL }
    };
    const denyCeo = {
      effect: 'deny' as const,
      fieldMatch: { email: ['ceo@example.com'] }
    };
    const denyRow = {
      roleId: 'role-2',
      permissionId: 'perm-update-user',
      conditions: denyCeo
    };

    function abilityOf(
      define: (b: AbilityBuilder<AppAbility>) => void
    ): AppAbility {
      const builder = new AbilityBuilder<AppAbility>(createMongoAbility);

      builder.can('update', 'Role');
      builder.can('assign', 'Role');
      builder.can('delete', 'Role');
      define(builder);

      return builder.build();
    }

    // The caller holds the pair, but under the same restriction it would lift.
    const restricted = (): AppAbility =>
      abilityOf((b) => {
        b.can('update', 'User');
        b.cannot('update', 'User', { email: { $in: ['ceo@example.com'] } });
      });
    // The caller holds the pair only for some rows.
    const conditional = (): AppAbility =>
      abilityOf((b) => b.can('update', 'User', { isActive: true }));
    const unrestricted = (): AppAbility =>
      abilityOf((b) => b.can('update', 'User'));

    function expectLiftRefusal(): void {
      expect(mockAuditService.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'PERMISSION_GRANT_DENIED',
          targetId: 'role-2',
          details: expect.objectContaining({
            action: 'update',
            subject: 'User',
            reason: 'deny-lift'
          }) as Record<string, unknown>
        })
      );
      expect(mockMetricsService.recordPermissionDenied).toHaveBeenCalledWith(
        'instance',
        'update',
        'User'
      );
    }

    beforeEach(() => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockPermissionRepo.find.mockResolvedValue([permUpdateUser]);
      mockRolePermissionRepo.find.mockResolvedValue([denyRow]);
      mockRolePermissionRepo.findOne.mockResolvedValue(denyRow);
      // Lets the conditional caller pass the update:User check on the target,
      // so the refusal under test is the lift, not the membership write.
      mockRoleRepo.manager.findOne.mockResolvedValue({
        id: 'user-1',
        isActive: true,
        roles: []
      });
    });

    describe.each([
      ['restricted', restricted],
      ['conditional', conditional]
    ])('a %s caller', (_label, ability) => {
      it('cannot take the restriction role away from a user', async () => {
        await expect(
          service.removeRoleFromUser('user-1', 'role-2', {
            ability: ability(),
            actorId: 'actor-1'
          })
        ).rejects.toMatchObject({
          status: 403,
          response: { errorKey: ErrorKeys.ROLES.CANNOT_LIFT_DENY }
        });
        expect(mockRelationQueryBuilder.execute).not.toHaveBeenCalled();
        expectLiftRefusal();
      });

      it('cannot remove the deny row', async () => {
        await expect(
          service.removePermissionFromRole('role-2', 'perm-update-user', {
            ability: ability(),
            actorId: 'actor-1'
          })
        ).rejects.toMatchObject({ status: 403 });
        expect(mockRolePermissionRepo.delete).not.toHaveBeenCalled();
        expectLiftRefusal();
      });

      it('cannot omit the deny row from a full replace', async () => {
        await expect(
          service.setPermissionsForRole('role-2', [], {
            ability: ability(),
            actorId: 'actor-1'
          })
        ).rejects.toMatchObject({ status: 403 });
        expect(mockRolePermissionRepo.delete).not.toHaveBeenCalled();
        expectLiftRefusal();
      });

      it('cannot delete the role that holds the deny row', async () => {
        await expect(
          service.delete('role-2', { ability: ability(), actorId: 'actor-1' })
        ).rejects.toMatchObject({ status: 403 });
        expect(mockRoleRepo.delete).not.toHaveBeenCalled();
        expectLiftRefusal();
      });
    });

    it('a restricted caller keeps a deny row that a replace sends back unchanged', async () => {
      // A DTO instance can carry keys set to undefined; the stored row cannot.
      const resent = { ...denyCeo, ownership: undefined };

      await service.setPermissionsForRole(
        'role-2',
        [{ permissionId: 'perm-update-user', conditions: resent }],
        { ability: restricted(), actorId: 'actor-1' }
      );

      expect(mockRoleRepo.manager.transaction).toHaveBeenCalled();
    });

    it('a restricted caller cannot edit a deny row, because the stored one is lifted', async () => {
      await expect(
        service.setPermissionsForRole(
          'role-2',
          [
            {
              permissionId: 'perm-update-user',
              conditions: {
                effect: 'deny',
                fieldMatch: { email: ['someone-else@example.com'] }
              }
            }
          ],
          { ability: restricted(), actorId: 'actor-1' }
        )
      ).rejects.toMatchObject({ status: 403 });
    });

    it('an unrestricted caller lifts the restriction on every path', async () => {
      await service.removeRoleFromUser('user-1', 'role-2', {
        ability: unrestricted(),
        actorId: 'actor-1'
      });
      await service.removePermissionFromRole('role-2', 'perm-update-user', {
        ability: unrestricted(),
        actorId: 'actor-1'
      });
      await service.setPermissionsForRole('role-2', [], {
        ability: unrestricted(),
        actorId: 'actor-1'
      });
      await service.delete('role-2', {
        ability: unrestricted(),
        actorId: 'actor-1'
      });

      expectRoleRemoved('user-1', 'role-2');
      expect(mockRolePermissionRepo.delete).toHaveBeenCalled();
      expect(mockRoleRepo.manager.transaction).toHaveBeenCalled();
      expect(mockRoleRepo.delete).toHaveBeenCalled();
      expect(mockAuditService.logFireAndForget).not.toHaveBeenCalled();
    });

    it('a restricted caller removes a role that carries no deny row', async () => {
      mockRolePermissionRepo.find.mockResolvedValue([
        { ...denyRow, conditions: null }
      ]);

      await service.removeRoleFromUser('user-1', 'role-2', {
        ability: restricted(),
        actorId: 'actor-1'
      });

      expectRoleRemoved('user-1', 'role-2');
    });

    it('a super caller skips the check without reading the role rows', async () => {
      const superAbility = abilityOf((b) => b.can('manage', 'all'));

      await service.delete('role-2', {
        ability: superAbility,
        actorId: 'actor-1'
      });

      expect(mockRolePermissionRepo.find).not.toHaveBeenCalled();
      expect(mockRoleRepo.delete).toHaveBeenCalled();
    });
  });

  // ── Apply of the settings change log ──────────────────────────────

  describe('apply of the settings change log', () => {
    const logLockCalls = () =>
      mockSettingsLogQuery.mock.calls.filter(([sql]) =>
        String(sql).includes('pg_advisory_xact_lock')
      );

    it.each<[string, (s: RoleService) => Promise<unknown>]>([
      [
        'create',
        (s) => {
          // The name check of a create finds no role.
          mockRoleRepo.findOne.mockReset();
          mockRoleRepo.findOne.mockResolvedValue(null);

          return s.create({ name: 'viewer' }, { ability: SYSTEM_ABILITY });
        }
      ],
      [
        'update',
        (s) =>
          s.update('role-2', { name: 'senior' }, { ability: SYSTEM_ABILITY })
      ],
      ['delete', (s) => s.delete('role-2', { ability: SYSTEM_ABILITY })],
      [
        'setPermissionsForRole',
        (s) =>
          s.setPermissionsForRole('role-2', [{ permissionId: 'perm-1' }], {
            ability: SYSTEM_ABILITY
          })
      ],
      [
        'assignPermissionsToRole',
        (s) =>
          s.assignPermissionsToRole(
            'role-2',
            { permissionIds: ['perm-1'] },
            { ability: SYSTEM_ABILITY }
          )
      ],
      [
        'removePermissionFromRole',
        (s) =>
          s.removePermissionFromRole('role-2', 'perm-1', {
            ability: SYSTEM_ABILITY
          })
      ]
    ])(
      '%s takes the log lock before its first write and applies after the commit',
      async (_label, run) => {
        mockRoleRepo.findOne.mockResolvedValueOnce({ ...customRole });
        mockRoleRepo.findOne.mockResolvedValue(null);
        mockRolePermissionRepo.save.mockResolvedValue([]);
        let appliedBeforeCommit = true;

        mockRoleRepo.manager.transaction.mockImplementationOnce(
          async (cb: (em: unknown) => Promise<unknown>) => {
            const original =
              mockRoleRepo.manager.transaction.getMockImplementation();
            const result: unknown = await (
              original as (cb: (em: unknown) => Promise<unknown>) => unknown
            )(cb);

            appliedBeforeCommit =
              mockSettingsChangeLog.applyPending.mock.calls.length > 0;

            return result;
          }
        );

        await run(service);

        expect(logLockCalls()).toHaveLength(1);
        const [lock] = mockSettingsLogQuery.mock.invocationCallOrder;
        const writes = [
          ...mockRoleRepo.save.mock.invocationCallOrder,
          ...mockRoleRepo.update.mock.invocationCallOrder,
          ...mockRoleRepo.delete.mock.invocationCallOrder,
          ...mockRolePermissionRepo.save.mock.invocationCallOrder,
          ...mockRolePermissionRepo.delete.mock.invocationCallOrder
        ];

        expect(writes.length).toBeGreaterThan(0);
        expect(lock).toBeLessThan(Math.min(...writes));
        expect(appliedBeforeCommit).toBe(false);
        expect(mockSettingsChangeLog.applyPending).toHaveBeenCalledTimes(1);
        expect(
          mockPermissionService.invalidateUserCache
        ).not.toHaveBeenCalled();
      }
    );

    it('applies nothing when the settings write fails', async () => {
      mockRoleRepo.findOne.mockResolvedValue({ ...customRole });
      mockRolePermissionRepo.delete.mockResolvedValue({ affected: 0 });

      await expect(
        service.removePermissionFromRole('role-2', 'perm-1', {
          ability: SYSTEM_ABILITY
        })
      ).rejects.toThrow(ApiError);
      expect(mockSettingsChangeLog.applyPending).not.toHaveBeenCalled();
    });

    it('drops the cache of the user, not the log, on a membership change', async () => {
      mockRoleRepo.findOne.mockResolvedValue({ ...customRole });

      await service.assignRoleToUser('user-1', 'role-2', {
        ability: SYSTEM_ABILITY
      });

      expect(logLockCalls()).toHaveLength(0);
      expect(mockSettingsChangeLog.applyPending).not.toHaveBeenCalled();
      expect(mockPermissionService.invalidateUserCache).toHaveBeenCalledWith(
        'user-1'
      );
    });
  });

  describe('a super target', () => {
    const superTarget = {
      id: 'super-1',
      roles: [{ name: 'admin', isSuper: true }]
    } as User;
    // A delegated role: every action, and not `manage all`.
    // @ts-expect-error partial mock - only `can` is needed for instance-level tests
    const delegated: AppAbility = {
      can: jest.fn((action: string) => action !== 'manage')
    };

    async function expectSuperTargetRefusal(
      write: Promise<unknown>
    ): Promise<void> {
      const error: unknown = await write.catch((e: unknown) => e);

      expect(error).toBeInstanceOf(HttpException);
      const http = error as HttpException;

      expect(http.getStatus()).toBe(403);
      expect(http.getResponse()).toMatchObject({
        errorKey: ErrorKeys.USERS.SUPER_TARGET_FORBIDDEN
      });
      expect(mockMetricsService.recordPermissionDenied).toHaveBeenCalledWith(
        'instance',
        'update',
        'User'
      );
      expect(addUserRole).not.toHaveBeenCalled();
      expect(mockRelationQueryBuilder.execute).not.toHaveBeenCalled();
    }

    it('refuses a role assignment on a super account by a delegated actor', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRoleRepo.manager.findOne.mockResolvedValue(superTarget);

      await expectSuperTargetRefusal(
        service.assignRoleToUser('super-1', 'role-2', {
          ability: delegated,
          actorId: 'actor-1'
        })
      );
    });

    it('refuses a role removal on a super account by a delegated actor', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRoleRepo.manager.findOne.mockResolvedValue(superTarget);

      await expectSuperTargetRefusal(
        service.removeRoleFromUser('super-1', 'role-2', {
          ability: delegated,
          actorId: 'actor-1'
        })
      );
    });

    it('lets a super actor assign a role to a super account', async () => {
      mockRoleRepo.findOne.mockResolvedValue(customRole);
      mockRoleRepo.manager.findOne.mockResolvedValue(superTarget);
      mockRolePermissionRepo.find.mockResolvedValue([]);
      // @ts-expect-error partial mock - only `can` is needed for instance-level tests
      const superActor: AppAbility = { can: jest.fn().mockReturnValue(true) };

      await service.assignRoleToUser('super-1', 'role-2', {
        ability: superActor,
        actorId: 'actor-1'
      });

      expect(addUserRole).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ roleId: 'role-2' })
      );
    });
  });

  describe('instance check of a conditional Role grant', () => {
    // Every Role action, on the role named `editor` only.
    const scoped = createMongoAbility<AppAbility>(
      ['read', 'create', 'update', 'delete'].map((action) => ({
        action,
        subject: 'Role',
        conditions: { name: { $in: ['editor'] } }
      }))
    );
    const otherRole: Role = { ...customRole, id: 'role-3', name: 'viewer' };

    function expectRefusal(action: string, targetId?: string): void {
      expect(mockAuditService.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.PERMISSION_CHECK_FAILURE,
          actorId: 'actor-1',
          targetId: targetId ?? null,
          targetType: 'Role'
        })
      );
      expect(mockMetricsService.recordPermissionDenied).toHaveBeenCalledWith(
        'instance',
        action,
        'Role'
      );
    }

    const write = { ability: scoped, actorId: 'actor-1' };

    it.each<[string, (s: RoleService) => Promise<unknown>]>([
      ['update', (s) => s.update('role-2', { description: 'x' }, write)],
      ['delete', (s) => s.delete('role-2', write)],
      [
        'setPermissionsForRole',
        (s) => s.setPermissionsForRole('role-2', [], write)
      ],
      [
        'assignPermissionsToRole',
        (s) => s.assignPermissionsToRole('role-2', { permissionIds: [] }, write)
      ],
      [
        'removePermissionFromRole',
        (s) => s.removePermissionFromRole('role-2', 'perm-1', write)
      ]
    ])(
      '%s refuses a role that left the grant before the lock, and writes nothing',
      async (_label, run) => {
        mockRoleRepo.findOne.mockResolvedValue({ ...customRole });
        mockRolePermissionRepo.lockRole.mockResolvedValue({
          ...otherRole,
          id: 'role-2'
        });

        await expect(run(service)).rejects.toThrow(ApiError);
        expect(mockRolePermissionRepo.lockRole).toHaveBeenCalledWith(
          expect.objectContaining({ lock: { mode: 'pessimistic_write' } })
        );
        expect(mockRoleRepo.update).not.toHaveBeenCalled();
        expect(mockRoleRepo.delete).not.toHaveBeenCalled();
        expect(mockRolePermissionRepo.delete).not.toHaveBeenCalled();
        expect(mockRolePermissionRepo.save).not.toHaveBeenCalled();
      }
    );

    it('findOne refuses a role outside the grant and returns one inside it', async () => {
      mockRoleRepo.findOne.mockResolvedValue(otherRole);
      await expect(
        service.findOne('role-3', scoped, 'actor-1')
      ).rejects.toThrow(ApiError);
      expectRefusal('read', 'role-3');

      mockRoleRepo.findOne.mockResolvedValue(customRole);
      await expect(service.findOne('role-2', scoped)).resolves.toBe(customRole);
    });

    it('getPermissionsForRole refuses a role outside the grant before reading its rows', async () => {
      mockRoleRepo.findOne.mockResolvedValue(otherRole);

      await expect(
        service.getPermissionsForRole('role-3', scoped, 'actor-1')
      ).rejects.toThrow(ApiError);
      expect(mockRolePermissionRepo.find).not.toHaveBeenCalled();
    });

    it('create refuses a record outside the grant before the name check', async () => {
      await expect(
        service.create(
          { name: 'viewer' },
          { ability: scoped, actorId: 'actor-1' }
        )
      ).rejects.toThrow(ApiError);
      expect(mockRoleRepo.findOne).not.toHaveBeenCalled();
      expectRefusal('create');
    });

    it('update refuses a write that moves the role out of the grant', async () => {
      mockRoleRepo.findOne.mockResolvedValue({ ...customRole });

      await expect(
        service.update(
          'role-2',
          { name: 'viewer' },
          { ability: scoped, actorId: 'actor-1' }
        )
      ).rejects.toThrow(ApiError);
      expect(mockRoleRepo.save).not.toHaveBeenCalled();
      expectRefusal('update', 'role-2');
    });

    it('update checks the role before the system-role lock', async () => {
      mockRoleRepo.findOne.mockResolvedValue({ ...systemRole });

      await expect(
        service.update(
          'role-1',
          { description: 'x' },
          { ability: scoped, actorId: 'actor-1' }
        )
      ).rejects.toThrow(ApiError);
    });

    it('delete refuses a role outside the grant and removes one inside it', async () => {
      mockRoleRepo.findOne.mockResolvedValue({ ...otherRole });
      await expect(
        service.delete('role-3', { ability: scoped, actorId: 'actor-1' })
      ).rejects.toThrow(ApiError);
      expect(mockRoleRepo.delete).not.toHaveBeenCalled();
      expectRefusal('delete', 'role-3');

      mockRoleRepo.findOne.mockClear();
      mockRoleRepo.findOne.mockResolvedValue({ ...customRole });
      await service.delete('role-2', { ability: scoped, actorId: 'actor-1' });
      expect(mockRoleRepo.delete).toHaveBeenCalled();
    });

    it('builds the audit rows of update and delete from the role before the write', async () => {
      mockRoleRepo.findOne.mockResolvedValue({
        ...customRole,
        description: 'Editor role'
      });
      const updateRow = jest.fn((before: Role) => ({
        action: AuditAction.ROLE_UPDATE,
        details: { name: before.name }
      }));

      await service.update(
        'role-2',
        { description: 'New' },
        { ability: SYSTEM_ABILITY, audit: updateRow }
      );
      expect(updateRow).toHaveBeenCalledWith(
        expect.objectContaining({ description: 'Editor role' })
      );

      const deleteRow = jest.fn((role: Role) => ({
        action: AuditAction.ROLE_DELETE,
        details: { name: role.name }
      }));

      await service.delete('role-2', {
        ability: SYSTEM_ABILITY,
        audit: deleteRow
      });
      expect(mockAuditService.closeSettingsWrite).toHaveBeenLastCalledWith(
        'audit-1',
        {
          outcome: 'applied',
          params: {
            action: AuditAction.ROLE_DELETE,
            details: { name: 'editor' }
          }
        }
      );
    });
  });

  describe('the ability argument', () => {
    // Each call fails `npm run typecheck` when the argument becomes optional
    // again: the directive then has no error to suppress.
    it('is required on every method that reads or writes a role, and a missing one fails closed', async () => {
      mockRoleRepo.findOne.mockResolvedValue({ ...customRole });
      const calls = [
        // @ts-expect-error the ability is required: a skipped check is written as SYSTEM_ABILITY
        () => service.findOne('role-2'),
        // @ts-expect-error the ability is required
        () => service.getPermissionsForRole('role-2'),
        // @ts-expect-error the ability is required
        () => service.create({ name: 'editor' }, {}),
        // @ts-expect-error the ability is required
        () => service.update('role-2', { description: 'x' }, {}),
        // @ts-expect-error the ability is required
        () => service.delete('role-2', {}),
        // @ts-expect-error the ability is required
        () => service.assignRoleToUser('user-1', 'role-2', {}),
        // @ts-expect-error the ability is required
        () => service.removeRoleFromUser('user-1', 'role-2', {}),
        // @ts-expect-error the ability is required
        () => service.setPermissionsForRole('role-2', [], {}),
        () =>
          // @ts-expect-error the ability is required
          service.assignPermissionsToRole('role-2', { permissionIds: [] }, {}),
        // @ts-expect-error the ability is required
        () => service.removePermissionFromRole('role-2', 'perm-1', {})
      ];

      for (const call of calls) {
        await expect(call()).rejects.toThrow(TypeError);
      }

      expect(mockRoleRepo.save).not.toHaveBeenCalled();
      expect(mockRoleRepo.delete).not.toHaveBeenCalled();
      expect(mockRoleRepo.manager.transaction).not.toHaveBeenCalled();
      expect(addUserRole).not.toHaveBeenCalled();
      expect(mockRelationQueryBuilder.execute).not.toHaveBeenCalled();
    });

    it('lets SYSTEM_ABILITY assign a super role, which no API caller can pass', async () => {
      mockRoleRepo.findOne.mockResolvedValue({ ...systemRole });

      await service.assignRoleToUser('user-1', 'role-1', {
        ability: SYSTEM_ABILITY
      });

      expect(addUserRole).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ roleId: 'role-1' })
      );
    });
  });
});
