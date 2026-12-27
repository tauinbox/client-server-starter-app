import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideNoopMaterialAnimations } from '../../../../../../test-utils/material-animations';
import { signal } from '@angular/core';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NEVER, of } from 'rxjs';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { TranslocoTestingModuleWithLangs } from '../../../../../../test-utils/transloco-testing';

import { ResourceFormDialogComponent } from './resource-form-dialog.component';
import type { ResourceFormDialogData } from './resource-form-dialog.component';
import { ResourcesStore } from '../../../store/resources.store';
import { NotifyService } from '@core/services/notify.service';
import type { ResourceResponse } from '@app/shared/types';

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

describe('ResourceFormDialogComponent', () => {
  let component: ResourceFormDialogComponent;
  let fixture: ComponentFixture<ResourceFormDialogComponent>;
  let dialogRefMock: { close: ReturnType<typeof vi.fn> };
  let resourcesStoreMock: {
    resources: ReturnType<typeof signal<ResourceResponse[]>>;
    loading: ReturnType<typeof signal<boolean>>;
    load: ReturnType<typeof vi.fn>;
    updateResource: ReturnType<typeof vi.fn>;
  };
  let notifyMock: {
    success: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
    info: ReturnType<typeof vi.fn>;
    warn: ReturnType<typeof vi.fn>;
  };

  function createComponent(
    data: ResourceFormDialogData = { resource: mockResource }
  ): void {
    dialogRefMock = { close: vi.fn() };

    TestBed.configureTestingModule({
      imports: [ResourceFormDialogComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideNoopMaterialAnimations(),
        { provide: MatDialogRef, useValue: dialogRefMock },
        { provide: MAT_DIALOG_DATA, useValue: data },
        { provide: ResourcesStore, useValue: resourcesStoreMock },
        { provide: NotifyService, useValue: notifyMock }
      ]
    });

    fixture = TestBed.createComponent(ResourceFormDialogComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  }

  function patchForm(
    patch: Partial<ReturnType<ResourceFormDialogComponent['resourceModel']>>
  ): void {
    component.resourceModel.update((m) => ({ ...m, ...patch }));
  }

  beforeEach(() => {
    TestBed.resetTestingModule();
    resourcesStoreMock = {
      resources: signal([mockResource]),
      loading: signal(false),
      load: vi.fn(),
      updateResource: vi.fn().mockReturnValue(of(mockResource))
    };
    notifyMock = {
      success: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn()
    };
  });

  it('renders "Edit resource" title', () => {
    createComponent();
    const title = fixture.nativeElement.querySelector('[mat-dialog-title]');

    expect(title?.textContent?.trim()).toBe('Edit resource');
  });

  it('pre-fills model with resource displayName and description', () => {
    createComponent();
    expect(component.resourceModel().displayName).toBe('Users');
    expect(component.resourceModel().description).toBe('User management');
  });

  it('pre-fills description as empty string when resource description is null', () => {
    createComponent({ resource: { ...mockResource, description: null } });
    expect(component.resourceModel().description).toBe('');
  });

  it('disables Save button when form is pristine', () => {
    createComponent();
    const saveBtn = fixture.nativeElement.querySelector(
      'button[matButton="filled"]'
    );

    expect(saveBtn?.disabled).toBe(true);
  });

  it('enables Save button when model changes and form is valid', () => {
    createComponent();
    patchForm({
      displayName: 'Updated Name',
      description: 'User management'
    });
    TestBed.tick();
    fixture.detectChanges();
    const saveBtn = fixture.nativeElement.querySelector(
      'button[matButton="filled"]'
    );

    expect(saveBtn?.disabled).toBe(false);
  });

  it('disables Save button when displayName is empty (required)', () => {
    createComponent();
    patchForm({
      displayName: '',
      description: 'User management'
    });
    TestBed.tick();
    fixture.detectChanges();
    const saveBtn = fixture.nativeElement.querySelector(
      'button[matButton="filled"]'
    );

    expect(saveBtn?.disabled).toBe(true);
  });

  it('reports one required error for an empty displayName', async () => {
    createComponent();
    patchForm({ displayName: '', description: '' });
    await fixture.whenStable();

    expect(
      component.resourceForm
        .displayName()
        .errors()
        .map((e) => e.kind)
    ).toEqual(['required']);
  });

  it('refuses a displayName of spaces only and sends nothing', async () => {
    createComponent();
    patchForm({
      displayName: '   ',
      description: 'User management'
    });
    await fixture.whenStable();
    fixture.detectChanges();
    const saveBtn = fixture.nativeElement.querySelector(
      'button[matButton="filled"]'
    );

    component.submit();

    expect(saveBtn?.disabled).toBe(true);
    expect(
      component.resourceForm
        .displayName()
        .errors()
        .map((e) => e.kind)
    ).toEqual(['required']);
    expect(resourcesStoreMock.updateResource).not.toHaveBeenCalled();
  });

  it('disables Save button when displayName exceeds 100 chars (maxlength)', () => {
    createComponent();
    patchForm({
      displayName: 'a'.repeat(101),
      description: 'User management'
    });
    TestBed.tick();
    fixture.detectChanges();
    const saveBtn = fixture.nativeElement.querySelector(
      'button[matButton="filled"]'
    );

    expect(saveBtn?.disabled).toBe(true);
  });

  it('calls store.updateResource with trimmed values on submit', () => {
    createComponent();
    patchForm({
      displayName: '  Updated  ',
      description: '  A desc  '
    });
    TestBed.tick();
    fixture.detectChanges();

    component.submit();

    expect(resourcesStoreMock.updateResource).toHaveBeenCalledWith('res-1', {
      displayName: 'Updated',
      description: 'A desc',
      allowedActionNames: null
    });
    expect(dialogRefMock.close).toHaveBeenCalledWith(true);
  });

  it('submits a change, and only a change, with the submit event of the form', async () => {
    createComponent();
    await fixture.whenStable();
    const formEl: HTMLFormElement = fixture.nativeElement.querySelector('form');
    const pressEnter = async (): Promise<Event> => {
      const event = new Event('submit', { cancelable: true });

      formEl.dispatchEvent(event);
      await fixture.whenStable();

      return event;
    };

    expect((await pressEnter()).defaultPrevented).toBe(true);
    expect(resourcesStoreMock.updateResource).not.toHaveBeenCalled();

    patchForm({
      displayName: 'Updated',
      description: 'User management'
    });
    await fixture.whenStable();
    await pressEnter();

    expect(resourcesStoreMock.updateResource).toHaveBeenCalledTimes(1);
  });

  it('sends one update when Save is pressed again while it runs', async () => {
    resourcesStoreMock.updateResource.mockReturnValue(NEVER);
    createComponent();
    patchForm({
      displayName: 'Updated',
      description: 'User management'
    });
    await fixture.whenStable();
    const saveBtn: HTMLButtonElement = fixture.nativeElement.querySelector(
      'button[matButton="filled"]'
    );

    saveBtn.click();
    await fixture.whenStable();
    saveBtn.click();
    await fixture.whenStable();

    expect(resourcesStoreMock.updateResource).toHaveBeenCalledTimes(1);
    expect(saveBtn.disabled).toBe(false);
    expect(saveBtn.getAttribute('aria-busy')).toBe('true');
  });

  it('passes null description when trimmed value is empty on submit', () => {
    createComponent();
    patchForm({
      displayName: 'Name',
      description: '   '
    });
    TestBed.tick();

    component.submit();

    expect(resourcesStoreMock.updateResource).toHaveBeenCalledWith(
      'res-1',
      expect.objectContaining({ description: null })
    );
  });

  it('calls dialogRef.close with no argument on cancel', () => {
    createComponent();
    component.cancel();
    expect(dialogRefMock.close).toHaveBeenCalledWith();
  });

  describe('allowed actions', () => {
    function customToggle(): HTMLButtonElement {
      return fixture.nativeElement.querySelector('button[role="switch"]');
    }

    it('offers exactly the actions the resource declares, translated', () => {
      createComponent({
        resource: { ...mockResource, allowedActionNames: ['create'] }
      });

      const labels = Array.from(
        fixture.nativeElement.querySelectorAll(
          'mat-checkbox'
        ) as NodeListOf<Element>
      ).map((el) => el.textContent?.trim());

      expect(labels).toEqual(['Create', 'Read', 'Update', 'Delete', 'Search']);
    });

    it('lists the declared actions while no narrowing is set', () => {
      createComponent();

      expect(fixture.nativeElement.textContent).toContain(
        'Create, Read, Update, Delete, Search'
      );
    });

    async function press(control: HTMLElement): Promise<void> {
      control.click();
      await fixture.whenStable();
    }

    function checkboxes(): HTMLInputElement[] {
      return Array.from(
        fixture.nativeElement.querySelectorAll('mat-checkbox input')
      );
    }

    function saveDisabled(): boolean {
      return fixture.nativeElement.querySelector('button[matButton="filled"]')
        .disabled;
    }

    it('leaves nothing to save when custom mode is left again', async () => {
      createComponent();

      await press(customToggle());
      await press(checkboxes()[3]);
      expect(saveDisabled()).toBe(false);

      await press(customToggle());
      expect(saveDisabled()).toBe(true);

      await press(customToggle());
      expect(checkboxes().map(({ checked }) => checked)).toEqual(
        mockResource.actionNames.map(() => true)
      );
    });

    it('counts a stored action as a change until it is put back', async () => {
      createComponent({
        resource: { ...mockResource, allowedActionNames: ['read', 'create'] }
      });
      await fixture.whenStable();
      expect(checkboxes().map(({ checked }) => checked)).toEqual([
        true,
        true,
        false,
        false,
        false
      ]);
      expect(saveDisabled()).toBe(true);

      await press(checkboxes()[0]);
      expect(saveDisabled()).toBe(false);
      await press(checkboxes()[0]);
      expect(saveDisabled()).toBe(true);

      await press(customToggle());
      expect(saveDisabled()).toBe(false);
    });

    it('keeps the stored order and an action that the code no longer checks', () => {
      const stored = ['update', 'retired', 'create'];

      createComponent({
        resource: { ...mockResource, allowedActionNames: stored }
      });
      patchForm({ displayName: 'Updated' });
      component.submit();

      expect(resourcesStoreMock.updateResource).toHaveBeenCalledWith(
        'res-1',
        expect.objectContaining({ allowedActionNames: stored })
      );
    });

    it('seeds custom mode from every declared action', async () => {
      createComponent();

      await press(customToggle());
      await press(checkboxes()[3]);
      component.submit();

      expect(resourcesStoreMock.updateResource).toHaveBeenCalledWith(
        'res-1',
        expect.objectContaining({
          allowedActionNames: ['create', 'read', 'update', 'search']
        })
      );
    });
  });

  it('does not call store.updateResource when form is invalid on submit', () => {
    createComponent();
    patchForm({
      displayName: '',
      description: ''
    });
    TestBed.tick();

    component.submit();

    expect(resourcesStoreMock.updateResource).not.toHaveBeenCalled();
    expect(dialogRefMock.close).not.toHaveBeenCalled();
  });
});
