import { MigrationInterface, QueryRunner } from 'typeorm';

/*
 * The audit log is a keyset list sorted by "created_at". A cursor keeps the
 * value only to the millisecond, so the column keeps no finer precision.
 */
export class AuditLogsCreatedAtMillis1796658654507 implements MigrationInterface {
  name = 'AuditLogsCreatedAtMillis1796658654507';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "audit_logs" ALTER COLUMN "created_at" TYPE TIMESTAMP(3) WITH TIME ZONE`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "audit_logs" ALTER COLUMN "created_at" TYPE TIMESTAMP(6) WITH TIME ZONE`
    );
  }
}
