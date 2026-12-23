import { buildMessage, isEmail, ValidateBy } from 'class-validator';
import { hasUnmailableCharacter } from '@app/shared/utils/email';

export function isMailAddress(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    isEmail(value) &&
    !hasUnmailableCharacter(value)
  );
}

/**
 * The address check of every DTO. It is `@IsEmail()`, with the same constraint
 * name and message, that also refuses an address the mailer cannot send to.
 */
export const IsMailAddress = (): PropertyDecorator =>
  ValidateBy({
    name: 'isEmail',
    validator: {
      validate: isMailAddress,
      defaultMessage: buildMessage(
        (eachPrefix) => `${eachPrefix}$property must be an email`
      )
    }
  });
