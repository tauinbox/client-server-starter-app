import { register } from '@prometheus-io/client';
import {
  SERVER_NODES_METRIC_NAME,
  createServerNodesGauge
} from './server-nodes.gauge';

describe('createServerNodesGauge', () => {
  afterEach(() => {
    register.removeSingleMetric(SERVER_NODES_METRIC_NAME);
  });

  it('reports the configured number of nodes', async () => {
    const metric = await createServerNodesGauge(2).get();

    expect(metric.values).toEqual([{ value: 2, labels: {} }]);
  });

  it('reuses the registered gauge and takes the new value', async () => {
    const first = createServerNodesGauge(1);
    const second = createServerNodesGauge(3);

    expect(second).toBe(first);
    expect((await second.get()).values).toEqual([{ value: 3, labels: {} }]);
  });
});
