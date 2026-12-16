import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
  untracked
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NgTemplateOutlet } from '@angular/common';
import {
  NavigationEnd,
  Router,
  RouterLink,
  RouterLinkActive
} from '@angular/router';
import {
  CdkConnectedOverlay,
  CdkOverlayOrigin,
  type ConnectedPosition
} from '@angular/cdk/overlay';
import { MatIconButton } from '@angular/material/button';
import { MatRippleModule } from '@angular/material/core';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslocoDirective } from '@jsverse/transloco';
import { filter, map } from 'rxjs';
import { SidenavStateService } from '@core/services/sidenav-state.service';
import { AuthStore } from '@features/auth/store/auth.store';
import { withoutQuery } from '@app/shared/utils/error-grouping';
import { AppRouteSegmentEnum } from '../../../app.route-segment.enum';

// A short open delay keeps a pointer that crosses the menu from opening every
// panel on its way; the close delay lets it cross the gap to a panel.
const FLYOUT_OPEN_DELAY_MS = 120;
const FLYOUT_CLOSE_DELAY_MS = 200;

const FLYOUT_POSITIONS: ConnectedPosition[] = [
  {
    originX: 'end',
    originY: 'top',
    overlayX: 'start',
    overlayY: 'top',
    offsetX: 8
  },
  {
    originX: 'end',
    originY: 'bottom',
    overlayX: 'start',
    overlayY: 'bottom',
    offsetX: 8
  }
];

type EntryKey = {
  /** 0 for a link of the rail, 1 for a page, 2 for a tab. */
  depth: number;
  route: string;
};

@Component({
  selector: 'nxs-sidenav',
  imports: [
    NgTemplateOutlet,
    RouterLink,
    RouterLinkActive,
    CdkConnectedOverlay,
    CdkOverlayOrigin,
    MatRippleModule,
    MatIconButton,
    MatIconModule,
    MatTooltipModule,
    TranslocoDirective
  ],
  templateUrl: './sidenav.component.html',
  styleUrl: './sidenav.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SidenavComponent {
  protected readonly sidenavState = inject(SidenavStateService);
  protected readonly authStore = inject(AuthStore);
  protected readonly routes = AppRouteSegmentEnum;
  protected readonly flyoutPositions = FLYOUT_POSITIONS;

  /**
   * Subpages are listed under their link as a tree in the wide rail and the
   * handset drawer; the narrow rail has no room and opens them in panels.
   */
  protected readonly childrenInline = computed(
    () => this.sidenavState.isWide() || this.sidenavState.isMobile()
  );

  /** The routes of the open panels of the narrow rail, by depth. */
  protected readonly openTrail = signal<readonly string[]>([]);

  readonly #router = inject(Router);
  readonly #currentPath = toSignal(
    this.#router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map(({ urlAfterRedirects }) => withoutQuery(urlAfterRedirects))
    ),
    { initialValue: withoutQuery(this.#router.url) }
  );

  /** A branch that the user opened or closed in the tree, by route. */
  readonly #toggled = signal<Readonly<Record<string, boolean>>>({});

  #timer: ReturnType<typeof setTimeout> | undefined;
  #keepClosedOnFocus = false;

  constructor() {
    effect(() => {
      this.childrenInline();
      untracked(() => this.closeFlyouts());
    });
    inject(DestroyRef).onDestroy(() => clearTimeout(this.#timer));
  }

  protected isOpen({ depth, route }: EntryKey): boolean {
    return this.openTrail()[depth] === route;
  }

  protected flyoutId(route: string): string {
    return `nav-flyout${route.replaceAll('/', '-')}`;
  }

  /** A branch of the tree is open when the user opened it or a page in it shows. */
  protected isExpanded(route: string): boolean {
    const path = this.#currentPath();

    return (
      this.#toggled()[route] ?? (path === route || path.startsWith(`${route}/`))
    );
  }

  protected toggle(route: string): void {
    const open = this.isExpanded(route);

    this.#toggled.update((toggled) => ({ ...toggled, [route]: !open }));
  }

  protected pointerEnter(key: EntryKey, branch: boolean): void {
    clearTimeout(this.#timer);
    const target = this.#trailFor(key, branch);

    if (target.join('\n') === this.openTrail().join('\n')) return;

    this.#timer = setTimeout(
      () => this.openTrail.set(target),
      FLYOUT_OPEN_DELAY_MS
    );
  }

  protected pointerLeave(): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.closeFlyouts(), FLYOUT_CLOSE_DELAY_MS);
  }

  protected focusIn(key: EntryKey, branch: boolean): void {
    clearTimeout(this.#timer);

    if (this.#keepClosedOnFocus) {
      this.#keepClosedOnFocus = false;

      return;
    }

    this.openTrail.set(this.#trailFor(key, branch));
  }

  // The panels are rendered inline, inside the entry of their link, so a focus
  // move between a link and its panels stays inside the top entry.
  protected focusOut({ relatedTarget }: FocusEvent, entry: HTMLElement): void {
    if (relatedTarget instanceof Node && entry.contains(relatedTarget)) return;

    this.closeFlyouts();
  }

  /**
   * Escape closes the panel of the nearest open entry and gives the focus
   * back to its link; the next Escape closes the panel above it.
   */
  protected escape(
    event: Event,
    { link, ...key }: EntryKey & { link: HTMLElement }
  ): void {
    if (!this.isOpen(key)) return;

    event.stopPropagation();
    clearTimeout(this.#timer);
    this.openTrail.update((trail) => trail.slice(0, key.depth));

    if (link.ownerDocument.activeElement !== link) {
      this.#keepClosedOnFocus = true;
      link.focus();
    }
  }

  protected closeFlyouts(): void {
    clearTimeout(this.#timer);
    this.openTrail.set([]);
  }

  // A branch opens its own panel and closes the panels of its siblings; a
  // leaf only closes them.
  #trailFor({ depth, route }: EntryKey, branch: boolean): readonly string[] {
    const above = this.openTrail().slice(0, depth);

    return branch ? [...above, route] : above;
  }
}
