import { Controller, Get, Req, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { requiresSecureCookies } from '@app/shared/constants';
import { OptionalAuth } from '../../auth/decorators/optional-auth.decorator';
import { FeatureFlagResolverService } from '../services/feature-flag-resolver.service';
import { EvaluateFlagsResponseDto } from '../dtos/evaluate-flags-response.dto';
import { readAnonId, writeAnonId } from '../utils/anon-id-cookie';

type RequestWithUser = Request & {
  user?: { userId?: string; email?: string };
};

@ApiTags('Feature Flags API')
@Controller({
  path: 'feature-flags',
  version: '1'
})
export class FeatureFlagsController {
  constructor(
    private readonly resolver: FeatureFlagResolverService,
    private readonly configService: ConfigService
  ) {}

  @Get()
  @OptionalAuth()
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Evaluate feature flags for the caller. Authenticated → all flags; anonymous → public flags only.',
    description:
      "The evaluated flags of the caller. An authenticated caller gets each flag that resolves `true` plus each `public` flag, and the server omits a disabled non-public flag. An anonymous caller gets the flags with `public: true`. It returns `{ flags: Record<string, boolean>, evaluatedAt: string }`. An anonymous call sets the `nxs_anon_id` cookie only when a live public flag has a percentage rule and the caller holds no valid one. A signed-in call sets it only when a live flag has a percentage rule with `bucketBy: 'device'` and the caller holds no valid one"
  })
  @ApiOkResponse({ type: EvaluateFlagsResponseDto })
  async evaluate(
    @Req() req: RequestWithUser,
    @Res({ passthrough: true }) res: Response
  ) {
    const secure = requiresSecureCookies(
      this.configService.get<string>('ENVIRONMENT')
    );
    const anonId = readAnonId(req, secure);
    const userId = req.user?.userId;
    const { result, issuedAnonId } = userId
      ? await this.resolver.evaluateSignedIn(
          await this.resolver.buildResolverUser(userId),
          anonId,
          req
        )
      : await this.resolver.evaluateAnonymous(anonId, req);

    if (issuedAnonId !== null) writeAnonId(res, issuedAnonId, secure);

    return result;
  }
}
