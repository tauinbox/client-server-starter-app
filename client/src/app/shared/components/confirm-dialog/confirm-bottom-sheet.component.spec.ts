import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import {
  MAT_BOTTOM_SHEET_DATA,
  MatBottomSheetRef
} from '@angular/material/bottom-sheet';
import { provideNoopMaterialAnimations } from '../../../../test-utils/material-animations';
import { TranslocoTestingModuleWithLangs } from '../../../../test-utils/transloco-testing';

import { ConfirmBottomSheetComponent } from './confirm-bottom-sheet.component';
import type { ConfirmDialogData } from './confirm-dialog.component';

const mockData: ConfirmDialogData = {
  title: 'Confirm Delete',
  message: 'Are you sure you want to delete this item?',
  confirmButton: 'Delete',
  cancelButton: 'Cancel',
  icon: 'warning'
};

describe('ConfirmBottomSheetComponent', () => {
  let component: ConfirmBottomSheetComponent;
  let fixture: ComponentFixture<ConfirmBottomSheetComponent>;
  let bottomSheetRefMock: { dismiss: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    bottomSheetRefMock = { dismiss: vi.fn() };

    await TestBed.configureTestingModule({
      imports: [ConfirmBottomSheetComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideNoopMaterialAnimations(),
        { provide: MatBottomSheetRef, useValue: bottomSheetRefMock },
        { provide: MAT_BOTTOM_SHEET_DATA, useValue: mockData }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(ConfirmBottomSheetComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('shows the icon, the title, the message and both button labels', () => {
    const el = fixture.nativeElement as HTMLElement;
    const text = (selector: string) =>
      Array.from(el.querySelectorAll(selector), (node) =>
        node.textContent?.trim()
      );

    expect(text('mat-icon')).toEqual(['warning']);
    expect(text('h2')).toEqual([mockData.title]);
    expect(text('p')).toEqual([mockData.message]);
    expect(text('button')).toEqual(['Cancel', 'Delete']);
  });

  it('marks the icon and the button of a destructive confirmation', () => {
    const el = fixture.nativeElement as HTMLElement;

    expect(el.querySelector('mat-icon.danger')).not.toBeNull();
    expect(el.querySelector('button.app-btn-danger')).not.toBeNull();
  });

  it('should dismiss with false on cancel', () => {
    component.cancel();
    expect(bottomSheetRefMock.dismiss).toHaveBeenCalledWith(false);
  });

  it('should dismiss with true on confirm', () => {
    component.confirm();
    expect(bottomSheetRefMock.dismiss).toHaveBeenCalledWith(true);
  });
});
