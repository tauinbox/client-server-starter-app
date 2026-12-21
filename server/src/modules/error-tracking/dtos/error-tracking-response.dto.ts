import { ApiProperty } from '@nestjs/swagger';
import {
  ERROR_ISSUE_STATUSES,
  ERROR_LEVELS,
  ERROR_SOURCES,
  type ErrorIssueStatus,
  type ErrorLevel,
  type ErrorSource
} from '@app/shared/constants';
import type {
  ErrorEventResponse,
  ErrorIssueResponse,
  StructuralDiff,
  WireType,
  _AssertNever
} from '@app/shared/types';

export class ErrorIssueResponseDto {
  @ApiProperty({ example: '123e4567-e89b-12d3-a456-426614174000' })
  id: string;

  @ApiProperty({ description: 'The SHA-256 of the grouping fields, in hex' })
  fingerprint: string;

  @ApiProperty({ enum: ERROR_SOURCES })
  source: ErrorSource;

  @ApiProperty({ enum: ERROR_LEVELS })
  level: ErrorLevel;

  @ApiProperty({
    description: 'The class of the error, or the error key of a refusal',
    example: 'TypeError'
  })
  type: string;

  @ApiProperty()
  message: string;

  @ApiProperty({ type: String, nullable: true })
  culprit: string | null;

  @ApiProperty({ enum: ERROR_ISSUE_STATUSES })
  status: ErrorIssueStatus;

  @ApiProperty({ example: 3 })
  eventCount: number;

  @ApiProperty({
    description: 'The time of the first event',
    example: '2026-12-15T10:00:00.000Z'
  })
  createdAt: Date;

  @ApiProperty({ example: '2026-12-15T10:00:00.000Z' })
  lastSeen: Date;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The release of the first event, or null when it is not known'
  })
  firstRelease: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastRelease: string | null;

  @ApiProperty({
    type: Date,
    nullable: true,
    description: 'The last time that an event reopened a resolved issue'
  })
  regressedAt: Date | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The release of the event that last reopened a resolved issue'
  })
  regressedRelease: string | null;
}

export class ErrorEventResponseDto {
  @ApiProperty({ example: '123e4567-e89b-12d3-a456-426614174000' })
  id: string;

  @ApiProperty({ example: '123e4567-e89b-12d3-a456-426614174000' })
  issueId: string;

  @ApiProperty({ example: '2026-12-15T10:00:00.000Z' })
  createdAt: Date;

  @ApiProperty({ type: String, nullable: true })
  release: string | null;

  @ApiProperty({ type: String, nullable: true })
  requestId: string | null;

  @ApiProperty({ type: String, nullable: true })
  userId: string | null;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'The stack and the context of the source'
  })
  payload: Record<string, unknown>;
}

type _IssueDtoMatchesShared = _AssertNever<
  StructuralDiff<WireType<ErrorIssueResponseDto>, ErrorIssueResponse>
>;
type _SharedMatchesIssueDto = _AssertNever<
  StructuralDiff<ErrorIssueResponse, WireType<ErrorIssueResponseDto>>
>;
type _EventDtoMatchesShared = _AssertNever<
  StructuralDiff<WireType<ErrorEventResponseDto>, ErrorEventResponse>
>;
type _SharedMatchesEventDto = _AssertNever<
  StructuralDiff<ErrorEventResponse, WireType<ErrorEventResponseDto>>
>;
