import { computed, inject, Injectable } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { BreakpointObserver, Breakpoints } from '@angular/cdk/layout';
import { map } from 'rxjs';

// The CDK ends the tablet at 840px in portrait but at 1280px in landscape. A
// wide table needs 1280px in either orientation.
const PORTRAIT_BELOW_DESKTOP =
  '(min-width: 840px) and (max-width: 1279.98px) and (orientation: portrait)';

/**
 * Single source of truth for responsive breakpoints across the client.
 *
 * Components and services should prefer these signals over hand-rolled
 * `BreakpointObserver` wiring or hard-coded media queries, so layout
 * decisions stay consistent and test-friendly.
 */
@Injectable({ providedIn: 'root' })
export class LayoutService {
  readonly #breakpointObserver = inject(BreakpointObserver);

  readonly isHandset = toSignal(
    this.#breakpointObserver
      .observe(Breakpoints.Handset)
      .pipe(map((r) => r.matches)),
    { initialValue: false }
  );

  readonly isTablet = toSignal(
    this.#breakpointObserver
      .observe([Breakpoints.Tablet, PORTRAIT_BELOW_DESKTOP])
      .pipe(map((r) => r.matches)),
    { initialValue: false }
  );

  readonly isWeb = computed(() => !this.isHandset() && !this.isTablet());
}
