import { MigrationInterface, QueryRunner } from 'typeorm';

/*
 * The catalog of plans and products that this pool saw last, and the audit
 * action of a difference from it. Both are regional: a breach of the settings
 * side cannot change what the pool of another region recorded.
 */
export class AddBillingCatalogWatch1796200000000 implements MigrationInterface {
  name = 'AddBillingCatalogWatch1796200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "audit_logs_action_enum" ADD VALUE IF NOT EXISTS 'BILLING_CATALOG_CHANGE'`
    );
    await queryRunner.query(
      `CREATE TABLE "billing_catalog_snapshot" (
        "id" smallint NOT NULL DEFAULT 1,
        "catalog" jsonb NOT NULL,
        "taken_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_billing_catalog_snapshot" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_billing_catalog_snapshot_one_row" CHECK ("id" = 1)
      )`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Postgres cannot remove the value from the enum type.
    await queryRunner.query(`DROP TABLE "billing_catalog_snapshot"`);
  }
}
