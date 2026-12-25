import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  Request,
  Res,
  UseFilters,
  UseGuards
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags
} from '@nestjs/swagger';
import { Request as ExpressRequest, Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { OAuthAccountService } from '../services/oauth-account.service';
import {
  OAuthFlowService,
  type OAuthCookie
} from '../services/oauth-flow.service';
import { GoogleOAuthGuard } from '../guards/google-oauth.guard';
import { FacebookOAuthGuard } from '../guards/facebook-oauth.guard';
import { VkOAuthGuard } from '../guards/vk-oauth.guard';
import { Public } from '../decorators/public.decorator';
import { OAuthUserProfile } from '../types/oauth-profile';
import { JwtAuthRequest } from '../types/auth.request';
import { OAuthProvider } from '../enums/oauth-provider.enum';
import {
  extractAuditActor,
  extractAuditContext
} from '../../../common/utils/audit-context.util';
import { ErrorKeys } from '@app/shared/constants';
import { CLIENT_URL } from '../providers/client-url.provider';
import { OAuthAuthenticationExceptionFilter } from '../filters/oauth-authentication-exception.filter';
import {
  OAUTH_DATA_COOKIE,
  OAUTH_LINK_COOKIE,
  OAUTH_REAUTH_COOKIE,
  OAUTH_SIGNUP_COOKIE
} from '../constants/oauth.constants';
import { ResidenceDeclarationDto } from '../dtos/register.dto';
import { AuthCookies, claimedFlow } from '../utils/auth-cookies';
import { ReauthInitDto } from '../dtos/reauth-init.dto';
import { StepUpFactorsDto } from '../dtos/step-up-factors.dto';
import { StepUpRoute } from '../decorators/step-up-route.decorator';
import type { StepUpFactors } from '../services/auth.service';
import { SignInCompletionService } from '../services/sign-in-completion.service';
import { ApiError } from '../../../common/errors/api-error';

@ApiTags('OAuth API')
@Controller({
  path: 'auth/oauth',
  version: '1'
})
@UseFilters(OAuthAuthenticationExceptionFilter)
export class OAuthController {
  constructor(
    private readonly flows: OAuthFlowService,
    private readonly oauthAccountService: OAuthAccountService,
    private readonly cookies: AuthCookies,
    private readonly signIn: SignInCompletionService,
    @Inject(CLIENT_URL) private readonly clientUrl: string
  ) {}

  // --- Link initiation ---

  @StepUpRoute(StepUpFactorsDto)
  @Post('link-init')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Initiate OAuth account linking for current user',
    description:
      'Start an OAuth account link. The body carries the current password, or the account proves itself with a `reauth_proof` minted for the operation `oauth_link`. A linked provider signs the account in and outlives every session, thus a stolen session must not plant one. Sets a cookie with a short life, thus the OAuth flow that starts next attaches the provider to the current user. The flow that starts next claims it, and no other flow can use it. A logout cancels it'
  })
  async initOAuthLink(
    @Request() req: JwtAuthRequest,
    @Body() dto: StepUpFactorsDto,
    @Res({ passthrough: true }) res: Response
  ) {
    this.setCookie(
      res,
      await this.flows.startLink(
        extractAuditActor(req),
        this.stepUpFactors(req, dto)
      )
    );

    // Cleared only now, so a rejected attempt keeps its remaining proof
    // window. The ledger already refuses a second use of the value.
    this.cookies.clearReauthProof(res);

    return { message: 'Link initiated' };
  }

  // --- Step-up re-authentication initiation ---

  @Post('reauth-init')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Initiate a step-up re-authentication through a linked provider',
    description:
      'Start a step-up re-authentication for an account that holds no password. The body names the operation the proof is for. Sets a short-lived cookie tied to the authorization flow that starts next. The callback mints a `reauth_proof` cookie for that operation, and only when the provider identity already belongs to the caller'
  })
  @ApiBody({ type: ReauthInitDto })
  initOAuthReauth(
    @Request() req: JwtAuthRequest,
    @Body() dto: ReauthInitDto,
    @Res({ passthrough: true }) res: Response
  ) {
    this.setCookie(
      res,
      this.flows.startReauth(extractAuditActor(req), dto.operation)
    );

    return { message: 'Re-authentication initiated' };
  }

  // --- Google ---

  @Public()
  @Get('google')
  @UseGuards(GoogleOAuthGuard)
  @ApiOperation({
    summary: 'Initiate Google OAuth login',
    description: 'Start an OAuth login with Google'
  })
  googleLogin(): void {
    // Guard redirects to Google
  }

  @Public()
  @Get('google/callback')
  @UseGuards(GoogleOAuthGuard)
  @ApiOperation({
    summary: 'Google OAuth callback',
    description:
      'The callback of the OAuth provider. It redirects to the client'
  })
  async googleCallback(
    @Request() req: ExpressRequest & { user: OAuthUserProfile },
    @Res() res: Response
  ) {
    return this.handleOAuthCallback(req.user, req, res);
  }

  // --- Facebook ---

  @Public()
  @Get('facebook')
  @UseGuards(FacebookOAuthGuard)
  @ApiOperation({
    summary: 'Initiate Facebook OAuth login',
    description: 'Start an OAuth login with Facebook'
  })
  facebookLogin(): void {
    // Guard redirects to Facebook
  }

  @Public()
  @Get('facebook/callback')
  @UseGuards(FacebookOAuthGuard)
  @ApiOperation({
    summary: 'Facebook OAuth callback',
    description:
      'The callback of the OAuth provider. It redirects to the client'
  })
  async facebookCallback(
    @Request() req: ExpressRequest & { user: OAuthUserProfile },
    @Res() res: Response
  ) {
    return this.handleOAuthCallback(req.user, req, res);
  }

  // --- VK ---

  @Public()
  @Get('vk')
  @UseGuards(VkOAuthGuard)
  @ApiOperation({
    summary: 'Initiate VK OAuth login',
    description: 'Start an OAuth login with VK'
  })
  vkLogin(): void {
    // Guard redirects to VK
  }

  @Public()
  @Get('vk/callback')
  @UseGuards(VkOAuthGuard)
  @ApiOperation({
    summary: 'VK OAuth callback',
    description:
      'The callback of the OAuth provider. It redirects to the client'
  })
  async vkCallback(
    @Request() req: ExpressRequest & { user: OAuthUserProfile },
    @Res() res: Response
  ) {
    return this.handleOAuthCallback(req.user, req, res);
  }

  // --- OAuth accounts management ---

  @Get('/accounts')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get linked OAuth accounts for current user',
    description: 'List the linked OAuth accounts'
  })
  @ApiOkResponse({ description: 'List of linked OAuth accounts' })
  async getOAuthAccounts(@Request() req: JwtAuthRequest) {
    const accounts = await this.oauthAccountService.findByUserId(
      req.user.userId
    );

    return accounts.map((account) => ({
      provider: account.provider,
      createdAt: account.createdAt
    }));
  }

  @StepUpRoute(StepUpFactorsDto)
  @Delete('/accounts/:provider')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Unlink an OAuth provider from current user',
    description: 'Unlink an OAuth provider'
  })
  @ApiParam({
    name: 'provider',
    enum: OAuthProvider,
    description: 'OAuth provider to unlink'
  })
  async unlinkOAuth(
    @Param('provider') provider: string,
    @Request() req: JwtAuthRequest,
    @Body() dto: StepUpFactorsDto,
    @Res({ passthrough: true }) res: Response
  ) {
    await this.flows.unlink(provider, {
      actor: extractAuditActor(req),
      stepUp: this.stepUpFactors(req, dto)
    });

    // Cleared only now, so a rejected attempt keeps its remaining proof
    // window. The ledger already refuses a second use of the value.
    this.cookies.clearReauthProof(res);

    return { message: `${provider} account unlinked successfully` };
  }

  // --- Common callback handler ---

  @Public()
  @Throttle({ default: { ttl: 60000, limit: 10 } })
  @Post('exchange')
  @ApiOperation({
    summary: 'Exchange OAuth data cookie for auth response',
    description:
      'Exchange the OAuth-data cookie from the callback for the auth response: an access token and a refresh cookie. The session is issued here, not at the callback, after the session of the presented refresh cookie ends. An account that was deactivated or deleted since the callback gets the 401 of a bad cookie, and so does a cookie issued before the last session revocation of the account (a password change or reset, an email change, an administrator action, a role change). An account that carries a second factor gets the same challenge the login route gives, and no refresh cookie. The payload is spendable once, thus a replay inside its 60 seconds is refused'
  })
  @ApiOkResponse({
    description:
      'Auth response from OAuth login, or a challenge when the account carries a second factor'
  })
  async exchangeOAuthData(
    @Request() req: ExpressRequest,
    @Res({ passthrough: true }) res: Response
  ) {
    const cookie = this.cookies.read(req, OAUTH_DATA_COOKIE);

    this.cookies.clear(res, OAUTH_DATA_COOKIE);

    if (!cookie) {
      throw new ApiError(
        ErrorKeys.AUTH.MISSING_OAUTH_DATA,
        'Missing OAuth data'
      );
    }

    const result = await this.flows.exchange(cookie, extractAuditContext(req));

    if (!('user' in result)) return result;

    return await this.signIn.complete(
      result.user,
      { req, res },
      { method: 'oauth', provider: result.provider }
    );
  }

  @Public()
  @Throttle({ default: { ttl: 60000, limit: 10 } })
  @Post('signup')
  @ApiOperation({
    summary: 'Create the account of a provider identity with its residence',
    description:
      'Create the account of a provider identity that no account holds, after the user declares the country of residence; the credential is the `oauth_signup` cookie from the callback. A country of another region is refused as at registration and keeps the cookie. Then signs the new account in'
  })
  @ApiOkResponse({ description: 'Auth response of the new account' })
  async signUpWithOAuth(
    @Request() req: ExpressRequest,
    @Body() dto: ResidenceDeclarationDto,
    @Res({ passthrough: true }) res: Response
  ) {
    const cookie = this.cookies.read(req, OAUTH_SIGNUP_COOKIE);

    if (!cookie) {
      throw new ApiError(
        ErrorKeys.AUTH.MISSING_OAUTH_DATA,
        'Missing OAuth data'
      );
    }

    const { user, provider } = await this.flows.signUp(cookie, {
      residenceCountry: dto.residenceCountry,
      context: extractAuditContext(req),
      onCookieSpent: () => this.cookies.clear(res, OAUTH_SIGNUP_COOKIE)
    });

    return await this.signIn.complete(
      user,
      { req, res },
      { method: 'oauth', provider }
    );
  }

  private async handleOAuthCallback(
    profile: OAuthUserProfile,
    req: ExpressRequest,
    res: Response
  ): Promise<void> {
    const flow = claimedFlow(this.cookies.claimedIntents(req));

    // Only the intent of this flow: an intent of another flow stays for that
    // flow.
    if (flow.kind === 'reauth') this.cookies.clear(res, OAUTH_REAUTH_COOKIE);

    if (flow.kind === 'link') this.cookies.clear(res, OAUTH_LINK_COOKIE);

    const { path, cookies } = await this.flows.completeCallback(profile, {
      flow,
      context: extractAuditContext(req)
    });

    for (const cookie of cookies) this.setCookie(res, cookie);

    res.redirect(`${this.clientUrl}${path}`);
  }

  private setCookie(
    res: Response,
    { base, value, maxAgeSeconds }: OAuthCookie
  ): void {
    this.cookies.setShortLived(res, { base, value }, maxAgeSeconds);
  }

  private stepUpFactors(
    req: JwtAuthRequest,
    { currentPassword, code }: StepUpFactorsDto
  ): StepUpFactors {
    return {
      currentPassword,
      code,
      reauthProof: this.cookies.readReauthProof(req)
    };
  }
}
