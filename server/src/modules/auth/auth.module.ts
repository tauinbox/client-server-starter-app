import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { buildJwtModuleOptions } from './jwt-module-options.factory';
import { PassportModule } from '@nestjs/passport';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LocalStrategy } from './strategies/local.strategy';
import { JwtStrategy } from './strategies/jwt.strategy';
import { UsersModule } from '../users/users.module';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AuthController } from './controllers/auth.controller';
import { MfaController } from './controllers/mfa.controller';
import { OAuthController } from './controllers/oauth.controller';
import { SessionsController } from './controllers/sessions.controller';
import { AuthService } from './services/auth.service';
import { MfaService } from './services/mfa.service';
import { CryptoModule } from '../../common/crypto/crypto.module';
import { OAuthService } from './services/oauth.service';
import { TokenGeneratorService } from './services/token-generator.service';
import { PurposeTokenService } from './services/purpose-token.service';
import { SETTINGS_DATA_SOURCE } from '../../data-sources';
import { RefreshToken } from './entities/refresh-token.entity';
import { OAuthAccount } from './entities/oauth-account.entity';
import { Role } from './entities/role.entity';
import { Permission } from './entities/permission.entity';
import { RolePermission } from './entities/role-permission.entity';
import { TokenCleanupService } from './services/token-cleanup.service';
import { RefreshTokenService } from './services/refresh-token.service';
import { GeoIpService } from './services/geo-ip.service';
import { OAuthAccountService } from './services/oauth-account.service';
import { GoogleStrategy } from './strategies/google.strategy';
import { FacebookStrategy } from './strategies/facebook.strategy';
import { VkStrategy } from './strategies/vk.strategy';
import { User } from '../users/entities/user.entity';
import { CaslModule } from './casl/casl.module';
import { CaptchaModule } from './captcha/captcha.module';
import { BreachedPasswordModule } from './breached-password/breached-password.module';
import { RegionModule } from '../core/region/region.module';
import { RegionRegistryModule } from '../core/region-registry/region-registry.module';
import { EntitlementsModule } from '../entitlements/entitlements.module';
import { SessionLimitService } from './services/session-limit.service';
import { SessionIssuerService } from './services/session-issuer.service';
import { SignInCompletionService } from './services/sign-in-completion.service';
import { ProfileService } from './services/profile.service';
import { OwnSessionsService } from './services/own-sessions.service';
import { OAuthFlowService } from './services/oauth-flow.service';
import { AuthCookies } from './utils/auth-cookies';
import { RoleService } from './services/role.service';
import { RolesController } from './controllers/roles.controller';
import { RbacController } from './controllers/rbac.controller';
import { Resource } from './entities/resource.entity';
import { Action } from './entities/action.entity';
import { UserRoleChangedListener } from './listeners/user-role-changed.listener';
import { SessionRevocationListener } from './listeners/session-revocation.listener';
import { clientUrlProvider } from './providers/client-url.provider';
import { OAuthAuthenticationExceptionFilter } from './filters/oauth-authentication-exception.filter';
import { OAuthFailureAudit } from './utils/oauth-failure-audit';

function conditionalProvider(
  envVar: string,
  strategyClass: new (configService: ConfigService) => unknown
) {
  return {
    provide: strategyClass,
    inject: [ConfigService],
    useFactory: (configService: ConfigService): unknown => {
      if (configService.get(envVar)) {
        return new strategyClass(configService);
      }

      // Strategy not configured — guards will throw NotFoundException
      return null;
    }
  };
}

@Module({
  imports: [
    UsersModule,
    CaslModule,
    CryptoModule,
    CaptchaModule,
    BreachedPasswordModule,
    RegionModule,
    RegionRegistryModule,
    // The concurrent-session allowance is plan-driven; the resolver carries no
    // auth dependency of its own, so this edge is one-way.
    EntitlementsModule,
    PassportModule,
    TypeOrmModule.forFeature([RefreshToken, OAuthAccount, User]),
    TypeOrmModule.forFeature(
      [Role, Permission, RolePermission, Resource, Action],
      SETTINGS_DATA_SOURCE
    ),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: buildJwtModuleOptions
    })
  ],
  controllers: [
    AuthController,
    MfaController,
    OAuthController,
    SessionsController,
    RolesController,
    RbacController
  ],
  providers: [
    AuthService,
    MfaService,
    OAuthService,
    TokenGeneratorService,
    PurposeTokenService,
    LocalStrategy,
    JwtStrategy,
    RefreshTokenService,
    GeoIpService,
    SessionLimitService,
    SessionIssuerService,
    SignInCompletionService,
    ProfileService,
    OwnSessionsService,
    OAuthFlowService,
    AuthCookies,
    TokenCleanupService,
    OAuthAccountService,
    RoleService,
    conditionalProvider('GOOGLE_CLIENT_ID', GoogleStrategy),
    conditionalProvider('FACEBOOK_CLIENT_ID', FacebookStrategy),
    conditionalProvider('VK_CLIENT_ID', VkStrategy),
    UserRoleChangedListener,
    SessionRevocationListener,
    clientUrlProvider,
    OAuthFailureAudit,
    OAuthAuthenticationExceptionFilter
  ],
  exports: [
    AuthService,
    MfaService,
    OAuthService,
    CaslModule,
    RoleService,
    RefreshTokenService,
    CaptchaModule
  ]
})
export class AuthModule {}
