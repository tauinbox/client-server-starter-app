import { Gauge, register } from '@prometheus-io/client';

export const SERVER_NODES_METRIC_NAME = 'server_nodes_expected';

/**
 * The nodes that the pool must run (SERVER_NODES). Each node reports the same
 * value, so the alert compares the max of it with the count of the nodes that
 * Prometheus reaches: a node that is gone reports nothing itself.
 */
export function createServerNodesGauge(nodes: number): Gauge<string> {
  const gauge =
    (register.getSingleMetric(SERVER_NODES_METRIC_NAME) as
      Gauge<string> | undefined) ??
    new Gauge<string>({
      name: SERVER_NODES_METRIC_NAME,
      help: 'The server nodes that the pool must run (SERVER_NODES)'
    });

  gauge.set(nodes);

  return gauge;
}
