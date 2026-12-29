/**
 * Creates the settings database of `SETTINGS_DB_NAME` when it does not exist,
 * for a test run that keeps the settings in a database of their own. It does
 * nothing when the settings use the regional database, which is the layout of
 * production in stage 1.
 *
 * Usage (from server/): npm run db:create-settings
 */

import * as dotenv from 'dotenv';
import { postgresConfig, settingsConnection } from '../src/postgres.config';
import { createDatabaseIfMissing } from './lib/create-database';

dotenv.config();

async function main(): Promise<void> {
  const regional = postgresConfig();
  const settings = settingsConnection();

  if (
    settings.host === regional.host &&
    settings.port === regional.port &&
    settings.database === regional.database
  ) {
    console.log('The settings use the regional database: nothing to create');

    return;
  }

  const name = settings.database ?? '';
  const created = await createDatabaseIfMissing(name, {
    type: 'postgres',
    ...settings,
    database: 'postgres',
    logging: false
  });

  console.log(
    created
      ? `Created the settings database ${name}`
      : `The settings database ${name} exists`
  );
}

main().catch((error: unknown) => {
  console.error('Creating the settings database failed:', error);
  process.exit(1);
});
