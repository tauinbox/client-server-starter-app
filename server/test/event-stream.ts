import { get } from 'http';
import type { NotificationEvent } from '@app/shared/types';

/** An open notification stream and all that it received. */
export interface EventStream {
  body: () => string;
  /** The events of the body; a heartbeat is no event. */
  events: () => NotificationEvent[];
  ended: () => boolean;
  close: () => void;
}

/**
 * Opens the notification stream with an access token, on the server that
 * listens on `target`: a port of 127.0.0.1, or the base URL of a host (a load
 * balancer). It rejects when the server refuses the stream.
 */
export function openEventStream(
  target: number | URL,
  token: string
): Promise<EventStream> {
  const { hostname: host, port } =
    typeof target === 'number'
      ? { hostname: '127.0.0.1', port: String(target) }
      : target;

  return new Promise((resolve, reject) => {
    const req = get(
      {
        host,
        port,
        path: '/api/v1/notifications/stream',
        headers: { authorization: `Bearer ${token}` }
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`stream status ${res.statusCode}`));

          return;
        }

        let body = '';
        let ended = false;

        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          body += chunk;
        });
        res.on('end', () => {
          ended = true;
        });
        res.on('error', () => undefined);
        resolve({
          body: () => body,
          events: () =>
            body
              .split('\n')
              .filter((line) => line.startsWith('data: {'))
              .map((line) => JSON.parse(line.slice(6)) as NotificationEvent),
          ended: () => ended,
          close: () => req.destroy()
        });
      }
    );

    // Also the error of `close`, after the promise is settled.
    req.on('error', reject);
  });
}
