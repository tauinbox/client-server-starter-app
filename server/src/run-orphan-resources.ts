import * as dotenv from 'dotenv';
import { DataSource } from 'typeorm';
import { RESOURCE_NAMES } from './modules/auth/constants/resource-names';
import { Resource } from './modules/auth/entities/resource.entity';
import {
  assertSettingsWriter,
  settingsMigrationOptions
} from './migration-sets';

dotenv.config();

/**
 * Orphans each resource that this build does not declare, and answers their
 * names. One statement keyed on the active state: a concurrent edit of another
 * column is kept, and a resource that is already orphaned is not written.
 */
async function orphanUndeclaredResources(
  settings: DataSource
): Promise<string[]> {
  const result = await settings
    .createQueryBuilder()
    .update(Resource)
    .set({ isOrphaned: true })
    .where('isOrphaned = false')
    .andWhere('name NOT IN (:...declared)', { declared: RESOURCE_NAMES })
    .returning('name')
    .execute();
  const rows = result.raw as Array<{ name: string }>;

  return rows.map(({ name }) => name).toSorted();
}

/**
 * The last step of a deploy, on the home pool, after every node of every pool
 * runs the new build. A node of the previous build drops the allows on an
 * orphaned resource at once, and only a super administrator can restore it, so
 * a deploy that fails or rolls back does not run this step.
 */
async function main(): Promise<void> {
  assertSettingsWriter();

  const settings = new DataSource(settingsMigrationOptions());

  await settings.initialize();

  try {
    const names = await orphanUndeclaredResources(settings);

    console.log(
      names.length === 0
        ? 'No resource to orphan'
        : `Orphaned resources: ${names.join(', ')}`
    );
  } finally {
    await settings.destroy();
  }
}

main().catch((err: unknown) => {
  console.error('Orphaning of the resources failed:', err);
  process.exit(1);
});
