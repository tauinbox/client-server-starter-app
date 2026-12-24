import { Router } from 'express';
import { completeSignIn } from '../helpers/sign-in.helpers';
import {
  ErrorKeys,
  MAX_FAILED_ATTEMPTS,
  STEP_UP_OPERATION,
  TOKEN_PURPOSE,
  TOTP_ISSUER,
  type SignInRefusalReason
} from '@app/shared/constants';
import { normalizeOtpCode } from '@app/shared/utils/otp-code';
import { signedTokenAccount } from '@app/shared/utils/token-revocation';
import { authGuard } from '../helpers/auth.helpers';
import {
  clearFailures,
  clearReauthProofCookie,
  consumeTotpCode,
  currentPasswordErrors,
  lockedEnvelope,
  readFailures,
  recordFailure,
  sendWithRetryAfter,
  stepUpError,
  totpCodeErrors,
  type StepUpErrorEnvelope
} from '../helpers/reauth.helpers';
import {
  requireStepUpBody,
  sendValidationError
} from '../helpers/validation-error.helpers';
import { sendError } from '../helpers/error-envelope.helpers';
import { storeUserNotification } from '../helpers/user-notices.helpers';
import {
  matchesErrors,
  optionalBodyErrors,
  stringErrors,
  unknownPropertyErrors
} from '../utils/validation';
import { decodeToken } from '../jwt.utils';
import { findUserById, getState, logAudit } from '../state';
import {
  MOCK_RECOVERY_CODES,
  MOCK_REGENERATED_RECOVERY_CODES,
  MOCK_TOTP_QR_DATA_URL,
  MOCK_TOTP_SECRET
} from '../constants';
import type { AuthenticatedRequest, MockUser } from '../types';
import type { Request, Response } from 'express';
import {
  auditContext,
  type AuditContext
} from '../helpers/audit-context.helpers';

const router = Router();

function sendInvalidPendingToken(res: Response): void {
  sendError(
    res,
    ErrorKeys.AUTH.MFA_INVALID_PENDING_TOKEN,
    'Two-factor sign-in is invalid or has expired'
  );
}

/** Mirrors `@IsString() @IsNotEmpty() @MaxLength(4096)` on `mfaToken`. */
function mfaTokenErrors(value: unknown): string[] {
  return stringErrors('mfaToken', value, {
    max: 4096,
    notEmpty: true,
    isStringOnTop: true
  });
}

/**
 * The route throttles are keyed by client address, so they bound one caller and
 * not one account. This is the brake the source address cannot move: it mirrors
 * the server `FailedAttemptCounter` on the challenge route only. The recovery
 * route stays open on purpose, so a caller who holds only the password can
 * never deny the owner every way in.
 */
function readChallengeFailures(userId: string): {
  count: number;
  remainingMs: number;
} {
  return readFailures(getState().mfaChallengeFailures, userId);
}

function recordChallengeFailure(userId: string): {
  count: number;
  remainingMs: number;
} {
  return recordFailure(getState().mfaChallengeFailures, userId);
}

function clearChallengeFailures(userId: string): void {
  clearFailures(getState().mfaChallengeFailures, userId);
}

function challengeLockedEnvelope(remainingMs: number): StepUpErrorEnvelope {
  return lockedEnvelope(
    'Too many incorrect verification codes. Use a recovery code or try again later',
    ErrorKeys.AUTH.MFA_CHALLENGE_LOCKED,
    new Date(Date.now() + remainingMs)
  );
}

/** The account a second-factor step signs in, and its provider if any. */
interface PendingSignIn {
  user: MockUser;
  provider?: string;
}

/**
 * Resolves the sign-in behind an mfa-pending token, or null. A refusal for the
 * account that a valid token names writes the refused sign-in row, as on the
 * server; a token that does not verify names no account and writes none.
 */
function signInFromPendingToken(
  mfaToken: unknown,
  { context }: { context: AuditContext }
): PendingSignIn | null {
  if (typeof mfaToken !== 'string') return null;

  const decoded = decodeToken(mfaToken);

  if (
    !decoded ||
    decoded.purpose !== TOKEN_PURPOSE.MFA_PENDING ||
    typeof decoded.sub !== 'string' ||
    decoded.sub === '' ||
    typeof decoded.iat !== 'number' ||
    typeof decoded.iatMs !== 'number' ||
    !Number.isFinite(decoded.iatMs) ||
    decoded.exp < Math.floor(Date.now() / 1000)
  ) {
    return null;
  }

  const { sub } = decoded;
  const provider =
    typeof decoded.provider === 'string' && decoded.provider !== ''
      ? decoded.provider
      : undefined;

  const refuse = (reason: SignInRefusalReason): null => {
    logAudit('USER_LOGIN_FAILURE', {
      targetId: sub,
      targetType: 'User',
      details: {
        factor: 'mfa',
        reason,
        ...(provider && { method: 'oauth', provider })
      },
      context
    });

    return null;
  };

  // A sign-out everywhere since the password check must end this attempt too.
  const verdict = signedTokenAccount(findUserById(sub), decoded.iatMs);

  if ('refusal' in verdict) return refuse(verdict.refusal);

  const { user } = verdict;

  if (!user.totpEnabledAt) return refuse('mfa_not_enabled');

  return provider ? { user, provider } : { user };
}

/** The sign-in the password alone did not buy. */
function issueSession(
  req: Request,
  res: Response,
  { user, provider }: PendingSignIn
): void {
  completeSignIn({ req, res }, user, {
    factor: 'mfa',
    ...(provider && { method: 'oauth', provider })
  });
}

// POST /api/v1/auth/mfa/setup
router.post('/setup', authGuard, (req, res) => {
  const { user } = req as AuthenticatedRequest;
  const { currentPassword } = req.body;

  // MfaSetupDto takes no code: an account that enrols holds no factor yet.
  const bodyErrors = optionalBodyErrors(req.body, [
    ...unknownPropertyErrors(req.body, ['currentPassword']),
    ...currentPasswordErrors(currentPassword)
  ]);

  if (bodyErrors.length > 0) {
    sendValidationError(res, 'body', bodyErrors);

    return;
  }

  const stepUp = stepUpError(req, user, {
    currentPassword,
    operation: STEP_UP_OPERATION.MFA_SETUP
  });

  if (stepUp) {
    sendWithRetryAfter(res, stepUp);

    return;
  }

  if (user.totpEnabledAt) {
    sendError(
      res,
      ErrorKeys.AUTH.MFA_ALREADY_ENABLED,
      'Two-factor authentication is already enabled'
    );

    return;
  }

  clearReauthProofCookie(res);

  user.totpSecret = MOCK_TOTP_SECRET;
  user.totpEnabledAt = null;
  user.totpRecoveryCodes = null;
  // A fresh enrolment must not inherit the floor of the secret it replaces.
  user.totpLastUsedStep = null;

  res.json({
    secret: MOCK_TOTP_SECRET,
    otpauthUri: `otpauth://totp/${TOTP_ISSUER}:${encodeURIComponent(
      user.email
    )}?secret=${MOCK_TOTP_SECRET}&issuer=${TOTP_ISSUER}`,
    qrDataUrl: MOCK_TOTP_QR_DATA_URL
  });
});

// POST /api/v1/auth/mfa/enable
router.post('/enable', authGuard, (req, res) => {
  const { user } = req as AuthenticatedRequest;
  const { code } = req.body;

  const bodyErrors = [
    ...unknownPropertyErrors(req.body, ['code']),
    ...totpCodeErrors(code)
  ];

  if (bodyErrors.length > 0) {
    sendValidationError(res, 'body', bodyErrors);

    return;
  }

  if (user.totpEnabledAt) {
    sendError(
      res,
      ErrorKeys.AUTH.MFA_ALREADY_ENABLED,
      'Two-factor authentication is already enabled'
    );

    return;
  }

  if (user.totpSecret === null) {
    sendError(
      res,
      ErrorKeys.AUTH.MFA_SETUP_REQUIRED,
      'Start the two-factor setup before you confirm a code'
    );

    return;
  }

  if (!consumeTotpCode(user, code)) {
    logAudit('MFA_CHALLENGE_FAILURE', {
      actorId: user.id,
      actorEmail: user.email,
      targetId: user.id,
      targetType: 'User',
      details: { stage: 'enrolment' },
      context: auditContext(req)
    });
    sendError(
      res,
      ErrorKeys.AUTH.MFA_ENROLMENT_INVALID_CODE,
      'Verification code is incorrect'
    );

    return;
  }

  user.totpEnabledAt = new Date().toISOString();
  user.totpRecoveryCodes = [...MOCK_RECOVERY_CODES];

  logAudit('MFA_ENABLE', {
    actorId: user.id,
    actorEmail: user.email,
    targetId: user.id,
    targetType: 'User',
    context: auditContext(req)
  });

  console.log(`[MFA ENABLED] To: ${user.email}`);
  storeUserNotification(user.id, { kind: 'mfa_enabled', payload: {} });

  res.json({ recoveryCodes: [...MOCK_RECOVERY_CODES] });
});

// POST /api/v1/auth/mfa/disable
router.post('/disable', authGuard, requireStepUpBody(), (req, res) => {
  const { user } = req as AuthenticatedRequest;
  const { currentPassword, code } = req.body;

  const stepUp = stepUpError(req, user, {
    currentPassword,
    code,
    operation: STEP_UP_OPERATION.MFA_DISABLE
  });

  if (stepUp) {
    sendWithRetryAfter(res, stepUp);

    return;
  }

  if (!user.totpEnabledAt) {
    sendError(
      res,
      ErrorKeys.AUTH.MFA_NOT_ENABLED,
      'Two-factor authentication is not enabled'
    );

    return;
  }

  clearReauthProofCookie(res);

  user.totpSecret = null;
  user.totpEnabledAt = null;
  user.totpRecoveryCodes = null;
  user.totpLastUsedStep = null;

  logAudit('MFA_DISABLE', {
    actorId: user.id,
    actorEmail: user.email,
    targetId: user.id,
    targetType: 'User',
    context: auditContext(req)
  });

  console.log(`[MFA DISABLED] To: ${user.email}`);
  storeUserNotification(user.id, {
    kind: 'mfa_disabled',
    payload: { source: 'self' }
  });

  res.json({ message: 'Two-factor authentication has been turned off' });
});

// POST /api/v1/auth/mfa/recovery-codes
router.post('/recovery-codes', authGuard, requireStepUpBody(), (req, res) => {
  const { user } = req as AuthenticatedRequest;
  const { currentPassword, code } = req.body;

  const stepUp = stepUpError(req, user, {
    currentPassword,
    code,
    operation: STEP_UP_OPERATION.MFA_RECOVERY_CODES
  });

  if (stepUp) {
    sendWithRetryAfter(res, stepUp);

    return;
  }

  if (!user.totpEnabledAt) {
    sendError(
      res,
      ErrorKeys.AUTH.MFA_NOT_ENABLED,
      'Two-factor authentication is not enabled'
    );

    return;
  }

  clearReauthProofCookie(res);

  user.totpRecoveryCodes = [...MOCK_REGENERATED_RECOVERY_CODES];

  logAudit('MFA_RECOVERY_CODES_REGENERATED', {
    actorId: user.id,
    actorEmail: user.email,
    targetId: user.id,
    targetType: 'User',
    context: auditContext(req)
  });

  console.log(`[MFA RECOVERY CODES REPLACED] To: ${user.email}`);
  storeUserNotification(user.id, {
    kind: 'mfa_recovery_codes_replaced',
    payload: {}
  });

  res.json({ recoveryCodes: [...MOCK_REGENERATED_RECOVERY_CODES] });
});

// POST /api/v1/auth/mfa/verify
router.post('/verify', (req, res) => {
  const { mfaToken, code } = req.body;

  const bodyErrors = [
    ...unknownPropertyErrors(req.body, ['mfaToken', 'code']),
    ...mfaTokenErrors(mfaToken),
    ...totpCodeErrors(code)
  ];

  if (bodyErrors.length > 0) {
    sendValidationError(res, 'body', bodyErrors);

    return;
  }

  const pending = signInFromPendingToken(mfaToken, {
    context: auditContext(req)
  });

  if (!pending) {
    sendInvalidPendingToken(res);

    return;
  }

  const { user } = pending;

  // As on the server: an attempt on a barred account is counted and audited.
  const barred = readChallengeFailures(user.id).count >= MAX_FAILED_ATTEMPTS;

  if (barred || !consumeTotpCode(user, code)) {
    const { count, remainingMs } = recordChallengeFailure(user.id);

    logAudit('MFA_CHALLENGE_FAILURE', {
      actorId: user.id,
      actorEmail: user.email,
      targetId: user.id,
      targetType: 'User',
      details: { stage: 'challenge', attempt: count },
      context: auditContext(req)
    });

    if (count >= MAX_FAILED_ATTEMPTS) {
      sendWithRetryAfter(res, challengeLockedEnvelope(remainingMs));

      return;
    }

    sendError(
      res,
      ErrorKeys.AUTH.MFA_INVALID_CODE,
      'Verification code is incorrect'
    );

    return;
  }

  clearChallengeFailures(user.id);
  issueSession(req, res, pending);
});

/** Mirrors `RECOVERY_CODE_PATTERN` in the server DTO. */
const RECOVERY_CODE_PATTERN =
  /^[A-Za-z2-7]{8}-?[A-Za-z2-7]{8}-?[A-Za-z2-7]{8}$/;

// POST /api/v1/auth/mfa/recovery
router.post('/recovery', (req, res) => {
  const { mfaToken, recoveryCode } = req.body;

  const bodyErrors = [
    ...unknownPropertyErrors(req.body, ['mfaToken', 'recoveryCode']),
    ...mfaTokenErrors(mfaToken),
    ...matchesErrors('recoveryCode', recoveryCode, RECOVERY_CODE_PATTERN)
  ];

  if (bodyErrors.length > 0) {
    sendValidationError(res, 'body', bodyErrors);

    return;
  }

  const pending = signInFromPendingToken(mfaToken, {
    context: auditContext(req)
  });

  if (!pending) {
    sendInvalidPendingToken(res);

    return;
  }

  const { user } = pending;
  const target = normalizeOtpCode(recoveryCode);
  const remaining = (user.totpRecoveryCodes ?? []).filter(
    (stored) => normalizeOtpCode(stored) !== target
  );

  if (remaining.length === (user.totpRecoveryCodes ?? []).length) {
    logAudit('MFA_CHALLENGE_FAILURE', {
      actorId: user.id,
      actorEmail: user.email,
      targetId: user.id,
      targetType: 'User',
      details: { stage: 'recovery_code' },
      context: auditContext(req)
    });
    sendError(
      res,
      ErrorKeys.AUTH.MFA_INVALID_RECOVERY_CODE,
      'Recovery code is invalid or was already used'
    );

    return;
  }

  user.totpRecoveryCodes = remaining;

  logAudit('MFA_RECOVERY_CODE_USED', {
    actorId: user.id,
    actorEmail: user.email,
    targetId: user.id,
    targetType: 'User',
    details: { remaining: remaining.length },
    context: auditContext(req)
  });

  clearChallengeFailures(user.id);
  issueSession(req, res, pending);
});

export default router;
