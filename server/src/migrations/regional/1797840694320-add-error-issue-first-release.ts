import { MigrationInterface, QueryRunner } from 'typeorm';

// The release of the first event of an issue. A row from before this migration
// keeps NULL: its first release is not known.
export class AddErrorIssueFirstRelease1797840694320 implements MigrationInterface {
  name = 'AddErrorIssueFirstRelease1797840694320';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "error_issues" ADD "first_release" character varying(64)`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "error_issues" DROP COLUMN "first_release"`
    );
  }
}
