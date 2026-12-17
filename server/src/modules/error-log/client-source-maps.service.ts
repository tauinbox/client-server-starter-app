import { readdir, readFile } from 'node:fs/promises';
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

/** The parsed maps that stay in memory; all maps of a build hold about 60 MB. */
export const SOURCE_MAP_CACHE_SIZE = 8;
/**
 * The maps that a node parses in `SOURCE_MAP_PARSE_WINDOW_MS`. The route takes
 * anonymous reports, so the parse work of all callers has one limit: past it a
 * report that needs a map outside the cache is dropped.
 */
export const SOURCE_MAP_PARSES_PER_WINDOW = 8;
export const SOURCE_MAP_PARSE_WINDOW_MS = 60_000;
/** The source lines above and below the line of a frame. */
export const SOURCE_CONTEXT_LINES = 2;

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

/**
 * Maps the frames of a browser report to the TypeScript source with the
 * hidden source maps of the client build. The browser never gets the maps:
 * the server image holds them in `CLIENT_SOURCE_MAPS_DIR`. A frame whose file
 * has no map stays as the browser sent it.
 */
@Injectable()
export class ClientSourceMapsService {
  private readonly logger = new Logger(ClientSourceMapsService.name);
  private readonly dir: string | undefined;
  private files: Promise<ReadonlySet<string>> | null = null;
  // Map order is the order of use: the first key is the least recently used.
  private readonly maps = new Map<string, Promise<TraceMap | null>>();
  // The `performance.now()` of each parse in the current window.
  private parsedAt: number[] = [];

  constructor(config: ConfigService) {
    // eslint-disable-next-line no-restricted-syntax -- an empty path means no maps, not a default
    this.dir = config.get<string>('CLIENT_SOURCE_MAPS_DIR') || undefined;
  }

  /**
   * The frames of each report mapped to the source. A call uses at most
   * `SOURCE_MAP_CACHE_SIZE` maps, and a node parses at most
   * `SOURCE_MAP_PARSES_PER_WINDOW` maps in a window for all callers. A report
   * that needs a map past these limits is `null`: with its frames minified it
   * would group into a second issue of the same error.
   */
  async symbolicate(
    reports: readonly (readonly ErrorStackFrame[])[]
  ): Promise<(ErrorStackFrame[] | null)[]> {
    if (!this.dir) return reports.map((frames) => [...frames]);

    const files = await this.listFiles(this.dir);
    const used = new Map<string, TraceMap | null>();
    const missed = new Set<string>();

    for (const name of reports.flat().map((frame) => this.mapName(frame))) {
      if (name === null || !files.has(name) || used.has(name)) continue;

      const loading =
        used.size < SOURCE_MAP_CACHE_SIZE ? this.load(name) : null;

      if (loading) used.set(name, await loading);
      else missed.add(name);
    }

    return reports.map((frames) =>
      frames.some((frame) => missed.has(this.mapName(frame) ?? ''))
        ? null
        : this.mapFrames(frames, used)
    );
  }

  private mapFrames(
    frames: readonly ErrorStackFrame[],
    used: ReadonlyMap<string, TraceMap | null>
  ): ErrorStackFrame[] {
    return frames.map((frame, index) => {
      const name = this.mapName(frame);
      const map = name === null ? null : (used.get(name) ?? null);

      return map
        ? this.mapFrame(map, { frame, caller: frames[index + 1], used })
        : { ...frame };
    });
  }

  private mapName({ file, inApp }: ErrorStackFrame): string | null {
    if (!inApp || file === null) return null;

    const base = withoutQuery(file).split('/').at(-1) ?? '';

    return BUILD_FILE.test(base) ? `${base}.map` : null;
  }

  private mapFrame(
    map: TraceMap,
    {
      frame,
      caller,
      used
    }: {
      frame: ErrorStackFrame;
      caller: ErrorStackFrame | undefined;
      used: ReadonlyMap<string, TraceMap | null>;
    }
  ): ErrorStackFrame {
    const needle = needleOf(frame);
    const position = needle ? originalPositionFor(map, needle) : null;

    if (position?.source == null) return { ...frame };

    const { source: file, line, column } = position;
    const source = sourceLines(map, { source: file, line });

    return {
      // A minified function name maps at the call site in the caller frame.
      function:
        this.calledName(caller, used) ?? lastSegment(frame.function) ?? null,
      file: file.replace(PARENT_DIRS, ''),
      line,
      column: column + 1,
      inApp: !isIgnored(map, file),
      ...(source ? { source } : {})
    };
  }

  private calledName(
    caller: ErrorStackFrame | undefined,
    used: ReadonlyMap<string, TraceMap | null>
  ): string | null {
    if (!caller) return null;

    const name = this.mapName(caller);
    const map = name === null ? null : used.get(name);
    const needle = needleOf(caller);

    return map && needle ? originalPositionFor(map, needle).name : null;
  }

  private listFiles(dir: string): Promise<ReadonlySet<string>> {
    this.files ??= readdir(dir)
      .then((names) => new Set(names.filter((name) => name.endsWith('.map'))))
      .catch((err: unknown) => {
        this.logger.warn(
          { err },
          'The client source maps cannot be read; the client frames stay minified'
        );

        return new Set<string>();
      });

    return this.files;
  }

  // `null` when the parse budget is spent and the map is not in the cache.
  private load(name: string): Promise<TraceMap | null> | null {
    const cached = this.maps.get(name);

    if (cached) {
      this.maps.delete(name);
      this.maps.set(name, cached);

      return cached;
    }

    if (!this.takeParse()) return null;

    const loaded = this.parse(name);

    this.maps.set(name, loaded);

    if (this.maps.size > SOURCE_MAP_CACHE_SIZE) {
      const [oldest] = this.maps.keys();

      this.maps.delete(oldest);
    }

    return loaded;
  }

  private takeParse(): boolean {
    const now = performance.now();

    this.parsedAt = this.parsedAt.filter(
      (at) => now - at < SOURCE_MAP_PARSE_WINDOW_MS
    );

    if (this.parsedAt.length >= SOURCE_MAP_PARSES_PER_WINDOW) return false;

    this.parsedAt.push(now);

    return true;
  }

  private async parse(name: string): Promise<TraceMap | null> {
    try {
      return new TraceMap(await readFile(join(this.dir ?? '', name), 'utf8'));
    } catch (err) {
      this.logger.warn({ err, name }, 'A client source map cannot be read');

      return null;
    }
  }
}
