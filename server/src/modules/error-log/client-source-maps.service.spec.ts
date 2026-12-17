import { copyFile, mkdtemp, rm, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Logger } from '@nestjs/common';
import type { ErrorStackFrame } from '@app/shared/types';
import { isolatedConfig } from '../../common/testing/isolated-config';
import {
  ClientSourceMapsService,
  SOURCE_MAP_MAX_BYTES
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

describe('ClientSourceMapsService', () => {
  it('maps a frame to the file, the position, the source lines and the name at the call site', async () => {
    const [[thrown, caller]] = await service(FIXTURES).symbolicate([
      [THROW, CALL]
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
    const [[vendor]] = await service(FIXTURES).symbolicate([[VENDOR]]);

    expect(vendor).toMatchObject({
      file: 'node_modules/rxjs/dist/esm/internal/util/pipe.js',
      inApp: false
    });
  });

  it.each([
    ['a library call site', frame({ function: 'p', column: 109 })],
    ['an app call site of a parameter', frame({ function: 'v', column: 134 })]
  ])(
    'does not take the name at %s, which names no function of the frame',
    async (_case, caller) => {
      const [[thrown]] = await service(FIXTURES).symbolicate([[THROW, caller]]);

      expect(thrown).toMatchObject({ function: 'a', line: 8 });
    }
  );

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

  describe('with a folder of many maps', () => {
    let dir: string;
    const names = Array.from(
      { length: 20 },
      (_, i) => `chunk-Copy${String(i).padStart(4, '0')}.js`
    );
    const at = (name: string) => frame({ ...THROW, file: `/${name}` });
    const MAPPED = 'src/app/probe/probe.service.ts';

    beforeEach(async () => {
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

    afterEach(() => rm(dir, { recursive: true, force: true }));

    it('maps every frame of every report, whatever the reports before it named', async () => {
      const maps = service(dir);
      const frames = names.map((name) => at(name));

      const [first] = await maps.symbolicate([frames]);
      const [again] = await maps.symbolicate([[...frames].reverse()]);

      expect(first.map(({ file }) => file)).toEqual(
        Array(names.length).fill(MAPPED)
      );
      expect(again).toEqual([...first].reverse());
    });

    it('reads the maps once and keeps them for the later reports', async () => {
      const maps = service(dir);

      await maps.symbolicate([[at(names[0])]]);
      await rm(dir, { recursive: true, force: true });

      const [[late]] = await maps.symbolicate([[at(names.at(-1) ?? '')]]);

      expect(late.file).toBe(MAPPED);
    });

    it('loads no map and logs an error once when the maps are over SOURCE_MAP_MAX_BYTES', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      try {
        await truncate(
          path.join(dir, `${names[0]}.map`),
          SOURCE_MAP_MAX_BYTES + 1
        );

        const maps = service(dir);

        expect(await maps.symbolicate([[at(names[1])]])).toEqual([
          [at(names[1])]
        ]);
        expect(await maps.symbolicate([[at(names[2])]])).toEqual([
          [at(names[2])]
        ]);
        expect(error).toHaveBeenCalledTimes(1);
      } finally {
        error.mockRestore();
      }
    });
  });
});
