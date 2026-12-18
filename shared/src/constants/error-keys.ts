/**
 * Shared error keys used by server (in HttpException responses) and
 * client (as Transloco translation keys). The values are dot-paths
 * into the global `errors.*` namespace of the client i18n JSON files.
 *
 * Server sends `{ message: 'Human-readable fallback', errorKey: ErrorKeys.AUTH.INVALID_CREDENTIALS }`.
 * Client error interceptor resolves the key via Transloco; if no translation
 * is found it falls back to `message`.
 */
export const ErrorKeys = {
  AUTH: {
    INVALID_CREDENTIALS: 'errors.auth.invalidCredentials',
    ACCOUNT_LOCKED: 'errors.auth.accountLocked',
    EMAIL_NOT_VERIFIED: 'errors.auth.emailNotVerified',
    USER_DEACTIVATED: 'errors.auth.userDeactivated',
    USER_NOT_FOUND: 'errors.auth.userNotFound',
    OAUTH_ALREADY_LINKED: 'errors.auth.oauthAlreadyLinked',
    USER_NOT_FOUND_OR_DEACTIVATED: 'errors.auth.userNotFoundOrDeactivated',
    INVALID_VERIFICATION_TOKEN: 'errors.auth.invalidVerificationToken',
    VERIFICATION_TOKEN_EXPIRED: 'errors.auth.verificationTokenExpired',
    INVALID_RESET_TOKEN: 'errors.auth.invalidResetToken',
    RESET_TOKEN_EXPIRED: 'errors.auth.resetTokenExpired',
    INVALID_REFRESH_TOKEN: 'errors.auth.invalidRefreshToken',
    SESSION_INVALIDATED: 'errors.auth.sessionInvalidated',
    SESSION_EXPIRED: 'errors.auth.sessionExpired',
    TOKEN_REVOKED: 'errors.auth.tokenRevoked',
    TOKEN_INVALIDATED_ROTATION: 'errors.auth.tokenInvalidatedRotation',
    INVALID_TOKEN: 'errors.auth.invalidToken',
    INVALID_OAUTH_PROVIDER: 'errors.auth.invalidOauthProvider',
    MISSING_OAUTH_DATA: 'errors.auth.missingOauthData',
    INVALID_OAUTH_DATA: 'errors.auth.invalidOauthData',
    UNLINK_LAST_PROVIDER: 'errors.auth.unlinkLastProvider',
    OAUTH_PROVIDER_NOT_LINKED: 'errors.auth.oauthProviderNotLinked',
    OAUTH_PROVIDER_ALREADY_LINKED: 'errors.auth.oauthProviderAlreadyLinked',
    INVALID_CURRENT_PASSWORD: 'errors.auth.invalidCurrentPassword',
    CAPTCHA_REQUIRED: 'errors.auth.captchaRequired',
    CAPTCHA_INVALID: 'errors.auth.captchaInvalid',
    CAPTCHA_GATE_FAILURE: 'errors.auth.captchaGateFailure',
    SAME_EMAIL: 'errors.auth.sameEmail',
    PENDING_EMAIL_TOKEN_EXPIRED: 'errors.auth.pendingEmailTokenExpired',
    REAUTH_REQUIRED: 'errors.auth.reauthRequired',
    PASSWORD_BREACHED: 'errors.auth.passwordBreached',
    PASSWORD_TOO_COMMON: 'errors.auth.passwordTooCommon',
    MFA_UNAVAILABLE: 'errors.auth.mfaUnavailable',
    MFA_ALREADY_ENABLED: 'errors.auth.mfaAlreadyEnabled',
    MFA_NOT_ENABLED: 'errors.auth.mfaNotEnabled',
    MFA_SETUP_REQUIRED: 'errors.auth.mfaSetupRequired',
    MFA_INVALID_CODE: 'errors.auth.mfaInvalidCode',
    MFA_STEP_UP_INVALID_CODE: 'errors.auth.mfaStepUpInvalidCode',
    MFA_ENROLMENT_INVALID_CODE: 'errors.auth.mfaEnrolmentInvalidCode',
    MFA_INVALID_RECOVERY_CODE: 'errors.auth.mfaInvalidRecoveryCode',
    MFA_INVALID_PENDING_TOKEN: 'errors.auth.mfaInvalidPendingToken',
    MFA_ENROLMENT_REQUIRED: 'errors.auth.mfaEnrolmentRequired',
    MFA_CHALLENGE_LOCKED: 'errors.auth.mfaChallengeLocked',
    MFA_STEP_UP_LOCKED: 'errors.auth.mfaStepUpLocked',
    STEP_UP_LOCKED: 'errors.auth.stepUpLocked',
    SESSION_NOT_FOUND: 'errors.auth.sessionNotFound',
    SESSION_IS_CURRENT: 'errors.auth.sessionIsCurrent',
    REFRESH_TOKEN_REQUIRED: 'errors.auth.refreshTokenRequired',
    RESIDENCE_OTHER_REGION: 'errors.auth.residenceOtherRegion',
    RESIDENCE_REGION_NOT_SERVED: 'errors.auth.residenceRegionNotServed',
    RESIDENCE_ALREADY_DECLARED: 'errors.auth.residenceAlreadyDeclared',
    RESIDENCE_CONFLICT: 'errors.auth.residenceConflict'
  },
  USERS: {
    NOT_FOUND: 'errors.users.notFound',
    EMAIL_EXISTS: 'errors.users.emailExists',
    SUPER_TARGET_FORBIDDEN: 'errors.users.superTargetForbidden',
    MFA_RESET_SELF: 'errors.users.mfaResetSelf',
    SESSION_REVOKE_SELF: 'errors.users.sessionRevokeSelf',
    MODERATION_SELF: 'errors.users.moderationSelf',
    CREDENTIAL_SELF: 'errors.users.credentialSelf',
    NOT_DELETED: 'errors.users.notDeleted'
  },
  ROLES: {
    NOT_FOUND: 'errors.roles.notFound',
    NAME_EXISTS: 'errors.roles.nameExists',
    UNKNOWN_PERMISSION: 'errors.roles.unknownPermission',
    UNKNOWN_ROLE: 'errors.roles.unknownRole',
    CANNOT_MODIFY_SYSTEM: 'errors.roles.cannotModifySystem',
    CANNOT_DELETE_SYSTEM: 'errors.roles.cannotDeleteSystem',
    CANNOT_GRANT_PERMISSION: 'errors.roles.cannotGrantPermission',
    CANNOT_LIFT_DENY: 'errors.roles.cannotLiftDeny',
    CONDITION_NOT_APPLICABLE: 'errors.roles.conditionNotApplicable',
    CONDITION_NOT_SUPPORTED: 'errors.roles.conditionNotSupported',
    CONDITION_FIELD_UNKNOWN: 'errors.roles.conditionFieldUnknown',
    ACTION_NOT_GRANTABLE: 'errors.roles.actionNotGrantable',
    GRANT_OUTSIDE_USER_ROLE: 'errors.roles.grantOutsideUserRole',
    CONDITION_BROADER_THAN_CALLER: 'errors.roles.conditionBroaderThanCaller',
    CONDITION_UNRESOLVABLE: 'errors.roles.conditionUnresolvable',
    SUPER_ROLE_ASSIGN_FORBIDDEN: 'errors.roles.superRoleAssignForbidden',
    SUPER_ROLE_REMOVE_FORBIDDEN: 'errors.roles.superRoleRemoveForbidden',
    ROLE_NOT_ASSIGNED: 'errors.roles.roleNotAssigned',
    PERMISSION_NOT_ASSIGNED: 'errors.roles.permissionNotAssigned'
  },
  RESOURCES: {
    NOT_FOUND: 'errors.resources.notFound',
    CANNOT_RESTORE: 'errors.resources.cannotRestore',
    NOT_ORPHANED: 'errors.resources.notOrphaned',
    SUBJECT_RESERVED: 'errors.resources.subjectReserved',
    ACTION_NOT_DECLARED: 'errors.resources.actionNotDeclared',
    CANNOT_WIDEN: 'errors.resources.cannotWiden'
  },
  FEATURE_FLAGS: {
    NOT_FOUND: 'errors.featureFlags.notFound',
    KEY_EXISTS: 'errors.featureFlags.keyExists',
    VERSION_CONFLICT: 'errors.featureFlags.versionConflict',
    IF_MATCH_REQUIRED: 'errors.featureFlags.ifMatchRequired',
    IF_MATCH_INVALID: 'errors.featureFlags.ifMatchInvalid',
    INVALID_RULE: 'errors.featureFlags.invalidRule',
    UNKNOWN_RULE_USER: 'errors.featureFlags.unknownRuleUser'
  },
  REGIONS: {
    NOT_FOUND: 'errors.regions.notFound',
    CANNOT_CLOSE_HOME: 'errors.regions.cannotCloseHome',
    SETTINGS_READ_ONLY: 'errors.regions.settingsReadOnly'
  },
  ERROR_TRACKING: {
    ISSUE_NOT_FOUND: 'errors.errorTracking.issueNotFound'
  },
  BILLING: {
    REGION_UNAVAILABLE: 'errors.billing.regionUnavailable',
    REGION_CHANGE_BLOCKED: 'errors.billing.regionChangeBlocked',
    PROVIDER_UNAVAILABLE: 'errors.billing.providerUnavailable',
    PROVIDER_NOT_CONFIGURED: 'errors.billing.providerNotConfigured',
    ALREADY_SUBSCRIBED: 'errors.billing.alreadySubscribed',
    PLAN_NOT_FOUND: 'errors.billing.planNotFound',
    FREE_PLAN_NOT_PURCHASABLE: 'errors.billing.freePlanNotPurchasable',
    PAY_AS_YOU_GO_IS_PREPAID: 'errors.billing.payAsYouGoIsPrepaid',
    PLAN_UNAVAILABLE_FOR_PROVIDER: 'errors.billing.planUnavailableForProvider',
    PLAN_NOT_CONFIGURED: 'errors.billing.planNotConfigured',
    SAME_PLAN: 'errors.billing.samePlan',
    CURRENT_PLAN_MISSING: 'errors.billing.currentPlanMissing',
    PRODUCT_NOT_FOUND: 'errors.billing.productNotFound',
    PRODUCT_UNAVAILABLE_FOR_PROVIDER:
      'errors.billing.productUnavailableForProvider',
    PRODUCT_NOT_CONFIGURED: 'errors.billing.productNotConfigured',
    AMOUNT_REQUIRED: 'errors.billing.amountRequired',
    AMOUNT_OUT_OF_RANGE: 'errors.billing.amountOutOfRange',
    NO_ACTIVE_SUBSCRIPTION: 'errors.billing.noActiveSubscription',
    SUBSCRIPTION_NOT_LINKED: 'errors.billing.subscriptionNotLinked',
    SUBSCRIPTION_NOT_CHANGEABLE: 'errors.billing.subscriptionNotChangeable',
    SUBSCRIPTION_BUSY: 'errors.billing.subscriptionBusy',
    SUBSCRIPTION_ALREADY_CANCELED: 'errors.billing.subscriptionAlreadyCanceled',
    CANCELLATION_SCHEDULED: 'errors.billing.cancellationScheduled',
    CANCELLATION_ALREADY_SCHEDULED:
      'errors.billing.cancellationAlreadyScheduled',
    NO_PAID_PERIOD: 'errors.billing.noPaidPeriod',
    RENEWAL_IN_PROGRESS: 'errors.billing.renewalInProgress',
    PLAN_CHANGE_APPLIED_AT_PROVIDER:
      'errors.billing.planChangeAppliedAtProvider',
    PLAN_CHANGE_PAYMENT_CONFLICT: 'errors.billing.planChangePaymentConflict',
    PLAN_CHANGE_UNFINISHED: 'errors.billing.planChangeUnfinished',
    ENTITLEMENT_REQUIRED: 'errors.billing.entitlementRequired',
    WEBHOOK_EVENT_NOT_FOUND: 'errors.billing.webhookEventNotFound',
    WEBHOOK_EVENT_NOT_REPLAYABLE: 'errors.billing.webhookEventNotReplayable',
    SUBSCRIPTION_NOT_FOUND: 'errors.billing.subscriptionNotFound',
    INVOICE_NOT_FOUND: 'errors.billing.invoiceNotFound',
    INVOICE_NOT_REFUNDABLE: 'errors.billing.invoiceNotRefundable',
    REFUND_AMOUNT_OUT_OF_RANGE: 'errors.billing.refundAmountOutOfRange',
    INSUFFICIENT_CREDITS: 'errors.billing.insufficientCredits',
    METER_NOT_DECLARED: 'errors.billing.meterNotDeclared',
    USAGE_IN_FUTURE: 'errors.billing.usageInFuture',
    USAGE_KEY_REUSED: 'errors.billing.usageKeyReused',
    PROVIDER_CHECKOUT_FAILED: 'errors.billing.providerCheckoutFailed',
    PROVIDER_REFUND_FAILED: 'errors.billing.providerRefundFailed',
    PROVIDER_STATE_UNCERTAIN: 'errors.billing.providerStateUncertain',
    PROVIDER_TIMEOUT: 'errors.billing.providerTimeout',
    PROVIDER_ERROR: 'errors.billing.providerError',
    PAYMENT_DECLINED: 'errors.billing.paymentDeclined',
    PAYMENT_METHOD_MISSING: 'errors.billing.paymentMethodMissing',
    TERMS_NOT_ACCEPTED: 'errors.billing.termsNotAccepted'
  },
  NOTIFICATIONS: {
    NOT_FOUND: 'errors.notifications.notFound'
  },
  DB: {
    UNIQUE_VIOLATION: 'errors.db.uniqueViolation',
    FOREIGN_KEY_VIOLATION: 'errors.db.foreignKeyViolation',
    NOT_NULL_VIOLATION: 'errors.db.notNullViolation',
    INVALID_INPUT: 'errors.db.invalidInput'
  },
  GENERAL: {
    RESOURCE_NOT_FOUND: 'errors.general.resourceNotFound',
    INTERNAL_SERVER_ERROR: 'errors.general.internalServerError',
    INSUFFICIENT_PERMISSIONS: 'errors.general.insufficientPermissions',
    INVALID_CURSOR: 'errors.general.invalidCursor'
  }
} as const;
