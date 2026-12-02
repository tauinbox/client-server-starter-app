import { Test } from '@nestjs/testing';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { CoreModule } from '../src/modules/core/core.module';
import { AuditService } from '../src/modules/audit/audit.service';
import { AuditLog } from '../src/modules/audit/entities/audit-log.entity';
import { withAdminDataSource } from './admin-data-source';

// Runs only when DB_HOST is set: CI provides Postgres, a bare local run skips.
const runWithInfra = process.env['DB_HOST'] ? describe : describe.skip;

runWithInfra('Audit writes at shutdown (e2e)', () => {
  const actorEmail = `audit-shutdown-${Date.now()}@example.com`;
  const writes = 20;

  const countRows = (): Promise<number> =>
    withAdminDataSource(
      (admin) => admin.getRepository(AuditLog).countBy({ actorEmail }),
      { source: 'regional' }
    );

  afterAll(async () => {
    await withAdminDataSource(
      (admin) => admin.getRepository(AuditLog).delete({ actorEmail }),
      { source: 'regional' }
    );
  });

  it('writes every fire-and-forget row that is open when the app closes', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [CoreModule.forRoot()]
    }).compile();
    const app = moduleRef.createNestApplication();

    await app.init();

    const audit = app.get(AuditService);

    for (let i = 0; i < writes; i++) {
      audit.logFireAndForget({
        action: AuditAction.USER_LOGIN_FAILURE,
        actorEmail
      });
    }

    await app.close();

    expect(await countRows()).toBe(writes);
  }, 60000);
});
