import type { ApplicationConfig } from '@angular/core';
import { inject, isDevMode, provideAppInitializer } from '@angular/core';
import {
  provideRouter,
  withComponentInputBinding,
  withNavigationErrorHandler
} from '@angular/router';
import { routes } from './app.routes';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { provideTransloco } from '@jsverse/transloco';
import { provideNativeDateAdapter } from '@angular/material/core';
import { MAT_FORM_FIELD_DEFAULT_OPTIONS } from '@angular/material/form-field';
import { MAT_SELECT_CONFIG } from '@angular/material/select';
import { MAT_SNACK_BAR_DEFAULT_OPTIONS } from '@angular/material/snack-bar';
import { MAT_TOOLTIP_DEFAULT_OPTIONS } from '@angular/material/tooltip';
import { MatIconRegistry } from '@angular/material/icon';
import { DomSanitizer } from '@angular/platform-browser';
import { jwtInterceptor } from '@features/auth/interceptors/jwt.interceptor';
import { regionInterceptor } from '@features/auth/interceptors/region.interceptor';
import { errorInterceptor } from '@core/interceptors/error.interceptor';
import { errorReportingInterceptor } from '@core/error-reporting/error-reporting.interceptor';
import { provideErrorReporting } from '@core/error-reporting/provide-error-reporting';
import { reloadOnStaleChunk } from '@core/navigation/stale-chunk-reload';
import { registerOAuthIcons } from '@features/auth/utils/register-oauth-icons';
import { restoreSession } from '@features/auth/utils/restore-session';
import { OAuthIntentService } from '@features/auth/services/oauth-intent.service';
import { TranslocoHttpLoader } from '@core/transloco-loader';
import { provideIcuTranspiler } from '@core/icu-transpiler';
import { LanguageService } from '@core/services/language.service';
import { DisplayPreferencesService } from '@core/services/display-preferences.service';

export const appConfig: ApplicationConfig = {
  providers: [
    provideRouter(
      routes,
      withComponentInputBinding(),
      withNavigationErrorHandler(reloadOnStaleChunk)
    ),
    provideErrorReporting(),
    // The error interceptor is before JWT, which handles a 401 (refresh, retry).
    // The region interceptor is last: the others see the relative URL.
    provideHttpClient(
      withInterceptors([
        errorReportingInterceptor,
        errorInterceptor,
        jwtInterceptor,
        regionInterceptor
      ])
    ),
    provideNativeDateAdapter(),
    provideAppInitializer(() => {
      const iconRegistry = inject(MatIconRegistry);
      const sanitizer = inject(DomSanitizer);

      registerOAuthIcons(iconRegistry, sanitizer);

      for (const lang of ['en', 'ru']) {
        iconRegistry.addSvgIcon(
          `flag-${lang}`,
          sanitizer.bypassSecurityTrustResourceUrl(
            `assets/icons/flags/${lang}.svg`
          )
        );
      }
    }),
    // Before any route renders: the OAuth proof is good for this one page load.
    provideAppInitializer(() => {
      inject(OAuthIntentService);
    }),
    provideAppInitializer(restoreSession),
    provideTransloco({
      config: {
        availableLangs: ['en', 'ru'],
        defaultLang: 'en',
        reRenderOnLangChange: true,
        prodMode: !isDevMode()
      },
      loader: TranslocoHttpLoader
    }),
    provideIcuTranspiler(),
    provideAppInitializer(() => {
      inject(LanguageService);
    }),
    // Apply the saved display preference (text scale + control density) to
    // <html> during bootstrap, before the first meaningful paint.
    provideAppInitializer(() => {
      inject(DisplayPreferencesService);
    }),
    {
      provide: MAT_FORM_FIELD_DEFAULT_OPTIONS,
      useValue: { appearance: 'outline' }
    },
    {
      provide: MAT_SELECT_CONFIG,
      useValue: { overlayPanelClass: 'app-select-overlay' }
    },
    {
      provide: MAT_TOOLTIP_DEFAULT_OPTIONS,
      useValue: { showDelay: 0, hideDelay: 0, touchendHideDelay: 1500 }
    },
    {
      provide: MAT_SNACK_BAR_DEFAULT_OPTIONS,
      useValue: {
        duration: 5000,
        horizontalPosition: 'center',
        verticalPosition: 'bottom'
      }
    }
  ]
};
