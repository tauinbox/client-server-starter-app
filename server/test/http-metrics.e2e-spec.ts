import { Controller, Get, Module, Sse, VersioningType } from '@nestjs/common';
import type { MessageEvent } from '@nestjs/common';
import { RequestMethod } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DataSource } from 'typeorm';
import request from 'supertest';
import http, { Server } from 'http';
import type { AddressInfo } from 'net';
import { interval, map, Observable } from 'rxjs';
import { register } from 'prom-client';
import { CoreModule } from '../src/modules/core/core.module';
import { Public } from '../src/modules/auth/decorators/public.decorator';
import { waitUntil } from './eventually';

@Controller({ path: 'http-metrics-probe', version: '1' })
class HttpMetricsProbeController {
  @Public()
  @Get('open')
  open(): { ok: true } {
    return { ok: true };
  }

  @Get('guarded')
  guarded(): { ok: true } {
    return { ok: true };
  }

  @Public()
  @Get('slow')
  async slow(): Promise<{ ok: true }> {
    await new Promise((resolve) => setTimeout(resolve, 300));

    return { ok: true };
  }

  @Public()
  @Get('stream')
  @Sse()
  stream(): Observable<MessageEvent> {
    return interval(20).pipe(map((n) => ({ data: { n } })));
  }
}

@Module({ controllers: [HttpMetricsProbeController] })
class HttpMetricsProbeModule {}

const PREFIX = '/api/v1/http-metrics-probe';

async function requestCount(labels: Record<string, string>): Promise<number> {
  const metric = await register.getSingleMetric('http_requests_total')?.get();

  return (
    metric?.values
      .filter(({ labels: l }) =>
        Object.entries(labels).every(([k, v]) => l[k] === v)
      )
      .reduce((sum, { value }) => sum + value, 0) ?? 0
  );
}

async function durationCount(route: string): Promise<number> {
  const text = await register.getSingleMetricAsString(
    'http_request_duration_seconds'
  );

  return text
    .split('\n')
    .filter(
      (line) =>
        line.startsWith('http_request_duration_seconds_count{') &&
        line.includes(`route="${route}"`)
    )
    .reduce((sum, line) => sum + Number(line.split(' ').at(-1)), 0);
}

async function serverErrors(): Promise<number> {
  const metric = await register
    .getSingleMetric('http_server_errors_total')
    ?.get();

  return metric?.values[0]?.value ?? 0;
}

/** Reads the stream until it has `events` frames, then closes the socket. */
function readEventsThenClose(url: string, events: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = http.get(
      url,
      { headers: { accept: 'text/event-stream' } },
      (res) => {
        let seen = 0;

        res.on('data', (chunk: Buffer) => {
          seen += chunk.toString().split('\n\n').length - 1;

          if (seen >= events) {
            req.destroy();
            resolve();
          }
        });
      }
    );

    req.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code !== 'ECONNRESET') reject(err);
    });
  });
}

describe('HTTP metrics record each answer once, with the status that was sent', () => {
  let app: NestExpressApplication;
  let server: Server;
  let base: string;

  beforeAll(async () => {
    jest.spyOn(DataSource.prototype, 'initialize').mockImplementation(function (
      this: DataSource
    ) {
      return Promise.resolve(this);
    });

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [CoreModule.forRoot(), HttpMetricsProbeModule]
    }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>();
    app.setGlobalPrefix('api', {
      exclude: [{ path: 'metrics', method: RequestMethod.GET }]
    });
    app.enableVersioning({ type: VersioningType.URI });
    await app.init();
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer();
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await app?.close();
    jest.restoreAllMocks();
  });

  it('counts an answer of a handler with its route template', async () => {
    const before = await requestCount({
      route: `${PREFIX}/open`,
      status_code: '200'
    });

    await request(server).get(`${PREFIX}/open`).expect(200);

    await waitUntil('the 200 answer is counted', async () =>
      (await requestCount({ route: `${PREFIX}/open`, status_code: '200' })) ===
      before + 1
        ? true
        : null
    );
  });

  it('counts a refusal of the authentication guard', async () => {
    const before = await requestCount({
      route: `${PREFIX}/guarded`,
      status_code: '401'
    });

    await request(server).get(`${PREFIX}/guarded`).expect(401);

    await waitUntil('the guard refusal is counted', async () =>
      (await requestCount({
        route: `${PREFIX}/guarded`,
        status_code: '401'
      })) ===
      before + 1
        ? true
        : null
    );
  });

  it('counts a path with no route under one bounded label', async () => {
    const before = await requestCount({
      status_code: '404',
      route: 'unmatched'
    });

    await request(server).get('/api/v1/someone@example.com').expect(404);

    await waitUntil('the 404 answer is counted as unmatched', async () =>
      (await requestCount({ status_code: '404', route: 'unmatched' })) ===
      before + 1
        ? true
        : null
    );
  });

  it('does not count the scrape of /metrics or a health probe', async () => {
    await request(server).get('/metrics').expect(200);
    await request(server).get('/metrics').expect(200);

    const text = await register.metrics();

    expect(text).not.toMatch(/http_requests_total\{[^}]*route="\/metrics"/);
    expect(text).not.toMatch(/http_requests_total\{[^}]*route="\/api\/health/);
  });

  it('counts a server-sent event stream once, with no duration', async () => {
    const route = `${PREFIX}/stream`;
    const before = await requestCount({ route });

    await readEventsThenClose(`${base}${route}`, 5);

    await waitUntil('the closed stream is counted', async () =>
      (await requestCount({ route })) === before + 1 ? true : null
    );
    expect(await durationCount(route)).toBe(0);
  });

  it('counts a client that closed before the answer as 499', async () => {
    const route = `${PREFIX}/slow`;
    const before = await requestCount({ route, status_code: '499' });

    await new Promise<void>((resolve) => {
      const req = http.get(`${base}${route}`);

      req.on('error', () => resolve());
      setTimeout(() => {
        req.destroy();
        resolve();
      }, 50);
    });

    await waitUntil('the aborted request is counted as 499', async () =>
      (await requestCount({ route, status_code: '499' })) === before + 1
        ? true
        : null
    );
    expect(await serverErrors()).toBe(0);
  });
});
