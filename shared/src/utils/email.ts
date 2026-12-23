/**
 * Canonical email form used for every identity lookup and every write.
 *
 * Addresses are compared exactly (plain `varchar` equality in Postgres, plain
 * `===` in the mock), so a single canonical form is what keeps a login, an
 * OAuth assertion and a stored account referring to the same identity. This
 * lives in `shared/` so the server, the DTO transforms and the mock server all
 * apply the identical rule - a divergence here silently creates case-variant
 * duplicate accounts.
 *
 * Only the domain is case-insensitive per RFC 5321, but every mainstream
 * provider treats the local part case-insensitively too, and this project has
 * always stored registrations lowercased. Non-strings yield null so callers
 * decide explicitly how a malformed value is handled.
 */
export function normalizeEmail(value: unknown): string | null {
  return typeof value === 'string' ? value.trim().toLowerCase() : null;
}

const INVISIBLE_OR_BRACKET =
  /[<>\p{Cc}\p{Zl}\p{Zp}]|(?![\u200c\u200d])\p{Cf}|(?! )\p{Zs}/u;
// U+3002 is a dot for a domain name, and normalization keeps it.
const ADDRESS_SYNTAX = /[ "(),.:;<>@[\\\]\u3002]/;

/**
 * True when the address holds a character that `isEmail` accepts and the mailer
 * refuses: an invisible character, an angle bracket, or a non-ASCII character
 * that Unicode normalization turns into address syntax (a fullwidth `@`). No
 * mail can reach such an address. The two joiners stay, because some scripts
 * need them.
 */
export function hasUnmailableCharacter(address: string): boolean {
  if (INVISIBLE_OR_BRACKET.test(address)) return true;

  return [...address].some(
    (char) => char > '\u007f' && ADDRESS_SYNTAX.test(char.normalize('NFKC'))
  );
}

/**
 * An email address inside free text. Bounded quantifiers (RFC 5321 length
 * limits) keep the scan linear, and the alphabetic TLD keeps `pkg@1.2.3` and
 * `node_modules/@scope` in a stack intact.
 */
export const EMAIL_IN_TEXT =
  /[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.){1,8}[A-Za-z]{2,63}/g;

/**
 * Masks an email address for display in security notifications sent to the
 * OLD address during a self-service email change. Reveals only the first and
 * last character of the local-part plus the full domain.
 *
 * Examples:
 *   maskEmail('alice@example.com')   -> 'a***e@example.com'
 *   maskEmail('al@example.com')      -> 'a***l@example.com'
 *   maskEmail('a@example.com')       -> 'a***@example.com'
 */
export function maskEmail(email: string): string {
  const atIndex = email.indexOf('@');

  if (atIndex <= 0) return email;

  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex);

  if (local.length <= 1) return `${local[0]}***${domain}`;

  return `${local[0]}***${local.slice(-1)}${domain}`;
}

/** Masks each email address of a log line or an error text. */
export function maskEmailsInText(text: string): string {
  return text.includes('@')
    ? text.replaceAll(EMAIL_IN_TEXT, (email) => maskEmail(email))
    : text;
}
