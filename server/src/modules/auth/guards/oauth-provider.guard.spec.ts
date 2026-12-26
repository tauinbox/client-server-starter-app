import type { ExecutionContext } from '@nestjs/common';
import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import { of, type Observable } from 'rxjs';

type CanActivateResult = boolean | Promise<boolean> | Observable<boolean>;
const mockBaseCanActivate = jest.fn<CanActivateResult, [ExecutionContext]>();

jest.mock('@nestjs/passport', () => ({
  AuthGuard: jest.fn(
    () =>
      class {
        canActivate(context: ExecutionContext) {
          return mockBaseCanActivate(context);
        }
      }
  )
}));

import { AuthGuard } from '@nestjs/passport';
import type { Request as ExpressRequest } from 'express';
import { GoogleOAuthGuard } from './google-oauth.guard';
import { FacebookOAuthGuard } from './facebook-oauth.guard';
import { VkOAuthGuard } from './vk-oauth.guard';
import { OAuthAuthenticationFailedException } from '../exceptions/oauth-authentication-failed.exception';
import { OAUTH_ERROR } from '@app/shared/constants';
import { AuthCookies } from '../utils/auth-cookies';
import { bindIntent } from '../utils/oauth-flow-intent';
import { OAuthProvider } from '../enums/oauth-provider.enum';
import { cookieName } from '../../../common/utils/host-cookie';

const FLOW_STATE = 'b'.repeat(32);
const LINK = bindIntent('link-token', FLOW_STATE);
const REAUTH = bindIntent('reauth-token', FLOW_STATE);

const context = {} as ExecutionContext;

const contextWith = (request: Partial<ExpressRequest>): ExecutionContext =>
  ({
    switchToHttp: () => ({
      getRequest: <T>() => request as T,
      getResponse: <T>() => ({}) as T,
      getNext: <T>() => (() => undefined) as T
    })
  }) as ExecutionContext;

const callbackContext = contextWith({ query: {}, cookies: {} });

const captureFailure = (call: () => unknown) => {
  try {
    call();
  } catch (error) {
    return error as OAuthAuthenticationFailedException;
  }

  throw new Error('Expected an OAuthAuthenticationFailedException');
};

let environment: string;

// Nest injects AuthCookies as a property; a bare `new` leaves it unset.
const guardOf = (
  GuardClass:
    typeof GoogleOAuthGuard | typeof FacebookOAuthGuard | typeof VkOAuthGuard
) =>
  Object.assign(new GuardClass(), {
    // @ts-expect-error - partial mock: AuthCookies only reads ConfigService.get here
    cookies: new AuthCookies({ get: () => environment })
  });

const REDIRECT_STATE = 'c'.repeat(64);

const failRedirect = (
  guard: ReturnType<typeof guardOf>,
  cookies: Record<string, string>
) =>
  captureFailure(() =>
    guard.handleRequest<unknown>(
      Object.assign(new Error('server_error'), { name: 'AuthorizationError' }),
      undefined,
      undefined,
      contextWith({
        query: { error: 'server_error', state: REDIRECT_STATE },
        cookies
      })
    )
  );

beforeEach(() => {
  mockBaseCanActivate.mockReset();
  environment = 'production';
});

// Only what the options of a provider decide; the shared behaviour is below.
describe.each([
  [
    'GoogleOAuthGuard',
    GoogleOAuthGuard,
    'google',
    'Google',
    OAuthProvider.GOOGLE
  ],
  [
    'FacebookOAuthGuard',
    FacebookOAuthGuard,
    'facebook',
    'Facebook',
    OAuthProvider.FACEBOOK
  ],
  ['VkOAuthGuard', VkOAuthGuard, 'vkontakte', 'VK', OAuthProvider.VK]
])('%s', (_name, GuardClass, strategy, providerName, provider) => {
  it(`registers the '${strategy}' passport strategy`, () => {
    expect(AuthGuard).toHaveBeenCalledWith(strategy);
  });

  it('maps a missing-strategy error to 404 "not configured"', async () => {
    mockBaseCanActivate.mockRejectedValue(
      new Error(`Unknown authentication strategy "${strategy}"`)
    );
    await expect(guardOf(GuardClass).canActivate(context)).rejects.toThrow(
      new NotFoundException(`${providerName} OAuth is not configured`)
    );
  });

  it('an error redirect is a fault when the state matches a flow of this browser', () => {
    const pending = `${REDIRECT_STATE}-${Date.now() + 60_000}`;

    expect(
      failRedirect(guardOf(GuardClass), {
        [cookieName(`oauth_state_${provider}`, true)]: pending
      }).fault
    ).toBe(true);
  });
});

describe('createOAuthProviderGuard', () => {
  const createGuard = () => guardOf(GoogleOAuthGuard);

  it('returns true when the underlying guard resolves', async () => {
    mockBaseCanActivate.mockResolvedValue(true);
    await expect(createGuard().canActivate(context)).resolves.toBe(true);
  });

  it('resolves an observable result from the underlying guard', async () => {
    mockBaseCanActivate.mockReturnValue(of(true));
    await expect(createGuard().canActivate(context)).resolves.toBe(true);
  });

  it('rethrows an UnauthorizedException from the callback phase unchanged', async () => {
    const callbackError = new UnauthorizedException(
      'Unable to verify authorization request state.'
    );

    mockBaseCanActivate.mockRejectedValue(callbackError);
    await expect(createGuard().canActivate(context)).rejects.toBe(
      callbackError
    );
  });

  describe('handleRequest', () => {
    it('raises a redirectable failure when Passport rejects the request', () => {
      expect(() =>
        createGuard().handleRequest<unknown>(
          null,
          false,
          undefined,
          callbackContext
        )
      ).toThrow(OAuthAuthenticationFailedException);
    });

    it('carries the underlying error as the reason', () => {
      const cause = new Error('Failed to obtain access token');

      const failure = captureFailure(() =>
        createGuard().handleRequest<unknown>(
          cause,
          undefined,
          undefined,
          callbackContext
        )
      );

      expect(failure).toBeInstanceOf(OAuthAuthenticationFailedException);
      expect(failure.reason).toBe(cause);
      expect(failure.oauthError).toBe(OAUTH_ERROR.AUTH_FAILED);
      expect(failure.redirectPath).toBe('/login');
    });

    it('reports a declined consent screen as a cancellation, not a failure', () => {
      const failure = captureFailure(() =>
        createGuard().handleRequest<unknown>(
          null,
          false,
          undefined,
          contextWith({ query: { error: 'access_denied' }, cookies: {} })
        )
      );

      expect(failure.oauthError).toBe(OAUTH_ERROR.CANCELLED);
      expect(failure.redirectPath).toBe('/login');
    });

    it('sends a failed link flow back to the profile page', () => {
      const failure = captureFailure(() =>
        createGuard().handleRequest<unknown>(
          null,
          false,
          undefined,
          contextWith({
            query: { error: 'access_denied', state: FLOW_STATE },
            cookies: { '__Host-oauth_link': LINK }
          })
        )
      );

      expect(failure.oauthError).toBe(OAUTH_ERROR.CANCELLED);
      expect(failure.redirectPath).toBe('/profile');
    });

    it('sends a cancelled step-up back to the profile page', () => {
      const failure = captureFailure(() =>
        createGuard().handleRequest<unknown>(
          null,
          false,
          undefined,
          contextWith({
            query: { error: 'access_denied', state: FLOW_STATE },
            cookies: { '__Host-oauth_reauth': REAUTH }
          })
        )
      );

      expect(failure.oauthError).toBe(OAUTH_ERROR.REAUTH_FAILED);
      expect(failure.redirectPath).toBe('/profile');
    });

    it('reports a step-up that failed at the provider as reauth_failed', () => {
      const failure = captureFailure(() =>
        createGuard().handleRequest<unknown>(
          new Error('Failed to obtain access token'),
          undefined,
          undefined,
          contextWith({
            query: { state: FLOW_STATE },
            cookies: { '__Host-oauth_reauth': REAUTH }
          })
        )
      );

      expect(failure.oauthError).toBe(OAUTH_ERROR.REAUTH_FAILED);
      expect(failure.redirectPath).toBe('/profile');
    });

    it('lets the step-up intent win when both intent cookies are present', () => {
      const failure = captureFailure(() =>
        createGuard().handleRequest<unknown>(
          null,
          false,
          undefined,
          contextWith({
            query: { error: 'access_denied', state: FLOW_STATE },
            cookies: {
              '__Host-oauth_link': LINK,
              '__Host-oauth_reauth': REAUTH
            }
          })
        )
      );

      expect(failure.oauthError).toBe(OAUTH_ERROR.REAUTH_FAILED);
      expect(failure.redirectPath).toBe('/profile');
    });

    it('treats an intent that no flow claimed as a plain sign-in', () => {
      const failure = captureFailure(() =>
        createGuard().handleRequest<unknown>(
          null,
          false,
          undefined,
          contextWith({
            query: { error: 'access_denied', state: FLOW_STATE },
            cookies: { '__Host-oauth_reauth': 'reauth-token' }
          })
        )
      );

      expect(failure.oauthError).toBe(OAUTH_ERROR.CANCELLED);
      expect(failure.redirectPath).toBe('/login');
    });

    it('treats an intent that another flow claimed as a plain sign-in', () => {
      const failure = captureFailure(() =>
        createGuard().handleRequest<unknown>(
          null,
          false,
          undefined,
          contextWith({
            query: { error: 'access_denied', state: 'a'.repeat(32) },
            cookies: { '__Host-oauth_reauth': REAUTH }
          })
        )
      );

      expect(failure.oauthError).toBe(OAUTH_ERROR.CANCELLED);
      expect(failure.redirectPath).toBe('/login');
    });

    // A sibling host can plant the bare names for the parent domain.
    it('ignores bare intent cookie names outside local', () => {
      const failure = captureFailure(() =>
        createGuard().handleRequest<unknown>(
          null,
          false,
          undefined,
          contextWith({
            query: { error: 'access_denied', state: FLOW_STATE },
            cookies: { oauth_link: LINK, oauth_reauth: REAUTH }
          })
        )
      );

      expect(failure.oauthError).toBe(OAUTH_ERROR.CANCELLED);
      expect(failure.redirectPath).toBe('/login');
    });

    it('reads the bare intent cookie names in local', () => {
      environment = 'local';
      const failure = captureFailure(() =>
        createGuard().handleRequest<unknown>(
          null,
          false,
          undefined,
          contextWith({
            query: { error: 'access_denied', state: FLOW_STATE },
            cookies: { oauth_reauth: REAUTH }
          })
        )
      );

      expect(failure.oauthError).toBe(OAUTH_ERROR.REAUTH_FAILED);
      expect(failure.redirectPath).toBe('/profile');
    });

    it('never carries an attacker-supplied error value into the key', () => {
      const failure = captureFailure(() =>
        createGuard().handleRequest<unknown>(
          null,
          false,
          undefined,
          contextWith({
            query: { error: 'https://evil.example/#' },
            cookies: {}
          })
        )
      );

      expect(failure.oauthError).toBe(OAUTH_ERROR.AUTH_FAILED);
    });

    it('marks a failed code exchange as a provider fault', () => {
      const failure = captureFailure(() =>
        createGuard().handleRequest<unknown>(
          new Error('Failed to obtain access token'),
          undefined,
          undefined,
          callbackContext
        )
      );

      expect(failure.fault).toBe(true);
    });

    it('marks a failure with no error as a refusal', () => {
      const failure = captureFailure(() =>
        createGuard().handleRequest<unknown>(
          null,
          false,
          undefined,
          callbackContext
        )
      );

      expect(failure.fault).toBe(false);
    });

    it('an error redirect is a refusal when this browser holds no matching state', () => {
      expect(failRedirect(createGuard(), {}).fault).toBe(false);
    });

    it('returns the authenticated profile untouched', () => {
      const profile = { email: 'user@example.com' };

      expect(
        createGuard().handleRequest<unknown>(
          null,
          profile,
          undefined,
          callbackContext
        )
      ).toBe(profile);
    });
  });

  it('rethrows a non-configuration error unchanged instead of masking it as 404', async () => {
    const exchangeError = new Error('Failed to obtain access token');

    mockBaseCanActivate.mockRejectedValue(exchangeError);
    await expect(createGuard().canActivate(context)).rejects.toBe(
      exchangeError
    );
  });

  it('rethrows a synchronously thrown error unchanged', async () => {
    const syncError = new Error('boom');

    mockBaseCanActivate.mockImplementation(() => {
      throw syncError;
    });
    await expect(createGuard().canActivate(context)).rejects.toBe(syncError);
  });
});
