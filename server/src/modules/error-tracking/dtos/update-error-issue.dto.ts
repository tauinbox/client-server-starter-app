import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import {
  ERROR_ISSUE_STATUSES,
  type ErrorIssueStatus
} from '@app/shared/constants';
import type { UpdateErrorIssueRequest } from '@app/shared/types';

export class UpdateErrorIssueDto implements UpdateErrorIssueRequest {
  @ApiProperty({ enum: ERROR_ISSUE_STATUSES, example: 'resolved' })
  @IsIn(ERROR_ISSUE_STATUSES)
  status: ErrorIssueStatus;
}
