import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './fixtures/base.fixture';
import { productionCsp } from './production-csp';

test.describe('the production Content-Security-Policy', () => {
  test('is the header of each page, and refuses code built from a string', async ({
    _mockServer,
    page,
    baseURL,
    cspViolations
  }) => {
    void _mockServer;
    const nginxConf = readFileSync(join(__dirname, '..', 'nginx.conf'), 'utf8');
    const { port } = new URL(baseURL ?? '');

    const response = await page.goto('/login');

    const policy = productionCsp(nginxConf, port);
    const asset = await page.request.get('/assets/i18n/en.json');

    expect(response?.headers()['content-security-policy']).toBe(policy);
    expect(asset.headers()['content-security-policy']).toBe(policy);

    // `page.evaluate` runs outside the CSP of the page, so the code comes from
    // a script of the origin, as the code of the app does.
    await page.route('**/csp-probe.js', (route) =>
      route.fulfill({
        contentType: 'text/javascript',
        body: `try { new Function('return 1')(); document.body.dataset.evalResult = 'ran'; }
          catch (error) { document.body.dataset.evalResult = error.name; }`
      })
    );
    await page.addScriptTag({ url: '/csp-probe.js' });

    await expect(page.locator('body')).toHaveAttribute(
      'data-eval-result',
      'EvalError'
    );
    await expect
      .poll(() => cspViolations.map(({ directive }) => directive))
      .toEqual(['script-src']);
    // The refusal above is the subject of this test, not a defect.
    cspViolations.splice(0);
  });

  test.describe('read from nginx.conf', () => {
    const header = (policy: string) =>
      `add_header Content-Security-Policy "${policy}" always;`;

    test('gives the API host of a region the e2e origin, and skips a comment', () => {
      const conf = [
        `# ${header("default-src 'none'")}`,
        `server { ${header("default-src 'self'; connect-src 'self' https://ru-api.$host")} }`
      ].join('\n');

      expect(productionCsp(conf, '4200')).toBe(
        "default-src 'self'; connect-src 'self' http://ru-api.nexus.localhost:4200"
      );
    });

    test('refuses no policy, two policies and an nginx variable it cannot fill', () => {
      expect(() => productionCsp('server {}', '4200')).toThrow(/found 0/);
      expect(() =>
        productionCsp(`${header('a')}\n${header('b')}`, '4200')
      ).toThrow(/found 2/);
      expect(() =>
        productionCsp(header("connect-src 'self' https://$host"), '4200')
      ).toThrow(/nginx variable/);
    });
  });
});
