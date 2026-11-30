/**
 * Keeps the two migration sets apart, and keeps the seeders on the home pool.
 *
 * - `src/migrations/` holds only the two set folders: a file there is refused.
 * - Each set starts with its baseline (`<timestamp>-<set>-baseline.ts`), the
 *   schema of the frozen history of one database: a set with no baseline, or
 *   with a file older than it, is refused.
 * - `src/migrations/settings/` runs only on the home pool, on the settings
 *   database: a file there that names a regional table is refused.
 * - `src/migrations/regional/` runs on every pool: a file there that names a
 *   settings table is refused. Another folder is refused.
 * - Each seeder writes settings rows: a seeder that does not call
 *   `assertSettingsWriter(` is refused.
 * - A settings migration extends `SettingsMigration`, and each part of it holds
 *   only what a replica of the settings can run at that time (`PART_RULES`):
 *   a wrong part stops the logical subscription for every table.
 *
 * A table is named as a quoted identifier (`"roles"`), as the generated
 * migrations write it. The tables of each set come from the entities
 * (`SETTINGS_ENTITIES` of `src/data-sources.ts`) and from `EXTRA_TABLES`.
 *
 * Usage (from server/): npm run check:migration-sets
 *        npm run check:migration-sets -- --self-test
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getMetadataArgsStorage, type MigrationInterface } from 'typeorm';
import { SETTINGS_ENTITIES } from '../src/data-sources';
import { loadEntities, settingsMigrations } from '../src/postgres.config';
import { migrationName, SettingsMigration } from '../src/settings-migration';

const SRC = path.resolve(__dirname, '../src');

/** The tables that no entity maps, by set. */
const EXTRA_TABLES = {
  settings: [
    'settings_change_log',
    'settings_change_epoch',
    'settings_migrations',
    'settings_replica_ddl'
  ],
  regional: ['settings_change_applied', 'migrations']
};

type Sets = { settings: string[]; regional: string[] };

const MIGRATION_FILE = /^(\d+)-[\w-]+\.ts$/;

function tableSets(): Sets {
  const entities = loadEntities();
  const settings = new Set<unknown>(SETTINGS_ENTITIES);
  const sets: Sets = {
    settings: [...EXTRA_TABLES.settings],
    regional: [...EXTRA_TABLES.regional]
  };

  for (const { target, name } of getMetadataArgsStorage().tables) {
    if (!name || !entities.includes(target as NewableFunction)) continue;

    (settings.has(target) ? sets.settings : sets.regional).push(name);
  }

  return sets;
}

/**
 * The settings migrations from before the first replica. A new replica builds
 * them with its schema, so none of them has a part that a replica runs.
 */
const BEFORE_REPLICAS = [
  'SettingsBaseline1795600000000',
  'MoveSettingsToSchema1795700000000',
  'EmptyUserRulePayloadIds1795800000000',
  'DropUserRulePayloadIdsKey1795900000000',
  'AddRegionRegistry1796000000000'
];

type Part = 'expand' | 'rows' | 'contract';

interface PartRule {
  parts: readonly Part[];
  /** Matched against the statement with one space between its words. */
  refuses: RegExp;
  because: string;
}

const ALTER_ADD_COLUMN =
  /^ALTER TABLE .*\bADD (?!(?:CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN|EXCLUDE)\b)/i;
const ALTER_DROP_COLUMN =
  /^ALTER TABLE .*\bDROP (?!(?:CONSTRAINT|NOT NULL|DEFAULT|EXPRESSION|IDENTITY)\b)/i;

const PART_RULES: readonly PartRule[] = [
  {
    parts: ['expand', 'contract'],
    refuses: /^(?!(?:CREATE|ALTER|DROP|COMMENT)\b)/i,
    because: 'is not DDL; a write of rows goes into rows'
  },
  {
    parts: ['rows'],
    refuses: /^(?!(?:INSERT|UPDATE|DELETE|WITH)\b)/i,
    because: 'is not a write of rows; DDL goes into expand or contract'
  },
  {
    parts: ['expand', 'rows', 'contract'],
    refuses: /^(?!CREATE (?:OR REPLACE )?FUNCTION\b).*;\s*\S/i,
    because: 'holds more than one statement'
  },
  {
    parts: ['expand', 'contract'],
    refuses: /^CREATE TABLE .*(?:\)|") AS\b/i,
    because: 'copies rows, which each replica would get twice'
  },
  {
    parts: ['expand', 'contract'],
    refuses: /^ALTER .*\bRENAME\b/i,
    because:
      'renames: the old and the new name never exist on both sides; add, copy and drop'
  },
  {
    parts: ['contract'],
    refuses: /^CREATE TABLE\b/i,
    because: 'creates a table; it goes into expand'
  },
  {
    parts: ['contract'],
    refuses: ALTER_ADD_COLUMN,
    because: 'adds a column; it goes into expand'
  },
  {
    parts: ['contract'],
    refuses:
      /^(?:ALTER TABLE .*\bDROP (?:CONSTRAINT|NOT NULL)\b|DROP INDEX\b)/i,
    because: 'loosens a table; it goes into expand'
  },
  {
    parts: ['expand'],
    refuses: /^(?:DROP TABLE\b|CREATE UNIQUE INDEX\b)/i,
    because: 'removes or tightens; it goes into contract'
  },
  {
    parts: ['expand'],
    refuses: ALTER_DROP_COLUMN,
    because: 'drops a column; it goes into contract'
  },
  {
    parts: ['expand'],
    refuses:
      /^ALTER TABLE .*\b(?:SET NOT NULL|(?<!DROP )CONSTRAINT|PRIMARY KEY|UNIQUE|CHECK|REFERENCES|EXCLUDE)\b/i,
    because: 'tightens a table; it goes into contract'
  },
  {
    parts: ['expand'],
    refuses: /^ALTER TABLE .*\bADD .*\bADD /i,
    because: 'adds two columns; use one statement for each'
  },
  {
    parts: ['expand'],
    refuses: /^ALTER TABLE .*\bADD .*(?:\bDEFAULT [^,]*\(|\bGENERATED\b)/i,
    because:
      'fills the old rows with a value that each database computes for itself; add the column with no default and write the rows in rows'
  },
  {
    parts: ['expand'],
    refuses: /^ALTER TABLE (?!.*\bDEFAULT\b).*\bADD .*\bNOT NULL\b/i,
    because:
      'adds a NOT NULL column with no default; the primary sends rows with no such column until it migrates'
  }
];

/** What a replica of the settings cannot run of a settings migration. */
function replicaProblems(migration: MigrationInterface): string[] {
  const name = migrationName(migration);

  if (BEFORE_REPLICAS.includes(name)) return [];

  if (!(migration instanceof SettingsMigration)) {
    return [`${name}: extend SettingsMigration (src/settings-migration.ts)`];
  }

  const problems: string[] = [];
  const statements = (part: Part) =>
    migration[part].map((text) => text.replaceAll(/\s+/g, ' ').trim());

  if (migration.up !== SettingsMigration.prototype.up) {
    problems.push(`${name}: up() is the one of SettingsMigration`);
  }

  for (const { parts, refuses, because } of PART_RULES) {
    for (const part of parts) {
      for (const statement of statements(part)) {
        if (refuses.test(statement)) {
          problems.push(`${name}: ${part}: "${statement}" ${because}`);
        }
      }
    }
  }

  for (const statement of statements('contract')) {
    if (!ALTER_DROP_COLUMN.test(statement)) continue;

    const [, table, column] =
      /^ALTER TABLE (\S+) DROP (?:COLUMN )?("\w+")$/i.exec(statement) ?? [];
    const loosened = `ALTER TABLE ${table} ALTER COLUMN ${column} DROP NOT NULL`;

    if (!table || !statements('expand').includes(loosened)) {
      problems.push(
        `${name}: contract: "${statement}" needs the form ALTER TABLE <table> DROP COLUMN "<column>" and in expand: ${loosened}. ` +
          'Until the replica drops the column it must take the rows that come without it'
      );
    }
  }

  return problems;
}

function namedTables(source: string, tables: string[]): string[] {
  return tables.filter((table) => source.includes(`"${table}"`));
}

function scan(root: string, sets: Sets): string[] {
  const violations: string[] = [];
  const migrations = path.join(root, 'migrations');

  for (const entry of fs.readdirSync(migrations, { withFileTypes: true })) {
    const full = path.join(migrations, entry.name);

    if (entry.isDirectory()) {
      if (entry.name !== 'settings' && entry.name !== 'regional') {
        violations.push(
          `migrations/${entry.name}/: a migration folder must be settings/ or regional/`
        );
        continue;
      }

      const foreign = entry.name === 'settings' ? sets.regional : sets.settings;
      const files = fs
        .readdirSync(full)
        .filter((file) => file.endsWith('.ts'))
        .toSorted();
      const baseline = files.find((file) =>
        file.endsWith(`-${entry.name}-baseline.ts`)
      );
      const baselineAt = Number(MIGRATION_FILE.exec(baseline ?? '')?.[1]);

      if (!baseline) {
        violations.push(
          `migrations/${entry.name}/: the set has no baseline (<timestamp>-${entry.name}-baseline.ts)`
        );
      }

      for (const file of files) {
        const timestamp = Number(MIGRATION_FILE.exec(file)?.[1]);

        if (baseline && file !== baseline && !(timestamp > baselineAt)) {
          violations.push(
            `migrations/${entry.name}/${file}: a migration of the set is not newer than its baseline ${baseline}`
          );
        }

        const named = namedTables(
          fs.readFileSync(path.join(full, file), 'utf8'),
          foreign
        );

        if (named.length > 0) {
          violations.push(
            `migrations/${entry.name}/${file}: names a table of the other set: ${named.join(', ')}`
          );
        }
      }
    } else {
      violations.push(
        `migrations/${entry.name}: put a migration in migrations/settings/ or migrations/regional/`
      );
    }
  }

  const seeders = path.join(root, 'seeders');

  for (const file of fs.readdirSync(seeders).toSorted()) {
    if (!file.endsWith('.seeder.ts')) continue;

    if (
      !fs
        .readFileSync(path.join(seeders, file), 'utf8')
        .includes('assertSettingsWriter(')
    ) {
      violations.push(
        `seeders/${file}: a seeder writes settings, so it starts with assertSettingsWriter()`
      );
    }
  }

  return violations;
}

class SelfTestMigration extends SettingsMigration {
  readonly name = 'SelfTest';

  constructor(
    readonly expand: readonly string[],
    readonly rows: readonly string[],
    readonly contract: readonly string[]
  ) {
    super();
  }

  async down(): Promise<void> {}
}

const ACCEPTED: ReadonlyArray<Record<Part, string[]>> = [
  {
    expand: [
      'CREATE TABLE "settings"."a" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), CONSTRAINT "PK_a" PRIMARY KEY ("id"))',
      'CREATE INDEX "IDX_a" ON "settings"."a" ("id")',
      `CREATE OR REPLACE FUNCTION "f"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$`,
      'ALTER TABLE "roles" ADD "b" character varying',
      `ALTER TABLE "roles" ADD COLUMN "c" varchar NOT NULL DEFAULT 'x'`,
      'ALTER TABLE "roles" DROP CONSTRAINT "CHK_b"',
      'ALTER TABLE "roles" ALTER COLUMN "d" DROP NOT NULL'
    ],
    rows: [`UPDATE "roles" SET "b" = 'x'`, `INSERT INTO "a" DEFAULT VALUES`],
    contract: [
      'ALTER TABLE "roles" ALTER COLUMN "b" SET NOT NULL',
      'ALTER TABLE "roles" ADD CONSTRAINT "CHK_c" CHECK ("c" <> \'\')',
      'CREATE UNIQUE INDEX "UQ_b" ON "roles" ("b")',
      'ALTER TABLE "roles" DROP COLUMN "d"',
      'DROP TABLE "settings"."old"'
    ]
  }
];

/** One statement for each refusal, as [part, statement]. */
const REFUSED: ReadonlyArray<readonly [Part, string]> = [
  ['expand', `UPDATE "roles" SET "b" = 'x'`],
  ['contract', 'TRUNCATE "roles"'],
  ['rows', 'ALTER TABLE "roles" ADD "b" varchar'],
  ['rows', `DELETE FROM "roles"; DROP TABLE "roles"`],
  ['expand', 'CREATE TABLE "a" AS SELECT 1'],
  ['expand', 'ALTER TABLE "roles" RENAME COLUMN "a" TO "b"'],
  ['contract', 'CREATE TABLE "a" ("id" uuid)'],
  ['contract', 'ALTER TABLE "roles" ADD "b" varchar'],
  ['contract', 'ALTER TABLE "roles" ALTER COLUMN "b" DROP NOT NULL'],
  ['contract', 'ALTER TABLE "roles" DROP CONSTRAINT "CHK_b"'],
  ['contract', 'DROP INDEX "UQ_b"'],
  ['expand', 'DROP TABLE "roles"'],
  ['expand', 'CREATE UNIQUE INDEX "UQ_b" ON "roles" ("b")'],
  ['expand', 'ALTER TABLE "roles" DROP COLUMN "b"'],
  ['expand', 'ALTER TABLE "roles" DROP "b"'],
  ['expand', 'ALTER TABLE "roles" ALTER COLUMN "b" SET NOT NULL'],
  ['expand', 'ALTER TABLE "roles" ADD CONSTRAINT "UQ" UNIQUE ("b")'],
  ['expand', 'ALTER TABLE "roles" ADD "b" varchar UNIQUE'],
  ['expand', 'ALTER TABLE "roles" ADD "b" varchar, ADD "c" varchar'],
  ['expand', 'ALTER TABLE "roles" ADD "b" timestamptz DEFAULT now()'],
  ['expand', 'ALTER TABLE "roles" ADD "b" int GENERATED ALWAYS AS IDENTITY'],
  ['expand', 'ALTER TABLE "roles"\n  ADD "b" varchar NOT NULL'],
  ['contract', 'ALTER TABLE "roles" DROP COLUMN "b"']
];

function selfTestParts(): string[] {
  const failures: string[] = [];
  const problems = ({ expand, rows, contract }: Record<Part, string[]>) =>
    replicaProblems(new SelfTestMigration(expand, rows, contract));

  for (const accepted of ACCEPTED) {
    failures.push(...problems(accepted).map((text) => `refused: ${text}`));
  }

  for (const [part, statement] of REFUSED) {
    const parts = { expand: [], rows: [], contract: [], [part]: [statement] };

    if (problems(parts).length === 0) {
      failures.push(`accepted in ${part}: ${statement}`);
    }
  }

  const plain: MigrationInterface = {
    name: 'Plain',
    async up() {},
    async down() {}
  };
  const ownUp = Object.assign(new SelfTestMigration([], [], []), {
    async up() {}
  });

  for (const migration of [plain, ownUp]) {
    if (replicaProblems(migration).length === 0) {
      failures.push(`accepted: ${Object.keys(migration).join(', ')}`);
    }
  }

  return failures;
}

function selfTest(): void {
  const failures = selfTestParts();

  if (failures.length > 0) {
    console.error(
      `ERROR: check-migration-sets self-test failed:\n${failures.join('\n')}`
    );
    process.exit(1);
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'check-migration-sets-'));
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };

  try {
    write('migrations/1700000000000-old.ts', '"users"');
    write('migrations/settings/1800000000000-settings-baseline.ts', '"roles"');
    write('migrations/settings/1800000000001-ok.ts', 'ALTER TABLE "roles"');
    write('migrations/settings/1800000000002-bad.ts', 'ALTER TABLE "users"');
    write('migrations/settings/1700000000003-older.ts', '"roles"');
    write('migrations/regional/1800000000004-ok.ts', 'ALTER TABLE "users"');
    write('migrations/regional/1800000000005-bad.ts', 'DROP TABLE "roles"');
    write('migrations/other/1800000000006-x.ts', '');
    write('seeders/ok.seeder.ts', 'assertSettingsWriter();');
    write('seeders/bad.seeder.ts', 'export default class X {}');

    const found = scan(root, { settings: ['roles'], regional: ['users'] })
      .map((violation) => violation.split(':')[0])
      .toSorted();
    const expected = [
      'migrations/1700000000000-old.ts',
      'migrations/other/',
      'migrations/regional/',
      'migrations/regional/1800000000005-bad.ts',
      'migrations/settings/1700000000003-older.ts',
      'migrations/settings/1800000000002-bad.ts',
      'seeders/bad.seeder.ts'
    ];

    if (found.join(',') !== expected.join(',')) {
      console.error(
        `ERROR: check-migration-sets self-test failed: expected ${expected.join(', ')}, got ${found.join(', ') || 'none'}.`
      );
      process.exit(1);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  console.log('check-migration-sets: self-test OK.');
}

if (process.argv.includes('--self-test')) {
  selfTest();
} else {
  const sets = tableSets();
  const violations = [
    ...scan(SRC, sets),
    ...settingsMigrations().flatMap((migration) =>
      replicaProblems(Reflect.construct(migration, []) as MigrationInterface)
    )
  ];

  if (violations.length > 0) {
    console.error(
      'ERROR: the migration sets or the seeders break the split of the settings:\n' +
        violations.map((v) => `  src/${v}`).join('\n')
    );
    process.exit(1);
  }

  console.log(
    `check-migration-sets: OK - ${sets.settings.length} settings tables, ${sets.regional.length} regional tables.`
  );
}
