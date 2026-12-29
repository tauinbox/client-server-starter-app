import { DestroyRef, DOCUMENT, inject, Injectable } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { NavigationEnd, Router } from '@angular/router';
import {
  CLIENT_ERROR_LIMITS,
  CLIENT_ERROR_REPEAT_MS,
  CLIENT_ERROR_REPORT_PATH,
  CLIENT_ERROR_REPORTS_PER_PAGE,
  type ErrorBreadcrumbKind
} from '@app/shared/constants';
import type { ClientErrorReport, ErrorBreadcrumb } from '@app/shared/types';
import { BUILD_HASH } from '@environments/version';
import { AuthStore } from '@features/auth/store/auth.store';
import { regionApiOrigin } from '@features/auth/utils/region-api-origin';
import {
  clientErrorReport,
  pathOnly,
  repeatKey,
  reportBatches
} from './client-error-report';

/** The wait after the first report, so that one failure sends one request. */
export const REPORT_FLUSH_DELAY_MS = 2000;

/**
 * The keepalive bodies that the Fetch standard lets a page have in flight
 * together (`inflightKeepaliveBytes`, 64 KiB).
 */
export const KEEPALIVE_BUDGET_BYTES = 64 * 1024;

const encoder = new TextEncoder();

// The element that a click names: its role and test id, and the kind of an
// input, never its text or value.
const CLICK_TARGET =
  'button, a, input, select, textarea, [role], [data-testid]';

function inputKind(input: Element): string {
  return ['type', 'autocomplete']
    .filter((name) => input.hasAttribute(name))
    .map((name) => `[${name}=${input.getAttribute(name)}]`)
    .join('');
}

export type BreadcrumbDetails = {
  status?: number;
  requestId?: string;
};

/**
 * Sends the errors of the browser to error tracking, with the last steps of
 * the user. A failed send is dropped: the reporter never reports itself.
 */
@Injectable({ providedIn: 'root' })
export class ErrorReporterService {
  readonly #document = inject(DOCUMENT);
  readonly #authStore = inject(AuthStore);
  readonly #breadcrumbs: ErrorBreadcrumb[] = [];
  readonly #reported = new WeakSet<object>();
  readonly #lastSent = new Map<string, number>();
  #queue: ClientErrorReport[] = [];
  #sentOnPage = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #keepaliveBytes = 0;

  /** Records the navigations and the clicks, and sends the queue on page hide. */
  start(): void {
    const view = this.#document.defaultView;
    const destroyRef = inject(DestroyRef);
    const subscription = inject(Router).events.subscribe((event) => {
      if (event instanceof NavigationEnd) {
        this.addBreadcrumb('navigation', event.urlAfterRedirects);
      }
    });
    const onClick = (event: Event): void => this.#recordClick(event);
    const onHide = (): void => this.flush();

    this.#document.addEventListener('click', onClick, { capture: true });
    view?.addEventListener('pagehide', onHide);
    destroyRef.onDestroy(() => {
      subscription.unsubscribe();
      this.#document.removeEventListener('click', onClick, { capture: true });
      view?.removeEventListener('pagehide', onHide);
    });
  }

  addBreadcrumb(
    kind: ErrorBreadcrumbKind,
    message: string,
    details: BreadcrumbDetails = {}
  ): void {
    this.#breadcrumbs.push({
      kind,
      at: new Date().toISOString(),
      message: pathOnly(message, CLIENT_ERROR_LIMITS.text),
      ...details
    });

    if (this.#breadcrumbs.length > CLIENT_ERROR_LIMITS.breadcrumbs) {
      this.#breadcrumbs.shift();
    }
  }

  /**
   * Queues an error. An answer of the server is not reported: the server
   * captured its own failure, and the HTTP interceptor reports a failed
   * network call.
   */
  report(error: unknown): void {
    if (error instanceof HttpErrorResponse) return;

    if (typeof error === 'object' && error !== null) {
      if (this.#reported.has(error)) return;

      this.#reported.add(error);
    }

    const view = this.#document.defaultView;

    this.#enqueue(
      clientErrorReport(error, {
        origin: view?.location.origin ?? '',
        page: view?.location.pathname ?? '',
        breadcrumbs: [...this.#breadcrumbs],
        release: BUILD_HASH,
        occurredAt: new Date().toISOString(),
        windowWidth: view?.innerWidth ?? 0,
        windowHeight: view?.innerHeight ?? 0,
        language: view?.navigator.language ?? '',
        online: view?.navigator.onLine ?? true
      })
    );
  }

  /** Sends the queue now. */
  flush(): void {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }

    const reports = this.#queue;

    this.#queue = [];

    for (const batch of reportBatches(reports)) {
      this.#send(JSON.stringify({ reports: batch }));
    }
  }

  #enqueue(report: ClientErrorReport): void {
    const now = Date.now();
    const key = repeatKey(report);
    const last = this.#lastSent.get(key);

    if (this.#sentOnPage >= CLIENT_ERROR_REPORTS_PER_PAGE) return;

    if (last !== undefined && now - last < CLIENT_ERROR_REPEAT_MS) return;

    this.#lastSent.set(key, now);
    this.#sentOnPage += 1;
    this.#queue.push(report);
    this.#timer ??= setTimeout(() => this.flush(), REPORT_FLUSH_DELAY_MS);
  }

  #recordClick(event: Event): void {
    const { target } = event;

    if (!(target instanceof Element)) return;

    const element = target.closest(CLICK_TARGET);

    if (!element) return;

    const role = element.getAttribute('role') ?? element.localName;
    const kind = element.localName === 'input' ? inputKind(element) : '';
    const testId = element.getAttribute('data-testid');

    this.addBreadcrumb(
      'click',
      `${role}${kind}${testId === null ? '' : ` [data-testid=${testId}]`}`
    );
  }

  // The API of the region of the session, as the region interceptor sends a
  // call; the token of one region never goes to the pool of another.
  #send(body: string): void {
    const location = this.#document.defaultView?.location;
    const fetchFn = this.#document.defaultView?.fetch;

    if (!location || !fetchFn) return;

    const origin = regionApiOrigin(this.#authStore.region(), location) ?? '';
    const token = this.#authStore.getAccessToken();
    const bytes = encoder.encode(body).length;
    // A body past the keepalive budget is refused by the browser, so it is
    // sent as a plain request, which a page that stays open completes.
    const keepalive = this.#keepaliveBytes + bytes <= KEEPALIVE_BUDGET_BYTES;

    if (keepalive) this.#keepaliveBytes += bytes;

    fetchFn
      .call(
        this.#document.defaultView,
        `${origin}${CLIENT_ERROR_REPORT_PATH}`,
        {
          method: 'POST',
          keepalive,
          credentials: 'omit',
          headers: {
            'Content-Type': 'application/json',
            ...(token === null ? {} : { Authorization: `Bearer ${token}` })
          },
          body
        }
      )
      .catch(() => undefined)
      .finally(() => {
        if (keepalive) this.#keepaliveBytes -= bytes;
      });
  }
}
