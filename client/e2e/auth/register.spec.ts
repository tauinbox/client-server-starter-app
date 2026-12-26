import type { Page } from '@playwright/test';
import { chooseOption, expect, test } from '../fixtures/base.fixture';

const COUNTRY = 'Country of residence';

const registerButton = (page: Page) =>
  page.getByRole('main').getByRole('button', { name: 'Register' });

async function submitRegistration(
  page: Page,
  {
    email,
    password = 'Sunrise-Kettle-19',
    country = 'Germany'
  }: { email: string; password?: string; country?: string }
): Promise<void> {
  await page.goto('/register');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Full name').fill('Jane Smith');
  await page.getByLabel('Password', { exact: true }).fill(password);
  await chooseOption(page, COUNTRY, country);
  await registerButton(page).click();
}

test.describe('Register page', () => {
  test('keeps Register disabled for each invalid value and names the reason', async ({
    _mockServer,
    page
  }) => {
    await page.goto('/register');

    const email = page.getByLabel('Email');
    const name = page.getByLabel('Full name');
    const password = page.getByLabel('Password', { exact: true });
    const submit = registerButton(page);

    await test.step('empty fields', async () => {
      await expect(submit).toBeDisabled();
      await email.click();
      await name.click();
      await password.click();
      await email.click();
      await expect(page.getByText('Email is required')).toBeVisible();
      await expect(page.getByText('Full name is required')).toBeVisible();
      await expect(page.getByText('Password is required')).toBeVisible();
    });

    // A lower-case password of enough length is valid: only the length counts.
    await test.step('valid values', async () => {
      await email.fill('test@example.com');
      await name.fill('John Doe');
      await password.fill('passwordonly');
      await chooseOption(page, COUNTRY, 'Germany');
      await expect(submit).toBeEnabled();
    });

    await test.step('an invalid email', async () => {
      await email.fill('not-an-email');
      await name.click();
      await expect(
        page.getByText('Please enter a valid email address')
      ).toBeVisible();
      await expect(submit).toBeDisabled();
      await email.fill('test@example.com');
      await expect(submit).toBeEnabled();
    });

    await test.step('a name of spaces only', async () => {
      await name.fill('   ');
      await email.click();
      await expect(page.getByText('Full name is required')).toBeVisible();
      await expect(submit).toBeDisabled();
      await name.fill('John Doe');
      await expect(submit).toBeEnabled();
    });

    await test.step('a short password', async () => {
      await password.fill('short');
      await email.click();
      await expect(
        page.getByText('Password must be at least 8 characters')
      ).toBeVisible();
      await expect(submit).toBeDisabled();
    });
  });

  test('rates the password and advises a longer one until it scores well', async ({
    _mockServer,
    page
  }) => {
    await page.goto('/register');

    const meter = page.locator('[role="progressbar"][aria-valuemax="4"]');
    const password = page.getByLabel('Password', { exact: true });
    const hint = page.getByText(/Longer is stronger/i);

    await password.fill('abc');
    await expect(meter).toHaveAttribute('data-strength', '1');
    await expect(meter).toContainText('Weak');

    await password.fill('passwordonly');
    await expect(hint).toBeVisible();

    await password.fill('correcthorsebatterystaple');
    await expect(meter).toHaveAttribute('data-strength', '4');
    await expect(meter).toContainText('Strong');
    await expect(hint).toBeHidden();
  });

  test('should register successfully and redirect to login with pending verification', async ({
    _mockServer,
    page
  }) => {
    await submitRegistration(page, { email: 'newuser@example.com' });

    await expect(page).toHaveURL(/.*\/login\?registered=pending-verification$/);
    await expect(
      page.getByText(/check your email to verify your account/i)
    ).toBeVisible();
  });

  test('should show error when email already exists', async ({
    _mockServer,
    page
  }) => {
    // admin@example.com exists in seed data
    await submitRegistration(page, { email: 'admin@example.com' });

    const email = page.getByLabel('Email');
    const refusal = 'User with this email already exists';

    await expect(email).toHaveAccessibleDescription(refusal);
    await expect(email).toBeFocused();
    await expect(registerButton(page)).toBeDisabled();

    await email.fill('newcomer@example.com');
    await expect(page.getByText(refusal)).toHaveCount(0);
    await registerButton(page).click();
    await expect(page).toHaveURL(/.*\/login\?registered=pending-verification$/);
  });

  test('refuses a password listed in a public breach corpus', async ({
    _mockServer,
    page
  }) => {
    // Passes the local common-password check, so only the breach corpus can
    // refuse it once the test seeds it there.
    const breached = 'Copper-Meadow-83';

    await _mockServer.seedBreachedPasswords([breached]);
    await submitRegistration(page, {
      email: 'breached@example.com',
      password: breached
    });

    const password = page.getByLabel('Password', { exact: true });

    await expect(password).toHaveAccessibleDescription(
      'This password has appeared in a public data breach. Please choose a different one.'
    );
    await expect(password).toBeFocused();
    await expect(page).toHaveURL(/.*\/register$/);
  });

  test('refuses one of the most common passwords', async ({
    _mockServer,
    page
  }) => {
    await submitRegistration(page, {
      email: 'common@example.com',
      password: 'Password1'
    });

    await expect(
      page.getByText(
        'This password is too common, or it contains your name, your email address or the product name. Please choose a different one.'
      )
    ).toBeVisible();
    await expect(page).toHaveURL(/.*\/register$/);
  });

  test('refuses a country that no site of this service serves yet', async ({
    _mockServer,
    page
  }) => {
    await submitRegistration(page, {
      email: 'resident@example.com',
      country: 'Russia'
    });

    const country = page.getByRole('combobox', { name: COUNTRY });
    const refusal = 'Accounts for this country are not available yet';

    await expect(country).toHaveAccessibleDescription(refusal);
    await expect(country).toBeFocused();
    await expect(registerButton(page)).toBeDisabled();

    await chooseOption(page, COUNTRY, 'Germany');
    await expect(page.getByText(refusal)).toHaveCount(0);
    await registerButton(page).click();
    await expect(page).toHaveURL(/.*\/login\?registered=pending-verification$/);
  });

  test('should have a link to login page', async ({ _mockServer, page }) => {
    await page.goto('/register');

    await page.getByRole('link', { name: 'Login' }).click();

    await expect(page).toHaveURL(/.*\/login$/);
  });
});
