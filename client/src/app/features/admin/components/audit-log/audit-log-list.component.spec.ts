import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of } from 'rxjs';
import type { AuditLogResponse } from '@app/shared/types';
import { provideNoopMaterialAnimations } from '../../../../../test-utils/material-animations';
import { TranslocoTestingModuleWithLangs } from '../../../../../test-utils/transloco-testing';
import { LayoutService } from '@core/services/layout.service';
import { NotifyService } from '@core/services/notify.service';
import { AuditLogAdminService } from '../../services/audit-log-admin.service';
import { AuditLogStore } from '../../store/audit-log.store';
import { AuditLogListComponent } from './audit-log-list.component';

const entry: AuditLogResponse = {
  id: 'log-1',
  action: 'ROLE_CREATE',
  actorId: 'user-1',
  actorEmail: 'admin@example.com',
  targetId: 'role-1',
  targetType: 'Role',
  details: { name: 'auditor' },
  ipAddress: '203.0.113.7',
  requestId: 'req-1',
  createdAt: '2026-12-01T10:00:00.000Z'
};

const systemEntry: AuditLogResponse = {
  ...entry,
  id: 'log-2',
  action: 'USER_DELETE',
  actorId: null,
  actorEmail: null,
  details: null
};

describe('AuditLogListComponent', () => {
  let list: ReturnType<typeof vi.fn>;
  let handset: ReturnType<typeof signal<boolean>>;

  beforeEach(async () => {
    list = vi.fn().mockReturnValue(
      of({
        data: [entry, systemEntry],
        meta: { nextCursor: null, hasMore: false, limit: 20 }
      })
    );
    handset = signal(false);

    await TestBed.configureTestingModule({
      imports: [AuditLogListComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideNoopMaterialAnimations(),
        provideRouter([]),
        AuditLogStore,
        { provide: AuditLogAdminService, useValue: { list } },
        { provide: NotifyService, useValue: { error: vi.fn() } },
        {
          provide: LayoutService,
          useValue: {
            isHandset: handset,
            isTablet: signal(false),
            isWeb: signal(true)
          }
        }
      ]
    }).compileComponents();
  });

  async function render() {
    const fixture = TestBed.createComponent(AuditLogListComponent);

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    return { fixture, host: fixture.nativeElement as HTMLElement };
  }

  it('shows one row per entry, and the system for an entry with no actor', async () => {
    const { host } = await render();
    const rows = host.querySelectorAll('table tbody tr:not(.audit-detail-row)');

    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('ROLE_CREATE');
    expect(rows[0]?.textContent).toContain('admin@example.com');
    expect(rows[1]?.textContent).toContain('System');
  });

  it('opens and closes the details of a row', async () => {
    const { fixture, host } = await render();
    const [toggle] = host.querySelectorAll<HTMLButtonElement>(
      'button[aria-expanded]'
    );

    toggle?.click();
    fixture.detectChanges();

    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('.audit-details')?.textContent).toContain(
      '"name": "auditor"'
    );
    expect(host.textContent).toContain('req-1');

    toggle?.click();
    fixture.detectChanges();

    expect(host.querySelector('.audit-details')).toBeNull();
  });

  it('reads the action filter and the sort from the address', async () => {
    await TestBed.inject(Router).navigateByUrl(
      '/?audit.action=ROLE_CREATE&audit.sortOrder=asc&audit.junk=1'
    );

    await render();

    expect(list.mock.calls).toEqual([
      [
        { cursor: null, limit: 20, sortBy: 'createdAt', sortOrder: 'asc' },
        { action: 'ROLE_CREATE' }
      ]
    ]);
    expect(TestBed.inject(Router).url).toBe(
      '/?audit.action=ROLE_CREATE&audit.sortOrder=asc'
    );
  });

  it('shows a card per entry on a handset', async () => {
    handset.set(true);

    const { host } = await render();

    expect(host.querySelector('table')).toBeNull();
    expect(host.querySelectorAll('.audit-card')).toHaveLength(2);
  });
});
