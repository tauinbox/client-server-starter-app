import type { Page } from '@playwright/test';

/**
 * The colour of a CSS custom property in the `rgb(...)` form that computed
 * styles use. `getPropertyValue('--token')` gives the raw token text instead.
 */
export const tokenColor = (page: Page, token: string): Promise<string> =>
  page.evaluate((name) => {
    const probe = document.createElement('div');

    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const { color } = getComputedStyle(probe);

    probe.remove();

    return color;
  }, token);
