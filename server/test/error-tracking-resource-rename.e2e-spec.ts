import type { QueryRunner } from 'typeorm';
import { withAdminDataSource } from './admin-data-source';
import { RenameErrorLogResource1797595682218 } from '../src/migrations/settings/1797595682218-rename-error-log-resource';

const runWithInfra = process.env['DB_HOST'] ? describe : describe.skip;

interface GrantRow {
  name: string;
  subject: string;
  action: string;
}

const grantsOf = (runner: QueryRunner, roleId: string): Promise<GrantRow[]> =>
  runner.query(
    `SELECT r."name", r."subject", a."name" AS "action"
       FROM "settings"."role_permissions" rp
       JOIN "settings"."permissions" p ON p."id" = rp."permission_id"
       JOIN "settings"."resources" r ON r."id" = p."resource_id"
       JOIN "settings"."actions" a ON a."id" = p."action_id"
      WHERE rp."role_id" = $1`,
    [roleId]
  );

// The test runs in a transaction that it rolls back, so no other suite sees
// the old name of the resource.
runWithInfra('Rename of the error tracking resource (e2e)', () => {
  it('keeps a role grant of search:ErrorLog as search:ErrorTracking', async () => {
    await withAdminDataSource(
      async (admin) => {
        const runner = admin.createQueryRunner();
        const migration = new RenameErrorLogResource1797595682218();

        await runner.startTransaction();

        try {
          await migration.down(runner);
          // A database with only the migrations has no row of the resource:
          // the resource sync of an app boot writes it.
          await runner.query(
            `INSERT INTO "settings"."resources" ("name", "subject", "display_name")
             VALUES ('error-log', 'ErrorLog', 'Error log')
             ON CONFLICT ("name") DO NOTHING`
          );
          await runner.query(
            `INSERT INTO "settings"."permissions" ("resource_id", "action_id")
             SELECT r."id", a."id"
               FROM "settings"."resources" r, "settings"."actions" a
              WHERE r."name" = 'error-log' AND a."name" = 'search'
             ON CONFLICT ("resource_id", "action_id") DO NOTHING`
          );

          const [{ id: roleId }] = await runner.manager.query<{ id: string }[]>(
            `INSERT INTO "settings"."roles" ("name") VALUES ('error-log-rename-probe') RETURNING "id"`
          );

          await runner.query(
            `INSERT INTO "settings"."role_permissions" ("role_id", "permission_id")
             SELECT $1, p."id"
               FROM "settings"."permissions" p
               JOIN "settings"."resources" r ON r."id" = p."resource_id"
               JOIN "settings"."actions" a ON a."id" = p."action_id"
              WHERE r."subject" = 'ErrorLog' AND a."name" = 'search'`,
            [roleId]
          );

          expect(await grantsOf(runner, roleId)).toEqual([
            { name: 'error-log', subject: 'ErrorLog', action: 'search' }
          ]);

          await migration.up(runner);

          expect(await grantsOf(runner, roleId)).toEqual([
            {
              name: 'error-tracking',
              subject: 'ErrorTracking',
              action: 'search'
            }
          ]);
        } finally {
          await runner.rollbackTransaction();
          await runner.release();
        }
      },
      { source: 'settings' }
    );
  });
});
