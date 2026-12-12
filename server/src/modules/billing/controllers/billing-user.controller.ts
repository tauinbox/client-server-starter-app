import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Post,
  Put,
  Query,
  Req
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse
} from '@nestjs/swagger';
import type { EntitlementsResponse } from '@app/shared/types';
import type { JwtAuthRequest } from '../../auth/types/auth.request';
import { InvoiceCursorQueryDto } from '../dtos/billing-cursor-query.dto';
import { EntitlementService } from '../../entitlements/entitlement.service';
import { RequireEntitlement } from '../../entitlements/require-entitlement.decorator';
import { BillingUserService } from '../services/billing-user.service';
import { PlanChangeService } from '../services/plan-change.service';
import { EntitlementsResponseDto } from '../dtos/entitlements-response.dto';
import { CheckoutRequestDto } from '../dtos/checkout-request.dto';
import { CancelSubscriptionRequestDto } from '../dtos/cancel-subscription-request.dto';
import { ChangeSubscriptionRequestDto } from '../dtos/change-subscription-request.dto';
import { ProrationPreviewResponseDto } from '../dtos/proration-preview-response.dto';
import { RegionRequestDto } from '../dtos/region-request.dto';
import { SubscriptionResponseDto } from '../dtos/subscription-response.dto';
import { PaymentMethodResponseDto } from '../dtos/payment-method-response.dto';
import { CheckoutSessionResponseDto } from '../dtos/checkout-session-response.dto';
import { BillingRegionResponseDto } from '../dtos/billing-region-response.dto';
import { UsageSummaryResponseDto } from '../dtos/usage-summary-response.dto';
import { CreditBalanceResponseDto } from '../dtos/credit-balance-response.dto';
import { ProductResponseDto } from '../dtos/product-response.dto';
import { PurchaseRequestDto } from '../dtos/purchase-request.dto';
import { PurchaseSessionResponseDto } from '../dtos/purchase-session-response.dto';
import { extractAuditContext } from '../../../common/utils/audit-context.util';
import type { TermsAcceptance } from '../services/billing-consent.service';

function termsAcceptance(
  req: JwtAuthRequest,
  acceptedVersion: string | undefined
): TermsAcceptance {
  return {
    acceptedVersion,
    actorEmail: req.user.email,
    context: extractAuditContext(req)
  };
}

@ApiTags('Billing API')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Unauthorized' })
@Controller({
  path: 'billing',
  version: '1'
})
export class BillingUserController {
  constructor(
    private readonly billingUser: BillingUserService,
    private readonly planChange: PlanChangeService,
    private readonly entitlements: EntitlementService
  ) {}

  /**
   * Deliberately its own read rather than a field on `GET /billing/subscription`
   * or on `/auth/me`: the subscription read answers `null` for the Free-plus-grant
   * case that must stay representable, and `/auth/me` must keep working with the
   * billing feature switched off.
   */
  @Get('entitlements')
  @ApiOperation({
    summary:
      'The plan in force, the capabilities and the numeric limits of the caller. The capabilities include each active one-time grant.'
  })
  @ApiOkResponse({ type: EntitlementsResponseDto })
  getEntitlements(@Req() req: JwtAuthRequest): Promise<EntitlementsResponse> {
    return this.entitlements.capabilitiesFor(req.user.userId);
  }

  @Get('subscription')
  @ApiOperation({ summary: "The caller's current subscription, or null." })
  @ApiOkResponse({ type: SubscriptionResponseDto })
  getSubscription(@Req() req: JwtAuthRequest) {
    return this.billingUser.getCurrentSubscription(req.user.userId);
  }

  @Get('invoices')
  @ApiOperation({
    summary: "The caller's invoices, newest first (cursor-paginated)."
  })
  @ApiOkResponse({
    description: "Cursor-paginated list of the caller's invoices"
  })
  getInvoices(
    @Req() req: JwtAuthRequest,
    @Query() query: InvoiceCursorQueryDto
  ) {
    return this.billingUser.listInvoices(req.user.userId, query);
  }

  @Get('usage')
  @ApiOperation({
    summary:
      "The caller's metered usage for the current billing period, or null."
  })
  @ApiOkResponse({ type: UsageSummaryResponseDto })
  getUsage(@Req() req: JwtAuthRequest) {
    return this.billingUser.getUsageSummary(req.user.userId);
  }

  @Get('payment-method')
  @ApiOperation({
    summary: "The caller's default saved payment method, or null."
  })
  @ApiOkResponse({ type: PaymentMethodResponseDto })
  getPaymentMethod(@Req() req: JwtAuthRequest) {
    return this.billingUser.getDefaultPaymentMethod(req.user.userId);
  }

  @Post('payment-method')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Start the payment-method update flow for the current subscription (hosted by the provider).'
  })
  @ApiOkResponse({ type: CheckoutSessionResponseDto })
  updatePaymentMethod(@Req() req: JwtAuthRequest) {
    return this.billingUser.startPaymentMethodUpdate(req.user.userId);
  }

  @Delete('payment-method')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Refuse the saved card: delete it and end the subscription at the close of the period. A charge that read the card before the commit completes; every later charge is refused.'
  })
  @ApiOkResponse({ type: SubscriptionResponseDto })
  removePaymentMethod(@Req() req: JwtAuthRequest) {
    return this.billingUser.removePaymentMethod(req.user.userId, {
      actorEmail: req.user.email,
      context: extractAuditContext(req)
    });
  }

  @Get('products')
  @ApiOperation({
    summary:
      "One-time purchase catalog: active fixed-price products priced for the caller's resolved provider."
  })
  @ApiOkResponse({ type: [ProductResponseDto] })
  listProducts(@Req() req: JwtAuthRequest) {
    return this.billingUser.listProducts(req.user.userId);
  }

  @Get('credits')
  @ApiOperation({
    summary:
      "The caller's prepaid credit balance, or null when none was ever bought."
  })
  @ApiOkResponse({ type: CreditBalanceResponseDto })
  getCredits(@Req() req: JwtAuthRequest) {
    return this.billingUser.getCredits(req.user.userId);
  }

  @Post('purchase')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Start a one-time purchase (fixed-price product, or a bounded custom amount) on the resolved provider.'
  })
  @ApiOkResponse({ type: PurchaseSessionResponseDto })
  purchase(@Req() req: JwtAuthRequest, @Body() body: PurchaseRequestDto) {
    const { acceptedTermsVersion, ...request } = body;

    return this.billingUser.purchase(
      req.user.userId,
      request,
      termsAcceptance(req, acceptedTermsVersion)
    );
  }

  @Post('checkout')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Start a hosted checkout for a plan on the resolved provider.'
  })
  @ApiOkResponse({ type: CheckoutSessionResponseDto })
  checkout(@Req() req: JwtAuthRequest, @Body() body: CheckoutRequestDto) {
    return this.billingUser.checkout(
      req.user.userId,
      body.planKey,
      termsAcceptance(req, body.acceptedTermsVersion)
    );
  }

  @Post('subscription/change')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Switch the current subscription to another plan (another tier, another billing mode, or both) at once, with proration.'
  })
  @ApiOkResponse({ type: SubscriptionResponseDto })
  changePlan(
    @Req() req: JwtAuthRequest,
    @Body() body: ChangeSubscriptionRequestDto
  ) {
    return this.planChange.changePlan(req.user.userId, body.planKey);
  }

  @Post('subscription/change/preview')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Preview the prorated cost of a plan switch without applying it.'
  })
  @ApiOkResponse({ type: ProrationPreviewResponseDto })
  previewChange(
    @Req() req: JwtAuthRequest,
    @Body() body: ChangeSubscriptionRequestDto
  ) {
    return this.planChange.previewChange(req.user.userId, body.planKey);
  }

  @Post('subscription/cancel')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Cancel the current subscription (end of period by default).'
  })
  @ApiOkResponse({ type: SubscriptionResponseDto })
  cancel(
    @Req() req: JwtAuthRequest,
    @Body() body: CancelSubscriptionRequestDto
  ) {
    return this.billingUser.cancelSubscription(req.user.userId, body.mode);
  }

  @Get('region')
  @ApiOperation({
    summary:
      'The billing region of the caller: the override, the provider of the detected location and the provider in force.'
  })
  @ApiOkResponse({ type: BillingRegionResponseDto })
  getRegion(@Req() req: JwtAuthRequest) {
    return this.billingUser.getRegion(req.user.userId);
  }

  @Put('region')
  @ApiOperation({
    summary:
      'Set the billing region for the next checkout: `auto`, `ru` or `world`.'
  })
  @ApiOkResponse({ type: BillingRegionResponseDto })
  setRegion(@Req() req: JwtAuthRequest, @Body() body: RegionRequestDto) {
    return this.billingUser.setRegion(req.user.userId, body.region);
  }

  @Get('premium-content')
  @RequireEntitlement('reports')
  @ApiOperation({
    summary:
      'An example of an entitlement check: it requires the `reports` capability, and answers 403 without it.'
  })
  getPremiumContent() {
    return { available: true };
  }
}
