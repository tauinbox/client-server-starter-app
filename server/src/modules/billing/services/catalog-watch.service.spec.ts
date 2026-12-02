import { Logger } from '@nestjs/common';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { ShutdownWaitService } from '../../core/shutdown-wait.service';
import type { CatalogEntry } from '../utils/catalog-diff';
import { CatalogWatchService } from './catalog-watch.service';

const PLAN: CatalogEntry = {
  type: 'Plan',
  id: 'plan-1',
  row: { key: 'pro', trial_days: 0 }
};

function setup({
  stored,
  current,
  locked = true
}: {
  stored: CatalogEntry[] | null;
  current: CatalogEntry[];
  locked?: boolean;
}) {
  const regional = {
    query: jest.fn((sql: string) => {
      if (sql.includes('pg_try_advisory_xact_lock')) {
        return Promise.resolve([{ locked }]);
      }

      if (sql.startsWith('SELECT "catalog"')) {
        return Promise.resolve(stored ? [{ catalog: stored }] : []);
      }

      return Promise.resolve([]);
    })
  };
  const transaction = jest.fn((work: (manager: typeof regional) => unknown) =>
    Promise.resolve(work(regional))
  );
  const settingsQuery = jest.fn((sql: string) =>
    Promise.resolve(sql.startsWith('SET LOCAL') ? [] : current)
  );
  const settingsTransaction = jest.fn(
    (work: (manager: { query: typeof settingsQuery }) => unknown) =>
      Promise.resolve(work({ query: settingsQuery }))
  );
  const log = jest.fn(() => Promise.resolve());

  return {
    regional,
    settingsQuery,
    log,
    stores: () =>
      regional.query.mock.calls.filter(([sql]) => sql.startsWith('INSERT')),
    marks: () =>
      regional.query.mock.calls.filter(([sql]) => sql.startsWith('UPDATE')),
    service: new CatalogWatchService(
      // @ts-expect-error partial mocks: `transaction` of both sources
      { transaction },
      { transaction: settingsTransaction },
      { log },
      new ShutdownWaitService()
    )
  };
}

describe('CatalogWatchService', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockReturnValue();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('only stores the snapshot on the first run of a pool', async () => {
    const { service, log, stores } = setup({ stored: null, current: [PLAN] });

    await service.watch();

    expect(log).not.toHaveBeenCalled();
    expect(stores()).toHaveLength(1);
  });

  it('writes only the time of the run for an unchanged catalog', async () => {
    const { service, log, stores, marks } = setup({
      stored: [PLAN],
      current: [PLAN]
    });

    await service.watch();

    expect(log).not.toHaveBeenCalled();
    expect(stores()).toHaveLength(0);
    expect(marks()).toHaveLength(1);
  });

  it('finds no change in a number that the snapshot cannot hold', async () => {
    const { service, log } = setup({
      stored: [{ ...PLAN, row: { amount: null } }],
      current: [{ ...PLAN, row: { amount: Infinity } }]
    });

    await service.watch();

    expect(log).not.toHaveBeenCalled();
  });

  it('limits the time of the read of the settings', async () => {
    const { service, settingsQuery } = setup({ stored: null, current: [] });

    await service.watch();

    expect(settingsQuery.mock.calls[0]).toEqual([
      'SET LOCAL statement_timeout = 5000'
    ]);
  });

  it('records a removed catalog, and not a first run, when every row is gone', async () => {
    const { service, log, regional, stores } = setup({
      stored: [PLAN],
      current: []
    });

    await service.watch();

    expect(log).toHaveBeenCalledWith(
      {
        action: AuditAction.BILLING_CATALOG_CHANGE,
        targetId: 'plan-1',
        targetType: 'Plan',
        details: { operation: 'delete', before: PLAN.row, after: null }
      },
      regional
    );
    expect(stores()).toHaveLength(1);
  });

  it('stores the new columns of a migration with no audit row', async () => {
    const { service, log, stores } = setup({
      stored: [PLAN],
      current: [{ ...PLAN, row: { ...PLAN.row, added: null } }]
    });

    await service.watch();

    expect(log).not.toHaveBeenCalled();
    expect(stores()).toHaveLength(1);
  });

  it('skips the read while another node of the pool does it', async () => {
    const { service, settingsQuery } = setup({
      stored: [PLAN],
      current: [],
      locked: false
    });

    await service.watch();

    expect(settingsQuery).not.toHaveBeenCalled();
  });

  it('keeps the old snapshot when an audit row cannot be written, so the next run repeats it', async () => {
    const { service, log, stores } = setup({ stored: [PLAN], current: [] });
    const failure = new Error('the audit row is refused');
    const logged = jest.spyOn(Logger.prototype, 'error').mockReturnValue();

    log.mockRejectedValueOnce(failure);
    await service.watch();

    expect(logged).toHaveBeenCalledWith(
      'Billing catalog watch failed',
      failure
    );
    expect(stores()).toHaveLength(0);
  });

  it('logs a failed read, does not throw, and leaves the time of the last run', async () => {
    const { service, settingsQuery, stores, marks } = setup({
      stored: [PLAN],
      current: []
    });
    const failure = new Error('the settings cannot be read');
    const logged = jest.spyOn(Logger.prototype, 'error').mockReturnValue();

    settingsQuery.mockRejectedValueOnce(failure);
    await service.watch();

    expect(logged).toHaveBeenCalledWith(
      'Billing catalog watch failed',
      failure
    );
    expect(stores()).toHaveLength(0);
    expect(marks()).toHaveLength(0);
  });
});
