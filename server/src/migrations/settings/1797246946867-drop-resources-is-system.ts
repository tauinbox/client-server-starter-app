import type { QueryRunner } from 'typeorm';
import { SettingsMigration } from '../../settings-migration';

export class DropResourcesIsSystem1797246946867 extends SettingsMigration {
  readonly name = 'DropResourcesIsSystem1797246946867';

  readonly expand = [
    `ALTER TABLE "settings"."resources" ALTER COLUMN "is_system" DROP NOT NULL`
  ];

  readonly contract = [
    `ALTER TABLE "settings"."resources" DROP COLUMN "is_system"`
  ];

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "settings"."resources" ADD "is_system" boolean NOT NULL DEFAULT false`
    );
  }
}
