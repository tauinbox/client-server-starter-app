import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getHeapStatistics } from 'node:v8';
import { Gauge, register } from '@prometheus-io/client';

export const HEAP_LIMIT_METRIC_NAME = 'nodejs_heap_size_limit_bytes';
export const CGROUP_MEMORY_METRIC_NAME = 'cgroup_memory_bytes';

/**
 * The timer interval of the event loop delay histogram of the client. The
 * histogram records the whole interval between two timer runs, so an idle
 * process reports this value. The dashboard subtracts it to show the delay.
 */
export const EVENT_LOOP_RESOLUTION_MS = 10;

const CGROUP_ROOT = '/sys/fs/cgroup';

export interface CgroupLayout {
  limit: string;
  usage: string;
  stat: string;
  inactiveFileKey: string;
}

export const CGROUP_LAYOUTS: readonly CgroupLayout[] = [
  {
    limit: 'memory.max',
    usage: 'memory.current',
    stat: 'memory.stat',
    inactiveFileKey: 'inactive_file'
  },
  {
    limit: 'memory/memory.limit_in_bytes',
    usage: 'memory/memory.usage_in_bytes',
    stat: 'memory/memory.stat',
    inactiveFileKey: 'total_inactive_file'
  }
];

// cgroup v1 writes the largest page-aligned 64-bit value for no limit.
const CGROUP_V1_NO_LIMIT = 2 ** 62;

export interface CgroupMemory {
  workingSet: number;
  limit: number | null;
}

/**
 * Reads the memory files of a cgroup. The working set is the usage without
 * the inactive file cache, which the kernel reclaims before an OOM kill. The
 * limit is null when the cgroup has no limit.
 */
export function cgroupMemory(
  files: { limit: string; usage: string; stat: string },
  inactiveFileKey: string
): CgroupMemory | null {
  const usage = Number(files.usage.trim());
  const inactiveFile = Number(
    new RegExp(`^${inactiveFileKey} (\\d+)`, 'm').exec(files.stat)?.[1]
  );
  const rawLimit = files.limit.trim();
  const limitValue = rawLimit === 'max' ? Infinity : Number(rawLimit);

  if (
    !Number.isFinite(usage) ||
    !Number.isFinite(inactiveFile) ||
    Number.isNaN(limitValue)
  ) {
    return null;
  }

  return {
    workingSet: Math.max(usage - inactiveFile, 0),
    limit: limitValue >= CGROUP_V1_NO_LIMIT ? null : limitValue
  };
}

async function readCgroupMemory(root: string): Promise<CgroupMemory | null> {
  for (const layout of CGROUP_LAYOUTS) {
    try {
      const [limit, usage, stat] = await Promise.all(
        [layout.limit, layout.usage, layout.stat].map((file) =>
          readFile(path.join(root, file), 'utf8')
        )
      );

      return cgroupMemory({ limit, usage, stat }, layout.inactiveFileKey);
    } catch {
      // This layout is not mounted: try the next one.
    }
  }

  return null;
}

export function createHeapLimitGauge(): Gauge<string> {
  const existing = register.getSingleMetric(HEAP_LIMIT_METRIC_NAME);

  if (existing) {
    return existing as Gauge<string>;
  }

  return new Gauge<string>({
    name: HEAP_LIMIT_METRIC_NAME,
    help: 'The V8 heap ceiling (heap_size_limit). A heap that reaches it stops the process with "JavaScript heap out of memory".',
    collect() {
      this.set(getHeapStatistics().heap_size_limit);
    }
  });
}

export function createCgroupMemoryGauge(
  root: string = CGROUP_ROOT
): Gauge<string> {
  const existing = register.getSingleMetric(CGROUP_MEMORY_METRIC_NAME);

  if (existing) {
    return existing as Gauge<string>;
  }

  return new Gauge<string>({
    name: CGROUP_MEMORY_METRIC_NAME,
    help: 'Memory of the cgroup of the process: working_set is what the kernel compares with limit before an OOM kill. Absent when no cgroup memory files can be read.',
    // With a label the series is absent until a value is set, so a process
    // outside a container reports no limit of 0.
    labelNames: ['kind'],
    async collect() {
      this.reset();

      const memory = await readCgroupMemory(root);

      if (!memory) {
        return;
      }

      this.set({ kind: 'working_set' }, memory.workingSet);

      if (memory.limit !== null) {
        this.set({ kind: 'limit' }, memory.limit);
      }
    }
  });
}
