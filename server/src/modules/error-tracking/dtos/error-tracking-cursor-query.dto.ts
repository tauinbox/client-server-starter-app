import {
  ERROR_EVENT_LIST_QUERY,
  ERROR_ISSUE_LIST_QUERY
} from '@app/shared/constants';
import { ListCursorQueryDto } from '../../../common/dtos';

export class ErrorIssueCursorQueryDto extends ListCursorQueryDto(
  ERROR_ISSUE_LIST_QUERY
) {}

export class ErrorEventCursorQueryDto extends ListCursorQueryDto(
  ERROR_EVENT_LIST_QUERY
) {}
