export const MAX_FAILED_ATTEMPTS = 5;

export const LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutes

export const MAX_CONCURRENT_SESSIONS = 5;

export const BCRYPT_SALT_ROUNDS = 12;

export const EMAIL_CHANGE_TOKEN_EXPIRY_MS = 60 * 60 * 1000; // 1 hour

export const VERIFICATION_TOKEN_EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 hours

export const RESET_TOKEN_EXPIRY_MS = 30 * 60 * 1000; // 30 minutes

export const JWT_ISSUER = 'nexus-api';

export const JWT_AUDIENCE = 'nexus-client';

/**
 * Marks what a signed token may be used for. Every token this service issues is
 * signed with the same key, so without an explicit purpose a token minted for
 * one flow is indistinguishable from an access token and is accepted by the
 * bearer strategy.
 */
export const TOKEN_PURPOSE = {
  ACCESS: 'access',
  OAUTH_LINK: 'oauth_link',
  OAUTH_DATA: 'oauth_data',
  OAUTH_REAUTH: 'oauth_reauth',
  OAUTH_SIGNUP: 'oauth_signup',
  REAUTH_PROOF: 'reauth_proof',
  MFA_PENDING: 'mfa_pending'
} as const;

export type TokenPurpose = (typeof TOKEN_PURPOSE)[keyof typeof TOKEN_PURPOSE];

/**
 * The sensitive operation a step-up proof was minted for. The proof carries the
 * value the caller declared when it started the provider round trip, and the
 * operation that consumes the proof demands its own value back. Without this
 * binding one round trip authorises every sensitive action inside the proof
 * lifetime, because the proof is not single use.
 */
export const STEP_UP_OPERATION = {
  EMAIL_CHANGE: 'email_change',
  PASSWORD_SET: 'password_set',
  MFA_SETUP: 'mfa_setup',
  MFA_DISABLE: 'mfa_disable',
  MFA_RECOVERY_CODES: 'mfa_recovery_codes',
  OAUTH_LINK: 'oauth_link',
  OAUTH_UNLINK: 'oauth_unlink',
  SESSION_REVOKE: 'session_revoke',
  USER_CREDENTIAL_CHANGE: 'user_credential_change',
  RESIDENCE_CHANGE: 'residence_change'
} as const;

export type StepUpOperation =
  (typeof STEP_UP_OPERATION)[keyof typeof STEP_UP_OPERATION];

export const STEP_UP_OPERATIONS = Object.values(
  STEP_UP_OPERATION
) as StepUpOperation[];

/**
 * Values the server puts in `?oauth_error=`. The server picks them from this
 * set and never from the provider response, so the client treats an unknown
 * value as the generic failure.
 */
export const OAUTH_ERROR = {
  AUTH_FAILED: 'auth_failed',
  CANCELLED: 'oauth_cancelled',
  REAUTH_FAILED: 'reauth_failed',
  NO_EMAIL: 'no_email',
  EMAIL_ALREADY_REGISTERED: 'email_already_registered',
  EMAIL_NOT_VERIFIED: 'email_not_verified',
  LINK_FAILED: 'link_failed'
} as const;

export type OAuthError = (typeof OAUTH_ERROR)[keyof typeof OAUTH_ERROR];

/** Why a token that the server signed for an account no longer signs it in. */
export const SIGNED_TOKEN_REFUSALS = [
  'account_not_found',
  'account_deactivated',
  'session_revoked'
] as const;

/**
 * Every `reason` that a refused sign-in writes to its audit row: a password,
 * a second factor, a provider callback, link or step-up, and a refresh. One
 * cause has one value, so a search for it finds every row. The request
 * scenarios refuse a sign-in row whose reason is not in this list.
 */
export const SIGN_IN_REFUSAL_REASONS = [
  'invalid_credentials',
  'account_locked',
  'account_locked_after_max_attempts',
  ...SIGNED_TOKEN_REFUSALS,
  'mfa_not_enabled',
  'intent_invalid',
  'unexpected_error',
  ...Object.values(OAUTH_ERROR),
  'invalid_or_expired_token',
  'lost_response_replay',
  'oauth_data_replay',
  'session_absolute_lifetime_exceeded',
  'session_invalidated_by_rotation',
  'concurrent_rotation',
  'identity_linked_elsewhere',
  'provider_already_linked',
  'identity_not_linked'
] as const;

/** Every writer of a refusal reason uses this type, so a value outside the list does not compile. */
export type SignInRefusalReason = (typeof SIGN_IN_REFUSAL_REASONS)[number];

/**
 * The captcha providers a cell can select (the CAPTCHA_PROVIDER variable).
 * Each one sends the IP address of the caller to its vendor, so each one is
 * also an entry of REGION_INTEGRATIONS.
 */
export const CAPTCHA_PROVIDERS = ['turnstile'] as const;

export type CaptchaProvider = (typeof CAPTCHA_PROVIDERS)[number];

/**
 * How long before an access token expires the client refreshes it.
 *
 * Paired with MIN_JWT_EXPIRATION_SECONDS: a token whose whole lifetime fits
 * inside this window leaves no gap to wait out, so the two must not overlap.
 */
export const TOKEN_REFRESH_WINDOW_SECONDS = 60;

/**
 * Lower bound the server enforces on JWT_EXPIRATION. Kept strictly above the
 * client's refresh window so every issued token has a real interval to schedule
 * against.
 */
export const MIN_JWT_EXPIRATION_SECONDS = 2 * TOKEN_REFRESH_WINDOW_SECONDS;

/**
 * Default absolute lifetime of one session, in milliseconds. Rotation keeps the
 * session id and restarts the refresh window, so this anchor is the only bound
 * on how long a device that refreshes on schedule stays signed in. A value of 0
 * disables the cap.
 */
export const DEFAULT_SESSION_ABSOLUTE_MAX_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * How long an open tab stays signed in without user input. Input in any tab of
 * the same browser keeps every tab alive. A closed browser is not covered: it
 * is bound by the refresh token lifetime only.
 */
export const SESSION_IDLE_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * How long a step-up re-authentication proof stays usable. A sensitive change
 * must follow the proof closely, so this is much shorter than a session.
 */
export const REAUTH_PROOF_MAX_AGE_SECONDS = 300;

/**
 * How long the intermediate token minted by a correct password stays usable.
 * It only lets its holder present a second factor, so it is short: long enough
 * for a person to read a code from an authenticator app, and no longer.
 */
export const MFA_PENDING_TOKEN_EXPIRY_SECONDS = 300;

/**
 * Issuer shown by the authenticator app beside the account. It is part of the
 * otpauth URI, so the server and the mock must agree on it.
 */
export const TOTP_ISSUER = 'Nexus';

/** Time step of a TOTP code, in seconds. RFC 6238 default. */
export const TOTP_PERIOD_SECONDS = 30;

/** Number of digits in a TOTP code. RFC 6238 default. */
export const TOTP_DIGITS = 6;

/**
 * Clock skew the server accepts, in seconds. One period each way: a code from
 * the previous step is accepted, a code two steps old is not. Chosen
 * deliberately rather than left at the library default of zero, which refuses
 * a code the user read one second before the step rolled over.
 */
export const TOTP_EPOCH_TOLERANCE_SECONDS = 30;

/** How many single-use recovery codes an enrolment produces. */
export const MFA_RECOVERY_CODE_COUNT = 10;

/**
 * Bytes of entropy behind one recovery code. Fifteen bytes render as 24
 * base32 characters, which the server presents in three groups of eight.
 * The 120 bits clear the 112-bit floor under which ASVS 5.0 V6.5.2 demands a
 * salted password hash, so a plain SHA-256 of the code stays sufficient.
 */
export const MFA_RECOVERY_CODE_BYTES = 15;
