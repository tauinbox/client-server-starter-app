import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { getHeapStatistics } from 'node:v8';
import { register } from '@prometheus-io/client';
import {
  CGROUP_MEMORY_METRIC_NAME,
  HEAP_LIMIT_METRIC_NAME,
  cgroupMemory,
  createCgroupMemoryGauge,
  createHeapLimitGauge
} from './runtime.gauges';

const STAT =
  'anon 105541632\nfile 4096\ninactive_file 1024\nactive_file 3072\n';

describe('runtime gauges', () => {
  afterEach(() => {
    register.removeSingleMetric(HEAP_LIMIT_METRIC_NAME);
    register.removeSingleMetric(CGROUP_MEMORY_METRIC_NAME);
  });

  describe('cgroupMemory', () => {
    it('subtracts the inactive file cache from the usage', () => {
      expect(
        cgroupMemory(
          { limit: '402653184\n', usage: '118833152\n', stat: STAT },
          'inactive_file'
        )
      ).toEqual({ workingSet: 118833152 - 1024, limit: 402653184 });
    });

    it('gives no limit for a cgroup v2 with memory.max "max"', () => {
      expect(
        cgroupMemory(
          { limit: 'max\n', usage: '2048\n', stat: STAT },
          'inactive_file'
        )
      ).toEqual({ workingSet: 1024, limit: null });
    });

    it('gives no limit for the cgroup v1 value of no limit', () => {
      expect(
        cgroupMemory(
          {
            limit: '9223372036854771712\n',
            usage: '2048\n',
            stat: 'total_inactive_file 1024\n'
          },
          'total_inactive_file'
        )
      ).toEqual({ workingSet: 1024, limit: null });
    });

    it('gives null for a memory.stat with no inactive file field', () => {
      expect(
        cgroupMemory(
          { limit: 'max\n', usage: '2048\n', stat: 'anon 1\n' },
          'inactive_file'
        )
      ).toBeNull();
    });
  });

  describe('createHeapLimitGauge', () => {
    it('emits the V8 heap_size_limit', async () => {
      const metric = await createHeapLimitGauge().get();

      expect(metric.values).toEqual([
        { labels: {}, value: getHeapStatistics().heap_size_limit }
      ]);
    });

    it('reuses an already-registered metric', () => {
      expect(createHeapLimitGauge()).toBe(createHeapLimitGauge());
    });
  });

  describe('createCgroupMemoryGauge', () => {
    let root: string;

    beforeEach(async () => {
      root = await mkdtemp(path.join(tmpdir(), 'cgroup-'));
    });

    afterEach(async () => {
      await rm(root, { recursive: true, force: true });
    });

    async function writeCgroup(max: string): Promise<void> {
      await writeFile(path.join(root, 'memory.max'), max);
      await writeFile(path.join(root, 'memory.current'), '5120\n');
      await writeFile(path.join(root, 'memory.stat'), STAT);
    }

    it('emits the working set and the limit of a cgroup v2', async () => {
      await writeCgroup('8192\n');

      const metric = await createCgroupMemoryGauge(root).get();

      expect(metric.values).toEqual([
        { labels: { kind: 'working_set' }, value: 4096 },
        { labels: { kind: 'limit' }, value: 8192 }
      ]);
    });

    it('emits the working set and the limit of a cgroup v1', async () => {
      await mkdir(path.join(root, 'memory'));
      await writeFile(
        path.join(root, 'memory', 'memory.limit_in_bytes'),
        '8192\n'
      );
      await writeFile(
        path.join(root, 'memory', 'memory.usage_in_bytes'),
        '5120\n'
      );
      await writeFile(
        path.join(root, 'memory', 'memory.stat'),
        'cache 2048\ntotal_inactive_file 1024\n'
      );

      const metric = await createCgroupMemoryGauge(root).get();

      expect(metric.values).toEqual([
        { labels: { kind: 'working_set' }, value: 4096 },
        { labels: { kind: 'limit' }, value: 8192 }
      ]);
    });

    it('emits no limit for a cgroup with no memory limit', async () => {
      await writeCgroup('max\n');

      const metric = await createCgroupMemoryGauge(root).get();

      expect(metric.values).toEqual([
        { labels: { kind: 'working_set' }, value: 4096 }
      ]);
    });

    it('emits nothing when no cgroup memory files can be read', async () => {
      const metric = await createCgroupMemoryGauge(
        path.join(root, 'absent')
      ).get();

      expect(metric.values).toHaveLength(0);
    });
  });
});
