// Parity with server/test/audit-logs-admin.e2e-spec.ts: the same access, the
// same order, the same action filter and the same refusal of an unknown action.

import type { Server } from 'http';
import { ErrorKeys } from '@app/shared/constants';
import type { AuditLogResponse } from '@app/shared/types';
import { createApp } from '../app';
import { baseUrlOf, listenOnUnblockedPort } from '../utils/listen';
import { getState, resetState } from '../state';

const actor = 'audit-actor@example.com';
const seeded = [
  { action: 'ROLE_CREATE', minutes: 0 },
  { action: 'USER_UPDATE', minutes: 1 },
  { action: 'ROLE_CREATE', minutes: 2 },
  { action: 'USER_DELETE', minutes: 3 },
  { action: 'ROLE_CREATE', minutes: 4 }
] as const;

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  resetState();
  server = await listenOnUnblockedPort(createApp());
  baseUrl = baseUrlOf(server);
});

afterAll((done) => {
  server.close(done);
});

beforeEach(() => {
  resetState();
  const base = Date.parse('2026-12-01T10:00:00.000Z');

  for (const [index, { action, minutes }] of seeded.entries()) {
    getState().auditLogs.push({
      id: crypto.randomUUID(),
      action,
      actorId: null,
      actorEmail: actor,
      targetId: `target-${index}`,
      targetType: 'User',
      details: { index },
      ipAddress: '203.0.113.7',
      requestId: null,
      createdAt: new Date(base + minutes * 60_000).toISOString()
    });
  }
});

async function tokenFor(email: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'Password1' })
  });
  const { tokens } = (await res.json()) as {
    tokens: { access_token: string };
  };

  return tokens.access_token;
}

function list(token: string | null, query: string): Promise<Response> {
  return fetch(`${baseUrl}/api/v1/admin/audit-logs?${query}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {}
  });
}

/** Every row of a query, one keyset page at a time. */
async function pages(
  token: string,
  query: string
): Promise<AuditLogResponse[]> {
  const rows: AuditLogResponse[] = [];
  let cursor: string | null = null;

  do {
    const res = await list(
      token,
      `${query}&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: AuditLogResponse[];
      meta: { nextCursor: string | null };
    };

    rows.push(...body.data);
    ({ nextCursor: cursor } = body.meta);
  } while (cursor);

  return rows;
}

describe('GET /api/v1/admin/audit-logs', () => {
  it('refuses a caller with no session', async () => {
    expect((await list(null, `q=${actor}`)).status).toBe(401);
  });

  it('refuses an account whose roles do not grant search:AuditLog', async () => {
    const res = await list(await tokenFor('user@example.com'), `q=${actor}`);

    expect(res.status).toBe(403);
    expect(((await res.json()) as { errorKey: string }).errorKey).toBe(
      ErrorKeys.GENERAL.INSUFFICIENT_PERMISSIONS
    );
  });

  it('lists the rows newest first over complete keyset pages', async () => {
    const rows = await pages(await tokenFor('admin@example.com'), `q=${actor}`);

    expect(rows.map(({ targetId }) => targetId)).toEqual([
      'target-4',
      'target-3',
      'target-2',
      'target-1',
      'target-0'
    ]);
    expect(rows.at(-1)).toEqual({
      id: expect.any(String),
      action: 'ROLE_CREATE',
      actorId: null,
      actorEmail: actor,
      targetId: 'target-0',
      targetType: 'User',
      details: { index: 0 },
      ipAddress: '203.0.113.7',
      requestId: null,
      createdAt: '2026-12-01T10:00:00.000Z'
    });
  });

  it('lists the rows oldest first on request', async () => {
    const rows = await pages(
      await tokenFor('admin@example.com'),
      `q=${actor}&sortOrder=asc`
    );

    expect(rows.map(({ targetId }) => targetId)).toEqual([
      'target-0',
      'target-1',
      'target-2',
      'target-3',
      'target-4'
    ]);
  });

  it('filters by action', async () => {
    const rows = await pages(
      await tokenFor('admin@example.com'),
      `q=${actor}&action=ROLE_CREATE`
    );

    expect(rows.map(({ targetId }) => targetId)).toEqual([
      'target-4',
      'target-2',
      'target-0'
    ]);
  });

  it('refuses an action outside the audit actions', async () => {
    const res = await list(
      await tokenFor('admin@example.com'),
      'action=NOT_AN_ACTION'
    );

    expect(res.status).toBe(400);
  });
});
