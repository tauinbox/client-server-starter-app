import type { QueryRunner } from 'typeorm';
import { SettingsMigration } from '../../settings-migration';

/*
 * The time of the last heartbeat of the settings primary. It is in the one row
 * that every pool reads from its replica, so its age on a pool is the lag of
 * the settings there.
 */
export class AddSettingsHeartbeat1796100000000 extends SettingsMigration {
  readonly name = 'AddSettingsHeartbeat1796100000000';

  readonly expand = [
    `ALTER TABLE "settings"."settings_change_epoch" ADD "heartbeat_at" TIMESTAMP(3) WITH TIME ZONE`
  ];

  readonly rows = [
    `UPDATE "settings"."settings_change_epoch" SET "heartbeat_at" = now()`
  ];

  readonly contract = [
    `ALTER TABLE "settings"."settings_change_epoch" ALTER COLUMN "heartbeat_at" SET NOT NULL`
  ];

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "settings"."settings_change_epoch" DROP COLUMN "heartbeat_at"`
    );
  }
}
