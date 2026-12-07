import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { AuditLog } from './entities/audit-log.entity';
import { AuditLogListService } from './audit-log-list.service';
import { AuditLogsAdminController } from './controllers/audit-logs-admin.controller';

/**
 * The HTTP surface of the audit log. It is a module of its own because the
 * admin route needs `AuthModule`, and `AuthModule` writes its rows through the
 * global `AuditModule`. Hosting the controller here keeps both edges one-way.
 */
@Module({
  imports: [TypeOrmModule.forFeature([AuditLog]), AuthModule],
  providers: [AuditLogListService],
  controllers: [AuditLogsAdminController]
})
export class AuditApiModule {}
