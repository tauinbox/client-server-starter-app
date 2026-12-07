import { AUDIT_LOG_LIST_QUERY } from '@app/shared/constants';
import { ListCursorQueryDto } from '../../../common/dtos';

export class AuditLogCursorQueryDto extends ListCursorQueryDto(
  AUDIT_LOG_LIST_QUERY
) {}
