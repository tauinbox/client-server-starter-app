import { Router, type Response } from 'express';
import {
  auditContext,
  type AuditContext
} from '../helpers/audit-context.helpers';
import { completeSignIn } from '../helpers/sign-in.helpers';
import { normalizeIpAddress } from '../utils/ip-address';
import { randomUUID } from 'crypto';
import {
  DEFAULT_SESSION_ABSOLUTE_MAX_MS,
  EMAIL_CHANGE_TOKEN_EXPIRY_MS,
  ErrorKeys,
  LOCKOUT_DURATION_MS,
  MAX_EMAIL_LENGTH,
  MAX_FAILED_ATTEMPTS,
  MAX_PASSWORD_LENGTH,
  MFA_PENDING_TOKEN_EXPIRY_SECONDS,
  RESET_TOKEN_EXPIRY_MS,
  STEP_UP_OPERATION,
  SUPPORTED_LOCALES,
  VERIFICATION_TOKEN_EXPIRY_MS,
  isCountryCode,
  type CountryCode,
  type ErrorKey,
  type SignInRefusalReason
} from '@app/shared/constants';
import {
  accountRefusal,
  type SignedTokenRefusal
} from '@app/shared/utils/token-revocation';
import isLength from 'validator/lib/isLength';
import { normalizeEmail } from '@app/shared/utils/email';
import {
  booleanErrors,
  emailErrors,
  nameErrors,
  newPasswordErrors,
  oneOfErrors,
  stringErrors,
  trimName,
  unknownPropertyErrors
} from '../utils/validation';
import {
  generateMfaPendingToken,
  generateSessionId,
  generateTokens
} from '../jwt.utils';
import { newPasswordRefusal } from '../helpers/breached-password.helpers';
import {
  endSessionOfToken,
  endUserSession,
  findUserByEmail,
  findUserById,
  getPackedRulesForUser,
  getState,
  findLostResponseSuccessor,
  isMfaMandatoryFor,
  logAudit,
  registerSession,
  revokeUserSessions,
  sessionAgeMs,
  sessionRevoked,
  toUserResponse
} from '../state';
import {
  authGuard,
  clearMailedProofs,
  permissionGuard
} from '../helpers/auth.helpers';
import {
  buildMockUser,
  MAX_CAPTCHA_TOKEN_LENGTH,
  RESIDENCE_COUNTRY_ERROR,
  validateCreateUserBody
} from '../helpers/user-create.helpers';
import { residenceRefusal } from '../helpers/region.helpers';
import {
  CAPTCHA_ROUTE_LIMITS,
  evaluateCaptcha,
  trackAttemptAndSetHeader
} from '../helpers/captcha.helpers';
import type { AuthenticatedRequest } from '../types';
import { pushUserCrudEvent } from '../helpers/user-list-events.helpers';
import {
  removeLinkedProviders,
  storeUserNotification
} from '../helpers/user-notices.helpers';
import {
  requireStepUpBody,
  sendValidationError
} from '../helpers/validation-error.helpers';
import { sendError } from '../helpers/error-envelope.helpers';
import { mailedTokenLink } from '../helpers/mailed-link.helpers';
import {
  AUTH_COOKIE_PATH,
  OAUTH_LINK_COOKIE,
  OAUTH_REAUTH_COOKIE,
  REFRESH_TOKEN_COOKIE
} from '../constants';
import {
  clearRefreshTokenCookie,
  setRefreshTokenCookie
} from '../helpers/refresh-cookie.helpers';
import {
  clearReauthProofCookie,
  lockedEnvelope,
  sendWithRetryAfter,
  stepUpError
} from '../helpers/reauth.helpers';

/** The own fields of `UpdateProfileDto`, beside the step-up factors. */
const PROFILE_FIELDS = [
  'name',
  'password',
  'removeLinkedProviders',
  'locale'
] as const;

/** The answer of a refresh whose account can no longer sign in, as on the server. */
const REFRESH_ACCOUNT_REFUSALS: Record<
  Exclude<SignedTokenRefusal, 'session_revoked'>,
  { key: ErrorKey; message: string }
> = {
  account_not_found: {
    key: ErrorKeys.AUTH.USER_NOT_FOUND,
    message: 'User not found'
  },
  account_deactivated: {
    key: ErrorKeys.AUTH.USER_DEACTIVATED,
    message: 'User account is deactivated'
  }
};

/** Mirrors `@IsString() @IsNotEmpty() @MaxLength(512)` on a mailed `token`. */
function mailedTokenErrors(value: unknown): string[] {
  return stringErrors('token', value, {
    max: 512,
    notEmpty: true,
    isStringOnTop: true
  });
}

/** Mirrors `ForgotPasswordDto` and `ResendVerificationDto`, which are equal. */
function mailRequestErrors(body: Record<string, unknown>): string[] {
  return [
    ...unknownPropertyErrors(body, ['email', 'captchaToken']),
    ...emailErrors('email', body['email']),
    ...stringErrors('captchaToken', body['captchaToken'], {
      max: MAX_CAPTCHA_TOKEN_LENGTH,
      optional: 'nullable'
    })
  ];
}

function respondLocked(res: Response, lockedUntil: string): void {
  sendWithRetryAfter(
    res,
    lockedEnvelope(
      'Account is temporarily locked due to too many failed login attempts',
      ErrorKeys.AUTH.ACCOUNT_LOCKED,
      new Date(lockedUntil)
    )
  );
}

function respondInvalidCredentials(
  res: Response,
  {
    email,
    failedLoginAttempts,
    context
  }: {
    email: string;
    failedLoginAttempts: number | null;
    context: AuditContext;
  }
): void {
  logAudit('USER_LOGIN_FAILURE', {
    actorEmail: email,
    details: {
      reason: 'invalid_credentials' satisfies SignInRefusalReason,
      ...(failedLoginAttempts !== null ? { failedLoginAttempts } : {})
    },
    context
  });
  sendError(res, ErrorKeys.AUTH.INVALID_CREDENTIALS, 'Invalid credentials');
}

const router = Router();

// GET /api/v1/auth/captcha-config — public configuration consumed by the client
router.get('/captcha-config', (_req, res) => {
  res.json(getState().captchaConfig);
});

// POST /api/v1/auth/register
router.post('/register', (req, res) => {
  const remaining = trackAttemptAndSetHeader(
    CAPTCHA_ROUTE_LIMITS['register'],
    req.ip ?? '',
    res
  );
  const captchaCheck = evaluateCaptcha(remaining, req.body?.captchaToken);

  if (!captchaCheck.ok) {
    res.status(captchaCheck.status).json(captchaCheck.body);

    return;
  }

  const validated = validateCreateUserBody(req.body);

  if (!validated.ok) {
    // Registering against a taken address is the cheapest account-existence
    // probe there is, so the conflict is audited even though the request fails.
    // The admin create route shares this helper and is deliberately not logged.
    if (
      'errorKey' in validated.body &&
      validated.body.errorKey === ErrorKeys.USERS.EMAIL_EXISTS
    ) {
      logAudit('USER_REGISTER_CONFLICT', {
        actorEmail: normalizeEmail(req.body?.email) ?? null,
        context: auditContext(req)
      });
    }

    res.status(validated.status).json(validated.body);

    return;
  }

  const user = buildMockUser(validated.fields, {
    isEmailVerified: false,
    residenceCountry: validated.fields.residenceCountry
  });

  const state = getState();

  state.users.set(user.id, user);

  // Store a verification token (plain UUID — no hashing in mock)
  const verificationToken = randomUUID();

  state.emailVerificationTokens.set(verificationToken, {
    userId: user.id,
    expiresAt: new Date(Date.now() + VERIFICATION_TOKEN_EXPIRY_MS).toISOString()
  });

  logAudit('USER_REGISTER', {
    actorId: user.id,
    actorEmail: user.email,
    targetId: user.id,
    targetType: 'User',
    context: auditContext(req)
  });
  pushUserCrudEvent('created', user.id);

  const verifyUrl = mailedTokenLink('verify-email', verificationToken);

  console.log(
    `[EMAIL VERIFICATION] To: ${user.email}\n  Verify URL: ${verifyUrl}`
  );

  res.status(201).json({
    message:
      'Registration successful. Please check your email to verify your account.'
  });
});

// POST /api/v1/auth/login
router.post('/login', (req, res) => {
  // No DTO validation here: the real login route has no `@Body()` parameter
  // (guards run before pipes), so a malformed address or an over-long password
  // is just another failed credential - `INVALID_CREDENTIALS`, never a
  // validation error. Values over the
  // `LoginDto` caps collapse to '' exactly like the server's LocalStrategy, so
  // the audit row never carries an oversized address.
  const rawEmail = normalizeEmail(req.body.email) ?? '';
  const email = isLength(rawEmail, { max: MAX_EMAIL_LENGTH }) ? rawEmail : '';
  const password =
    typeof req.body.password === 'string' &&
    isLength(req.body.password, { max: MAX_PASSWORD_LENGTH })
      ? req.body.password
      : '';

  const user = findUserByEmail(email);

  // Plaintext comparison - mock only. Real server uses bcrypt.compare().
  if (!user || !user.isActive || !user.password) {
    respondInvalidCredentials(res, {
      email,
      failedLoginAttempts: null,
      context: auditContext(req)
    });

    return;
  }

  if (user.lockedUntil) {
    if (new Date(user.lockedUntil).getTime() > Date.now()) {
      // Same order as the server: the lock answers before the password is
      // checked, so it cannot tell a caller which guess was right.
      logAudit('USER_LOGIN_FAILURE', {
        actorEmail: email,
        targetId: user.id,
        targetType: 'User',
        details: { reason: 'account_locked' satisfies SignInRefusalReason },
        context: auditContext(req)
      });
      respondLocked(res, user.lockedUntil);

      return;
    }

    user.lockedUntil = null;
    user.failedLoginAttempts = 0;
  }

  if (user.password !== password) {
    user.failedLoginAttempts++;

    if (user.failedLoginAttempts >= MAX_FAILED_ATTEMPTS) {
      user.lockedUntil = new Date(
        Date.now() + LOCKOUT_DURATION_MS
      ).toISOString();
      logAudit('USER_LOGIN_FAILURE', {
        actorEmail: email,
        targetId: user.id,
        targetType: 'User',
        details: {
          reason:
            'account_locked_after_max_attempts' satisfies SignInRefusalReason,
          failedLoginAttempts: user.failedLoginAttempts
        },
        context: auditContext(req)
      });
      respondLocked(res, user.lockedUntil);

      return;
    }

    respondInvalidCredentials(res, {
      email,
      failedLoginAttempts: user.failedLoginAttempts,
      context: auditContext(req)
    });

    return;
  }

  // Before the verification check, as on the server: five correct passwords
  // must not lock an unverified account.
  user.failedLoginAttempts = 0;
  user.lockedUntil = null;

  // Check email verification
  if (!user.isEmailVerified) {
    logAudit('USER_LOGIN_FAILURE', {
      actorEmail: email,
      targetId: user.id,
      targetType: 'User',
      details: { reason: 'email_not_verified' satisfies SignInRefusalReason },
      context: auditContext(req)
    });
    sendError(
      res,
      ErrorKeys.AUTH.EMAIL_NOT_VERIFIED,
      'Please verify your email address before logging in'
    );

    return;
  }

  // An account that carries a second factor is not signed in yet. A correct
  // password buys only the right to present a code, so no session and no
  // success entry are produced here.
  if (user.totpEnabledAt) {
    res.json({
      mfaRequired: true,
      mfaToken: generateMfaPendingToken(user),
      expiresIn: MFA_PENDING_TOKEN_EXPIRY_SECONDS
    });

    return;
  }

  completeSignIn({ req, res }, user);
});

// POST /api/v1/auth/verify-email
router.post('/verify-email', (req, res) => {
  const { token } = req.body;

  const bodyErrors = [
    ...unknownPropertyErrors(req.body, ['token']),
    ...mailedTokenErrors(token)
  ];

  if (bodyErrors.length > 0) {
    sendValidationError(res, 'body', bodyErrors);

    return;
  }

  const state = getState();
  const issued = state.emailVerificationTokens.get(token);

  if (!issued) {
    sendError(
      res,
      ErrorKeys.AUTH.INVALID_VERIFICATION_TOKEN,
      'Invalid or expired verification token'
    );

    return;
  }

  const user = findUserById(issued.userId);

  if (!user || !user.isActive) {
    sendError(
      res,
      ErrorKeys.AUTH.INVALID_VERIFICATION_TOKEN,
      'Invalid or expired verification token'
    );

    return;
  }

  if (new Date(issued.expiresAt).getTime() < Date.now()) {
    sendError(
      res,
      ErrorKeys.AUTH.VERIFICATION_TOKEN_EXPIRED,
      'Verification token has expired. Please request a new one.'
    );

    return;
  }

  user.isEmailVerified = true;
  state.emailVerificationTokens.delete(token);

  logAudit('EMAIL_VERIFIED', {
    actorId: user.id,
    actorEmail: user.email,
    targetId: user.id,
    targetType: 'User',
    details: { source: 'link' },
    context: auditContext(req)
  });

  res.json({ message: 'Email verified successfully' });
});

// POST /api/v1/auth/resend-verification
router.post('/resend-verification', (req, res) => {
  const remaining = trackAttemptAndSetHeader(
    CAPTCHA_ROUTE_LIMITS['resend-verification'],
    req.ip ?? '',
    res
  );
  const captchaCheck = evaluateCaptcha(remaining, req.body?.captchaToken);

  if (!captchaCheck.ok) {
    res.status(captchaCheck.status).json(captchaCheck.body);

    return;
  }

  const successMessage =
    'If an account with that email exists and is not yet verified, a verification email has been sent.';

  // The DTO carries no `@IsOptional()`, so an absent address is a validation
  // error here and never the enumeration-safe success message.
  const errors = mailRequestErrors(req.body);

  if (errors.length > 0) {
    sendValidationError(res, 'body', errors);

    return;
  }

  const email = normalizeEmail(req.body.email) ?? '';
  const user = findUserByEmail(email);

  // Always return success to prevent email enumeration. A deactivated account
  // gets no new token either, matching the isActive gate in forgot-password:
  // the address it would verify still cannot sign in.
  if (!user || !user.isActive || user.isEmailVerified) {
    res.json({ message: successMessage });

    return;
  }

  const state = getState();

  // Remove any existing verification token for this user
  for (const [token, issued] of state.emailVerificationTokens.entries()) {
    if (issued.userId === user.id) {
      state.emailVerificationTokens.delete(token);
    }
  }

  // Create new verification token
  const verificationToken = randomUUID();

  state.emailVerificationTokens.set(verificationToken, {
    userId: user.id,
    expiresAt: new Date(Date.now() + VERIFICATION_TOKEN_EXPIRY_MS).toISOString()
  });

  logAudit('EMAIL_VERIFICATION_RESEND', {
    actorEmail: email,
    targetId: user.id,
    targetType: 'User',
    context: auditContext(req)
  });

  const verifyUrl = mailedTokenLink('verify-email', verificationToken);

  console.log(`[EMAIL VERIFICATION] To: ${email}\n  Verify URL: ${verifyUrl}`);

  res.json({ message: successMessage });
});

// POST /api/v1/auth/forgot-password
router.post('/forgot-password', (req, res) => {
  const remaining = trackAttemptAndSetHeader(
    CAPTCHA_ROUTE_LIMITS['forgot-password'],
    req.ip ?? '',
    res
  );
  const captchaCheck = evaluateCaptcha(remaining, req.body?.captchaToken);

  if (!captchaCheck.ok) {
    res.status(captchaCheck.status).json(captchaCheck.body);

    return;
  }

  const successMessage =
    'If an account with that email exists, a password reset link has been sent.';

  // The DTO carries no `@IsOptional()`, so an absent address is a validation
  // error here and never the enumeration-safe success message.
  const errors = mailRequestErrors(req.body);

  if (errors.length > 0) {
    sendValidationError(res, 'body', errors);

    return;
  }

  const email = normalizeEmail(req.body.email) ?? '';

  const user = findUserByEmail(email);

  // Always return success to prevent email enumeration
  if (!user || !user.isActive) {
    res.json({ message: successMessage });

    return;
  }

  const state = getState();

  // Remove any existing reset token for this user
  for (const [token, issued] of state.passwordResetTokens.entries()) {
    if (issued.userId === user.id) {
      state.passwordResetTokens.delete(token);
    }
  }

  // Create new reset token
  const resetToken = randomUUID();

  state.passwordResetTokens.set(resetToken, {
    userId: user.id,
    expiresAt: new Date(Date.now() + RESET_TOKEN_EXPIRY_MS).toISOString()
  });

  logAudit('PASSWORD_RESET_REQUEST', {
    actorEmail: email,
    targetId: user.id,
    targetType: 'User',
    context: auditContext(req)
  });

  const resetUrl = mailedTokenLink('reset-password', resetToken);

  console.log(`[PASSWORD RESET] To: ${email}\n  Reset URL: ${resetUrl}`);

  res.json({ message: successMessage });
});

// POST /api/v1/auth/reset-password
router.post('/reset-password', (req, res) => {
  const { token, password } = req.body;

  const bodyErrors = [
    ...unknownPropertyErrors(req.body, ['token', 'password']),
    ...mailedTokenErrors(token),
    ...newPasswordErrors(password)
  ];

  if (bodyErrors.length > 0) {
    sendValidationError(res, 'body', bodyErrors);

    return;
  }

  const state = getState();
  const issued = state.passwordResetTokens.get(token);

  if (!issued) {
    sendError(
      res,
      ErrorKeys.AUTH.INVALID_RESET_TOKEN,
      'Invalid or expired password reset token'
    );

    return;
  }

  const user = findUserById(issued.userId);

  // Deactivation must also void a reset token issued while the account was
  // still active, matching the isActive gate in forgot-password. The response
  // stays identical to the not-found case so it reveals no account state.
  if (!user || !user.isActive) {
    sendError(
      res,
      ErrorKeys.AUTH.INVALID_RESET_TOKEN,
      'Invalid or expired password reset token'
    );

    return;
  }

  if (new Date(issued.expiresAt).getTime() < Date.now()) {
    sendError(
      res,
      ErrorKeys.AUTH.RESET_TOKEN_EXPIRED,
      'Password reset token has expired. Please request a new one.'
    );

    return;
  }

  // The server checks the blocklist inside the service, after the token checks
  // that authorise the call: an invalid token must not buy a lookup.
  const passwordRefusal = newPasswordRefusal(password, user);

  if (passwordRefusal) {
    sendError(res, passwordRefusal.errorKey, passwordRefusal.message);

    return;
  }

  // Update password
  user.password = password;
  user.updatedAt = new Date().toISOString();

  // Proving mailbox ownership outranks the failed-guess counter: without this
  // the reset succeeds and the new password still gets `ACCOUNT_LOCKED`.
  user.failedLoginAttempts = 0;
  user.lockedUntil = null;

  // Redeeming the token is the same proof of mailbox control that the
  // verification link carries: it is only ever mailed to the address on the row.
  const verified = !user.isEmailVerified;

  user.isEmailVerified = true;

  // Cancel any in-flight self-service email change — proof of email ownership
  // is invalidated when password ownership changes.
  if (user.pendingEmailToken) {
    state.pendingEmailTokens.delete(user.pendingEmailToken);
  }

  user.pendingEmail = null;
  user.pendingEmailToken = null;
  user.pendingEmailExpiresAt = null;

  // Clear the reset token
  state.passwordResetTokens.delete(token);

  // A new credential ends every session the old one issued.
  revokeUserSessions(user.id);

  logAudit('PASSWORD_RESET_COMPLETE', {
    actorId: user.id,
    actorEmail: user.email,
    targetId: user.id,
    targetType: 'User',
    context: auditContext(req)
  });

  if (verified) {
    logAudit('EMAIL_VERIFIED', {
      actorId: user.id,
      actorEmail: user.email,
      targetId: user.id,
      targetType: 'User',
      details: { source: 'reset' },
      context: auditContext(req)
    });
  }

  console.log(
    `[PASSWORD CHANGED] To: ${user.email}\n  Source: reset link | IP: ${req.ip}`
  );
  storeUserNotification(user.id, {
    kind: 'password_changed',
    payload: { source: 'reset' }
  });
  removeLinkedProviders(user, {
    actor: user,
    source: 'password_reset',
    context: auditContext(req)
  });

  res.json({ message: 'Password has been reset successfully' });
});

// POST /api/v1/auth/refresh-token
router.post('/refresh-token', (req, res) => {
  const cookieToken = (req.cookies as Record<string, string> | undefined)?.[
    REFRESH_TOKEN_COOKIE
  ];

  if (!cookieToken) {
    sendError(
      res,
      ErrorKeys.AUTH.REFRESH_TOKEN_REQUIRED,
      'Refresh token is required'
    );

    return;
  }

  const state = getState();
  const reusedUserId = state.revokedRefreshTokens.get(cookieToken);
  const userId = state.refreshTokens.get(cookieToken) ?? reusedUserId;

  if (!userId) {
    logAudit('TOKEN_REFRESH_FAILURE', {
      details: {
        reason: 'invalid_or_expired_token' satisfies SignInRefusalReason
      },
      context: auditContext(req)
    });
    sendError(
      res,
      ErrorKeys.AUTH.INVALID_REFRESH_TOKEN,
      'Invalid refresh token'
    );

    return;
  }

  // Before the reuse detector, as on the server: a replay of a session that is
  // over proves no theft, so it must not end the other sessions.
  if (sessionAgeMs(cookieToken) >= DEFAULT_SESSION_ABSOLUTE_MAX_MS) {
    endSessionOfToken(cookieToken);
    logAudit('TOKEN_REFRESH_FAILURE', {
      actorId: userId,
      details: {
        reason:
          'session_absolute_lifetime_exceeded' satisfies SignInRefusalReason,
        ...(reusedUserId && { replayed: true })
      },
      context: auditContext(req)
    });
    sendError(
      res,
      ErrorKeys.AUTH.SESSION_EXPIRED,
      'Session has reached its maximum duration. Please log in again.'
    );

    return;
  }

  // OAuth 2.0 BCP - refresh-token reuse detection. A rotated token that is
  // presented again is a possible compromise: revoke ALL sessions for the user.
  if (reusedUserId) {
    // A lost rotation response replays the old cookie. End only this
    // session and issue nothing, so a thief gains no token either.
    const successor = findLostResponseSuccessor(cookieToken);

    if (successor) {
      const sessionId = state.refreshSessions.get(cookieToken);
      const ip = normalizeIpAddress(req.ip);

      endSessionOfToken(cookieToken);
      logAudit('TOKEN_REFRESH_FAILURE', {
        actorId: reusedUserId,
        details: {
          reason: 'lost_response_replay' satisfies SignInRefusalReason,
          sessionId,
          replayAgeMs: successor.ageMs,
          sameIp:
            ip === null || successor.ipAddress === null
              ? null
              : ip === successor.ipAddress
        },
        context: auditContext(req)
      });
      sendError(
        res,
        ErrorKeys.AUTH.INVALID_REFRESH_TOKEN,
        'Invalid refresh token'
      );

      return;
    }

    // The mock keeps no row ids, so `tokenId` of the server has no equivalent.
    logAudit('TOKEN_REUSE_DETECTED', {
      actorId: reusedUserId,
      targetId: reusedUserId,
      targetType: 'User',
      details: { sessionId: state.refreshSessions.get(cookieToken) },
      context: auditContext(req)
    });
    revokeUserSessions(reusedUserId);
    sendError(
      res,
      ErrorKeys.AUTH.INVALID_REFRESH_TOKEN,
      'Invalid refresh token'
    );

    return;
  }

  const found = findUserById(userId);
  const owner = accountRefusal(found);

  if ('refusal' in owner) {
    const { key, message } = REFRESH_ACCOUNT_REFUSALS[owner.refusal];

    endSessionOfToken(cookieToken);
    logAudit('TOKEN_REFRESH_FAILURE', {
      ...(found
        ? { actorId: found.id, actorEmail: found.email }
        : { actorId: userId }),
      details: { reason: owner.refusal },
      context: auditContext(req)
    });
    sendError(res, key, message);

    return;
  }

  const { user } = owner;

  const startedSessionId = state.refreshSessions.get(cookieToken);

  if (
    startedSessionId !== undefined &&
    sessionRevoked(startedSessionId, user.id)
  ) {
    endSessionOfToken(cookieToken);
    logAudit('TOKEN_REFRESH_FAILURE', {
      actorId: user.id,
      actorEmail: user.email,
      details: { reason: 'session_revoked' satisfies SignInRefusalReason },
      context: auditContext(req)
    });
    sendError(
      res,
      ErrorKeys.AUTH.INVALID_REFRESH_TOKEN,
      'Invalid refresh token'
    );

    return;
  }

  // Rotate: move old token to revoked map (kept for reuse detection)
  // and issue a fresh pair.
  const sessionId =
    state.refreshSessions.get(cookieToken) ?? generateSessionId();

  state.refreshTokens.delete(cookieToken);
  state.revokedRefreshTokens.set(cookieToken, user.id);

  // Rotation stays inside one session, so the access token another tab of this
  // device still holds keeps working.
  const tokens = generateTokens(user, sessionId);

  state.refreshTokens.set(tokens.refresh_token, user.id);
  state.rotatedTo.set(cookieToken, tokens.refresh_token);
  // The binding of the revoked ancestor stays: a session ends as a whole, and
  // `endSessionOfToken` needs the ancestors to clear the reuse-detection map
  // too. Liveness reads the active map only, so this keeps nothing alive.
  registerSession(tokens.refresh_token, sessionId, {
    userAgent: null,
    ipAddress: normalizeIpAddress(req.ip)
  });

  const { refresh_token, ...publicTokens } = tokens;

  setRefreshTokenCookie(res, refresh_token);
  res.json({ tokens: publicTokens, user: toUserResponse(user) });
});

// Mirrors `AuthCookies.clearIntents` on the server: an abandoned provider link
// or step-up must not outlive the session that started it.
function clearOAuthIntentCookies(res: Response): void {
  res.clearCookie(OAUTH_LINK_COOKIE, { path: AUTH_COOKIE_PATH });
  res.clearCookie(OAUTH_REAUTH_COOKIE, { path: AUTH_COOKIE_PATH });
  clearReauthProofCookie(res);
}

// POST /api/v1/auth/logout
router.post('/logout', authGuard, (req, res) => {
  const { user, sessionId } = req as AuthenticatedRequest;

  // Per device, not per account: the other sessions of this user stay, and no
  // `tokenRevokedAt` is stamped. The cookie can name a second session.
  const cookieToken = (req.cookies as Record<string, string> | undefined)?.[
    REFRESH_TOKEN_COOKIE
  ];
  const cookieSession =
    cookieToken && getState().refreshSessions.get(cookieToken);
  const endedCurrent = endUserSession(user.id, sessionId);
  const endedOther = cookieSession
    ? endUserSession(user.id, cookieSession)
    : false;
  const endedSession = endedCurrent || endedOther;

  logAudit('USER_LOGOUT', {
    actorId: user.id,
    actorEmail: user.email,
    details: { scope: endedSession ? 'session' : 'none' },
    context: auditContext(req)
  });

  clearRefreshTokenCookie(res);
  clearOAuthIntentCookies(res);
  res.setHeader('Clear-Site-Data', '"cache", "cookies"');
  res.json({ message: 'Successfully logged out' });
});

// GET /api/v1/auth/profile
router.get('/profile', authGuard, (req, res) => {
  const { user } = req as AuthenticatedRequest;

  res.json(toUserResponse(user));
});

// GET /api/v1/auth/permissions
router.get('/permissions', authGuard, (req, res) => {
  const { user } = req as AuthenticatedRequest;
  const rules = getPackedRulesForUser(user);

  res.json({
    roles: user.roles.toSorted(),
    rules,
    mfaMandatory: isMfaMandatoryFor(user)
  });
});

// PATCH /api/v1/auth/profile
// The server route carries `@SkipMfaEnrolmentGate()`: an account that owes an
// enrolment keeps the routes that manage its own credentials.
router.patch(
  '/profile',
  permissionGuard('update', 'Profile', { skipMfaEnrolmentGate: true }),
  requireStepUpBody({
    fields: PROFILE_FIELDS,
    fieldErrors: (body) => [
      ...nameErrors(trimName(body['name']), 'definedOnly'),
      ...newPasswordErrors(body['password'], 'definedOnly'),
      ...booleanErrors(
        'removeLinkedProviders',
        body['removeLinkedProviders'],
        'definedOnly'
      ),
      ...oneOfErrors('locale', body['locale'], {
        values: SUPPORTED_LOCALES,
        optional: 'definedOnly'
      })
    ]
  }),
  (req, res) => {
    const {
      password,
      currentPassword,
      code,
      locale,
      removeLinkedProviders: unlinkRequested
    } = req.body;
    const name = trimName(req.body['name']);
    const { user } = req as AuthenticatedRequest;

    if (password !== undefined) {
      // A first password binds a credential that outlives the session, so it
      // needs the same fresh proof of identity an email change needs.
      const stepUp = stepUpError(req, user, {
        currentPassword,
        code,
        operation: STEP_UP_OPERATION.PASSWORD_SET
      });

      if (stepUp) {
        sendWithRetryAfter(res, stepUp);

        return;
      }

      // The blocklist verdict comes from UsersService.update on the real
      // server, after the step up and before any field assignment, so a refused
      // password must leave the profile unchanged.
      const passwordRefusal = newPasswordRefusal(password, {
        email: user.email,
        name: typeof name === 'string' ? name : user.name
      });

      if (passwordRefusal) {
        sendError(res, passwordRefusal.errorKey, passwordRefusal.message);

        return;
      }
    }

    const previous = { ...user };

    if (typeof name === 'string') user.name = name;

    if (locale !== undefined) user.locale = locale as string;

    if (password !== undefined) {
      // A first password replaces nothing, so it keeps the providers.
      const replacesPassword = user.password !== null;

      user.password = password;
      clearMailedProofs(user);

      // End every session on password change (matches real server).
      revokeUserSessions(user.id);
      clearRefreshTokenCookie(res);
      clearOAuthIntentCookies(res);

      logAudit('PASSWORD_CHANGE', {
        actorId: user.id,
        actorEmail: user.email,
        targetId: user.id,
        targetType: 'User',
        details: { source: 'self' },
        context: auditContext(req)
      });

      if (unlinkRequested === true && replacesPassword) {
        removeLinkedProviders(user, {
          actor: user,
          source: 'self',
          context: auditContext(req)
        });
      }

      const stillLinked = (getState().oauthAccounts.get(user.id) ?? []).map(
        (a) => a.provider
      );

      console.log(
        `[PASSWORD CHANGED] To: ${user.email}\n  Source: profile page | IP: ${req.ip}` +
          (stillLinked.length > 0
            ? `\n  Still linked: ${stillLinked.join(', ')}`
            : '')
      );
      storeUserNotification(user.id, {
        kind: 'password_changed',
        payload: { source: 'self' }
      });
    }

    user.updatedAt = new Date().toISOString();

    if (previous.name !== user.name) {
      pushUserCrudEvent('updated', user.id, previous);
    }

    res.json(toUserResponse(user));
  }
);

// POST /api/v1/auth/profile/residence
// Mirrors AuthService.declareResidence: the region of the country first, then
// one write over an empty column.
router.post('/profile/residence', authGuard, (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const { residenceCountry } = body;
  const bodyErrors = [
    ...unknownPropertyErrors(body, ['residenceCountry']),
    ...(isCountryCode(residenceCountry) ? [] : [RESIDENCE_COUNTRY_ERROR])
  ];

  if (bodyErrors.length > 0) {
    sendValidationError(res, 'body', bodyErrors);

    return;
  }

  // The validation above rejects any other value.
  const country = residenceCountry as CountryCode;
  const refusal = residenceRefusal(country);

  if (refusal) {
    sendError(res, refusal.errorKey, refusal.message);

    return;
  }

  const { user } = req as AuthenticatedRequest;

  if (user.residenceCountry !== null) {
    sendError(
      res,
      ErrorKeys.AUTH.RESIDENCE_ALREADY_DECLARED,
      'The country of residence is already declared'
    );

    return;
  }

  user.residenceCountry = country;
  user.updatedAt = new Date().toISOString();
  logAudit('USER_UPDATE', {
    actorId: user.id,
    actorEmail: user.email,
    targetId: user.id,
    targetType: 'User',
    details: { changedFields: ['residenceCountry'], source: 'self' },
    context: auditContext(req)
  });
  pushUserCrudEvent('updated', user.id);
  res.json(toUserResponse(user));
});

// PATCH /api/v1/auth/profile/residence
// Mirrors AuthService.changeResidence: the region first, then the step-up,
// then one write over the value that the step-up read.
router.patch(
  '/profile/residence',
  permissionGuard('update', 'Profile'),
  requireStepUpBody({
    fields: ['residenceCountry'],
    fieldErrors: (body) =>
      isCountryCode(body['residenceCountry']) ? [] : [RESIDENCE_COUNTRY_ERROR]
  }),
  (req, res) => {
    const { user } = req as AuthenticatedRequest;
    const { currentPassword, code } = req.body;
    // The validation above rejects any other value.
    const country = req.body.residenceCountry as CountryCode;
    const refusal = residenceRefusal(country);

    if (refusal) {
      sendError(res, refusal.errorKey, refusal.message);

      return;
    }

    const stepUp = stepUpError(req, user, {
      currentPassword,
      code,
      operation: STEP_UP_OPERATION.RESIDENCE_CHANGE
    });

    if (stepUp) {
      sendWithRetryAfter(res, stepUp);

      return;
    }

    clearReauthProofCookie(res);

    const previous = user.residenceCountry;

    if (previous === country) {
      res.json(toUserResponse(user));

      return;
    }

    user.residenceCountry = country;
    user.updatedAt = new Date().toISOString();
    logAudit('USER_UPDATE', {
      actorId: user.id,
      actorEmail: user.email,
      targetId: user.id,
      targetType: 'User',
      details: { changedFields: ['residenceCountry'], source: 'self' },
      context: auditContext(req)
    });
    pushUserCrudEvent('updated', user.id);
    console.log(
      `[RESIDENCE CHANGED] To: ${user.email}\n  From: ${previous ?? 'none'} | To: ${country} | IP: ${req.ip}`
    );
    storeUserNotification(user.id, { kind: 'residence_changed', payload: {} });
    res.json(toUserResponse(user));
  }
);

// POST /api/v1/auth/profile/email/initiate
// Gated like PATCH /profile: the address is the recovery channel of the password.
router.post(
  '/profile/email/initiate',
  permissionGuard('update', 'Profile', { skipMfaEnrolmentGate: true }),
  requireStepUpBody({
    fields: ['newEmail'],
    fieldErrors: (body) => emailErrors('newEmail', body['newEmail'])
  }),
  (req, res) => {
    const { user } = req as AuthenticatedRequest;
    const { currentPassword, code } = req.body;
    const successMessage =
      'If the new email is available, a confirmation link has been sent to it.';

    const newEmail = normalizeEmail(req.body.newEmail) ?? '';

    const stepUp = stepUpError(req, user, {
      currentPassword,
      code,
      operation: STEP_UP_OPERATION.EMAIL_CHANGE
    });

    if (stepUp) {
      sendWithRetryAfter(res, stepUp);

      return;
    }

    if (newEmail === user.email) {
      sendError(
        res,
        ErrorKeys.AUTH.SAME_EMAIL,
        'New email is the same as the current email'
      );

      return;
    }

    const state = getState();

    // The server clears the proof once the change is accepted, so a rejected
    // attempt keeps its remaining window. Everything above this line rejects.
    clearReauthProofCookie(res);

    // Uniqueness check: primary email OR pending email on any OTHER user.
    let conflict = false;

    for (const other of state.users.values()) {
      if (other.id === user.id || other.deletedAt) continue;

      if (other.email === newEmail || other.pendingEmail === newEmail) {
        conflict = true;
        break;
      }
    }

    const domain = newEmail.slice(newEmail.indexOf('@') + 1);

    logAudit('USER_EMAIL_CHANGE_REQUEST', {
      actorId: user.id,
      actorEmail: user.email,
      targetId: user.id,
      targetType: 'User',
      details: { newEmailDomain: domain, conflict },
      context: auditContext(req)
    });

    if (conflict) {
      res.json({ message: successMessage });

      return;
    }

    // Drop any previous pending token for this user (idempotent re-initiate)
    if (user.pendingEmailToken) {
      state.pendingEmailTokens.delete(user.pendingEmailToken);
    }

    // No hashing in the mock — store the raw token directly.
    const token = randomUUID();

    user.pendingEmail = newEmail;
    user.pendingEmailToken = token;
    user.pendingEmailExpiresAt = new Date(
      Date.now() + EMAIL_CHANGE_TOKEN_EXPIRY_MS
    ).toISOString();
    state.pendingEmailTokens.set(token, user.id);

    const confirmUrl = mailedTokenLink('confirm-email-change', token);

    console.log(
      `[EMAIL CHANGE CONFIRMATION] To: ${newEmail}\n  Confirm URL: ${confirmUrl}`
    );
    console.log(
      `[EMAIL CHANGE NOTIFICATION] To: ${user.email}\n  Pending new address requested`
    );

    res.json({ message: successMessage });
  }
);

// POST /api/v1/auth/profile/email/confirm
router.post('/profile/email/confirm', (req, res) => {
  const { token } = req.body;

  const bodyErrors = [
    ...unknownPropertyErrors(req.body, ['token']),
    ...mailedTokenErrors(token)
  ];

  if (bodyErrors.length > 0) {
    sendValidationError(res, 'body', bodyErrors);

    return;
  }

  const state = getState();
  const userId = state.pendingEmailTokens.get(token);

  if (!userId) {
    sendError(
      res,
      ErrorKeys.AUTH.PENDING_EMAIL_TOKEN_EXPIRED,
      'Invalid or expired email-change token'
    );

    return;
  }

  const user = findUserById(userId);

  // Deactivation must also void an email-change token issued while the account
  // was still active, matching the isActive gate in reset-password. The
  // response stays identical to the not-found case so it reveals no account
  // state, and the token is left in place exactly as the server leaves the
  // column, so a later re-activation behaves the same in both.
  if (user && !user.isActive) {
    sendError(
      res,
      ErrorKeys.AUTH.PENDING_EMAIL_TOKEN_EXPIRED,
      'Invalid or expired email-change token'
    );

    return;
  }

  if (!user || !user.pendingEmail) {
    state.pendingEmailTokens.delete(token);
    sendError(
      res,
      ErrorKeys.AUTH.PENDING_EMAIL_TOKEN_EXPIRED,
      'Invalid or expired email-change token'
    );

    return;
  }

  if (
    user.pendingEmailExpiresAt &&
    new Date(user.pendingEmailExpiresAt).getTime() < Date.now()
  ) {
    state.pendingEmailTokens.delete(token);
    user.pendingEmail = null;
    user.pendingEmailToken = null;
    user.pendingEmailExpiresAt = null;
    sendError(
      res,
      ErrorKeys.AUTH.PENDING_EMAIL_TOKEN_EXPIRED,
      'Email-change token has expired. Please request a new one.'
    );

    return;
  }

  // Race check: another user may have claimed the address since step 1.
  for (const other of state.users.values()) {
    if (other.id === user.id || other.deletedAt) continue;

    if (other.email === user.pendingEmail) {
      state.pendingEmailTokens.delete(token);
      user.pendingEmail = null;
      user.pendingEmailToken = null;
      user.pendingEmailExpiresAt = null;
      sendError(
        res,
        ErrorKeys.USERS.EMAIL_EXISTS,
        'User with this email already exists'
      );

      return;
    }
  }

  const oldEmail = user.email;
  const newEmail = user.pendingEmail;
  const previous = { ...user };

  user.email = newEmail;
  const verified = !user.isEmailVerified;

  user.isEmailVerified = true;
  // A reset link mailed to the old address dies with the move.
  clearMailedProofs(user);
  user.updatedAt = new Date().toISOString();
  state.pendingEmailTokens.delete(token);

  // End every session: the JWT email claim is stale.
  revokeUserSessions(user.id);

  logAudit('USER_EMAIL_CHANGE_COMPLETE', {
    actorId: user.id,
    actorEmail: newEmail,
    targetId: user.id,
    targetType: 'User',
    details: { oldEmail, newEmail },
    context: auditContext(req)
  });

  if (verified) {
    logAudit('EMAIL_VERIFIED', {
      actorId: user.id,
      actorEmail: newEmail,
      targetId: user.id,
      targetType: 'User',
      details: { source: 'email_change' },
      context: auditContext(req)
    });
  }

  pushUserCrudEvent('updated', user.id, previous);

  console.log(
    `[EMAIL CHANGE COMPLETE] To: ${oldEmail}\n  New address: ${newEmail}`
  );
  storeUserNotification(user.id, {
    kind: 'email_changed',
    payload: { source: 'self' }
  });

  res.json({
    message: 'Email has been updated. Please sign in again with your new email.'
  });
});

export default router;
