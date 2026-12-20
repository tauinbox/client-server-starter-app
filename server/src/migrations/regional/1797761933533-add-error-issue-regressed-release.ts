import { MigrationInterface, QueryRunner } from 'typeorm';

// The release of the event that reopened a resolved issue. A row that regressed
// before this migration keeps NULL: its release is not known.
export class AddErrorIssueRegressedRelease1797761933533 implements MigrationInterface {
  name = 'AddErrorIssueRegressedRelease1797761933533';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "error_issues" ADD "regressed_release" character varying(64)`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "error_issues" DROP COLUMN "regressed_release"`
    );
  }
}
