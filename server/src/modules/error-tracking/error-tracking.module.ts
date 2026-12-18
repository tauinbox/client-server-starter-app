import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ErrorIssue } from './entities/error-issue.entity';
import { ErrorEvent } from './entities/error-event.entity';
import { ClientSourceMapsService } from './client-source-maps.service';
import { ErrorCaptureService } from './error-capture.service';
import { ErrorTrackingCleanupService } from './error-tracking-cleanup.service';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([ErrorIssue, ErrorEvent])],
  providers: [
    ClientSourceMapsService,
    ErrorCaptureService,
    ErrorTrackingCleanupService
  ],
  exports: [ErrorCaptureService]
})
export class ErrorTrackingModule {}
