import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  output
} from '@angular/core';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';
import { TranslocoDirective } from '@jsverse/transloco';
import { LayoutService } from '@core/services/layout.service';

/**
 * Clears the search and every filter of a list page. It sits in the card
 * header, before the create action, and shows only while a filter is active.
 * On a handset it is an icon, because a label does not fit beside the title.
 */
@Component({
  selector: 'nxs-reset-filters-button',
  imports: [MatButton, MatIconButton, MatIcon, MatTooltip, TranslocoDirective],
  templateUrl: './reset-filters-button.component.html',
  styleUrl: './reset-filters-button.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ResetFiltersButtonComponent {
  protected readonly layout = inject(LayoutService);

  /** `hasActiveFilters()` of the list store. */
  readonly active = input.required<boolean>();

  readonly pressed = output<void>();
}
