import * as dotenv from 'dotenv';
import {
  POOL_LOCK_KEYS,
  runSerializedInPool
} from './common/utils/pool-lock.util';
import { dataRegionFromEnv, withMigrationSources } from './migration-sets';
import { expandSettingsReplica } from './settings-replication';

dotenv.config();

/**
 * The first step of a deploy, with the new build, on each pool that has a
 * replica of the settings, before the home pool starts that build: the
 * replica gets the expand DDL while its nodes of the previous build serve.
 */
async function main(): Promise<void> {
  const region = dataRegionFromEnv();

  await withMigrationSources((sources) =>
    runSerializedInPool(
      sources.regional,
      POOL_LOCK_KEYS.bootSteps,
      async () => {
        const names = await expandSettingsReplica(sources.settings, region);

        console.log(
          names.length === 0
            ? 'No settings migration to expand on this database'
            : `Expanded settings migrations: ${names.join(', ')}`
        );
      }
    )
  );
}

main().catch((err: unknown) => {
  console.error('Expand of the settings failed:', err);
  process.exit(1);
});
