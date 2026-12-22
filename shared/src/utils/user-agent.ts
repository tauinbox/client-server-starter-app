/** The width of `refresh_tokens.user_agent`. */
export const MAX_USER_AGENT_LENGTH = 512;

// C0 controls, DEL and the C1 range. None of them is valid in a header value,
// and a stray one would reach the pages that show it verbatim.
const CONTROL_CHARACTERS = /\p{Cc}/gu;

/**
 * The User-Agent as the session list and the client errors store it. The
 * header is written by the client, so it is display data only: no decision
 * reads it, and each page renders it as text. An absent or blank header is
 * stored as null.
 */
export function normalizeUserAgent(
  header: string | string[] | undefined
): string | null {
  const raw = Array.isArray(header) ? header[0] : header;

  if (typeof raw !== 'string') return null;

  const clean = raw
    .replaceAll(CONTROL_CHARACTERS, '')
    .trim()
    .slice(0, MAX_USER_AGENT_LENGTH);

  return clean === '' ? null : clean;
}

export type DeviceDescription = {
  browser: string | null;
  /** The major version of the browser. */
  browserVersion: string | null;
  os: string | null;
};

// Order matters: Edge, Opera, Yandex and Samsung Internet also carry "Chrome/"
// and "Safari/", and Chrome carries "Safari/". The group is the major version.
const BROWSERS: [RegExp, string][] = [
  [/\bEdg(?:e|A|iOS)?\/(\d+)?/, 'Edge'],
  [/\b(?:OPR|Opera)\/(\d+)?/, 'Opera'],
  [/\bYaBrowser\/(\d+)?/, 'Yandex Browser'],
  [/\bSamsungBrowser\/(\d+)?/, 'Samsung Internet'],
  [/\b(?:Firefox|FxiOS)\/(\d+)?/, 'Firefox'],
  [/\b(?:Chrome|CriOS|Chromium)\/(\d+)?/, 'Chrome'],
  // The lookahead stops a retry for each digit of a long number.
  [/\bVersion\/(\d+)(?!\d).*\bSafari\//, 'Safari']
];

// Android carries "Linux", and iPadOS can carry "Mac OS X". No version: the
// browsers freeze it, so Windows 11 also sends "Windows NT 10.0".
const SYSTEMS: [RegExp, string][] = [
  [/\bAndroid\b/, 'Android'],
  [/\b(?:iPhone|iPad|iPod)\b/, 'iOS'],
  [/\bWindows\b/, 'Windows'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bMac OS X\b|\bMacintosh\b/, 'macOS'],
  [/\bLinux\b/, 'Linux']
];

/**
 * Names the browser and the operating system in a User-Agent header. It knows
 * the major ones only, and answers null for a part it does not recognise, so
 * the caller can fall back to the raw value.
 */
export function describeUserAgent(userAgent: string | null): DeviceDescription {
  const text = userAgent ?? '';
  const browser = BROWSERS.find(([pattern]) => pattern.test(text));
  const system = SYSTEMS.find(([pattern]) => pattern.test(text));

  return {
    browser: browser?.[1] ?? null,
    browserVersion: browser?.[0].exec(text)?.[1] ?? null,
    os: system?.[1] ?? null
  };
}
