import type { QueryRunner } from 'typeorm';
import { SettingsMigration } from '../../settings-migration';

/**
 * The resource keeps its id, so each permission and each role grant on it
 * stays; the resource sync then finds the row by its new name.
 */
export class RenameErrorLogResource1797595682218 extends SettingsMigration {
  readonly name = 'RenameErrorLogResource1797595682218';

  readonly rows = [
    `UPDATE "settings"."resources" SET "name" = 'error-tracking', "subject" = 'ErrorTracking', "display_name" = 'Error tracking' WHERE "name" = 'error-log'`
  ];

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "settings"."resources" SET "name" = 'error-log', "subject" = 'ErrorLog', "display_name" = 'Error log' WHERE "name" = 'error-tracking'`
    );
  }
}
