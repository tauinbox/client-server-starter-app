import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Request,
  Res,
  UseGuards
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ErrorKeys } from '@app/shared/constants';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse
} from '@nestjs/swagger';
import { packRules } from '@casl/ability/extra';
import { Response } from 'express';
import { LocalAuthGuard } from '../guards/local-auth.guard';
import { AuthService } from '../services/auth.service';
import { MfaService } from '../services/mfa.service';
import { CaslAbilityFactory } from '../casl/casl-ability.factory';
import { MfaPolicyService } from '../services/mfa-policy.service';
import { SYSTEM_ABILITY } from '../casl/app-ability';
import {
  ChangeResidenceDto,
  RegisterDto,
  ResidenceDeclarationDto
} from '../dtos/register.dto';
import { StepUpRoute } from '../decorators/step-up-route.decorator';
import { UpdateProfileDto } from '../dtos/update-profile.dto';
import { UserResponseDto } from '../../users/dtos/user-response.dto';
import { LoginDto } from '../dtos/login.dto';
import { Authorize } from '../decorators/authorize.decorator';
import { SkipMfaEnrolmentGate } from '../decorators/skip-mfa-enrolment-gate.decorator';
import { Public } from '../decorators/public.decorator';
import { UsersService } from '../../users/services/users.service';
import { AuthResponseDto, TokensResponseDto } from '../dtos/auth-response.dto';
import { MfaRequiredResponseDto } from '../dtos/mfa.dto';
import { User } from '../../users/entities/user.entity';
import { JwtAuthRequest, LocalAuthRequest } from '../types/auth.request';
import { VerifyEmailDto } from '../dtos/verify-email.dto';
import { ResendVerificationDto } from '../dtos/resend-verification.dto';
import { ForgotPasswordDto } from '../dtos/forgot-password.dto';
import { ResetPasswordDto } from '../dtos/reset-password.dto';
import { InitiateEmailChangeDto } from '../dtos/initiate-email-change.dto';
import { ConfirmEmailChangeDto } from '../dtos/confirm-email-change.dto';
import type { UserPermissionsResponse } from '@app/shared/types';
import {
  extractAuditActor,
  extractAuditContext
} from '../../../common/utils/audit-context.util';
import { CountFailuresOnlyWhenBody } from '../../core/failure-counter.decorator';
import { RegisterResource } from '../decorators/register-resource.decorator';
import { Request as ExpressRequest } from 'express';
import { CaptchaRequiredGuard } from '../captcha/captcha-required.guard';
import { AuthCookies } from '../utils/auth-cookies';
import { SignInCompletionService } from '../services/sign-in-completion.service';
import { ProfileService } from '../services/profile.service';
import { OwnSessionsService } from '../services/own-sessions.service';
import { CHALLENGE_THROTTLE } from '../constants/throttle.constants';
import { ApiError } from '../../../common/errors/api-error';

@ApiTags('Auth API')
@Controller({
  path: 'auth',
  version: '1'
})
@RegisterResource({
  name: 'profile',
  subject: 'Profile',
  displayName: 'Profile',
  description: 'User own profile',
  actions: ['update'],
  conditionalActions: []
})
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly mfaService: MfaService,
    private readonly userService: UsersService,
    private readonly caslAbilityFactory: CaslAbilityFactory,
    private readonly mfaPolicy: MfaPolicyService,
    private readonly profile: ProfileService,
    private readonly ownSessions: OwnSessionsService,
    private readonly cookies: AuthCookies,
    private readonly signIn: SignInCompletionService
  ) {}

  /**
   * OWASP session guidance: a sign-out asks the browser to drop what it holds
   * for the origin. `storage` is deliberately absent - `auth_user` in
   * localStorage is also the cross-tab sign-out signal, and clearing it from
   * the header instead of through the store would race that teardown.
   */
  private setClearSiteData(res: Response): void {
    res.setHeader('Clear-Site-Data', '"cache", "cookies"');
  }

  @Public()
  @Throttle({ default: { ttl: 3600000, limit: 5 } })
  @UseGuards(CaptchaRequiredGuard)
  @Post('register')
  @ApiOperation({
    summary: 'Register a new user',
    description:
      'Register a user and send a verification email. A taken address answers 409 and writes a `USER_REGISTER_CONFLICT` audit row. The existence of an account is intentionally discoverable here, thus the mitigation is detection. Refer to the "Account enumeration" row in the security section of the project spec'
  })
  @ApiBody({ type: RegisterDto })
  @ApiCreatedResponse({
    description: 'User has been successfully registered'
  })
  @ApiConflictResponse({ description: 'User with this email already exists' })
  register(@Body() registerDto: RegisterDto, @Request() req: ExpressRequest) {
    return this.authService.register(registerDto, extractAuditContext(req));
  }

  @Public()
  @Throttle({
    default: { ttl: 60000, limit: 3 },
    'login-long-window': CHALLENGE_THROTTLE['login-long-window']
  })
  @UseGuards(LocalAuthGuard)
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Log in with email and password',
    description:
      'Log in. Sets the `refresh_token` HttpOnly cookie and returns an access token'
  })
  @ApiBody({ type: LoginDto })
  @ApiOkResponse({
    description: 'User has been successfully logged in',
    type: AuthResponseDto
  })
  @ApiUnauthorizedResponse({ description: 'Invalid credentials' })
  async login(
    @Request() req: LocalAuthRequest,
    @Res({ passthrough: true }) res: Response
  ): Promise<
    | MfaRequiredResponseDto
    | { tokens: Omit<TokensResponseDto, 'refresh_token'>; user: User }
  > {
    // An account carrying a second factor is not signed in yet, so a correct
    // password buys only the right to present a code: no session cookie and no
    // success entry. POST /auth/mfa/verify finishes both.
    if (req.user.totpEnabledAt) {
      const { mfaToken, expiresIn } = this.mfaService.issuePendingToken(
        req.user
      );

      return { mfaRequired: true, mfaToken, expiresIn };
    }

    return await this.signIn.complete(req.user, { req, res });
  }

  @Public()
  @Throttle({ default: { ttl: 60000, limit: 5 } })
  @Post('refresh-token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Refresh access token using a refresh cookie',
    description:
      'Refresh the access token. Reads the `refresh_token` cookie and rotates it'
  })
  @ApiOkResponse({
    description: 'Tokens have been refreshed',
    type: AuthResponseDto
  })
  @ApiUnauthorizedResponse({ description: 'Invalid refresh token' })
  async refreshToken(
    @Request() req: ExpressRequest,
    @Res({ passthrough: true }) res: Response
  ) {
    const cookieToken = this.cookies.readRefresh(req);

    if (!cookieToken) {
      throw new ApiError(
        ErrorKeys.AUTH.REFRESH_TOKEN_REQUIRED,
        'Refresh token is required'
      );
    }

    const result = await this.authService.refreshTokens(
      cookieToken,
      extractAuditContext(req)
    );
    const { refresh_token, ...publicTokens } = result.tokens;

    this.cookies.setRefresh(res, refresh_token);

    return { tokens: publicTokens, user: result.user };
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Logout and invalidate refresh tokens',
    description:
      'Log out this device. It ends the session of the access token, and the session of the `refresh_token` cookie when that is another session of the same user. It leaves the other devices signed in, and cancels a started OAuth link. It answers `Clear-Site-Data`'
  })
  @ApiOkResponse({ description: 'Successfully logged out' })
  async logout(
    @Request() req: JwtAuthRequest,
    @Res({ passthrough: true }) res: Response
  ) {
    await this.ownSessions.logout(extractAuditActor(req), {
      currentSessionId: req.user.sessionId,
      refreshToken: this.cookies.readRefresh(req)
    });
    this.cookies.clearRefresh(res);
    this.cookies.clearIntents(res);
    this.setClearSiteData(res);

    return { message: 'Successfully logged out' };
  }

  @Get('profile')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get the current user profile',
    description: 'Get the profile of the current user'
  })
  @ApiOkResponse({
    description: 'Current user profile',
    type: UserResponseDto
  })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  async getProfile(@Request() req: JwtAuthRequest) {
    return await this.userService.findOne(req.user.userId, SYSTEM_ABILITY);
  }

  @Authorize(['update', 'Profile'])
  // The two-factor gate shuts the administration surface, never the account's
  // own credentials, so an account that owes its enrolment keeps this route.
  @SkipMfaEnrolmentGate()
  // The step-up of this route verifies a secret, so a refused attempt must
  // cost the caller the same budget a refused sign-in costs. A name or locale
  // edit presents no secret and is left out of that count.
  @Throttle({ 'login-long-window': CHALLENGE_THROTTLE['login-long-window'] })
  @CountFailuresOnlyWhenBody('password')
  @Patch('profile')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update the current user profile',
    description:
      'Update your own profile: the name and the password. A password change needs a fresh proof of identity with whatever factor the account holds: `currentPassword` for an account that has one (a code does not replace it, as ASVS 6.2.3 asks), a `code` for an account with OAuth only that carries an authenticator, and a `reauth_proof` cookie minted for `password_set` for an account with OAuth only and no authenticator. The change also clears `passwordResetToken`, `passwordResetExpiresAt` and the `pendingEmail` trio, thus a reset link or a confirmation link mailed before it is dead. With `removeLinkedProviders: true` (the page sends it checked), a password that replaces an existing one also removes every linked sign-in provider; the password-changed mail names the providers that still sign in'
  })
  @ApiBody({ type: UpdateProfileDto })
  @ApiOkResponse({
    description: 'Profile has been successfully updated',
    type: UserResponseDto
  })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  async updateProfile(
    @Request() req: JwtAuthRequest,
    @Body() updateProfileDto: UpdateProfileDto,
    @Res({ passthrough: true }) res: Response
  ) {
    return this.profile.update(updateProfileDto, {
      actor: extractAuditActor(req),
      reauthProof: this.cookies.readReauthProof(req),
      onSessionsEnded: () => {
        this.cookies.clearRefresh(res);
        this.cookies.clearIntents(res);
      }
    });
  }

  // No @Authorize: the client asks every account with no country before
  // anything else, so a role without the profile grant must still answer.
  @Post('profile/residence')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Declare the country of residence of an account that has none',
    description:
      'Declare the country of residence of an account that has none (`residenceCountry: null` in the user). No grant is needed, so every account can answer. The region is checked first, as at registration (409 `residenceOtherRegion` or `residenceRegionNotServed`, nothing written); then the column is written only while it is empty: an account that has a country, or the second of two concurrent declarations, gets 409 `residenceAlreadyDeclared`. A first declaration grants nothing, so it needs no step-up. The client asks such an account on `/residence` before any other signed-in page; an account that can open the admin panel (staff) is not asked'
  })
  @ApiBody({ type: ResidenceDeclarationDto })
  @ApiOkResponse({
    description: 'The country is declared',
    type: UserResponseDto
  })
  @ApiConflictResponse({
    description:
      'The country is of another region, or the account has already declared one'
  })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  declareResidence(
    @Request() req: JwtAuthRequest,
    @Body() dto: ResidenceDeclarationDto
  ) {
    return this.authService.declareResidence(req.user.userId, {
      residenceCountry: dto.residenceCountry,
      auditContext: extractAuditContext(req)
    });
  }

  // A change replaces a legal record, so it is an edit of the own profile
  // with a fresh proof. Unlike the credential routes it keeps the two-factor
  // gate: a country is not a way into the account.
  @Authorize(['update', 'Profile'])
  @StepUpRoute(ChangeResidenceDto)
  @Patch('profile/residence')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Change the declared country of residence',
    description:
      'Change the declared country. Needs `update:Profile` and a step-up with the operation `residence_change` (the current password, a code from the authenticator, or a provider proof). The region is checked before the step-up, so a refused country spends no factor. The write is keyed on the country the step-up read: a concurrent change gets 409 `residenceConflict`. The same country changes nothing. A change writes a `USER_UPDATE` audit row and mails a notice with both countries to the owner. The profile page offers it on the "Country of residence" card'
  })
  @ApiOkResponse({
    description: 'The country is changed, or was already that country',
    type: UserResponseDto
  })
  @ApiConflictResponse({
    description:
      'The country is of another region, or it changed during the request'
  })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  async changeResidence(
    @Request() req: JwtAuthRequest,
    @Body() dto: ChangeResidenceDto,
    @Res({ passthrough: true }) res: Response
  ) {
    const user = await this.authService.changeResidence(req.user.userId, {
      residenceCountry: dto.residenceCountry,
      factors: {
        currentPassword: dto.currentPassword,
        code: dto.code,
        reauthProof: this.cookies.readReauthProof(req)
      },
      auditContext: extractAuditContext(req)
    });

    // Cleared only after the change is accepted, as the email change does.
    this.cookies.clearReauthProof(res);

    return user;
  }

  // The address is the recovery channel of the password, so a role that may not
  // edit the profile may not move it either.
  @Authorize(['update', 'Profile'])
  @SkipMfaEnrolmentGate()
  @Throttle({ default: { ttl: 3600000, limit: 3 } })
  @Post('profile/email/initiate')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Initiate a self-service email change',
    description:
      'Step 1 of the self-service email change, with a limit of 3 calls each hour. It needs `update:Profile`, as `PATCH /profile` does, and skips the two-factor enrolment gate. It requires a fresh proof of identity with whatever factor the account holds: `currentPassword` for an account that has one, a `code` for an account that carries an authenticator, and a `reauth_proof` cookie from a provider round trip for an account that has neither. It stores `pendingEmail` and `pendingEmailToken` with an expiry of 1 h. It sends a confirmation link to the new address, and a masked alert with no link to the old address. The response is enumeration-safe'
  })
  @ApiBody({ type: InitiateEmailChangeDto })
  @ApiOkResponse({
    description:
      'If the new email is available, a confirmation link has been sent to it'
  })
  async initiateEmailChange(
    @Request() req: JwtAuthRequest,
    @Body() dto: InitiateEmailChangeDto,
    @Res({ passthrough: true }) res: Response
  ) {
    const proof = this.cookies.readReauthProof(req);

    const result = await this.authService.initiateEmailChange(
      req.user.userId,
      dto,
      { reauthProof: proof, auditContext: extractAuditContext(req) }
    );

    // Cleared only after the change is accepted, so a rejected attempt leaves
    // the user their remaining proof window instead of a second round trip.
    this.cookies.clearReauthProof(res);

    return result;
  }

  @Public()
  @Throttle({ default: { ttl: 60000, limit: 10 } })
  @Post('profile/email/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Confirm a self-service email change',
    description:
      'Step 2. It confirms the new address with the token, applies the change atomically, revokes each refresh token, and notifies the old address'
  })
  @ApiBody({ type: ConfirmEmailChangeDto })
  @ApiOkResponse({ description: 'Email has been updated' })
  confirmEmailChange(
    @Body() dto: ConfirmEmailChangeDto,
    @Request() req: ExpressRequest
  ) {
    return this.authService.confirmEmailChange(
      dto.token,
      extractAuditContext(req)
    );
  }

  @Get('permissions')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get current user permissions',
    description: 'Get the resolved permissions of the current user'
  })
  @ApiOkResponse({ description: 'User permissions' })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  async getPermissions(
    @Request() req: JwtAuthRequest
  ): Promise<UserPermissionsResponse> {
    const [{ ability, roles }, mfaMandatory] = await Promise.all([
      this.caslAbilityFactory.resolveForUser(req.user.userId),
      this.mfaPolicy.appliesTo(req.user.userId)
    ]);
    const roleNames = roles.map((r) => r.name);

    return {
      roles: roleNames,
      rules: packRules(ability.rules),
      mfaMandatory
    };
  }

  @Public()
  @Throttle({ default: { ttl: 60000, limit: 10 } })
  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Verify email address using token',
    description:
      'Verify an email address with a token. A completed verification writes an `EMAIL_VERIFIED` audit row'
  })
  @ApiBody({ type: VerifyEmailDto })
  @ApiOkResponse({ description: 'Email verified successfully' })
  verifyEmail(
    @Body() verifyEmailDto: VerifyEmailDto,
    @Request() req: ExpressRequest
  ) {
    return this.authService.verifyEmail(
      verifyEmailDto.token,
      extractAuditContext(req)
    );
  }

  @Public()
  @Throttle({ default: { ttl: 60000, limit: 3 } })
  @UseGuards(CaptchaRequiredGuard)
  @Post('resend-verification')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Resend email verification link',
    description:
      'Send the verification email again, with a limit of 3 calls each minute. A deactivated account gets no token and no mail, and reads the same enumeration-safe answer. A CAPTCHA token is necessary near the rate limit'
  })
  @ApiBody({ type: ResendVerificationDto })
  @ApiOkResponse({ description: 'Verification email sent if account exists' })
  resendVerification(
    @Body() dto: ResendVerificationDto,
    @Request() req: ExpressRequest
  ) {
    return this.authService.resendVerificationEmail(
      dto.email,
      extractAuditContext(req)
    );
  }

  @Public()
  @Throttle({ default: { ttl: 300000, limit: 2 } })
  @UseGuards(CaptchaRequiredGuard)
  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Request a password reset link',
    description:
      'Request a password reset email, with a limit of 2 calls each 5 minutes. A CAPTCHA token is necessary near the rate limit'
  })
  @ApiBody({ type: ForgotPasswordDto })
  @ApiOkResponse({ description: 'Password reset email sent if account exists' })
  forgotPassword(
    @Body() dto: ForgotPasswordDto,
    @Request() req: ExpressRequest
  ) {
    return this.authService.forgotPassword(dto.email, extractAuditContext(req));
  }

  @Public()
  @Throttle({ default: { ttl: 60000, limit: 10 } })
  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Reset password using token',
    description:
      "Reset the password with a token. Ends every session and removes every linked sign-in provider, with one `OAUTH_UNLINK` audit row each (`source: 'password_reset'`)"
  })
  @ApiBody({ type: ResetPasswordDto })
  @ApiOkResponse({ description: 'Password has been reset successfully' })
  resetPassword(@Body() dto: ResetPasswordDto, @Request() req: ExpressRequest) {
    return this.authService.resetPassword(
      dto.token,
      dto.password,
      extractAuditContext(req)
    );
  }
}
