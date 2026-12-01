import { type ChildProcess, spawn } from 'child_process';
import { existsSync } from 'fs';
import { createServer, type AddressInfo } from 'net';
import { join } from 'path';
import { waitUntil } from './eventually';

const DIST = join(__dirname, '..', 'dist', 'server', 'src');
const MAIN = join(DIST, 'main.js');
const BOOT_STEPS = join(DIST, 'run-boot-steps.js');
const EXPAND_SETTINGS = join(DIST, 'run-expand-settings.js');
const RESYNC_SETTINGS = join(DIST, 'run-resync-settings.js');
const ORPHAN_RESOURCES = join(DIST, 'run-orphan-resources.js');

export interface ServerProcess {
  port: number;
  process: ChildProcess;
  output: () => string;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();

    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;

      server.close(() => resolve(port));
    });
  });
}

/**
 * Starts `main.ts` of the built server as its own process, in production mode,
 * with the environment of the test run and the given overrides.
 */
export async function spawnServer(
  overrides: Record<string, string> = {}
): Promise<ServerProcess> {
  if (!existsSync(MAIN)) {
    throw new Error(`${MAIN} does not exist: run npm run build first`);
  }

  const port = await freePort();
  // NODE_ENV=test selects the in-process SSE bus; a node needs the Redis one.
  const { NODE_ENV: _nodeEnv, ...env } = process.env;
  const child = spawn(process.execPath, [MAIN], {
    cwd: join(__dirname, '..'),
    env: {
      ...env,
      ENVIRONMENT: 'production',
      APPLICATION_PORT: String(port),
      ...overrides
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';

  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));

  return { port, process: child, output: () => output };
}

/**
 * Runs the boot steps of the built server, which the container entrypoint
 * runs before `main`, as their own process with the environment of the test
 * run and the given overrides, and rejects with their output when they fail.
 */
export function runBootSteps(
  overrides: Record<string, string> = {}
): Promise<void> {
  return runStep('the boot steps', BOOT_STEPS, overrides);
}

/**
 * Runs the expand step of the built server, which a deploy runs on each pool
 * with a replica of the settings before the home pool, as `runBootSteps` does.
 */
export function runExpandSettings(
  overrides: Record<string, string> = {}
): Promise<void> {
  return runStep('the expand step', EXPAND_SETTINGS, overrides);
}

/**
 * Runs the resync step of the built server, which an operator runs on each
 * pool with a replica after a restore of the settings, as `runBootSteps` does.
 */
export function runResyncSettings(
  overrides: Record<string, string> = {}
): Promise<void> {
  return runStep('the resync step', RESYNC_SETTINGS, overrides);
}

/**
 * Runs the last step of a deploy of the built server, which the home pool runs
 * after every pool serves the new build, as `runBootSteps` does.
 */
export function runOrphanResources(
  overrides: Record<string, string> = {}
): Promise<void> {
  return runStep('the orphan step', ORPHAN_RESOURCES, overrides);
}

function runStep(
  name: string,
  file: string,
  overrides: Record<string, string>
): Promise<void> {
  if (!existsSync(file)) {
    return Promise.reject(
      new Error(`${file} does not exist: run npm run build first`)
    );
  }

  const child = spawn(process.execPath, [file], {
    cwd: join(__dirname, '..'),
    env: { ...process.env, ...overrides },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';

  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));

  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${name} exited with ${code}:\n${output}`));
    });
  });
}

export const LISTENING = 'Server started listening';

/**
 * Starts the built server as `spawnServer` does and waits until it listens.
 * It rejects with the output of the process when the process exits first.
 */
export async function startListeningServer(
  name: string,
  overrides: Record<string, string> = {}
): Promise<ServerProcess> {
  const server = await spawnServer(overrides);

  try {
    await waitUntil(
      `${name} listens on port ${server.port}`,
      () => {
        if (server.process.exitCode !== null) {
          throw new Error(
            `${name} exited with ${server.process.exitCode}:\n${server.output()}`
          );
        }

        return Promise.resolve(server.output().includes(LISTENING) || null);
      },
      { timeoutMs: 60000, intervalMs: 100 }
    );
  } catch (error) {
    await stopServer(server);

    throw error;
  }

  return server;
}

export function stopServer(server: ServerProcess | undefined): Promise<void> {
  if (!server || server.process.exitCode !== null) return Promise.resolve();

  return new Promise((resolve) => {
    server.process.once('exit', () => resolve());
    server.process.kill();
  });
}
