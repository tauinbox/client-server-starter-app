import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddErrorLog1797315434473 implements MigrationInterface {
  name = 'AddErrorLog1797315434473';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."error_issues_source_enum" AS ENUM('client', 'server_http', 'server_background')`
    );
    await queryRunner.query(
      `CREATE TYPE "public"."error_issues_level_enum" AS ENUM('error', 'warning')`
    );
    await queryRunner.query(
      `CREATE TYPE "public"."error_issues_status_enum" AS ENUM('unresolved', 'resolved', 'ignored')`
    );
    await queryRunner.query(
      `CREATE TABLE "error_issues" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "fingerprint" character varying(64) NOT NULL, "source" "public"."error_issues_source_enum" NOT NULL, "level" "public"."error_issues_level_enum" NOT NULL, "type" character varying(200) NOT NULL, "message" text NOT NULL, "culprit" character varying(500), "status" "public"."error_issues_status_enum" NOT NULL DEFAULT 'unresolved', "event_count" bigint NOT NULL, "first_seen" TIMESTAMP(3) WITH TIME ZONE NOT NULL, "last_seen" TIMESTAMP(3) WITH TIME ZONE NOT NULL, "last_release" character varying(64), "regressed_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "UQ_e7fa6ccb9486dc8021123e66cc6" UNIQUE ("fingerprint"), CONSTRAINT "PK_10181e042efbc28874ffb85dd61" PRIMARY KEY ("id"))`
    );
    await queryRunner.query(
      `CREATE TABLE "error_events" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "issue_id" uuid NOT NULL, "created_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL, "release" character varying(64), "request_id" character varying(64), "user_id" uuid, "payload" jsonb NOT NULL, CONSTRAINT "PK_171d68491fad5e8354152024549" PRIMARY KEY ("id"))`
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_error_events_created_at" ON "error_events" ("created_at")`
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_error_events_issue_created" ON "error_events" ("issue_id", "created_at")`
    );
    await queryRunner.query(
      `ALTER TABLE "error_events" ADD CONSTRAINT "FK_3f1f8b51df48a5ad3fb3ed8e6ba" FOREIGN KEY ("issue_id") REFERENCES "error_issues"("id") ON DELETE CASCADE ON UPDATE NO ACTION`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "error_events" DROP CONSTRAINT "FK_3f1f8b51df48a5ad3fb3ed8e6ba"`
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_error_events_issue_created"`
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_error_events_created_at"`
    );
    await queryRunner.query(`DROP TABLE "error_events"`);
    await queryRunner.query(`DROP TABLE "error_issues"`);
    await queryRunner.query(`DROP TYPE "public"."error_issues_status_enum"`);
    await queryRunner.query(`DROP TYPE "public"."error_issues_level_enum"`);
    await queryRunner.query(`DROP TYPE "public"."error_issues_source_enum"`);
  }
}
