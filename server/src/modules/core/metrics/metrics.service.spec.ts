import { Test } from '@nestjs/testing';
import { getToken } from '@willsoto/nestjs-prometheus';
import type { Counter, Histogram } from '@prometheus-io/client';
import { BILLING_PROVIDER_FLAGS } from '@app/shared/constants';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import {
  AUTH_EVENTS,
  BREACH_LOOKUP_OUTCOMES,
  CACHE_NAMES,
  CACHE_OUTCOMES,
  MAIL_JOB_OUTCOMES,
  MetricsService
} from './metrics.service';
import { ERROR_LEVELS, ERROR_SOURCES } from '@app/shared/constants';
import { ERROR_DROP_REASONS } from '../../error-tracking/error-tracking.types';

const mockCounter: jest.Mocked<Pick<Counter<string>, 'inc'>> = {
  inc: jest.fn()
};
const mockHistogram: jest.Mocked<Pick<Histogram<string>, 'observe'>> = {
  observe: jest.fn()
};
const mockServerErrors: jest.Mocked<Pick<Counter<string>, 'inc'>> = {
  inc: jest.fn()
};

describe('MetricsService', () => {
  let service: MetricsService;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module = await Test.createTestingModule({
      providers: [
        MetricsService,
        {
          provide: getToken('http_requests_total'),
          useValue: mockCounter
        },
        {
          provide: getToken('http_request_duration_seconds'),
          useValue: mockHistogram
        },
        {
          provide: getToken('auth_events_total'),
          useValue: mockCounter
        },
        {
          provide: getToken('rbac_permission_denied_total'),
          useValue: mockCounter
        },
        {
          provide: getToken('mail_jobs_processed_total'),
          useValue: mockCounter
        },
        {
          provide: getToken('cache_requests_total'),
          useValue: mockCounter
        },
        {
          provide: getToken('billing_off_session_charges_unmatched_total'),
          useValue: mockCounter
        },
        {
          provide: getToken('password_breach_lookups_total'),
          useValue: mockCounter
        },
        {
          provide: getToken('audit_write_failures_total'),
          useValue: mockCounter
        },
        {
          provide: getToken('http_server_errors_total'),
          useValue: mockServerErrors
        },
        {
          provide: getToken('app_errors_captured_total'),
          useValue: mockCounter
        },
        {
          provide: getToken('app_errors_dropped_total'),
          useValue: mockCounter
        }
      ]
    }).compile();

    service = module.get(MetricsService);
  });

  describe('recordHttpRequest', () => {
    it('increments the requests counter with correct labels', () => {
      service.recordHttpRequest(
        { method: 'GET', route: '/api/v1/users', statusCode: 200 },
        42
      );

      expect(mockCounter.inc).toHaveBeenCalledWith({
        method: 'GET',
        route: '/api/v1/users',
        status_code: '200'
      });
    });

    it('observes duration in seconds', () => {
      service.recordHttpRequest(
        { method: 'POST', route: '/api/v1/auth/login', statusCode: 201 },
        150
      );

      expect(mockHistogram.observe).toHaveBeenCalledWith(
        { method: 'POST', route: '/api/v1/auth/login', status_code: '201' },
        0.15
      );
    });

    it('counts an answer with no duration and leaves the histogram alone', () => {
      service.recordHttpRequest(
        {
          method: 'GET',
          route: '/api/v1/notifications/stream',
          statusCode: 200
        },
        null
      );

      expect(mockCounter.inc).toHaveBeenCalledWith({
        method: 'GET',
        route: '/api/v1/notifications/stream',
        status_code: '200'
      });
      expect(mockHistogram.observe).not.toHaveBeenCalled();
    });

    it('counts a server error in the label-free counter', () => {
      service.recordHttpRequest(
        { method: 'GET', route: '/api/v1/users', statusCode: 503 },
        5
      );

      expect(mockServerErrors.inc).toHaveBeenCalledTimes(1);
    });

    it('does not count a refusal below 500 as a server error', () => {
      service.recordHttpRequest(
        { method: 'GET', route: '/api/v1/users', statusCode: 499 },
        5
      );

      expect(mockServerErrors.inc).not.toHaveBeenCalled();
    });
  });

  describe('series that start at zero', () => {
    it.each([
      ['auth_events_total', AUTH_EVENTS.map((event) => ({ event }))],
      [
        'mail_jobs_processed_total',
        MAIL_JOB_OUTCOMES.map((outcome) => ({ outcome }))
      ],
      [
        'cache_requests_total',
        CACHE_NAMES.flatMap((cache) =>
          CACHE_OUTCOMES.map((outcome) => ({ cache, outcome }))
        )
      ],
      [
        'billing_off_session_charges_unmatched_total',
        BILLING_PROVIDER_FLAGS.map(({ provider }) => ({ provider }))
      ],
      [
        'password_breach_lookups_total',
        BREACH_LOOKUP_OUTCOMES.map((outcome) => ({ outcome }))
      ]
    ])('%s starts every label set at 0', (_name, labelSets) => {
      for (const labels of labelSets) {
        expect(mockCounter.inc).toHaveBeenCalledWith(labels, 0);
      }
    });
  });

  describe('recordAuthEvent', () => {
    it('increments the auth events counter', () => {
      service.recordAuthEvent('login_success');

      expect(mockCounter.inc).toHaveBeenCalledWith({ event: 'login_success' });
    });
  });

  describe('startPermissionDenials', () => {
    it('starts each pair at 0 on both levels', () => {
      service.startPermissionDenials([{ action: 'read', subject: 'User' }]);

      expect(mockCounter.inc).toHaveBeenCalledWith(
        { action: 'read', subject: 'User', level: 'guard' },
        0
      );
      expect(mockCounter.inc).toHaveBeenCalledWith(
        { action: 'read', subject: 'User', level: 'instance' },
        0
      );
    });
  });

  describe('recordPermissionDenied', () => {
    it('increments the counter with guard-level labels', () => {
      service.recordPermissionDenied('guard', 'update', 'User');

      expect(mockCounter.inc).toHaveBeenCalledWith({
        action: 'update',
        subject: 'User',
        level: 'guard'
      });
    });

    it('increments the counter with instance-level labels', () => {
      service.recordPermissionDenied('instance', 'delete', 'User');

      expect(mockCounter.inc).toHaveBeenCalledWith({
        action: 'delete',
        subject: 'User',
        level: 'instance'
      });
    });
  });

  describe('recordMailJob', () => {
    it('increments the counter for completed jobs', () => {
      service.recordMailJob('completed');

      expect(mockCounter.inc).toHaveBeenCalledWith({ outcome: 'completed' });
    });

    it('increments the counter for failed jobs', () => {
      service.recordMailJob('failed');

      expect(mockCounter.inc).toHaveBeenCalledWith({ outcome: 'failed' });
    });
  });

  describe('recordCacheAccess', () => {
    it('increments the counter for a cache hit', () => {
      service.recordCacheAccess('permissions', 'hit');

      expect(mockCounter.inc).toHaveBeenCalledWith({
        cache: 'permissions',
        outcome: 'hit'
      });
    });

    it('increments the counter for a cache miss', () => {
      service.recordCacheAccess('feature_flags_all', 'miss');

      expect(mockCounter.inc).toHaveBeenCalledWith({
        cache: 'feature_flags_all',
        outcome: 'miss'
      });
    });
  });

  describe('recordUnmatchedOffSessionCharge', () => {
    it('increments the counter labelled by provider', () => {
      service.recordUnmatchedOffSessionCharge('yookassa');

      expect(mockCounter.inc).toHaveBeenCalledWith({ provider: 'yookassa' });
    });
  });

  describe('recordBreachLookup', () => {
    it('increments the counter with the verdict as the only label', () => {
      service.recordBreachLookup('unavailable');

      expect(mockCounter.inc).toHaveBeenCalledWith({ outcome: 'unavailable' });
    });
  });

  describe('recordAuditWriteFailure', () => {
    it('starts every action at zero, so the first loss is an increase', () => {
      for (const action of Object.values(AuditAction)) {
        expect(mockCounter.inc).toHaveBeenCalledWith({ action }, 0);
      }
    });

    it('increments the counter labelled by audit action', () => {
      service.recordAuditWriteFailure(AuditAction.MFA_DISABLE);

      expect(mockCounter.inc).toHaveBeenCalledWith({
        action: AuditAction.MFA_DISABLE
      });
    });
  });

  describe('error tracking counters', () => {
    it('starts every source, level and drop reason at zero', () => {
      for (const source of ERROR_SOURCES) {
        for (const level of ERROR_LEVELS) {
          expect(mockCounter.inc).toHaveBeenCalledWith({ source, level }, 0);
        }
      }

      for (const reason of ERROR_DROP_REASONS) {
        expect(mockCounter.inc).toHaveBeenCalledWith({ reason }, 0);
      }
    });

    it('counts a capture by source and level', () => {
      service.recordErrorCaptured('client', 'warning');

      expect(mockCounter.inc).toHaveBeenCalledWith({
        source: 'client',
        level: 'warning'
      });
    });

    it('counts the dropped events of a batch', () => {
      service.recordErrorsDropped('flush_failed', 7);

      expect(mockCounter.inc).toHaveBeenCalledWith(
        { reason: 'flush_failed' },
        7
      );
    });
  });
});
