import type { MigrationInterface, QueryRunner } from 'typeorm';

/** The parts of a settings migration that a replica of the settings runs. */
export type ReplicaPhase = 'expand' | 'contract';

/**
 * A migration of the settings set. A logical subscription carries rows and no
 * DDL, so the migration names its DDL and its rows apart: the primary runs all
 * of it in one transaction, and a replica runs only the DDL.
 *
 * `npm run check:migration-sets` refuses a statement in the wrong part.
 */
export abstract class SettingsMigration implements MigrationInterface {
  abstract readonly name: string;

  /** DDL that each replica runs before the primary: it adds or loosens. */
  readonly expand: readonly string[] = [];

  /** Writes of rows, on the primary only; the subscription carries them. */
  readonly rows: readonly string[] = [];

  /** DDL that each replica runs after the primary: it removes or tightens. */
  readonly contract: readonly string[] = [];

  async up(queryRunner: QueryRunner): Promise<void> {
    for (const statement of [...this.expand, ...this.rows, ...this.contract]) {
      await queryRunner.query(statement);
    }
  }

  abstract down(queryRunner: QueryRunner): Promise<void>;
}

/** The name of a migration, as TypeORM records it. */
export function migrationName(migration: MigrationInterface): string {
  return migration.name ?? migration.constructor.name;
}
