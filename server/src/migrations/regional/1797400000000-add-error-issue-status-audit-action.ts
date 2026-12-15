import { MigrationInterface, QueryRunner } from 'typeorm';

// The audit action of a status change of an error issue. The audit rows are
// regional, so the value goes into the enum of every pool.
export class AddErrorIssueStatusAuditAction1797400000000 implements MigrationInterface {
  name = 'AddErrorIssueStatusAuditAction1797400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "audit_logs_action_enum" ADD VALUE IF NOT EXISTS 'ERROR_ISSUE_STATUS_UPDATE'`
    );
  }

  public async down(): Promise<void> {
    // Postgres cannot remove a value from an enum type.
  }
}
