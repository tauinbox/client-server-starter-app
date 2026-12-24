import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideNoopMaterialAnimations } from '../../../../../../test-utils/material-animations';
import { signal } from '@angular/core';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { of } from 'rxjs';
import { MatDialog } from '@angular/material/dialog';
import { TranslocoTestingModuleWithLangs } from '../../../../../../test-utils/transloco-testing';

import { ResourceListComponent } from './resource-list.component';
import { ResourcesStore } from '../../../store/resources.store';
import { AuthStore } from '@features/auth/store/auth.store';
import { NotifyService } from '@core/services/notify.service';
import type { ResourceResponse } from '@app/shared/types';
import {
  RESOURCE_LIST_QUERY,
  type ResourceListQuery
} from '@app/shared/constants';
import { provideRouter } from '@angular/router';
import { listUrlStoreMock } from '../../../../../../test-utils/list-store-mock';

const mockResource: ResourceResponse = {
  id: 'res-1',
  name: 'user',
  subject: 'User',
  displayName: 'Users',
  description: 'User management',
  isOrphaned: false,
  isRegistered: true,
  actionNames: ['create', 'read', 'update', 'delete', 'search'],
  conditionalActionNames: ['update'],
  allowedActionNames: null,
  createdAt: '2024-01-01T00:00:00.000Z'
};

describe('ResourceListComponent', () => {
  let component: ResourceListComponent;
  let fixture: ComponentFixture<ResourceListComponent>;

  function createResourcesStoreMock() {
    return {
      ...listUrlStoreMock(RESOURCE_LIST_QUERY, 'resources'),
      loading: signal(false),
      loadFailed: signal(false),
      isLoadingMore: signal(false),
      hasMore: signal(false),
      resources: signal<ResourceResponse[]>([mockResource]),
      filters: signal<ResourceListQuery>({}),
      loadMore: vi.fn(),
      updateResource: vi.fn().mockReturnValue(of({} as ResourceResponse)),
      restoreResource: vi.fn().mockReturnValue(of({} as ResourceResponse))
    };
  }
  let resourcesStoreMock: ReturnType<typeof createResourcesStoreMock>;
  let authStoreMock: { hasPermissions: ReturnType<typeof vi.fn> };
  let dialogMock: { open: ReturnType<typeof vi.fn> };
  let notifyMock: {
    success: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
    info: ReturnType<typeof vi.fn>;
    warn: ReturnType<typeof vi.fn>;
  };

  async function setupComponent(): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [ResourceListComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideNoopMaterialAnimations(),
        provideRouter([]),
        { provide: ResourcesStore, useValue: resourcesStoreMock },
        { provide: AuthStore, useValue: authStoreMock },
        { provide: MatDialog, useValue: dialogMock },
        { provide: NotifyService, useValue: notifyMock }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(ResourceListComponent);
    component = fixture.componentInstance;
  }

  beforeEach(() => {
    resourcesStoreMock = createResourcesStoreMock();
    authStoreMock = { hasPermissions: vi.fn().mockReturnValue(false) };
    dialogMock = { open: vi.fn() };
    notifyMock = {
      success: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn()
    };
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('calls store.load() on init', async () => {
    await setupComponent();
    fixture.detectChanges();
    expect(resourcesStoreMock.load).toHaveBeenCalled();
  });

  it('shows the skeleton while the first page loads', async () => {
    resourcesStoreMock.loading = signal(true);
    resourcesStoreMock.resources = signal([]);
    await setupComponent();
    fixture.detectChanges();

    const skeleton = fixture.nativeElement.querySelector('nxs-list-skeleton');

    expect(skeleton).toBeTruthy();
  });

  it('keeps the rows and shows no skeleton while a loaded list reloads', async () => {
    resourcesStoreMock.loading = signal(true);
    await setupComponent();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('nxs-list-skeleton')).toBeNull();
    expect(
      fixture.nativeElement.querySelectorAll('table[mat-table]').length
    ).toBe(1);
  });

  it('shows resources table when not loading', async () => {
    await setupComponent();
    fixture.detectChanges();

    const tables = fixture.nativeElement.querySelectorAll('table[mat-table]');

    expect(tables.length).toBe(1);
  });

  it('does not show the skeleton when not loading', async () => {
    await setupComponent();
    fixture.detectChanges();

    const skeleton = fixture.nativeElement.querySelector('nxs-list-skeleton');

    expect(skeleton).toBeNull();
  });

  describe('permission-based rendering', () => {
    it('hides Edit resource button when canUpdate is false', async () => {
      authStoreMock.hasPermissions.mockReturnValue(false);
      await setupComponent();
      fixture.detectChanges();

      const editBtns = fixture.nativeElement.querySelectorAll(
        'button[aria-label^="Edit resource"]'
      );

      expect(editBtns.length).toBe(0);
    });

    it('shows Edit resource button when canUpdate is true', async () => {
      authStoreMock.hasPermissions.mockReturnValue(true);
      await setupComponent();
      fixture.detectChanges();

      const editBtns = fixture.nativeElement.querySelectorAll(
        'button[aria-label^="Edit resource"]'
      );

      expect(editBtns.length).toBeGreaterThan(0);
    });

    it('offers edit only on the rows inside a grant scoped to some resources', async () => {
      const otherResource: ResourceResponse = {
        ...mockResource,
        id: 'res-2',
        name: 'role',
        subject: 'Role',
        displayName: 'Roles'
      };

      resourcesStoreMock.resources = signal([mockResource, otherResource]);
      authStoreMock.hasPermissions.mockImplementation(
        (check: { instance?: ResourceResponse }) =>
          check.instance?.id === mockResource.id
      );
      await setupComponent();
      fixture.detectChanges();

      const labels = Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll(
          'button[aria-label^="Edit resource"]'
        )
      ).map((button) => button.getAttribute('aria-label'));

      expect(labels).toEqual(['Edit resource Users']);
    });
  });

  describe('dialog interactions', () => {
    it('opens ResourceFormDialog on edit resource click', async () => {
      authStoreMock.hasPermissions.mockReturnValue(true);
      await setupComponent();
      fixture.detectChanges();

      component.openEditResource(mockResource);

      expect(dialogMock.open).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ data: { resource: mockResource } })
      );
    });
  });
});
