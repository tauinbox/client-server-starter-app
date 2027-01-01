import { expect } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { In } from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { repositoryToken } from '../../../common/testing/repository-token';
import { createMockConfigService } from '../../../common/testing/config-service.mock';
import { RefreshTokenService } from './refresh-token.service';
import { RefreshToken } from '../entities/refresh-token.entity';
import { hashToken } from '../../../common/utils/hash-token';
import { GeoIpService } from './geo-ip.service';

describe('RefreshTokenService', () => {
  let service: RefreshTokenService;
  let mockManager: {
    transaction: jest.Mock;
    find: jest.Mock;
    save: jest.Mock;
    delete: jest.Mock;
    count: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let mockRepository: {
    manager: typeof mockManager;
    find: jest.Mock;
    findOne: jest.Mock;
    delete: jest.Mock;
    exists: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let mockQueryBuilder: {
    delete: jest.Mock;
    from: jest.Mock;
    where: jest.Mock;
    andWhere: jest.Mock;
    setParameters: jest.Mock;
    returning: jest.Mock;
    innerJoin: jest.Mock;
    orderBy: jest.Mock;
    getMany: jest.Mock;
    getExists: jest.Mock;
    execute: jest.Mock;
  };
  let mockGeoIp: { lookup: jest.Mock };

  beforeEach(async () => {
    mockQueryBuilder = {
      delete: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      setParameters: jest.fn().mockReturnThis(),
      returning: jest.fn().mockReturnThis(),
      innerJoin: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getMany: jest.fn(),
      getExists: jest.fn(),
      execute: jest.fn().mockResolvedValue({ affected: 5 })
    };

    mockManager = {
      transaction: jest.fn(
        (operation: (manager: typeof mockManager) => Promise<unknown>) =>
          operation(mockManager)
      ),
      find: jest.fn().mockResolvedValue([]),
      save: jest.fn(),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
      count: jest.fn().mockResolvedValue(1),
      createQueryBuilder: jest.fn().mockReturnValue(mockQueryBuilder)
    };

    mockRepository = {
      manager: mockManager,
      find: jest.fn(),
      findOne: jest.fn(),
      delete: jest.fn(),
      exists: jest.fn(),
      createQueryBuilder: jest.fn().mockReturnValue(mockQueryBuilder)
    };

    mockGeoIp = {
      lookup: jest.fn().mockResolvedValue({ countryCode: null, city: null })
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RefreshTokenService,
        {
          provide: repositoryToken(RefreshToken),
          useValue: mockRepository
        },
        { provide: GeoIpService, useValue: mockGeoIp },
        {
          provide: ConfigService,
          useValue: createMockConfigService({ JWT_REFRESH_EXPIRATION: '7200' })
        }
      ]
    }).compile();

    service = module.get<RefreshTokenService>(RefreshTokenService);
  });

  it('refuses to start without JWT_REFRESH_EXPIRATION', async () => {
    await expect(
      Test.createTestingModule({
        providers: [
          RefreshTokenService,
          {
            provide: repositoryToken(RefreshToken),
            useValue: mockRepository
          },
          { provide: GeoIpService, useValue: mockGeoIp },
          { provide: ConfigService, useValue: createMockConfigService({}) }
        ]
      }).compile()
    ).rejects.toThrow('Configuration key "JWT_REFRESH_EXPIRATION"');
  });

  describe('buildRow', () => {
    it('stores the hash of the token and expires one lifetime from now', () => {
      const fields = {
        userId: 'user-1',
        sessionId: 'session-1',
        sessionStartedAt: new Date('2026-01-01T00:00:00Z'),
        userAgent: 'UA',
        ipAddress: '203.0.113.7',
        countryCode: 'DE',
        city: 'Berlin'
      };

      const before = Date.now();
      const row = service.buildRow(fields, 'raw-token');
      const after = Date.now();

      expect(row).toEqual({
        ...fields,
        token: hashToken('raw-token'),
        expiresAt: expect.any(Date)
      });
      const expiresAt = (row.expiresAt as Date).getTime();

      expect(expiresAt).toBeGreaterThanOrEqual(before + 7200 * 1000);
      expect(expiresAt).toBeLessThanOrEqual(after + 7200 * 1000);
    });
  });

  describe('hasLiveSession', () => {
    it('asks for a usable row of that session that started after the revocation', async () => {
      mockQueryBuilder.getExists.mockResolvedValue(true);

      const live = await service.hasLiveSession('session-1');

      expect(live).toBe(true);
      expect(mockQueryBuilder.innerJoin).toHaveBeenCalledWith(
        'users',
        'u',
        'u.id = rt.user_id'
      );
      expect(mockQueryBuilder.where).toHaveBeenCalledWith(
        'rt.session_id = :sessionId',
        { sessionId: 'session-1' }
      );
      expect(mockQueryBuilder.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('rt.session_started_at >= u.token_revoked_at'),
        { now: expect.any(Date) }
      );
    });

    it('reports a session with no live row as over', async () => {
      mockQueryBuilder.getExists.mockResolvedValue(false);

      await expect(service.hasLiveSession('session-1')).resolves.toBe(false);
    });
  });

  describe('endSessions', () => {
    it('deletes the whole chain of the named sessions of this user', async () => {
      mockManager.delete.mockResolvedValue({ affected: 2 });

      await expect(
        service.endSessions('user-1', ['session-1', 'session-2'])
      ).resolves.toBe(true);

      expect(mockManager.delete).toHaveBeenCalledWith(RefreshToken, {
        userId: 'user-1',
        sessionId: In(['session-1', 'session-2'])
      });
    });

    it('reports no end when the sessions held no rows', async () => {
      mockManager.delete.mockResolvedValue({ affected: 0 });

      await expect(service.endSessions('user-1', ['gone'])).resolves.toBe(
        false
      );
    });
  });

  describe('startSession', () => {
    const session = {
      token: 'raw-token',
      sessionId: 'session-1',
      client: { userAgent: 'UA', ipAddress: '203.0.113.7' },
      maxSessions: 5
    };

    it('stores the hash, the device and the location resolved from the address', async () => {
      mockGeoIp.lookup.mockResolvedValue({ countryCode: 'DE', city: 'Berlin' });

      await service.startSession('user-1', session);

      expect(mockGeoIp.lookup).toHaveBeenCalledWith('203.0.113.7');
      expect(mockManager.save).toHaveBeenCalledWith(RefreshToken, {
        userId: 'user-1',
        sessionId: 'session-1',
        sessionStartedAt: expect.any(Date),
        userAgent: 'UA',
        ipAddress: '203.0.113.7',
        countryCode: 'DE',
        city: 'Berlin',
        token: hashToken('raw-token'),
        expiresAt: expect.any(Date)
      });
      expect(mockManager.delete).not.toHaveBeenCalled();
    });

    it('ends the presented session of another account under the lock of both', async () => {
      mockRepository.findOne.mockResolvedValue({
        userId: 'user-2',
        sessionId: 'replaced'
      });

      await service.startSession('user-1', {
        ...session,
        presentedToken: 'previous-token'
      });

      expect(mockManager.find).toHaveBeenCalledWith(
        User,
        expect.objectContaining({
          where: { id: In(['user-1', 'user-2']) },
          order: { id: 'ASC' }
        })
      );
      expect(mockManager.delete).toHaveBeenCalledWith(RefreshToken, {
        sessionId: 'replaced'
      });
    });

    it.each([
      { live: 5, excess: null },
      { live: 6, excess: 1 },
      { live: 7, excess: 2 }
    ])(
      'ends $excess of the oldest sessions when $live are live with a limit of 5',
      async ({ live, excess }) => {
        mockManager.count.mockResolvedValue(live);

        await service.startSession('user-1', session);

        expect(mockManager.count).toHaveBeenCalledWith(RefreshToken, {
          where: { userId: 'user-1', revoked: false }
        });

        if (excess === null) {
          expect(mockQueryBuilder.execute).not.toHaveBeenCalled();
        } else {
          expect(mockQueryBuilder.where).toHaveBeenCalledWith(
            expect.stringContaining('LIMIT :excess'),
            { userId: 'user-1', keepSessionId: 'session-1', excess }
          );
          expect(mockQueryBuilder.execute).toHaveBeenCalledTimes(1);
        }
      }
    );
  });

  describe('rotatedDevice', () => {
    const previous = Object.assign(new RefreshToken(), {
      userAgent: 'UA',
      ipAddress: '203.0.113.7',
      countryCode: 'DE',
      city: 'Berlin'
    });

    it('carries the location over without a lookup when the address is the same', async () => {
      await expect(
        service.rotatedDevice(previous, '203.0.113.7')
      ).resolves.toEqual({
        userAgent: 'UA',
        ipAddress: '203.0.113.7',
        countryCode: 'DE',
        city: 'Berlin'
      });
      expect(mockGeoIp.lookup).not.toHaveBeenCalled();
    });

    it('records the new address and resolves its location again', async () => {
      mockGeoIp.lookup.mockResolvedValue({ countryCode: 'FR', city: 'Paris' });

      await expect(
        service.rotatedDevice(previous, '198.51.100.4')
      ).resolves.toEqual({
        userAgent: 'UA',
        ipAddress: '198.51.100.4',
        countryCode: 'FR',
        city: 'Paris'
      });
      expect(mockGeoIp.lookup).toHaveBeenCalledWith('198.51.100.4');
    });

    it('keeps the previous address when the refresh came with none', async () => {
      await expect(service.rotatedDevice(previous, null)).resolves.toEqual({
        userAgent: 'UA',
        ipAddress: '203.0.113.7',
        countryCode: 'DE',
        city: 'Berlin'
      });
      expect(mockGeoIp.lookup).not.toHaveBeenCalled();
    });
  });

  describe('findByToken', () => {
    it('should find a token by its hash', async () => {
      const mockToken = {
        id: 'token-1',
        token: hashToken('raw-token'),
        userId: 'user-1'
      };

      mockRepository.findOne.mockResolvedValue(mockToken);

      const result = await service.findByToken('raw-token');

      expect(mockRepository.findOne).toHaveBeenCalledWith({
        where: { token: hashToken('raw-token') }
      });
      expect(result).toEqual(mockToken);
    });

    it('should return null when token not found', async () => {
      mockRepository.findOne.mockResolvedValue(null);

      const result = await service.findByToken('nonexistent');

      expect(result).toBeNull();
    });
  });

  describe('deleteByUserId', () => {
    it('should delete all tokens for a user', async () => {
      mockRepository.delete.mockResolvedValue({ affected: 3 });

      await service.deleteByUserId('user-1');

      expect(mockRepository.delete).toHaveBeenCalledWith({
        userId: 'user-1'
      });
    });
  });

  describe('removeExpiredTokens', () => {
    it('should delete expired tokens using query builder and return affected count', async () => {
      mockQueryBuilder.execute.mockResolvedValue({ affected: 7 });

      const result = await service.removeExpiredTokens();

      expect(mockRepository.createQueryBuilder).toHaveBeenCalled();
      expect(mockQueryBuilder.delete).toHaveBeenCalled();
      expect(mockQueryBuilder.from).toHaveBeenCalledWith(RefreshToken);
      expect(mockQueryBuilder.where).toHaveBeenCalledWith('expires_at < :now', {
        now: expect.any(Date)
      });
      expect(mockQueryBuilder.execute).toHaveBeenCalled();
      expect(result).toBe(7);
    });

    it('should return 0 when affected is undefined', async () => {
      mockQueryBuilder.execute.mockResolvedValue({});

      const result = await service.removeExpiredTokens();

      expect(result).toBe(0);
    });
  });

  describe('findLiveSessions', () => {
    it('keeps the newest live row of each session', async () => {
      mockQueryBuilder.getMany.mockResolvedValue([
        { id: 'r3', sessionId: 's-1' },
        { id: 'r2', sessionId: 's-2' },
        { id: 'r1', sessionId: 's-1' }
      ]);

      const rows = await service.findLiveSessions('user-1');

      expect(rows.map((r) => r.id)).toEqual(['r3', 'r2']);
      expect(mockQueryBuilder.where).toHaveBeenCalledWith(
        'rt.user_id = :userId',
        { userId: 'user-1' }
      );
      expect(mockQueryBuilder.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('rt.session_started_at >= u.token_revoked_at'),
        { now: expect.any(Date) }
      );
      expect(mockQueryBuilder.orderBy).toHaveBeenCalledWith(
        'rt.created_at',
        'DESC'
      );
    });
  });

  describe('deleteUserSession', () => {
    it('checks and deletes in one statement scoped by the user id', async () => {
      mockQueryBuilder.execute.mockResolvedValue({ affected: 3 });

      await expect(service.deleteUserSession('user-1', 's-1')).resolves.toBe(
        true
      );

      expect(mockRepository.exists).not.toHaveBeenCalled();
      expect(mockQueryBuilder.where).toHaveBeenCalledWith(
        'user_id = :userId AND session_id = :sessionId'
      );
      expect(mockQueryBuilder.setParameters).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'user-1', sessionId: 's-1' })
      );
    });

    it('reports no end when the statement deletes no row', async () => {
      mockQueryBuilder.execute.mockResolvedValue({ affected: 0 });

      await expect(
        service.deleteUserSession('user-1', 'foreign')
      ).resolves.toBe(false);
    });
  });

  describe('deleteOtherSessions', () => {
    it('keeps the named session and counts the live sessions in the deleted rows', async () => {
      const future = new Date(Date.now() + 60_000);
      const past = new Date(Date.now() - 60_000);

      mockQueryBuilder.execute.mockResolvedValue({
        affected: 5,
        raw: [
          { session_id: 's-2', revoked: false, expires_at: future },
          { session_id: 's-2', revoked: true, expires_at: future },
          { session_id: 's-3', revoked: false, expires_at: future },
          { session_id: 's-4', revoked: true, expires_at: future },
          { session_id: 's-5', revoked: false, expires_at: past },
          // Started before the revocation: not live, so not counted.
          {
            session_id: 's-6',
            revoked: false,
            expires_at: future,
            session_started_at: past,
            token_revoked_at: new Date(past.getTime() + 1)
          }
        ].map((row) => ({
          session_started_at: past,
          token_revoked_at: null,
          ...row
        }))
      });

      await expect(service.deleteOtherSessions('user-1', 'keep')).resolves.toBe(
        2
      );
      expect(mockRepository.find).not.toHaveBeenCalled();
      expect(mockQueryBuilder.where).toHaveBeenCalledWith(
        'user_id = :userId AND session_id <> :keepSessionId',
        { userId: 'user-1', keepSessionId: 'keep' }
      );
    });

    it('counts nothing when a concurrent request deleted the rows first', async () => {
      mockQueryBuilder.execute.mockResolvedValue({ affected: 0, raw: [] });

      await expect(service.deleteOtherSessions('user-1', 'keep')).resolves.toBe(
        0
      );
    });
  });
});
