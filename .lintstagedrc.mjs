import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.join(rootDir, 'client');
const serverDir = path.join(rootDir, 'server');
const mockServerDir = path.join(rootDir, 'mock-server');
const clientBin = (cmd) => path.join(clientDir, 'node_modules', '.bin', cmd);
const serverBin = (cmd) => path.join(serverDir, 'node_modules', '.bin', cmd);
const mockServerBin = (cmd) =>
  path.join(mockServerDir, 'node_modules', '.bin', cmd);
const clientEslintConfig = path.join(clientDir, 'eslint.config.mjs');
const serverEslintConfig = path.join(serverDir, 'eslint.config.ts');
const mockServerEslintConfig = path.join(mockServerDir, 'eslint.config.ts');
const sharedEslintConfig = path.join(serverDir, 'eslint.shared.config.ts');
const stylelintConfig = path.join(clientDir, '.stylelintrc.json');
const docDiagrams = path.join(rootDir, 'scripts', 'check-doc-diagrams.mjs');
const docPaths = path.join(rootDir, 'scripts', 'check-doc-paths.mjs');
const docLinks = path.join(rootDir, 'scripts', 'check-doc-links.mjs');

export default {
  // Prettier runs last in each entry: a fix of ESLint or Stylelint is not
  // formatted, and `format:check` refuses it (`check-lint-staged.mjs`).
  'client/{src,e2e}/**/*.ts': (files) => {
    return [
      `${clientBin('eslint')} --fix -c ${clientEslintConfig} ${files.join(' ')}`,
      `${clientBin('prettier')} --write ${files.join(' ')}`
    ];
  },
  // The client config ignores src/index.html.
  'client/src/**/*.html': (files) => {
    return [
      `${clientBin('eslint')} --fix --no-warn-ignored -c ${clientEslintConfig} ${files.join(' ')}`,
      `${clientBin('prettier')} --write ${files.join(' ')}`
    ];
  },
  'client/src/**/*.scss': (files) => {
    return [
      `${clientBin('stylelint')} --fix --config ${stylelintConfig} ${files.join(' ')}`,
      `${clientBin('prettier')} --write ${files.join(' ')}`
    ];
  },
  '{server/{src,test}/**/*.ts,server/scripts/**/*.{ts,mjs}}': (files) => {
    return [
      `${serverBin('eslint')} --fix -c ${serverEslintConfig} ${files.join(' ')}`,
      `${serverBin('prettier')} --write ${files.join(' ')}`
    ];
  },
  // `npm run lint:scripts` lints them with the server config.
  'scripts/*.mjs': (files) => {
    return [
      `${serverBin('eslint')} --fix -c ${serverEslintConfig} ${files.join(' ')}`,
      `${serverBin('prettier')} --write ${files.join(' ')}`
    ];
  },
  'mock-server/src/**/*.ts': (files) => {
    return [
      `${mockServerBin('eslint')} --fix -c ${mockServerEslintConfig} ${files.join(' ')}`,
      `${mockServerBin('prettier')} --write ${files.join(' ')}`
    ];
  },
  'client/{*.{ts,mjs},scripts/*.mjs}': (files) => {
    return `${clientBin('prettier')} --write ${files.join(' ')}`;
  },
  'server/*.ts': (files) => {
    return `${serverBin('prettier')} --write ${files.join(' ')}`;
  },
  'mock-server/*.ts': (files) => {
    return `${mockServerBin('prettier')} --write ${files.join(' ')}`;
  },
  'shared/src/**/*.ts': (files) => {
    return [
      `${serverBin('eslint')} --fix -c ${sharedEslintConfig} ${files.join(' ')}`,
      `${serverBin('prettier')} --write ${files.join(' ')}`
    ];
  },
  // One entry, because two entries for one file run at the same time. The first
  // two scripts skip a file that is no public doc, the third reads all of docs/.
  '**/*.md': (files) => {
    return [
      `node ${docDiagrams} --fix ${files.join(' ')}`,
      `node ${docPaths} --fix ${files.join(' ')}`,
      `node ${docLinks} --fix`
    ];
  },
  // Repo-root configs. lint-staged enables picomatch's `matchBase`, so a
  // slash-free glob such as `*.mjs` would also match every nested .mjs file -
  // these are matched by their (repo-unique) basenames instead.
  '{.lintstagedrc.mjs,eslint.base.config.mjs,eslint.base.config.d.mts}': (
    files
  ) => {
    return `${serverBin('prettier')} --write ${files.join(' ')}`;
  }
};
