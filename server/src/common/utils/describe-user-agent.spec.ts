import { describeUserAgent } from '@app/shared/utils/user-agent';

describe('describeUserAgent', () => {
  const cases: [string, string, string, string, string][] = [
    [
      'Chrome on Windows',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
      'Chrome',
      '128',
      'Windows'
    ],
    [
      'Edge on Windows',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36 Edg/128.0.2739.42',
      'Edge',
      '128',
      'Windows'
    ],
    [
      'Safari on macOS',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15',
      'Safari',
      '17',
      'macOS'
    ],
    [
      'Safari on iPhone',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1',
      'Safari',
      '17',
      'iOS'
    ],
    [
      'Chrome on Android',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36',
      'Chrome',
      '128',
      'Android'
    ],
    [
      'Firefox on Linux',
      'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0',
      'Firefox',
      '130',
      'Linux'
    ],
    [
      'Yandex Browser on Windows',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 YaBrowser/24.7.0.0 Safari/537.36',
      'Yandex Browser',
      '24',
      'Windows'
    ]
  ];

  it.each(cases)('recognises %s', (_label, ua, browser, browserVersion, os) => {
    expect(describeUserAgent(ua)).toEqual({ browser, browserVersion, os });
  });

  it('answers null for parts it does not recognise', () => {
    const unknown = { browser: null, browserVersion: null, os: null };

    expect(describeUserAgent('curl/8.9.1')).toEqual(unknown);
    expect(describeUserAgent(null)).toEqual(unknown);
  });

  // A pattern that backtracks on the digits needs minutes here, and it blocks the page.
  it('reads a crafted header with a very long version', () => {
    const crafted = `Version/${'1'.repeat(20_000)}`;

    expect(describeUserAgent(crafted).browser).toBeNull();
  });

  it('keeps the name of a browser that sends no version', () => {
    expect(describeUserAgent('Firefox/')).toMatchObject({
      browser: 'Firefox',
      browserVersion: null
    });
  });
});
