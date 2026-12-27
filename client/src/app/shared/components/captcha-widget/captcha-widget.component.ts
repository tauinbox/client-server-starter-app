import type { ElementRef, OnInit } from '@angular/core';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  input,
  output,
  signal,
  viewChild
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TranslocoDirective } from '@jsverse/transloco';
import { MatButton } from '@angular/material/button';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { from, of } from 'rxjs';
import { catchError, switchMap } from 'rxjs/operators';
import type { DataRegion } from '@app/shared/constants';
import { CaptchaService } from '@features/auth/services/captcha.service';

@Component({
  selector: 'nxs-captcha-widget',
  imports: [MatButton, MatProgressSpinner, TranslocoDirective],
  templateUrl: './captcha-widget.component.html',
  styleUrl: './captcha-widget.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class CaptchaWidgetComponent implements OnInit {
  readonly #captchaService = inject(CaptchaService);
  readonly #destroyRef = inject(DestroyRef);

  /** The region whose pool checks the token; the region of the session by default. */
  readonly region = input<DataRegion | null>(null);

  readonly tokenChange = output<string | null>();

  protected readonly status = signal<
    'loading' | 'ready' | 'unavailable' | 'loadFailed' | 'error'
  >('loading');

  protected readonly container =
    viewChild.required<ElementRef<HTMLDivElement>>('container');

  private widgetId: string | null = null;

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    this.status.set('loading');
    from(this.#captchaService.loadConfig(this.region() ?? undefined))
      .pipe(
        switchMap((cfg) => {
          if (!cfg.enabled) {
            this.status.set('unavailable');

            return of(null);
          }

          return from(this.#captchaService.loadScript()).pipe(
            switchMap((api) => {
              this.widgetId = api.render(this.container().nativeElement, {
                sitekey: cfg.siteKey,
                callback: (token) => this.tokenChange.emit(token),
                'error-callback': () => {
                  this.status.set('error');
                  this.tokenChange.emit(null);
                },
                'expired-callback': () => this.tokenChange.emit(null),
                'timeout-callback': () => this.tokenChange.emit(null)
              });
              this.status.set('ready');

              return of(api);
            })
          );
        }),
        catchError(() => {
          this.status.set('loadFailed');

          return of(null);
        }),
        takeUntilDestroyed(this.#destroyRef)
      )
      .subscribe();
  }
}
