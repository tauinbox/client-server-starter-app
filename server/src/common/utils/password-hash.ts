import * as bcrypt from 'bcrypt';
import { createHmac } from 'crypto';
import { BCRYPT_SALT_ROUNDS } from '@app/shared/constants';

/**
 * The storage format of `users.password`.
 *
 * - `PREHASHED`: bcrypt over `prehashPassword(raw)`, a 44-character value, so
 *   every character of the password counts.
 *
 * Value 1 was bcrypt over the raw password, which ignores the bytes after the
 * first 72. No row holds it, and the value must not come back.
 */
export const PasswordHashVersion = {
  PREHASHED: 2
} as const;

export type PasswordHashVersion =
  (typeof PasswordHashVersion)[keyof typeof PasswordHashVersion];

/**
 * A constant, not a secret. It only makes the pre-hash differ from a plain
 * SHA-256, so a stolen bcrypt hash cannot be tested against a corpus of
 * unsalted SHA-256 hashes ("password shucking"). A secret key would add
 * nothing here and would lock out every account the day it is lost.
 */
const PREHASH_KEY = 'nexus-password-prehash-v1';

/**
 * Base64 of an HMAC-SHA-256: 44 ASCII characters, well under the 72 bytes
 * bcrypt reads, and never a NUL byte, at which bcrypt would stop reading.
 */
export function prehashPassword(password: string): string {
  return createHmac('sha256', PREHASH_KEY).update(password).digest('base64');
}

export async function hashPassword(
  password: string
): Promise<{ hash: string; version: PasswordHashVersion }> {
  return {
    hash: await bcrypt.hash(prehashPassword(password), BCRYPT_SALT_ROUNDS),
    version: PasswordHashVersion.PREHASHED
  };
}

/**
 * A hash of any other version never matches. The comparison still runs, so the
 * answer takes the same time.
 */
export async function verifyPassword(
  password: string,
  hash: string,
  version: number
): Promise<boolean> {
  const valid = await bcrypt.compare(prehashPassword(password), hash);

  return valid && version === PasswordHashVersion.PREHASHED;
}
