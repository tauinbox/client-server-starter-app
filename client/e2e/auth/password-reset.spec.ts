import { expect, test } from '../fixtures/base.fixture';
import { mockId } from '../fixtures/ids';

test.describe('Password reset', () => {
  test('sends the link from the page that the login page leads to', async ({
    _mockServer,
    page
  }) => {
    await page.goto('/login');
    await page.getByRole('link', { name: /forgot password/i }).click();
    await expect(page).toHaveURL(/.*\/forgot-password$/);

    await page.getByLabel('Email').fill('user@example.com');
    await page.getByRole('button', { name: /send link/i }).click();

    // Should show success state
    await expect(page.getByText(/check your email/i)).toBeVisible();
    await expect(
      page.getByRole('main').getByRole('button', { name: 'Login' })
    ).toBeVisible();
  });

  test('resets the password by the token, so only the new one signs in', async ({
    _mockServer,
    page
  }) => {
    // Trigger forgot-password to generate a reset token
    await fetch(`${_mockServer.url}/api/v1/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'user@example.com' })
    });

    // Get the reset token from control endpoint
    const tokens = await _mockServer.getTokens();
    const resetTokens = tokens.passwordResetTokens;
    // user@example.com has id '2'
    const tokenEntry = Object.entries(resetTokens).find(
      ([, userId]) => userId === mockId('user-2')
    );

    expect(tokenEntry).toBeTruthy();
    const [token] = tokenEntry!;

    // Navigate to reset-password with the token
    await page.goto(`/reset-password?token=${token}`);

    // Should show the password form
    await expect(page.getByLabel('New password')).toBeVisible();

    // Enter new password and confirm
    await page.getByLabel('New password').fill('Quartz-Meadow-77');
    await page.getByLabel('Confirm password').fill('Quartz-Meadow-77');
    await page.getByRole('button', { name: /reset password/i }).click();

    await expect(page).toHaveURL(/\/login\?password_changed=1$/);
    await expect(
      page.getByText(
        'Your password was changed and every session was ended. Sign in with the new password.'
      )
    ).toBeVisible();

    const login = page
      .getByRole('main')
      .getByRole('button', { name: 'Login', exact: true });

    await page.getByLabel('Email').fill('user@example.com');
    await page.getByLabel('Password', { exact: true }).fill('Password1');
    await login.click();
    await expect(page.getByText('Invalid credentials')).toBeVisible();

    await page.getByLabel('Password', { exact: true }).fill('Quartz-Meadow-77');
    await login.click();

    await expect(page).toHaveURL(/.*\/profile$/);
  });

  test('should show error for invalid reset token', async ({
    _mockServer,
    page
  }) => {
    await page.goto('/reset-password?token=invalid-token-xyz');

    // The component sends the token to the server on submit, but first checks
    // if token is present. Let's fill in the password and submit.
    await expect(page.getByLabel('New password')).toBeVisible();
    await page.getByLabel('New password').fill('Quartz-Meadow-77');
    await page.getByLabel('Confirm password').fill('Quartz-Meadow-77');
    await page.getByRole('button', { name: /reset password/i }).click();

    // Should show error
    await expect(page.getByText(/invalid or expired/i)).toBeVisible();
  });

  test('should show error for an expired reset token', async ({
    _mockServer,
    page
  }) => {
    await fetch(`${_mockServer.url}/api/v1/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'user@example.com' })
    });

    const tokens = await _mockServer.getTokens();
    const tokenEntry = Object.entries(tokens.passwordResetTokens).find(
      ([, userId]) => userId === mockId('user-2')
    );

    expect(tokenEntry).toBeTruthy();
    const [token] = tokenEntry!;

    // The token lives 30 minutes, so the test ages it instead of waiting.
    await _mockServer.expireToken(token);

    await page.goto(`/reset-password?token=${token}`);
    await page.getByLabel('New password').fill('Quartz-Meadow-77');
    await page.getByLabel('Confirm password').fill('Quartz-Meadow-77');
    await page.getByRole('button', { name: /reset password/i }).click();

    await expect(page.getByText(/token has expired/i)).toBeVisible();
    await expect(page).toHaveURL(/.*\/reset-password/);
  });

  test('names each invalid value of the reset form', async ({
    _mockServer,
    page
  }) => {
    await page.goto('/reset-password?token=some-token');

    const password = page.getByLabel('New password');
    const confirmation = page.getByLabel('Confirm password');
    const leaveField = () => page.getByText('Reset password').first().click();

    await password.fill('short');
    await leaveField();
    await expect(
      page.getByText('Password must be at least 8 characters')
    ).toBeVisible();

    await password.fill('Quartz-Meadow-77');
    await confirmation.focus();
    await leaveField();
    await expect(page.getByText('Confirm your new password')).toBeVisible();

    await confirmation.fill('DifferentPassword1');
    await leaveField();
    await expect(page.getByText(/passwords do not match/i)).toBeVisible();
  });
});
