import { Logger } from '@nestjs/common';
import type { CaptchaVerifier } from './captcha-verifier';

const TURNSTILE_VERIFY_URL =
  'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/**
 * Siteverify is one round trip to Cloudflare. The cap exists so an endpoint
 * that accepts the connection and never answers cannot hold a request handler
 * open: the attempt is abandoned and refused by the fail-closed branch below.
 */
const TURNSTILE_TIMEOUT_MS = 2500;

/**
 * The error codes that refuse the token of the caller. Every other code
 * (a wrong secret, `internal-error`) is a fault of our keys or of Cloudflare.
 */
const TOKEN_REFUSALS: ReadonlySet<string> = new Set([
  'missing-input-response',
  'invalid-input-response',
  'timeout-or-duplicate'
]);

interface TurnstileVerifyResponse {
  success: boolean;
  'error-codes'?: string[];
  hostname?: string;
  challenge_ts?: string;
}

export class TurnstileVerifier implements CaptchaVerifier {
  readonly provider = 'turnstile';
  readonly siteKey: string;
  private readonly secretKey: string;
  private readonly logger = new Logger(TurnstileVerifier.name);

  constructor(keys: { siteKey: string; secretKey: string }) {
    ({ siteKey: this.siteKey, secretKey: this.secretKey } = keys);
  }

  async verify(token: string, remoteIp?: string): Promise<boolean> {
    const params = new URLSearchParams();

    params.set('secret', this.secretKey);
    params.set('response', token);

    if (remoteIp) params.set('remoteip', remoteIp);

    try {
      const response = await fetch(TURNSTILE_VERIFY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
        signal: AbortSignal.timeout(TURNSTILE_TIMEOUT_MS)
      });

      if (!response.ok) {
        throw new Error(
          `Turnstile siteverify HTTP ${response.status} ${response.statusText}`
        );
      }

      const data = (await response.json()) as TurnstileVerifyResponse;

      if (data.success === true) return true;

      const codes = data['error-codes'] ?? [];

      if (!codes.length || !codes.every((code) => TOKEN_REFUSALS.has(code))) {
        throw new Error(`Turnstile siteverify failed: ${codes.join(',')}`);
      }

      this.logger.warn(`Turnstile rejected token: ${codes.join(',')}`);

      return false;
    } catch (err) {
      // Fail closed: a fault of the provider or of our keys never bypasses the
      // captcha.
      this.logger.error('Turnstile siteverify request failed', err);

      return false;
    }
  }
}
