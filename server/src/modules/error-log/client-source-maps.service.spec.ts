import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Logger } from '@nestjs/common';
import type { ErrorStackFrame } from '@app/shared/types';
import { isolatedConfig } from '../../common/testing/isolated-config';
import {
  ClientSourceMapsService,
  SOURCE_MAP_CACHE_SIZE,
  SOURCE_MAP_PARSE_WINDOW_MS,
  SOURCE_MAP_PARSES_PER_WINDOW
} from './client-source-maps.service';

const FIXTURES = path.join(
  __dirname,
  '../../../test/fixtures/client-source-maps'
);
const FIXTURE = 'chunk-Pr0beM4p.js';

// The minified build of the fixture map:
// class i{loadProfile(n){return a("no profile "+n)}}function a(n){throw new TypeError(n)}function p(n){return n()}
function frame(overrides: Partial<ErrorStackFrame>): ErrorStackFrame {
  return {
    function: null,
    file: `https://app.example.com/nexus/${FIXTURE}`,
    line: 1,
    column: 1,
    inApp: true,
    ...overrides
  };
}

const THROW = frame({ function: 'a', column: 65 });
const CALL = frame({ function: 'i.loadProfile', column: 31 });
const VENDOR = frame({ function: 'p', column: 88 });

function service(dir: string | undefined): ClientSourceMapsService {
  return new ClientSourceMapsService(
    isolatedConfig(dir === undefined ? {} : { CLIENT_SOURCE_MAPS_DIR: dir })
  );
}

// The frames of the first report, which the call must not drop.
async function firstMapped(
  maps: ClientSourceMapsService,
  frames: ErrorStackFrame[]
): Promise<ErrorStackFrame[]> {
  const [mapped] = await maps.symbolicate([frames]);

  if (mapped === null) throw new Error('the report was dropped');

  return mapped;
}

describe('ClientSourceMapsService', () => {
  it('maps a frame to the file, the position, the source lines and the name at the call site', async () => {
    const [thrown, caller] = await firstMapped(service(FIXTURES), [
      THROW,
      CALL
    ]);

    expect(thrown).toEqual({
      function: 'fail',
      file: 'src/app/probe/probe.service.ts',
      line: 8,
      column: 3,
      inApp: true,
      source: {
        firstLine: 6,
        lines: [
          '',
          'function fail(message: string): never {',
          '  throw new TypeError(message);',
          '}',
          ''
        ]
      }
    });
    expect(caller).toMatchObject({
      function: 'loadProfile',
      file: 'src/app/probe/probe.service.ts',
      line: 3,
      source: { firstLine: 1 }
    });
  });

  it('marks a frame in a source of the ignore list of the map as not of the app', async () => {
    const [vendor] = await firstMapped(service(FIXTURES), [VENDOR]);

    expect(vendor).toMatchObject({
      file: 'node_modules/rxjs/dist/esm/internal/util/pipe.js',
      inApp: false
    });
  });

  it.each([
    ['a file with no map', frame({ file: '/nexus/chunk-N0M4pXyz.js' })],
    ['a frame of another origin', frame({ inApp: false })],
    ['a name that is not a build file', frame({ file: '/x/..%2fsecret.js' })],
    ['a frame with no position', frame({ line: null, column: null })],
    ['a column of 0', frame({ column: 0 })]
  ])('keeps %s as the browser sent it', async (_case, sent) => {
    expect(await service(FIXTURES).symbolicate([[sent]])).toEqual([[sent]]);
  });

  it('keeps every frame with no folder of maps', async () => {
    expect(await service(undefined).symbolicate([[THROW]])).toEqual([[THROW]]);
  });

  it('keeps the frames and logs once when the folder cannot be read', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const maps = service(path.join(FIXTURES, 'absent'));

    expect(await maps.symbolicate([[THROW]])).toEqual([[THROW]]);
    expect(await maps.symbolicate([[THROW]])).toEqual([[THROW]]);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  describe('with more maps than the cache', () => {
    let dir: string;
    const names = Array.from(
      { length: SOURCE_MAP_CACHE_SIZE + 1 },
      (_, i) => `chunk-Copy${String(i).padStart(4, '0')}.js`
    );

    beforeAll(async () => {
      dir = await mkdtemp(path.join(tmpdir(), 'client-maps-'));
      await Promise.all(
        names.map((name) =>
          copyFile(
            path.join(FIXTURES, `${FIXTURE}.map`),
            path.join(dir, `${name}.map`)
          )
        )
      );
    });

    afterAll(() => rm(dir, { recursive: true, force: true }));

    const at = (name: string) => frame({ ...THROW, file: `/${name}` });
    const MAPPED = 'src/app/probe/probe.service.ts';

    function withFakeClock(run: () => Promise<void>): () => Promise<void> {
      return async () => {
        jest.useFakeTimers({
          doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask']
        });

        try {
          await run();
        } finally {
          jest.useRealTimers();
        }
      };
    }

    it(
      'uses at most SOURCE_MAP_CACHE_SIZE maps for one call, with parse budget left',
      withFakeClock(async () => {
        const maps = service(dir);
        const cached = names.slice(0, SOURCE_MAP_CACHE_SIZE);

        for (const name of cached) await maps.symbolicate([[at(name)]]);

        jest.advanceTimersByTime(SOURCE_MAP_PARSE_WINDOW_MS);

        const [one, past] = await maps.symbolicate([
          names.map((name) => at(name)),
          [at(names[SOURCE_MAP_CACHE_SIZE])]
        ]);

        expect(one).toBeNull();
        expect(past).toBeNull();

        const [alone] = await firstMapped(maps, [
          at(names[SOURCE_MAP_CACHE_SIZE])
        ]);

        expect(alone.file).toBe(MAPPED);
      })
    );

    it(
      'parses at most SOURCE_MAP_PARSES_PER_WINDOW maps in a window for all calls',
      withFakeClock(async () => {
        const maps = service(dir);
        const budget = names.slice(0, SOURCE_MAP_PARSES_PER_WINDOW);
        const late = names[SOURCE_MAP_PARSES_PER_WINDOW];

        for (const name of budget) await maps.symbolicate([[at(name)]]);

        expect(await maps.symbolicate([[at(late)]])).toEqual([null]);

        const [cached] = await firstMapped(maps, [at(budget[0])]);

        expect(cached.file).toBe(MAPPED);

        jest.advanceTimersByTime(SOURCE_MAP_PARSE_WINDOW_MS);

        const [next] = await firstMapped(maps, [at(late)]);

        expect(next.file).toBe(MAPPED);
      })
    );
  });
});
