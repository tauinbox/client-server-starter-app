import * as dotenv from 'dotenv';
import {
  POOL_LOCK_KEYS,
  runSerializedInPool
} from './common/utils/pool-lock.util';
import { dataRegionFromEnv, withMigrationSources } from './migration-sets';
import { migrateAndReport } from './run-boot-steps';
import {
  replicationConfig,
  resyncSettingsReplica
} from './settings-replication';

dotenv.config();

/**
 * The step of each pool with a replica after a restore of the settings
 * primary and a boot of the home pool. The pool refuses what needs the
 * settings until every table is copied; a run that stops in the copy is
 * finished by the next boot of a node.
 */
async function main(): Promise<void> {
  const region = dataRegionFromEnv();
  const { primaryUrl } = replicationConfig(region, process.env);

  if (primaryUrl === null) {
    throw new Error(
      `The pool of ${region} has no replica of the settings: SETTINGS_PRIMARY_URL is not set`
    );
  }

  await withMigrationSources((sources) =>
    runSerializedInPool(
      sources.regional,
      POOL_LOCK_KEYS.bootSteps,
      async () => {
        await resyncSettingsReplica(sources.settings, { region, primaryUrl });
        await migrateAndReport(sources, region);
        console.log('The replica of the settings is copied again');
      }
    )
  );
}

main().catch((err: unknown) => {
  console.error('Resync of the settings failed:', err);
  process.exit(1);
});
