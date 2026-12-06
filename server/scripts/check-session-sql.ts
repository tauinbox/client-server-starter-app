/**
 * Refuses SQL in `server/src` that keeps state on the server connection
 * instead of on the transaction.
 *
 * A pooler in transaction mode gives each transaction of a client any server
 * connection, and gives that connection to the next client after the
 * commit. So a session setting, a session advisory lock, a `LISTEN`, an SQL
 * prepared statement, a temporary table or a held cursor reaches another
 * client, or is not there for the next statement of the same client
 * (assumptions A21 and A22 of the multi-region design). The forms that end
 * with the transaction stay allowed: `SET LOCAL`, `set_config(..., true)`,
 * `pg_advisory_xact_lock`, `CREATE TEMP TABLE ... ON COMMIT DROP`.
 *
 * Checks the text of each string literal and template, and refuses a `pg`
 * query config with a `name` (a protocol-level named prepared statement).
 * A file that runs only on the administrator login, which connects directly
 * or through a session pool, is listed in `ADMIN_LOGIN_FILES` with its
 * reason. An entry with no refused statement is refused too.
 *
 * Usage (from server/): npm run check:session-sql
 *        npm run check:session-sql -- --self-test
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';

const SERVER_SRC = path.resolve(__dirname, '../src');
const SKIP_DIRS = new Set(['node_modules', 'dist']);

/** The start of an SQL statement: the start of the text or a semicolon. */
const START = String.raw`(?:^|;)\s*`;

/**
 * The SQL of `server/src` writes its keywords in upper case, and English text
 * starts with "Set" or "Reset" too, so a keyword form is matched with its
 * case and its grammar. `set <name> =` is matched in any case.
 */
const RULES: readonly { name: string; pattern: RegExp }[] = [
  {
    name: 'a session setting (SET, RESET, DISCARD); use SET LOCAL in a transaction',
    pattern: new RegExp(
      [
        String.raw`${START}SET\s+(?:SESSION\s+)?(?:ROLE|AUTHORIZATION|TIME\s+ZONE)\b`,
        String.raw`${START}SET\s+(?:SESSION\s+)?(?!LOCAL\b|TRANSACTION\b|CONSTRAINTS\b)[A-Za-z_"][\w."]*\s*(?:=|TO\b)`,
        String.raw`${START}RESET\s+(?:ALL|[A-Za-z_][\w.]*)\s*(?:;|$)`
      ].join('|')
    )
  },
  {
    name: 'a session setting (SET, RESET, DISCARD); use SET LOCAL in a transaction',
    pattern: new RegExp(
      String.raw`${START}(?:set\s+(?:session\s+)?(?!local\b)[a-z_][\w.]*\s*=|discard\s+(?:all|plans|sequences|temp|temporary)\b)`,
      'i'
    )
  },
  {
    name: 'set_config with no literal true as the third argument; use set_config(name, value, true) in a transaction',
    pattern: /\bset_config\s*\((?![^()]*,\s*true\s*\))/i
  },
  {
    name: 'a session advisory lock; use pg_advisory_xact_lock or pg_try_advisory_xact_lock',
    pattern:
      /\bpg_(?:try_)?advisory_(?:un)?lock(?:_shared)?\s*\(|\bpg_advisory_unlock_all\b/i
  },
  {
    name: 'LISTEN or UNLISTEN',
    pattern: new RegExp(String.raw`${START}(?:UN)?LISTEN\s+[\w"*]`)
  },
  {
    name: 'an SQL prepared statement (PREPARE, DEALLOCATE)',
    pattern: new RegExp(String.raw`${START}(?:PREPARE\s+\w+|DEALLOCATE\b)`)
  },
  {
    name: 'a temporary table that outlives the transaction; add ON COMMIT DROP',
    pattern:
      /\bCREATE\s+(?:(?:GLOBAL|LOCAL)\s+)?TEMP(?:ORARY)?\s+TABLE\b(?![\s\S]*\bON\s+COMMIT\s+DROP\b)/i
  },
  {
    name: 'a cursor WITH HOLD',
    pattern: /\bWITH\s+HOLD\b/i
  }
];

const NAMED_QUERY =
  'a pg query config with a name (a named prepared statement)';

/**
 * Files that run only on the administrator login (`DB_USER`), which the
 * deploy connects directly or through a session pool (A22). The path is
 * relative to `server/src`.
 */
export const ADMIN_LOGIN_FILES: Readonly<Record<string, string>> = {
  'settings-replication.ts':
    'subscribe() sets log_statement for the session before CREATE SUBSCRIPTION, which cannot run in a transaction block'
};

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, out);
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) {
      out.push(full);
    }
  }

  return out;
}

/** The text of a string or template; each substitution reads as `$x`. */
function sqlText(node: ts.Node): string | undefined {
  if (ts.isStringLiteralLike(node)) return node.text;

  if (ts.isTemplateExpression(node)) {
    return (
      node.head.text +
      node.templateSpans.map((span) => `$x${span.literal.text}`).join('')
    );
  }

  return undefined;
}

function isNamedQuery(node: ts.Node): boolean {
  if (!ts.isObjectLiteralExpression(node)) return false;

  const names = new Set(
    node.properties.flatMap((property) =>
      property.name && ts.isIdentifier(property.name)
        ? [property.name.text]
        : []
    )
  );

  return names.has('name') && names.has('text');
}

interface Violation {
  file: string;
  line: number;
  rule: string;
}

function scanFile(file: string, root: string): Violation[] {
  const violations: Violation[] = [];
  const source = ts.createSourceFile(
    file,
    fs.readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true
  );
  const report = (node: ts.Node, rule: string): void => {
    const { line } = source.getLineAndCharacterOfPosition(
      node.getStart(source)
    );

    violations.push({
      file: path.relative(root, file).replaceAll('\\', '/'),
      line: line + 1,
      rule
    });
  };
  const visit = (node: ts.Node): void => {
    const text = sqlText(node);

    if (text !== undefined) {
      const rule = RULES.find(({ pattern }) => pattern.test(text));

      if (rule) report(node, rule.name);

      // The spans of a template are inside its text already.
      if (ts.isTemplateExpression(node)) {
        for (const span of node.templateSpans) visit(span.expression);
      }

      return;
    }

    if (isNamedQuery(node)) report(node, NAMED_QUERY);

    ts.forEachChild(node, visit);
  };

  visit(source);

  return violations;
}

interface Result {
  violations: Violation[];
  staleExemptions: string[];
}

function scan(
  root: string,
  exempt: Readonly<Record<string, string>> = ADMIN_LOGIN_FILES
): Result {
  const all = walk(root).flatMap((file) => scanFile(file, root));
  const violations = all.filter(({ file }) => !Object.hasOwn(exempt, file));
  const staleExemptions = Object.keys(exempt).filter(
    (file) => !all.some((v) => v.file === file)
  );

  return { violations, staleExemptions };
}

function selfTest(): void {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'check-session-sql-'));

  try {
    fs.writeFileSync(
      path.join(base, 'planted.ts'),
      [
        'q(`SET statement_timeout = ${ms}`);',
        "q('set search_path = x');",
        "q('SET SESSION work_mem = 1');",
        "q('SET search_path TO x');",
        "q('SET ROLE app');",
        "q('SELECT 1; RESET ALL');",
        "q('RESET work_mem');",
        "q('DISCARD ALL');",
        "q('SELECT set_config($1, $2, false)');",
        "q('SELECT set_config($1, $2, $3)');",
        "q('SELECT pg_advisory_lock(hashtext($1))');",
        "q('SELECT pg_try_advisory_lock(1)');",
        "q('SELECT pg_advisory_unlock(1)');",
        "q('SELECT pg_advisory_unlock_all()');",
        "q('LISTEN changes');",
        "q('PREPARE p AS SELECT 1');",
        "q('CREATE TEMP TABLE t (id int)');",
        "q('DECLARE c CURSOR WITH HOLD FOR SELECT 1');",
        "q({ name: 'read-user', text: 'SELECT 1' });",
        "q(`SELECT ${'SET x = 1'}`);",
        "q('SET LOCAL lock_timeout = 5');",
        'q(`SET LOCAL statement_timeout = ${ms}`);',
        "q('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');",
        "q('SET CONSTRAINTS ALL DEFERRED');",
        "q('SELECT set_config($1, $2, true)');",
        "q('SELECT pg_advisory_xact_lock(hashtext($1))');",
        "q('SELECT pg_try_advisory_xact_lock(1)');",
        "q('UPDATE t SET a = 1');",
        'q(`UPDATE t\n SET a = ${v}`);',
        "q('ALTER ROLE r SET search_path = x');",
        "q('CREATE TEMP TABLE t (id int) ON COMMIT DROP');",
        "q('NOTIFY changes');",
        "q({ name: 'x', type: 'varchar' });",
        "q('the SET command and LISTEN are named in prose');",
        "q({ onDelete: 'SET NULL' });",
        "q('Set to true to unlock a locked account');",
        "q('Set the full permission set for a role');",
        "q('Reset your password');",
        "q('Reset password');",
        "q('reset');",
        "q('Listen to the stream');",
        "q('Prepare the invoice');"
      ].join('\n')
    );
    fs.writeFileSync(
      path.join(base, 'admin.ts'),
      "q('SET log_statement = none');\n"
    );

    const { violations, staleExemptions } = scan(base, {
      'admin.ts': 'planted',
      'gone.ts': 'planted'
    });
    const found = violations.map(({ file, line }) => `${file}:${line}`);
    const expected = Array.from(
      { length: 20 },
      (_, i) => `planted.ts:${i + 1}`
    );
    const failures: string[] = [];

    if (found.join(',') !== expected.join(',')) {
      failures.push(
        `expected ${expected.join(', ')}, got ${found.join(', ') || 'none'}`
      );
    }

    if (staleExemptions.join(',') !== 'gone.ts') {
      failures.push(
        `expected the stale exemption gone.ts, got ${staleExemptions.join(', ') || 'none'}`
      );
    }

    if (failures.length > 0) {
      console.error(
        `ERROR: check-session-sql self-test failed: ${failures.join('; ')}.`
      );
      process.exit(1);
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }

  console.log('check-session-sql: self-test OK.');
}

if (process.argv.includes('--self-test')) {
  selfTest();
} else {
  const { violations, staleExemptions } = scan(SERVER_SRC);
  const lines = [
    ...violations.map(
      ({ file, line, rule }) => `  server/src/${file}:${line} - ${rule}`
    ),
    ...staleExemptions.map(
      (file) =>
        `  ADMIN_LOGIN_FILES lists server/src/${file}, which has no session statement: remove the entry`
    )
  ];

  if (lines.length > 0) {
    console.error(
      'ERROR: SQL that keeps state on the server connection. A pooler in transaction mode gives that connection to another client after the commit:\n' +
        lines.join('\n')
    );
    process.exit(1);
  }

  console.log(
    'check-session-sql: no session statement outside the administrator login files.'
  );
}
