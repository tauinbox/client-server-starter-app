import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { maxLength } from 'class-validator';
import type { Request } from 'express';
import { Strategy } from 'passport-local';
import { extractAuditContext } from '../../../common/utils/audit-context.util';
import { normalizeEmail } from '@app/shared/utils/email';
import { MAX_EMAIL_LENGTH, MAX_PASSWORD_LENGTH } from '@app/shared/constants';
import { AuthService } from '../services/auth.service';
import { UserResponseDto } from '../../users/dtos/user-response.dto';

@Injectable()
export class LocalStrategy extends PassportStrategy(Strategy) {
  constructor(private authService: AuthService) {
    super({ usernameField: 'email', passReqToCallback: true });
  }

  /**
   * The login route has no `@Body()` DTO and guards run before pipes, so
   * passport reads the raw request body: this is the only place credentials
   * can be canonicalized before the lookup. Non-strings and values over the
   * `LoginDto` caps collapse to the empty string, so a malformed body stays on
   * the ordinary invalid-credentials path (`INVALID_CREDENTIALS`, audited,
   * constant-time) rather than being handed to the repository, or written to
   * the audit log, as is. A validation error here would break the recorded
   * `INVALID_CREDENTIALS` contract of the route.
   *
   * `maxLength` is the check `@MaxLength` runs. It counts a surrogate pair as
   * one character, so a stored password that passed the DTO still fits.
   */
  async validate(
    req: Request,
    email: unknown,
    password: unknown
  ): Promise<UserResponseDto> {
    const address = normalizeEmail(email) ?? '';

    return this.authService.validateUser(
      maxLength(address, MAX_EMAIL_LENGTH) ? address : '',
      typeof password === 'string' && maxLength(password, MAX_PASSWORD_LENGTH)
        ? password
        : '',
      extractAuditContext(req)
    );
  }
}
