import {
  expect,
  loginViaApi,
  openedDialog,
  test
} from '../fixtures/base.fixture';

// The template of this title starts with a line break. Beside an inline-block
// `::before` the break renders as a space and moves the text off the fields.
test('the title of a form dialog starts at the left edge of its fields', async ({
  _mockServer,
  page
}) => {
  await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
  await page.goto('/admin/roles');
  await page.getByRole('button', { name: 'New role' }).click();

  const dialog = await openedDialog(page);
  const offset = (): Promise<number> =>
    dialog.evaluate((el) => {
      const title = el.querySelector('.mat-mdc-dialog-title');
      const field = el.querySelector('mat-form-field');
      const text = [...(title?.childNodes ?? [])].find((node) =>
        node.textContent?.trim()
      );

      if (!text || !field) throw new Error('No title text or field');

      const range = document.createRange();

      range.setStart(text, text.textContent?.search(/\S/) ?? 0);
      range.setEnd(text, text.textContent?.trimEnd().length ?? 0);

      return (
        range.getBoundingClientRect().left - field.getBoundingClientRect().left
      );
    });

  await expect.poll(offset).toBeCloseTo(0, 0);
});
