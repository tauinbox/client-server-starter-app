import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { ErrorKeys } from '@app/shared/constants';
import { MatDialogRef, MAT_DIALOG_DATA } from '@angular/material/dialog';
import { provideNoopMaterialAnimations } from '../../../../../../test-utils/material-animations';
import { NEVER, of, throwError } from 'rxjs';
import type { RoleAdminResponse } from '@app/shared/types';
import { TranslocoTestingModuleWithLangs } from '../../../../../../test-utils/transloco-testing';
import { KeyboardShortcutsService } from '@core/services/keyboard-shortcuts.service';
import { RolesStore } from '../../../store/roles.store';
import type { RoleFormDialogData } from './role-form-dialog.component';
import { RoleFormDialogComponent } from './role-form-dialog.component';

describe('RoleFormDialogComponent', () => {
  const role: RoleAdminResponse = {
    id: 'role-1',
    name: 'editor',
    description: null,
    isSystem: false,
    isSuper: false,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z'
  };

  let closeSpy: ReturnType<typeof vi.fn>;
  let storeMock: {
    createRole: ReturnType<typeof vi.fn>;
    updateRole: ReturnType<typeof vi.fn>;
  };

  async function setup(
    data: RoleFormDialogData
  ): Promise<ComponentFixture<RoleFormDialogComponent>> {
    closeSpy = vi.fn();
    storeMock = {
      createRole: vi.fn((dto: object) => of({ ...role, ...dto, id: 'new' })),
      updateRole: vi.fn((id: string, dto: object) => of({ ...role, ...dto }))
    };
    await TestBed.configureTestingModule({
      imports: [RoleFormDialogComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideNoopMaterialAnimations(),
        { provide: MAT_DIALOG_DATA, useValue: data },
        { provide: MatDialogRef, useValue: { close: closeSpy } },
        { provide: RolesStore, useValue: storeMock },
        {
          provide: KeyboardShortcutsService,
          useValue: { registerSave: vi.fn(() => () => undefined) }
        }
      ]
    }).compileComponents();
    const fixture = TestBed.createComponent(RoleFormDialogComponent);

    fixture.detectChanges();
    await fixture.whenStable();

    return fixture;
  }

  it('creates the role and closes with the saved role', async () => {
    const fixture = await setup({});
    const cmp = fixture.componentInstance;

    cmp.roleModel.set({ name: ' auditor ', description: '' });
    await fixture.whenStable();

    cmp.submit();

    expect(storeMock.createRole).toHaveBeenCalledExactlyOnceWith({
      name: 'auditor',
      description: null
    });
    expect(closeSpy).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: 'new', name: 'auditor' })
    );
  });

  it('sends one request when Create is pressed again while it runs', async () => {
    const fixture = await setup({});

    storeMock.createRole.mockReturnValue(NEVER);
    fixture.componentInstance.roleModel.set({
      name: 'auditor',
      description: ''
    });
    await fixture.whenStable();
    const createBtn: HTMLButtonElement = fixture.nativeElement.querySelector(
      'button[matButton="filled"]'
    );

    createBtn.click();
    await fixture.whenStable();
    createBtn.click();
    await fixture.whenStable();

    expect(storeMock.createRole).toHaveBeenCalledTimes(1);
    expect(createBtn.disabled).toBe(false);
    expect(createBtn.getAttribute('aria-busy')).toBe('true');
  });

  it('keeps the dialog open with the input and shows a taken name on its field', async () => {
    const fixture = await setup({ role });

    storeMock.updateRole.mockReturnValue(
      throwError(
        () =>
          new HttpErrorResponse({
            status: 400,
            error: {
              message: 'Role with this name already exists',
              errorKey: ErrorKeys.ROLES.NAME_EXISTS
            }
          })
      )
    );
    const cmp = fixture.componentInstance;

    cmp.roleModel.set({ name: 'moderator', description: 'edits content' });
    await fixture.whenStable();

    cmp.submit();
    await fixture.whenStable();

    expect(storeMock.updateRole).toHaveBeenCalledWith('role-1', {
      name: 'moderator',
      description: 'edits content'
    });
    expect(closeSpy).not.toHaveBeenCalled();
    expect(cmp.roleModel()).toEqual({
      name: 'moderator',
      description: 'edits content'
    });
    const host = fixture.nativeElement as HTMLElement;

    expect(host.querySelector('mat-error')?.textContent?.trim()).toBe(
      'Role with this name already exists'
    );
    expect(host.querySelector('.form-error')).toBeNull();

    cmp.roleModel.update((model) => ({ ...model, name: 'moderators' }));
    await fixture.whenStable();

    const save = host.querySelector<HTMLButtonElement>(
      'mat-dialog-actions button[matButton="filled"]'
    );

    expect(save?.disabled).toBe(false);
  });

  it('refuses a name of spaces only and sends nothing', async () => {
    const fixture = await setup({});
    const cmp = fixture.componentInstance;

    cmp.roleModel.set({ name: '   ', description: '' });
    await fixture.whenStable();

    cmp.submit();

    expect(
      cmp.roleForm
        .name()
        .errors()
        .map((e) => e.kind)
    ).toEqual(['required']);
    expect(storeMock.createRole).not.toHaveBeenCalled();
  });

  it('sends nothing when the form is unchanged', async () => {
    const fixture = await setup({ role });

    fixture.componentInstance.submit();

    expect(storeMock.updateRole).not.toHaveBeenCalled();
    expect(closeSpy).not.toHaveBeenCalled();
  });

  it('submits a change, and only a change, with the submit event of the form', async () => {
    const fixture = await setup({ role });
    const formEl: HTMLFormElement = fixture.nativeElement.querySelector('form');
    const pressEnter = async (): Promise<Event> => {
      const event = new Event('submit', { cancelable: true });

      formEl.dispatchEvent(event);
      await fixture.whenStable();

      return event;
    };

    expect((await pressEnter()).defaultPrevented).toBe(true);
    expect(storeMock.updateRole).not.toHaveBeenCalled();

    fixture.componentInstance.roleModel.set({
      name: 'moderator',
      description: ''
    });
    await fixture.whenStable();
    await pressEnter();

    expect(storeMock.updateRole).toHaveBeenCalledExactlyOnceWith('role-1', {
      name: 'moderator',
      description: null
    });
  });

  it.each([
    [true, 'Close'],
    [false, 'Cancel']
  ])(
    'with isSystem: %s the dismiss button says %s',
    async (isSystem, label) => {
      const fixture = await setup({ role: { ...role, isSystem } });
      const button: HTMLElement = fixture.nativeElement.querySelector(
        'mat-dialog-actions button'
      );

      expect(button.textContent?.trim()).toBe(label);
    }
  );

  it.each([true, false])(
    'with isSystem: %s both fields have the same readonly state',
    async (isSystem) => {
      const fixture = await setup({ role: { ...role, isSystem } });
      const host = fixture.nativeElement as HTMLElement;

      expect(host.querySelector('input')?.readOnly).toBe(isSystem);
      expect(host.querySelector('textarea')?.readOnly).toBe(isSystem);
    }
  );

  it('sends nothing for a system role', async () => {
    const fixture = await setup({ role: { ...role, isSystem: true } });

    fixture.componentInstance.submit();

    expect(storeMock.updateRole).not.toHaveBeenCalled();
  });
});
