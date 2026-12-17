import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ErrorIssue } from './entities/error-issue.entity';
import { ErrorEvent } from './entities/error-event.entity';
import { ClientSourceMapsService } from './client-source-maps.service';
import { ErrorCaptureService } from './error-capture.service';
import { ErrorLogCleanupService } from './error-log-cleanup.service';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([ErrorIssue, ErrorEvent])],
  providers: [
    ClientSourceMapsService,
    ErrorCaptureService,
    ErrorLogCleanupService
  ],
  exports: [ErrorCaptureService]
})
export class ErrorLogModule {}
