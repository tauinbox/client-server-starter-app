import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { ErrorIssue } from './entities/error-issue.entity';
import { ErrorEvent } from './entities/error-event.entity';
import { ErrorTrackingAdminService } from './error-tracking-admin.service';
import { ErrorTrackingAdminController } from './controllers/error-tracking-admin.controller';
import { ErrorTrackingController } from './controllers/error-tracking.controller';

/**
 * The HTTP surface of error tracking. It is a module of its own because the
 * admin routes need `AuthModule`, and the global `ErrorTrackingModule`
 * captures the errors of every module, `AuthModule` included.
 */
@Module({
  imports: [TypeOrmModule.forFeature([ErrorIssue, ErrorEvent]), AuthModule],
  providers: [ErrorTrackingAdminService],
  controllers: [ErrorTrackingAdminController, ErrorTrackingController]
})
export class ErrorTrackingApiModule {}
