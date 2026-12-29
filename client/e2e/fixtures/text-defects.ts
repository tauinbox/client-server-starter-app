import type { Page } from '@playwright/test';

/**
 * Texts and icons that are cut with no tooltip or that leave their button or
 * card, and texts and controls that lie under a control or a sticky cell. A select shows
 * its cut value in the open panel, so it is exempt. `root` limits the check to
 * one block, such as an open dialog above its page.
 */
export const textDefects = (page: Page, root = 'body'): Promise<string[]> =>
  page.locator(root).evaluate((block) => {
    type Box = { el: Element; rect: DOMRect };

    const label = ({ el }: Box): string =>
      `${el.tagName.toLowerCase()} "${el.textContent?.trim().slice(0, 40)}"`;
    const seen = [...block.querySelectorAll('*')].filter(
      (el) =>
        el.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true
        }) &&
        // The create button floats over the list, which scrolls clear of it.
        !el.closest('.cdk-visually-hidden, svg, nxs-create-button')
    );
    const texts = seen.flatMap((el): Box[] =>
      [...el.childNodes]
        .filter(
          ({ nodeType, textContent }) =>
            nodeType === Node.TEXT_NODE && textContent?.trim()
        )
        .map((node) => {
          const range = document.createRange();

          range.selectNodeContents(node);

          return { el, rect: range.getBoundingClientRect() };
        })
    );
    const isCut = ({ el, rect }: Box): boolean => {
      if (el.closest('.mat-mdc-tooltip-trigger, mat-select')) return false;

      for (let box: Element | null = el; box; box = box.parentElement) {
        const { overflowX, paddingRight } = getComputedStyle(box);

        if (overflowX === 'auto' || overflowX === 'scroll') return false;

        const holds = box.matches('button, mat-card-content');

        if (overflowX !== 'visible' || holds) {
          const { left, right } = box.getBoundingClientRect();
          const end = holds ? parseFloat(paddingRight) : 0;

          if (rect.left < left - 1 || rect.right > right - end + 1) return true;
        }
      }

      return false;
    };
    // The part of a text after its ellipsis is not on the screen.
    const shown = ({ el, rect }: Box): Box => {
      if (getComputedStyle(el).textOverflow !== 'ellipsis') return { el, rect };

      const { left, right } = el.getBoundingClientRect();
      const start = Math.max(rect.left, left);
      const width = Math.max(0, Math.min(rect.right, right) - start);

      return { el, rect: new DOMRect(start, rect.top, width, rect.height) };
    };
    const overlaps = ({ el: a, rect: one }: Box, { el: b, rect: two }: Box) =>
      !a.contains(b) &&
      !b.contains(a) &&
      Math.min(one.right, two.right) - Math.max(one.left, two.left) > 1 &&
      Math.min(one.bottom, two.bottom) - Math.max(one.top, two.top) > 1;
    const covers = seen
      .filter(
        (el) =>
          el.matches('button, a[href], .mat-column-actions') &&
          // The handle of the rail lies on its edge on purpose.
          el.closest('main, mat-toolbar')
      )
      .map((el): Box => ({ el, rect: el.getBoundingClientRect() }));

    return [
      ...texts.filter(isCut).map((text) => `cut: ${label(text)}`),
      ...[...texts.map(shown), ...covers].flatMap((under) =>
        covers
          .filter((over) => overlaps(under, over))
          .map((over) => `covered: ${label(under)} by ${label(over)}`)
      )
    ];
  });
