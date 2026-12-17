import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  isIgnored,
  originalPositionFor,
  sourceContentFor,
  TraceMap
} from '@jridgewell/trace-mapping';
import { CLIENT_ERROR_LIMITS } from '@app/shared/constants';
import type { ErrorStackFrame } from '@app/shared/types';
import { withoutQuery } from '@app/shared/utils/error-grouping';

/**
 * The map files of a build that a node keeps in memory. Measured: 7.7 MB of
 * maps hold 13 MB of heap after the parse and 42 MB when every map is decoded.
 * Past this size the node loads no map, so each frame stays minified the same
 * way on every node.
 */
export const SOURCE_MAP_MAX_BYTES = 16 * 1024 * 1024;
/** The source lines above and below the line of a frame. */
export const SOURCE_CONTEXT_LINES = 2;

type BuildMaps = ReadonlyMap<string, TraceMap>;

// The content hash is in the name of each build file, so one name is one
// content in every release.
const BUILD_FILE = /^[\w-]+\.m?js$/;
const PARENT_DIRS = /^(?:\.\.?\/)+/;

/** The name of the method or the function, with no minified receiver. */
function lastSegment(name: string | null): string | null {
  return name?.split('.').at(-1) ?? null;
}

// The browser counts the lines and the columns from 1, a source map the
// columns from 0; the lookup refuses a column below 0.
function needleOf({
  line,
  column
}: ErrorStackFrame): { line: number; column: number } | null {
  return line !== null && column !== null && line >= 1 && column >= 1
    ? { line, column: column - 1 }
    : null;
}

function sourceLines(
  map: TraceMap,
  { source, line }: { source: string; line: number }
): ErrorStackFrame['source'] {
  const text = sourceContentFor(map, source);

  if (text === null) return undefined;

  const firstLine = Math.max(1, line - SOURCE_CONTEXT_LINES);
  const lines = text
    .split('\n')
    .slice(firstLine - 1, line + SOURCE_CONTEXT_LINES)
    .map((value) => value.slice(0, CLIENT_ERROR_LIMITS.text));

  return { firstLine, lines };
}

const escaped = (name: string) => name.replaceAll('$', String.raw`\$`);

/**
 * The source of a frame declares `name` as a function or a method. A call
 * site through a parameter (`task()`) names no function of the frame.
 */
function declares(
  map: TraceMap,
  { source, name }: { source: string; name: string }
): boolean {
  const id = escaped(name);
  const declaration = new RegExp(
    String.raw`(?:\bfunction\s*\*?\s*${id}\s*[(<]|\b(?:const|let|var)\s+${id}\s*=|^\s*(?:(?:public|private|protected|static|async|override|get|set)\s+)*\*?${id}\s*(?:<[^>]*>)?\([^)]*\)\s*(?::[^{;=]*)?\{|^\s*(?:(?:public|private|protected|static|readonly|override)\s+)*${id}\s*(?::[^=]*)?=\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*(?::[^=]*)?=>)`,
    'm'
  );

  return declaration.test(sourceContentFor(map, source) ?? '');
}

/** The map of the build file of a frame, or null. */
function mapOf(frame: ErrorStackFrame | undefined, maps: BuildMaps) {
  if (!frame?.inApp || frame.file === null) return null;

  const base = withoutQuery(frame.file).split('/').at(-1) ?? '';

  return BUILD_FILE.test(base) ? (maps.get(`${base}.map`) ?? null) : null;
}

/**
 * Maps the frames of a browser report to the TypeScript source with the
 * hidden source maps of the client build. The browser never gets the maps:
 * the server image holds them in `CLIENT_SOURCE_MAPS_DIR`. The node reads all
 * maps once and keeps them, so the mapping of a frame never depends on other
 * reports. A frame whose file has no map stays as the browser sent it.
 */
@Injectable()
export class ClientSourceMapsService {
  private readonly logger = new Logger(ClientSourceMapsService.name);
  private readonly dir: string | undefined;
  private maps: Promise<BuildMaps> | null = null;

  constructor(config: ConfigService) {
    // eslint-disable-next-line no-restricted-syntax -- an empty path means no maps, not a default
    this.dir = config.get<string>('CLIENT_SOURCE_MAPS_DIR') || undefined;
  }

  /** The frames of each report mapped to the source. */
  async symbolicate(
    reports: readonly (readonly ErrorStackFrame[])[]
  ): Promise<ErrorStackFrame[][]> {
    if (!this.dir) return reports.map((frames) => [...frames]);

    this.maps ??= this.readAll(this.dir);

    const maps = await this.maps;

    return reports.map((frames) =>
      frames.map((frame, index) => {
        const map = mapOf(frame, maps);

        return map
          ? this.mapFrame(map, { frame, caller: frames[index + 1], maps })
          : { ...frame };
      })
    );
  }

  private mapFrame(
    map: TraceMap,
    {
      frame,
      caller,
      maps
    }: {
      frame: ErrorStackFrame;
      caller: ErrorStackFrame | undefined;
      maps: BuildMaps;
    }
  ): ErrorStackFrame {
    const needle = needleOf(frame);
    const position = needle ? originalPositionFor(map, needle) : null;

    if (position?.source == null) return { ...frame };

    const { source: file, line, column } = position;
    const source = sourceLines(map, { source: file, line });

    const called = this.calledName(caller, maps);

    return {
      // A minified function name maps at the call site in the caller frame.
      function:
        (called && declares(map, { source: file, name: called })
          ? called
          : lastSegment(frame.function)) ?? null,
      file: file.replace(PARENT_DIRS, ''),
      line,
      column: column + 1,
      inApp: !isIgnored(map, file),
      ...(source ? { source } : {})
    };
  }

  private calledName(
    caller: ErrorStackFrame | undefined,
    maps: BuildMaps
  ): string | null {
    const map = mapOf(caller, maps);
    const needle = caller ? needleOf(caller) : null;

    if (!map || !needle) return null;

    const { source, name } = originalPositionFor(map, needle);

    // A library calls the callbacks of the app through its own parameters.
    return source && !isIgnored(map, source) ? name : null;
  }

  private async readAll(dir: string): Promise<BuildMaps> {
    let names: string[];
    let bytes: number;

    try {
      names = (await readdir(dir)).filter((name) => name.endsWith('.map'));
      bytes = (
        await Promise.all(names.map((name) => stat(join(dir, name))))
      ).reduce((sum, { size }) => sum + size, 0);
    } catch (err) {
      this.logger.warn(
        { err },
        'The client source maps cannot be read; the client frames stay minified'
      );

      return new Map();
    }

    if (bytes > SOURCE_MAP_MAX_BYTES) {
      this.logger.error(
        { bytes, limit: SOURCE_MAP_MAX_BYTES },
        'The client source maps are over the memory limit of a node; the client frames stay minified'
      );

      return new Map();
    }

    const parsed = await Promise.all(
      names.map(async (name) => [name, await this.parse(dir, name)] as const)
    );

    return new Map(parsed.flatMap(([name, map]) => (map ? [[name, map]] : [])));
  }

  private async parse(dir: string, name: string): Promise<TraceMap | null> {
    try {
      return new TraceMap(await readFile(join(dir, name), 'utf8'));
    } catch (err) {
      this.logger.warn({ err, name }, 'A client source map cannot be read');

      return null;
    }
  }
}
