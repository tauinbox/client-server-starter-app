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
