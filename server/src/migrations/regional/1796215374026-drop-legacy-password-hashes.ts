import { MigrationInterface, QueryRunner } from 'typeorm';

/*
 * Version 1 of "password_hash_version" is bcrypt over the raw password, which
 * ignores every byte after the first 72. The server no longer verifies it, so
 * such a password is removed: the account signs in with its OAuth link, or
 * sets a new password through "forgot password". The rows move to version 2,
 * and the column default with them, so no row names the old format.
 */
export class DropLegacyPasswordHashes1796215374026 implements MigrationInterface {
  name = 'DropLegacyPasswordHashes1796215374026';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "users"
          SET "password" = NULL, "password_hash_version" = 2
        WHERE "password_hash_version" = 1`
    );
    await queryRunner.query(
      `ALTER TABLE "users" ALTER COLUMN "password_hash_version" SET DEFAULT 2`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // A removed password cannot come back.
    await queryRunner.query(
      `ALTER TABLE "users" ALTER COLUMN "password_hash_version" SET DEFAULT 1`
    );
  }
}
