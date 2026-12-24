import {
  ChangeDetectionStrategy,
  Component,
  input,
  output
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { TranslocoDirective } from '@jsverse/transloco';

/**
 * What a list page shows when it has no row. After a failed load it says so and
 * offers a retry; with active filters it says that no row matches them; without
 * filters it shows `message`, "No <entities> yet".
 */
@Component({
  selector: 'nxs-list-empty',
  imports: [MatButton, MatIcon, TranslocoDirective],
  templateUrl: './list-empty.component.html',
  styleUrl: './list-empty.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ListEmptyComponent {
  readonly icon = input.required<string>();

  /** The translated text for a list that has no rows yet. */
  readonly message = input.required<string>();

  /** Required, so that no page shows a failed load as an empty list. */
  readonly failed = input.required<boolean>();

  readonly filtered = input(false);

  readonly retry = output();
}
