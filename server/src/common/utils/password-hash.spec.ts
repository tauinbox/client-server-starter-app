import * as bcrypt from 'bcrypt';
import {
  hashPassword,
  PasswordHashVersion,
  prehashPassword,
  verifyPassword
} from './password-hash';

// bcrypt at its minimum cost: these tests check the format, not the cost.
jest.setTimeout(30000);

describe('password-hash', () => {
  // A UTF-8 Cyrillic letter is two bytes: 128 bytes, past what bcrypt reads.
  const CYRILLIC_64 = 'Пароль1' + 'я'.repeat(57);
  // Two values that share their first 72 bytes and differ after them.
  const PREFIX_72 = 'A1' + 'a'.repeat(70);
  const LONG_B = PREFIX_72 + 'b';
  const LONG_C = PREFIX_72 + 'c';

  describe('prehashPassword', () => {
    it('returns 44 base64 characters with no NUL byte', () => {
      const value = prehashPassword(CYRILLIC_64);

      expect(value).toHaveLength(44);
      expect(value).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    });

    it('differs for values that share a 72-byte prefix', () => {
      expect(prehashPassword(LONG_B)).not.toBe(prehashPassword(LONG_C));
    });
  });

  describe('hashPassword and verifyPassword', () => {
    it('stores the current version and verifies 64 Cyrillic characters', async () => {
      const { hash, version } = await hashPassword(CYRILLIC_64);

      expect(version).toBe(PasswordHashVersion.PREHASHED);
      await expect(verifyPassword(CYRILLIC_64, hash, version)).resolves.toBe(
        true
      );
    });

    it('rejects a wrong password', async () => {
      const { hash, version } = await hashPassword(CYRILLIC_64);

      await expect(
        verifyPassword(CYRILLIC_64 + 'x', hash, version)
      ).resolves.toBe(false);
    });

    it('does not let a value open a hash that shares only its 72-byte prefix', async () => {
      const { hash, version } = await hashPassword(LONG_B);

      await expect(verifyPassword(LONG_C, hash, version)).resolves.toBe(false);
    });

    it('does not verify a bcrypt hash over the raw value, whatever its version', async () => {
      const raw = await bcrypt.hash(PREFIX_72, 4);

      await expect(verifyPassword(PREFIX_72, raw, 1)).resolves.toBe(false);
      await expect(
        verifyPassword(PREFIX_72, raw, PasswordHashVersion.PREHASHED)
      ).resolves.toBe(false);
    });

    it('does not verify a matching hash that names another version', async () => {
      const { hash } = await hashPassword(CYRILLIC_64);

      await expect(verifyPassword(CYRILLIC_64, hash, 1)).resolves.toBe(false);
    });
  });
});
