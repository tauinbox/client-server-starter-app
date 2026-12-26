import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopMaterialAnimations } from '../../../../test-utils/material-animations';
import { TranslocoTestingModuleWithLangs } from '../../../../test-utils/transloco-testing';

import {
  ConfirmDialogComponent,
  isDangerConfirm
} from './confirm-dialog.component';
import type { ConfirmDialogData } from './confirm-dialog.component';

const mockDialogData: ConfirmDialogData = {
  title: 'Confirm Delete',
  message: 'Are you sure you want to delete this item?',
  confirmButton: 'Delete',
  cancelButton: 'Cancel',
  icon: 'warning'
};

describe('isDangerConfirm', () => {
  it.each([
    ['warning', true],
    ['error_outline', true],
    ['logout', false],
    [undefined, false]
  ])('icon %s gives %s', (icon, danger) => {
    expect(isDangerConfirm({ ...mockDialogData, icon })).toBe(danger);
  });
});

describe('ConfirmDialogComponent', () => {
  let fixture: ComponentFixture<ConfirmDialogComponent>;
  let dialogRefMock: { close: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    dialogRefMock = { close: vi.fn() };

    await TestBed.configureTestingModule({
      imports: [ConfirmDialogComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideNoopMaterialAnimations(),
        { provide: MatDialogRef, useValue: dialogRefMock },
        { provide: MAT_DIALOG_DATA, useValue: mockDialogData }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(ConfirmDialogComponent);
    fixture.detectChanges();
  });

  describe('data binding', () => {
    it('shows the icon, the title, the message and both button labels', () => {
      const el = fixture.nativeElement as HTMLElement;
      const text = (selector: string) =>
        Array.from(el.querySelectorAll(selector), (node) =>
          node.textContent?.trim()
        );

      expect(text('mat-icon')).toEqual(['warning']);
      expect(text('h2')).toEqual([mockDialogData.title]);
      expect(text('p')).toEqual([mockDialogData.message]);
      expect(text('button')).toEqual(['Cancel', 'Delete']);
    });

    it('shows no icon when the data has none', async () => {
      await TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [ConfirmDialogComponent, TranslocoTestingModuleWithLangs],
        providers: [
          provideNoopMaterialAnimations(),
          { provide: MatDialogRef, useValue: { close: vi.fn() } },
          {
            provide: MAT_DIALOG_DATA,
            useValue: {
              title: 'Title',
              message: 'Message',
              confirmButton: 'Yes',
              cancelButton: 'No'
            } satisfies ConfirmDialogData
          }
        ]
      }).compileComponents();

      const noIconFixture = TestBed.createComponent(ConfirmDialogComponent);

      noIconFixture.detectChanges();
      expect(
        (noIconFixture.nativeElement as HTMLElement).querySelector('mat-icon')
      ).toBeNull();
    });
  });
});
