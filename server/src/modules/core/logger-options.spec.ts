import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AxiosError, AxiosHeaders } from 'axios';
import { LoggerModule, Logger as PinoNestLogger } from 'nestjs-pino';
import { pinoHttp } from 'pino-http';
import type { Options } from 'pino-http';
import { IncomingMessage, ServerResponse } from 'http';
import { Socket } from 'net';
import { Writable } from 'stream';
import { QueryFailedError } from 'typeorm';
import { maskEmailsInText } from '@app/shared/utils/email';
import { buildLoggerOptions, serializeLoggedError } from './logger-options';
import { type LoggedError, setLoggedErrorSink } from './logged-error-sink';

const ADDRESS = 'alice.private@example.com';
const MASKED = 'a***e@example.com';

interface LogLine {
  level: number;
  msg?: string;
  context?: string;
  err?: Record<string, unknown>;
  req?: Record<string, unknown>;
}

function collect(lines: LogLine[]): Writable {
  return new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(JSON.parse(chunk.toString()) as LogLine);
      callback();
    }
  });
}

function productionOptions(): Options {
  return buildLoggerOptions('production').pinoHttp as Options;
}

function buildQueryFailedError(): QueryFailedError {
  const driverError = Object.assign(
    new Error('duplicate key value violates unique constraint'),
    { code: '23505', detail: `Key (email)=(${ADDRESS}) already exists.` }
  );

  return new QueryFailedError(
    'INSERT INTO "users" ("email", "password") VALUES ($1, $2)',
    [ADDRESS, 'hash-SECRET'],
    driverError
  );
}

function buildAxiosError(): AxiosError {
  return new AxiosError(
    'Request failed with status code 401',
    'ERR_BAD_REQUEST',
    {
      headers: new AxiosHeaders({ Authorization: 'Basic c2hvcDpTRUNSRVQ=' }),
      auth: { username: 'shop', password: 'live_SECRET' },
      data: JSON.stringify({ receipt: { email: ADDRESS } })
    }
  );
}

function buildSmtpRejection(): Error {
  const reply = `550 5.1.1 <${ADDRESS}>: Recipient address rejected`;

  return Object.assign(
    new Error(`Can't send mail - all recipients were rejected: ${reply}`),
    {
      code: 'EENVELOPE',
      response: reply,
      responseCode: 550,
      command: 'RCPT TO',
      rejected: [ADDRESS]
    }
  );
}

// nestjs-pino builds its logger once per process and keeps the first stream,
// so the module is compiled once and each test starts with an empty buffer.
describe('buildLoggerOptions', () => {
  const lines: LogLine[] = [];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        LoggerModule.forRoot({
          pinoHttp: [productionOptions(), collect(lines)]
        })
      ]
    }).compile();

    moduleRef.useLogger(moduleRef.get(PinoNestLogger));
  });

  beforeEach(() => {
    lines.length = 0;
  });

  it('writes an Error passed after the message as err, with its stack', () => {
    new Logger('Probe').error('Job failed', new Error('boom'));

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      level: 50,
      context: 'Probe',
      msg: 'Job failed',
      err: { type: 'Error', message: 'boom' }
    });
    expect(lines[0].err?.['stack']).toContain('logger-options.spec.ts');
  });

  it('writes the Error on a warn line too', () => {
    new Logger('Probe').warn('Degraded', new Error('slow'));

    expect(lines[0]).toMatchObject({
      level: 40,
      msg: 'Degraded',
      err: { message: 'slow' }
    });
  });

  it('keeps a line without an Error as it was', () => {
    new Logger('Probe').error('Plain failure');

    expect(lines[0].msg).toBe('Plain failure');
    expect(lines[0].err).toBeUndefined();
  });

  it.each([
    ['QueryFailedError', buildQueryFailedError, '23505'],
    ['AxiosError', buildAxiosError, 'ERR_BAD_REQUEST'],
    ['SMTP rejection', buildSmtpRejection, 'EENVELOPE']
  ])(
    'writes only the allowlisted fields of a %s',
    (_name, build: () => Error, code) => {
      new Logger('Probe').error('Operation failed', build());

      const written = JSON.stringify(lines[0]);

      expect(Object.keys(lines[0].err ?? {}).toSorted()).toEqual([
        'code',
        'message',
        'stack',
        'type'
      ]);
      expect(lines[0].err?.['code']).toBe(code);
      expect(written).not.toContain(ADDRESS);
      expect(written).not.toContain('SECRET');
      expect(written).not.toContain('c2hvcDpTRUNSRVQ');
      expect(written).not.toContain('parameters');
      expect(written).not.toContain('config');
    }
  );

  it('masks an address in the message and the stack of the error', () => {
    new Logger('Probe').error('Mail failed', buildSmtpRejection());

    expect(lines[0].err?.['message']).toContain(`<${MASKED}>`);
    expect(lines[0].err?.['stack']).toContain(`<${MASKED}>`);
  });

  it('masks an address in a stack string passed by an exception handler', () => {
    const error = buildSmtpRejection();

    new Logger('Probe').error('Unhandled', error.stack);

    expect(lines[0].err?.['stack']).toContain(`<${MASKED}>`);
    expect(JSON.stringify(lines[0])).not.toContain(ADDRESS);
  });

  describe('the logged error sink', () => {
    let logged: LoggedError[];
    let release: () => void;

    beforeEach(() => {
      logged = [];
      release = setLoggedErrorSink((entry) => logged.push(entry));
    });

    afterEach(() => {
      release();
    });

    it('receives the Error of an error line with its message and context', () => {
      const error = new Error('boom');

      new Logger('Probe').error('Job failed', error);

      expect(logged).toEqual([
        { error, message: 'Job failed', context: 'Probe' }
      ]);
    });

    it('receives the Error of a fatal line', () => {
      new Logger('Probe').fatal('Process failed', new Error('boom'));

      expect(logged).toHaveLength(1);
    });

    it('receives the Error that a stack string of an exception handler gives', () => {
      new Logger('Probe').error('Unhandled', new Error('boom').stack);

      expect(logged[0].error?.stack).toContain('logger-options.spec.ts');
    });

    it('keeps the context of a line whose Error argument is undefined', () => {
      new Logger('Filter').error('GET /x 500', undefined);

      expect(logged).toEqual([
        { error: null, message: 'GET /x 500', context: 'Filter' }
      ]);
    });

    it('receives an error line with no Error, with its message and context', () => {
      new Logger('Probe').error('Plain failure');

      expect(logged).toEqual([
        { error: null, message: 'Plain failure', context: 'Probe' }
      ]);
    });

    it('receives no warn line', () => {
      new Logger('Probe').warn('Degraded', new Error('slow'));
      new Logger('Probe').warn('Degraded');

      expect(logged).toHaveLength(0);
    });

    it('still writes the line when the sink throws', () => {
      release();
      release = setLoggedErrorSink(() => {
        throw new Error('sink down');
      });

      new Logger('Probe').error('Job failed', new Error('boom'));

      expect(lines).toHaveLength(1);
    });

    it('stops after its release, and a release keeps a newer sink', () => {
      const newer: LoggedError[] = [];

      const releaseNewer = setLoggedErrorSink((entry) => newer.push(entry));

      release();
      new Logger('Probe').error('Job failed', new Error('boom'));
      releaseNewer();

      expect(logged).toHaveLength(0);
      expect(newer).toHaveLength(1);
    });
  });
});

// Inside a request, nestjs-pino logs through the pino-http child logger, whose
// serializers pino-http wraps with the standard ones.
describe('buildLoggerOptions inside a request', () => {
  it('writes only the allowlisted fields and keeps the error type', () => {
    const lines: LogLine[] = [];
    const { logger } = pinoHttp(productionOptions(), collect(lines));

    logger.error({ err: buildQueryFailedError() }, 'Operation failed');

    expect(Object.keys(lines[0].err ?? {}).toSorted()).toEqual([
      'code',
      'message',
      'stack',
      'type'
    ]);
    expect(lines[0].err?.['type']).toBe('QueryFailedError');
    expect(JSON.stringify(lines[0])).not.toContain(ADDRESS);
  });

  it('writes only the allowlisted request fields and redacts the OAuth code', () => {
    const lines: LogLine[] = [];
    const middleware = pinoHttp(productionOptions(), collect(lines));
    const req = new IncomingMessage(new Socket());

    req.method = 'GET';
    req.url = '/api/v1/auth/google/callback?code=OAUTHCODE&state=OAUTHSTATE';
    req.headers = {
      authorization: 'Bearer ACCESS-SECRET',
      cookie: '__Host-refresh_token=REFRESH-SECRET',
      'user-agent': 'Probe-UA',
      'x-request-id': 'rid-1'
    };
    middleware(req, new ServerResponse(req));

    req.log.warn('Callback failed');

    const written = JSON.stringify(lines[0]);

    for (const secret of [
      'ACCESS-SECRET',
      'REFRESH-SECRET',
      'OAUTHCODE',
      'OAUTHSTATE'
    ]) {
      expect(written).not.toContain(secret);
    }

    expect(Object.keys(lines[0].req ?? {}).toSorted()).toEqual([
      'headers',
      'id',
      'method',
      'url'
    ]);
    expect(lines[0].req).toMatchObject({
      method: 'GET',
      url: '/api/v1/auth/google/callback?code=REDACTED&state=REDACTED'
    });
    expect(lines[0].req?.['headers']).toEqual({
      'user-agent': 'Probe-UA',
      'x-request-id': 'rid-1'
    });
  });
});

// A plain pino logger passes the raw Error, with no standard serializer first.
describe('serializeLoggedError with a raw Error', () => {
  it('writes only the allowlisted fields and the error type', () => {
    const written = serializeLoggedError(buildQueryFailedError()) as Record<
      string,
      unknown
    >;

    expect(Object.keys(written).toSorted()).toEqual([
      'code',
      'message',
      'stack',
      'type'
    ]);
    expect(written['type']).toBe('QueryFailedError');
    expect(JSON.stringify(written)).not.toContain(ADDRESS);
  });
});

describe('maskEmailsInText', () => {
  it('masks every address in the text', () => {
    expect(maskEmailsInText(`to ${ADDRESS}, cc bob@mail.example.org`)).toBe(
      `to ${MASKED}, cc b***b@mail.example.org`
    );
  });

  it('leaves scoped package paths and versioned names in a stack intact', () => {
    const frames = [
      'at run (/app/node_modules/@nestjs/core/router/router-proxy.js:9:23)',
      'at load (/app/node_modules/.pnpm/typeorm@0.3.31/node_modules/x.js:1:1)'
    ].join('\n');

    expect(maskEmailsInText(frames)).toBe(frames);
  });
});
