import type { AuditLog } from './audit-log.entity';
import type { AuditLogResponse, _AssertNever } from '@app/shared/types';

/**
 * `settingsOutcome` is the state that `SettingsWriteSettleService` reads to
 * close the row of a settings write; the list does not show it.
 */
type _ExcludedFields = 'settingsOutcome';

type _EntityFieldCoverage = _AssertNever<
  Exclude<keyof AuditLog, keyof AuditLogResponse | _ExcludedFields>
>;

type _ResponseFieldCoverage = _AssertNever<
  Exclude<keyof AuditLogResponse, keyof AuditLog>
>;
