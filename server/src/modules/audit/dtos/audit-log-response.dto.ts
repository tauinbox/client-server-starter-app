import { ApiProperty } from '@nestjs/swagger';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import type {
  AuditActionName,
  AuditLogResponse,
  StructuralDiff,
  WireType,
  _AssertNever
} from '@app/shared/types';

export class AuditLogResponseDto {
  @ApiProperty({ example: '123e4567-e89b-12d3-a456-426614174000' })
  id: string;

  @ApiProperty({ enum: AuditAction, example: AuditAction.USER_LOGIN_SUCCESS })
  action: AuditActionName;

  @ApiProperty({ type: String, nullable: true })
  actorId: string | null;

  @ApiProperty({ type: String, nullable: true })
  actorEmail: string | null;

  @ApiProperty({ type: String, nullable: true })
  targetId: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'User' })
  targetType: string | null;

  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true })
  details: Record<string, unknown> | null;

  @ApiProperty({ type: String, nullable: true })
  ipAddress: string | null;

  @ApiProperty({ type: String, nullable: true })
  requestId: string | null;

  @ApiProperty({ example: '2026-12-07T10:00:00.000Z' })
  createdAt: Date;
}

type _DtoMatchesShared = _AssertNever<
  StructuralDiff<WireType<AuditLogResponseDto>, AuditLogResponse>
>;
type _SharedMatchesDto = _AssertNever<
  StructuralDiff<AuditLogResponse, WireType<AuditLogResponseDto>>
>;
