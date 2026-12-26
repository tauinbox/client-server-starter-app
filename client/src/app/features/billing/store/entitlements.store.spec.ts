import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import type { EntitlementsResponse } from '@app/shared/types';
import { EntitlementsStore } from './entitlements.store';
import { BillingService } from '../services/billing.service';

const PRO: EntitlementsResponse = {
  planKey: 'pro',
  capabilities: ['reports', 'data-export'],
  limits: { sessions: 10 }
};

const FREE: EntitlementsResponse = {
  planKey: 'free',
  capabilities: [],
  limits: {}
};

describe('EntitlementsStore', () => {
  let getEntitlements: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    getEntitlements = vi.fn().mockReturnValue(of(PRO));
    TestBed.configureTestingModule({
      providers: [
        EntitlementsStore,
        { provide: BillingService, useValue: { getEntitlements } }
      ]
    });
  });

  it('load() populates the whole resolved set, limits included', async () => {
    const store = TestBed.inject(EntitlementsStore);

    expect(store.loaded()).toBe(false);

    await store.load();

    expect(store.loaded()).toBe(true);
    expect(store.planKey()).toBe('pro');
    expect(store.capabilities()).toEqual(['reports', 'data-export']);
    expect(store.limits()).toEqual({ sessions: 10 });
  });

  it('has(capability) is a reactive computed signal that fails closed until loaded', async () => {
    const store = TestBed.inject(EntitlementsStore);
    const reports = store.has('reports');

    expect(reports()).toBe(false);

    await store.load();

    expect(reports()).toBe(true);
    expect(store.has('priority-support')()).toBe(false);
  });

  it('limit(key) reports the plan number', async () => {
    const store = TestBed.inject(EntitlementsStore);

    await store.load();

    expect(store.limit('sessions')()).toBe(10);
  });

  it('limit(key) is null when the plan in force carries no such limit', async () => {
    getEntitlements.mockReturnValue(of(FREE));
    const store = TestBed.inject(EntitlementsStore);

    await store.load();

    expect(store.limit('sessions')()).toBeNull();
  });

  it('reload() always re-fetches, so an entitlements push is not swallowed', async () => {
    const store = TestBed.inject(EntitlementsStore);

    await store.load();

    getEntitlements.mockReturnValue(of(FREE));
    await store.reload();

    expect(getEntitlements).toHaveBeenCalledTimes(2);
    expect(store.planKey()).toBe('free');
    expect(store.has('reports')()).toBe(false);
  });

  it('clear() drops the mirror so a previous session cannot leak into the next', async () => {
    const store = TestBed.inject(EntitlementsStore);

    await store.load();

    store.clear();

    expect(store.loaded()).toBe(false);
    expect(store.planKey()).toBeNull();
    expect(store.capabilities()).toEqual([]);
    expect(store.limits()).toEqual({});
  });
});
