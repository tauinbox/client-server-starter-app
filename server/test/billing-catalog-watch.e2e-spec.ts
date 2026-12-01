import { randomUUID } from 'crypto';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { CoreModule } from '../src/modules/core/core.module';
import { AuditLog } from '../src/modules/audit/entities/audit-log.entity';
import { Plan } from '../src/modules/billing/entities/plan.entity';
import { Product } from '../src/modules/billing/entities/product.entity';
import { CatalogWatchService } from '../src/modules/billing/services/catalog-watch.service';
import { settingsDataSourceOf } from './settings-data-source';
import { waitUntil } from './eventually';

// The watch of the billing catalog on real Postgres. Another process of the
// run can hold the lock of the watch or record a change first, so each test
// selects the rows of its own record and waits for them. Runs only when
// DB_HOST is set.
const runWithInfra = process.env['DB_HOST'] ? describe : describe.skip;

runWithInfra('Billing catalog watch (e2e)', () => {
  const tag = `catalog-watch-${randomUUID()}`;

  let app: INestApplication;
  let regional: DataSource;
  let settings: DataSource;
  let watch: CatalogWatchService;

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [CoreModule.forRoot()]
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
    regional = app.get(DataSource);
    settings = settingsDataSourceOf(app);
    watch = app.get(CatalogWatchService);
    await waitUntilRecorded('the first snapshot', () =>
      regional
        .query<unknown[]>('SELECT 1 FROM "billing_catalog_snapshot"')
        .then((rows) => rows.length > 0)
    );
  }, 60000);

  afterAll(async () => {
    if (settings) {
      await settings.query(
        'DELETE FROM "settings"."plans" WHERE "key" LIKE $1',
        [`${tag}%`]
      );
      await settings.query(
        'DELETE FROM "settings"."billing_products" WHERE "key" LIKE $1',
        [`${tag}%`]
      );
    }

    await app?.close();
  });

  async function waitUntilRecorded(
    what: string,
    holds: () => Promise<boolean>
  ): Promise<void> {
    await waitUntil(
      what,
      async () => {
        await watch.watch();

        return (await holds()) || null;
      },
      { timeoutMs: 30000, intervalMs: 100 }
    );
  }

  function rowsOf(targetId: string): Promise<AuditLog[]> {
    return regional.getRepository(AuditLog).find({
      where: { action: AuditAction.BILLING_CATALOG_CHANGE, targetId },
      order: { createdAt: 'ASC' }
    });
  }

  async function waitUntilRows(targetId: string, count: number) {
    await waitUntilRecorded(
      `${count} audit row(s) of ${targetId}`,
      async () => (await rowsOf(targetId)).length >= count
    );

    return rowsOf(targetId);
  }

  function createPlan(name: string): Promise<Plan> {
    const plans = settings.getRepository(Plan);

    return plans.save(
      plans.create({
        key: `${tag}-${name}`,
        name,
        billingMode: 'fixed',
        interval: 'month',
        entitlements: [],
        limits: null,
        active: false,
        prices: { paddle: { currency: 'USD', amountMinor: 900 } }
      })
    );
  }

  it('records a create, an update with the changed values only, and a delete, one row each', async () => {
    const { id } = await createPlan('life');

    await waitUntilRows(id, 1);
    await settings.getRepository(Plan).update(id, {
      prices: { paddle: { currency: 'USD', amountMinor: 1 } }
    });
    await waitUntilRows(id, 2);
    await settings.getRepository(Plan).delete(id);

    const rows = await waitUntilRows(id, 3);

    // Two watches with nothing new: no further row.
    await Promise.all([watch.watch(), watch.watch()]);
    await expect(rowsOf(id)).resolves.toHaveLength(3);

    expect(rows.map(({ targetType }) => targetType)).toEqual([
      'Plan',
      'Plan',
      'Plan'
    ]);
    const [created, updated, deleted] = rows.map(({ details }) => details);

    expect(created).toMatchObject({
      operation: 'create',
      before: null,
      after: { id, key: `${tag}-life` }
    });
    expect(updated).toEqual({
      operation: 'update',
      before: { prices: { paddle: { currency: 'USD', amountMinor: 900 } } },
      after: { prices: { paddle: { currency: 'USD', amountMinor: 1 } } }
    });
    expect(deleted).toMatchObject({
      operation: 'delete',
      before: { id, key: `${tag}-life` },
      after: null
    });
  }, 60000);

  it('records a change whose entry the settings role deleted from the change log', async () => {
    const { id } = await createPlan('hidden');

    await waitUntilRows(id, 1);
    await settings.transaction(async (manager) => {
      await manager.query(
        `UPDATE "settings"."plans" SET "trial_days" = 365 WHERE "id" = $1`,
        [id]
      );
      await manager.query(
        `DELETE FROM "settings"."settings_change_log"
         WHERE "table_name" = 'plans' AND "keys" @> $1::jsonb`,
        [JSON.stringify([id])]
      );
    });

    const entries = await settings.query<unknown[]>(
      `SELECT 1 FROM "settings"."settings_change_log" WHERE "keys" @> $1::jsonb`,
      [JSON.stringify([id])]
    );
    const [, row] = await waitUntilRows(id, 2);

    expect(entries).toHaveLength(0);
    expect(row.details).toEqual({
      operation: 'update',
      before: { trial_days: 0 },
      after: { trial_days: 365 }
    });
  }, 60000);

  it('records a product', async () => {
    const products = settings.getRepository(Product);
    const { id } = await products.save(
      products.create({
        key: `${tag}-product`,
        name: 'product',
        type: 'sku',
        prices: {},
        grant: null,
        active: false
      })
    );
    const [row] = await waitUntilRows(id, 1);

    expect(row.targetType).toBe('Product');
  }, 60000);

  it('records nothing for a write that changes only the time of the row', async () => {
    const { id } = await createPlan('touched');

    await waitUntilRows(id, 1);
    await settings.query(
      'UPDATE "settings"."plans" SET "updated_at" = now() WHERE "id" = $1',
      [id]
    );

    const marker = await createPlan('after-touch');

    // The watch that saw the marker also saw the touched row.
    await waitUntilRows(marker.id, 1);
    await expect(rowsOf(id)).resolves.toHaveLength(1);
  }, 60000);
});
