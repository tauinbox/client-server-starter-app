import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { ErrorIssue } from './entities/error-issue.entity';
import { ErrorEvent } from './entities/error-event.entity';
import { ErrorLogAdminService } from './error-log-admin.service';
import { ErrorLogsAdminController } from './controllers/error-logs-admin.controller';
import { ErrorLogsController } from './controllers/error-logs.controller';

/**
 * The HTTP surface of the error log. It is a module of its own because the
 * admin routes need `AuthModule`, and the global `ErrorLogModule` captures the
 * errors of every module, `AuthModule` included.
 */
@Module({
  imports: [TypeOrmModule.forFeature([ErrorIssue, ErrorEvent]), AuthModule],
  providers: [ErrorLogAdminService],
  controllers: [ErrorLogsAdminController, ErrorLogsController]
})
export class ErrorLogApiModule {}
