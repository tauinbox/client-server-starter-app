import {
  ChangeDetectionStrategy,
  Component,
  inject,
  linkedSignal
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import {
  MatButtonToggle,
  MatButtonToggleGroup
} from '@angular/material/button-toggle';
import { TranslocoDirective } from '@jsverse/transloco';
import { isDataRegion, type DataRegion } from '@app/shared/constants';
import { SignInRegionService } from '../../services/sign-in-region.service';

const REGION_LABEL_KEYS: Record<DataRegion, string> = {
  intl: 'auth.signInRegion.intl',
  ru: 'auth.signInRegion.ru'
};

/**
 * The region of the account, on a page of a flow with no session. It shows
 * only while the registry lists more than one public region; with one, the
 * flow goes to the home region and the page shows nothing.
 */
@Component({
  selector: 'nxs-sign-in-region',
  imports: [MatButtonToggleGroup, MatButtonToggle, TranslocoDirective],
  templateUrl: './sign-in-region.component.html',
  styleUrl: './sign-in-region.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SignInRegionComponent {
  readonly #service = inject(SignInRegionService);

  protected readonly choice = toSignal(
    this.#service.choice(
      inject(DOCUMENT).defaultView?.navigator.languages ?? []
    ),
    { initialValue: null }
  );

  protected readonly selected = linkedSignal(
    () => this.choice()?.selected ?? null
  );

  protected readonly labelKeys = REGION_LABEL_KEYS;

  protected onChange(region: unknown): void {
    if (!isDataRegion(region)) return;

    this.selected.set(region);
    this.#service.choose(region);
  }
}
