import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { User } from '../../users/entities/user.entity';
import { TokensResponseDto } from '../dtos/auth-response.dto';
import type { SessionClient } from '../utils/session-client';
import { RefreshTokenService } from './refresh-token.service';
import { SessionLimitService } from './session-limit.service';
import { TokenGeneratorService } from './token-generator.service';

/**
 * The single place a sign-in turns into a session. Both the password and the
 * OAuth path go through here so the two can never drift: a plan allowance
 * applied to one only would trim a paid user's devices the moment they signed
 * in the other way.
 *
 * Token rotation deliberately does NOT use this: it replaces one session
 * instead of adding one, so it revokes and re-inserts inside a transaction and
 * runs no prune at all.
 */
@Injectable()
export class SessionIssuerService {
  constructor(
    private readonly refreshTokenService: RefreshTokenService,
    private readonly sessionLimitService: SessionLimitService,
    private readonly tokenGenerator: TokenGeneratorService
  ) {}

  /**
   * The allowance is resolved before the session starts, so the transaction of
   * `startSession` holds its lock for no read of another data source.
   * `presentedToken` is the refresh cookie that this sign-in replaces. Pass it
   * only after the credentials were accepted, so a refused sign-in ends nothing.
   *
   * Returns the User entity, not a spread: a plain object carries no
   * class-transformer metadata, so ClassSerializerInterceptor could not strip
   * `@Exclude()` fields downstream.
   *
   * The session id is minted here rather than taken from the refresh row,
   * because the access token is signed before that row exists and both have to
   * carry the same value.
   */
  async issueSession(
    user: User,
    client: SessionClient,
    presentedToken?: string
  ): Promise<{ tokens: TokensResponseDto; user: User }> {
    const sessionId = randomUUID();
    const tokens = this.tokenGenerator.generateTokens(
      user.id,
      user.email,
      sessionId
    );

    await this.refreshTokenService.startSession(user.id, {
      token: tokens.refresh_token,
      sessionId,
      client,
      maxSessions: await this.sessionLimitService.maxSessionsFor(user.id),
      presentedToken
    });

    return {
      tokens,
      user
    };
  }
}
