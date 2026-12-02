import { isDeepStrictEqual } from 'node:util';
import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { SETTINGS_DATA_SOURCE } from '../../../data-sources';
import {
  POOL_LOCK_KEYS,
  runOncePerPool
} from '../../../common/utils/pool-lock.util';
import { AuditService } from '../../audit/audit.service';
import { ShutdownWaitService } from '../../core/shutdown-wait.service';
import { diffCatalog, type CatalogEntry } from '../utils/catalog-diff';

export const CATALOG_WATCH_INTERVAL_MS = 10_000;
/** The name of the watch in the `SchedulerRegistry`. */
export const CATALOG_WATCH_INTERVAL_NAME = 'billing-catalog-watch';
const CATALOG_READ_TIMEOUT_MS = 5_000;

// One statement, so the plans and the products are of one snapshot. The order
// makes an unchanged catalog equal to the stored one.
const READ_CATALOG = `
  SELECT 'Plan' AS "type", p."id"::text AS "id",
         to_jsonb(p) - 'created_at' - 'updated_at' AS "row"
  FROM "settings"."plans" p
  UNION ALL
  SELECT 'Product', b."id"::text, to_jsonb(b) - 'created_at' - 'updated_at'
  FROM "settings"."billing_products" b
  ORDER BY "type", "id"`;

/**
 * Records each change of the plans and products in the regional database of
 * this pool. The settings side can change them in every region, and the role
 * that writes them can also delete the entry of the settings change log, so
 * the watch compares the rows with the last ones that the pool saw. Each run
 * that ends writes `taken_at`, so a watch that stopped shows in its age.
 */
@Injectable()
export class CatalogWatchService {
  readonly #logger = new Logger(CatalogWatchService.name);

  constructor(
    private readonly dataSource: DataSource,
    @InjectDataSource(SETTINGS_DATA_SOURCE)
    private readonly settingsDataSource: DataSource,
    private readonly auditService: AuditService,
    private readonly shutdownWait: ShutdownWaitService
  ) {}

  @Interval(CATALOG_WATCH_INTERVAL_NAME, CATALOG_WATCH_INTERVAL_MS)
  watch(): Promise<void> {
    return this.shutdownWait.run(async () => {
      try {
        await runOncePerPool(
          this.dataSource,
          POOL_LOCK_KEYS.billingCatalogWatch,
          (regional) => this.#recordChanges(regional)
        );
      } catch (error) {
        this.#logger.error('Billing catalog watch failed', error);
      }
    });
  }

  /** The rows and the snapshot commit together, so no change is lost or repeated. */
  async #recordChanges(regional: EntityManager): Promise<void> {
    const catalog = await this.#readCatalog();
    // Parsed from the JSON that the snapshot stores: a number that JavaScript
    // cannot hold (1e400) is null there, and would differ again on each run.
    const current = JSON.parse(catalog) as CatalogEntry[];
    const stored = await regional.query<Array<{ catalog: CatalogEntry[] }>>(
      'SELECT "catalog" FROM "billing_catalog_snapshot" WHERE "id" = 1'
    );
    const previous = stored.at(0)?.catalog;

    if (previous && isDeepStrictEqual(previous, current)) {
      await regional.query(
        'UPDATE "billing_catalog_snapshot" SET "taken_at" = now() WHERE "id" = 1'
      );

      return;
    }

    // The first run of a pool has nothing to compare with.
    const changes = previous ? diffCatalog(previous, current) : [];

    for (const { type, id, operation, before, after } of changes) {
      await this.auditService.log(
        {
          action: AuditAction.BILLING_CATALOG_CHANGE,
          targetId: id,
          targetType: type,
          details: { operation, before, after }
        },
        regional
      );
    }

    await regional.query(
      `INSERT INTO "billing_catalog_snapshot" ("id", "catalog", "taken_at")
       VALUES (1, $1::jsonb, now())
       ON CONFLICT ("id") DO UPDATE
       SET "catalog" = EXCLUDED."catalog", "taken_at" = now()`,
      [catalog]
    );

    if (changes.length > 0) {
      this.#logger.warn(`Billing catalog changed: ${changes.length} record(s)`);
    }
  }

  /** The JSON of the catalog entries. */
  async #readCatalog(): Promise<string> {
    const rows = await this.settingsDataSource.transaction(async (settings) => {
      // A settings side that does not answer must not hold the connections
      // and the lock of the watch.
      await settings.query(
        `SET LOCAL statement_timeout = ${CATALOG_READ_TIMEOUT_MS}`
      );

      return settings.query<CatalogEntry[]>(READ_CATALOG);
    });

    return JSON.stringify(rows);
  }
}
