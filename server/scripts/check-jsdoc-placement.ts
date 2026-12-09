/**
 * Refuses a JSDoc block (`/** ... *\/`) inside a function body that does not
 * stand above a declaration (a statement, an expression, the end of a block).
 * JSDoc documents a declaration: an editor shows it on hover of the next
 * declaration, so a JSDoc above a statement attaches an implementation note to
 * the wrong symbol. A declaration in a body keeps its JSDoc: a store method, a
 * member of a class that a function returns, a local function, constant, type
 * or enum. An implementation note is a `//` comment of one or two lines; ESLint
 * (`@stylistic/multiline-comment-style`) refuses a plain block comment of two
 * or more lines, and a one-line `/* x *\/` marker inside an expression stays.
 *
 * Scans `server/src`, `mock-server/src`, `shared/src` and `client/src`. Spec
 * files, `*.test-d.ts` and `__tests__` are skipped: a test may document a case
 * above the call that runs it.
 *
 * Usage (from server/): npm run check:jsdoc-placement
 *        npm run check:jsdoc-placement -- --self-test
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';

const REPO = path.resolve(__dirname, '../..');
const SCAN_ROOTS = [
  'server/src',
  'mock-server/src',
  'shared/src',
  'client/src'
];
const SKIP_DIRS = new Set(['node_modules', 'dist', '__tests__']);
const TEST_FILE = /\.(spec|test-d)\.ts$/;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, out);
    } else if (entry.name.endsWith('.ts') && !TEST_FILE.test(entry.name)) {
      out.push(full);
    }
  }

  return out;
}

function insideFunctionBody(node: ts.Node, pos: number): boolean {
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    const body = ts.isFunctionLike(n)
      ? (n as ts.FunctionLikeDeclaration).body
      : undefined;

    if (body && body.getStart() < pos && pos < body.end) return true;
  }

  return false;
}

function isDeclaration(node: ts.Node): boolean {
  return (
    ts.isVariableStatement(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isEnumDeclaration(node) ||
    ts.isEnumMember(node) ||
    ts.isClassElement(node) ||
    ts.isTypeElement(node) ||
    ts.isObjectLiteralElementLike(node)
  );
}

function misplacedJsdocLines(fileName: string, text: string): number[] {
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true
  );
  const seen = new Set<number>();
  const lines: number[] = [];
  const visit = (node: ts.Node): void => {
    // A SyntaxList starts where its first element starts: the element owns the comment.
    const ranges =
      node.kind === ts.SyntaxKind.SyntaxList
        ? []
        : (ts.getLeadingCommentRanges(text, node.pos) ?? []);

    for (const range of ranges) {
      const comment = text.slice(range.pos, range.end);

      if (
        seen.has(range.pos) ||
        !comment.startsWith('/**') ||
        comment.startsWith('/**/')
      ) {
        continue;
      }

      seen.add(range.pos);

      if (!isDeclaration(node) && insideFunctionBody(node, range.pos)) {
        lines.push(source.getLineAndCharacterOfPosition(range.pos).line + 1);
      }
    }

    for (const child of node.getChildren(source)) visit(child);
  };

  visit(source);

  return lines.toSorted((a, b) => a - b);
}

function scan(base: string, roots: string[]): string[] {
  const violations: string[] = [];

  for (const root of roots) {
    const dir = path.join(base, root);

    if (!fs.existsSync(dir)) continue;

    for (const file of walk(dir)) {
      const rel = path.relative(base, file).split(path.sep).join('/');

      for (const line of misplacedJsdocLines(
        file,
        fs.readFileSync(file, 'utf8')
      )) {
        violations.push(`${rel}:${line}`);
      }
    }
  }

  return violations;
}

function selfTest(): void {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'check-jsdoc-placement-'));

  try {
    fs.mkdirSync(path.join(base, 'src'));
    fs.writeFileSync(
      path.join(base, 'src', 'planted.ts'),
      [
        '/** A file header. */',
        "import { x } from './x';",
        '/** Documents f. */',
        'export function f(a: number): number {',
        '  /** A note on an if. */',
        '  if (a) a++;',
        '  /** Documents a local constant. */',
        '  const b = a + 1;',
        '  // A line note is allowed.',
        '  return b;',
        '}',
        'export class C {',
        '  /** Documents m. */',
        '  m(): void {',
        '    if (x) {',
        '      /**',
        '       * A note in a nested block.',
        '       */',
        '      return;',
        '    }',
        '  }',
        '}',
        '/** Documents g. */',
        'export const g = () => {',
        '  /** A note on a call. */',
        '  x();',
        '};',
        'export function store() {',
        '  return {',
        '    /** Documents a method of a factory. */',
        '    load(): void {},',
        '    /** Documents a property of a factory. */',
        '    size: 1',
        '  };',
        '}',
        'export function guard() {',
        '  class G {',
        '    /** Documents a member of a class in a function. */',
        '    run(): void {}',
        '  }',
        '  /** Documents a local function. */',
        '  function local(): void {}',
        '  return [G, local];',
        '}',
        'export const s = "/** not a comment */";',
        'export function h(): void {',
        '  const t = 1;',
        '  /** A note at the end of a body. */',
        '}',
        'export function k(): void {',
        '  /**/',
        '}'
      ].join('\n')
    );
    fs.writeFileSync(
      path.join(base, 'src', 'planted.spec.ts'),
      'it("a", () => {\n  /** A test note. */\n  expect(1).toBe(1);\n});\n'
    );
    const found = scan(base, ['src']).map((v) => v.split(':').at(-1));
    const expected = ['5', '16', '25', '48'];

    if (found.join(',') !== expected.join(',')) {
      console.error(
        `ERROR: check-jsdoc-placement self-test failed: expected lines ${expected.join(', ')}, got ${found.join(', ') || 'none'}.`
      );
      process.exit(1);
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }

  console.log('check-jsdoc-placement: self-test OK.');
}

if (process.argv.includes('--self-test')) {
  selfTest();
} else {
  const violations = scan(REPO, SCAN_ROOTS);

  if (violations.length > 0) {
    console.error(
      'ERROR: a JSDoc block above a statement inside a function body. JSDoc documents a declaration; write an implementation note as a `//` comment of one or two lines:\n' +
        violations.map((v) => `  ${v}`).join('\n')
    );
    process.exit(1);
  }

  console.log(
    'check-jsdoc-placement: no JSDoc above a statement in a function body.'
  );
}
