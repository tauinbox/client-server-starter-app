import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { createTransport } from 'nodemailer';
import { EMAIL_ADDRESS_CORPUS } from '@app/shared/test-fixtures/email-address-corpus';
import { ForgotPasswordDto } from '../../modules/auth/dtos/forgot-password.dto';
import { isMailAddress } from '../validators/is-mail-address';

/**
 * `@IsMailAddress()` is the address check on every DTO that carries an address
 * (`forgot-password`, `initiate-email-change`, `login`, `resend-verification`
 * and `create-user`), and it calls this same `isMailAddress` function.
 *
 * The mock server cannot import the implementation, so it calls validator.js
 * itself. This spec and its twin in `mock-server/` run the identical corpus, so
 * a validator.js release that moves a verdict in one workspace fails there
 * instead of splitting the two backends without a sound.
 */
describe('@IsMailAddress() over the shared address corpus', () => {
  it.each(
    EMAIL_ADDRESS_CORPUS.map(
      (entry) => [entry.reason, entry.address, entry.valid] as const
    )
  )('%s', (_reason, address, valid) => {
    expect(isMailAddress(address)).toBe(valid);
  });

  it('refuses every non-string value', () => {
    expect(isMailAddress(undefined)).toBe(false);
    expect(isMailAddress(null)).toBe(false);
    expect(isMailAddress(42)).toBe(false);
  });

  it('reports the same constraint and message as `@IsEmail()`', () => {
    const dto = plainToInstance(ForgotPasswordDto, {
      email: 'us\u200ber@example.com'
    });
    const [{ constraints }] = validateSync(dto);

    expect(constraints).toEqual({ isEmail: 'email must be an email' });
  });

  // An address that passes the check and that the mailer refuses gives a user
  // an account whose mails never arrive, with no error on the screen.
  it.each(
    EMAIL_ADDRESS_CORPUS.filter(({ valid }) => valid).map(
      ({ reason, address }) => [reason, address] as const
    )
  )('the mailer sends to an accepted address: %s', async (_reason, to) => {
    const transport = createTransport({ jsonTransport: true });
    const { envelope } = await transport.sendMail({
      from: 'app@example.com',
      to,
      text: 'x'
    });

    expect(envelope.to).toHaveLength(1);
  });

  it.each(
    EMAIL_ADDRESS_CORPUS.filter(({ reason }) =>
      reason.endsWith('refused by the mailer')
    ).map(({ reason, address }) => [reason, address] as const)
  )('the mailer does refuse the address: %s', async (_reason, to) => {
    const transport = createTransport({ jsonTransport: true });

    await expect(
      transport.sendMail({ from: 'app@example.com', to, text: 'x' })
    ).rejects.toMatchObject({ code: 'EENVELOPE' });
  });
});
