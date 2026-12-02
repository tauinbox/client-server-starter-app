import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { MfaRecoveryDto } from './mfa.dto';

/**
 * A code carries three groups. A two-group code holds 80 bits only, which is
 * too few for a plain SHA-256 digest, so the route refuses it. These cases
 * drive the same ValidationPipe the application installs.
 */
describe('MfaRecoveryDto', () => {
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true
  });

  async function transform(recoveryCode: string): Promise<unknown> {
    return await pipe.transform(
      { mfaToken: 'pending', recoveryCode },
      { type: 'body', metatype: MfaRecoveryDto }
    );
  }

  it.each([
    'ABCDEFGH-IJKLMNOP-QRSTUVWX',
    'abcdefghijklmnopqrstuvwx',
    'ABCDEFGH-IJKLMNOPQRSTUVWX'
  ])('accepts %s', async (recoveryCode) => {
    await expect(transform(recoveryCode)).resolves.toMatchObject({
      recoveryCode
    });
  });

  it.each([
    'ABCDEFGH',
    'ABCDEFGH-IJKLMNOP',
    'ABCDEFGHIJKLMNOP',
    'ABCDEFGH-IJKLMNOP-QRST',
    'ABCDEFGH-IJKLMNOP-QRSTUVWX-YZ234567',
    'ABCDEFGH-IJKLMNOP-QRSTUVW1'
  ])('rejects %s', async (recoveryCode) => {
    await expect(transform(recoveryCode)).rejects.toThrow(BadRequestException);
  });
});
