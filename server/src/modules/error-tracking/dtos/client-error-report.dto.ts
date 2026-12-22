import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested
} from 'class-validator';
import {
  CLIENT_ERROR_LIMITS,
  ERROR_BREADCRUMB_KINDS,
  type ErrorBreadcrumbKind
} from '@app/shared/constants';
import type {
  ClientErrorReport,
  ClientErrorReportRequest,
  ErrorBreadcrumb,
  ErrorStackFrame
} from '@app/shared/types';

export class ClientErrorFrameDto implements ErrorStackFrame {
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'UserListComponent.load'
  })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(CLIENT_ERROR_LIMITS.text)
  function: string | null;

  @ApiProperty({ type: String, nullable: true, example: '/main-4F2K7QXA.js' })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(CLIENT_ERROR_LIMITS.text)
  file: string | null;

  @ApiProperty({ type: Number, nullable: true })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(CLIENT_ERROR_LIMITS.position)
  line: number | null;

  @ApiProperty({ type: Number, nullable: true })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(CLIENT_ERROR_LIMITS.position)
  column: number | null;

  @ApiProperty({ description: 'False for a frame of a library or the browser' })
  @IsBoolean()
  inApp: boolean;
}

export class ClientErrorBreadcrumbDto implements ErrorBreadcrumb {
  @ApiProperty({ enum: ERROR_BREADCRUMB_KINDS })
  @IsIn(ERROR_BREADCRUMB_KINDS)
  kind: ErrorBreadcrumbKind;

  @ApiProperty({ example: '2026-12-16T10:00:00.000Z' })
  @IsISO8601()
  at: string;

  @ApiProperty({ example: 'GET /api/v1/users/cursor' })
  @IsString()
  @MaxLength(CLIENT_ERROR_LIMITS.text)
  message: string;

  @ApiPropertyOptional({ description: '0 when no answer arrived' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(CLIENT_ERROR_LIMITS.status)
  status?: number;

  @ApiPropertyOptional({ description: 'The X-Request-Id of the answer' })
  @IsOptional()
  @IsString()
  @MaxLength(CLIENT_ERROR_LIMITS.requestId)
  requestId?: string;
}

export class ClientErrorReportDto implements ClientErrorReport {
  @ApiProperty({ example: 'TypeError' })
  @IsString()
  @MaxLength(CLIENT_ERROR_LIMITS.type)
  type: string;

  @ApiProperty({
    example: "Cannot read properties of undefined (reading 'id')"
  })
  @IsString()
  @MaxLength(CLIENT_ERROR_LIMITS.message)
  message: string;

  @ApiProperty({ type: [ClientErrorFrameDto] })
  @IsArray()
  @ArrayMaxSize(CLIENT_ERROR_LIMITS.frames)
  @ValidateNested({ each: true })
  @Type(() => ClientErrorFrameDto)
  frames: ClientErrorFrameDto[];

  @ApiProperty({ type: [ClientErrorBreadcrumbDto] })
  @IsArray()
  @ArrayMaxSize(CLIENT_ERROR_LIMITS.breadcrumbs)
  @ValidateNested({ each: true })
  @Type(() => ClientErrorBreadcrumbDto)
  breadcrumbs: ClientErrorBreadcrumbDto[];

  @ApiProperty({ example: '/admin/users' })
  @IsString()
  @MaxLength(CLIENT_ERROR_LIMITS.text)
  page: string;

  @ApiProperty({ description: 'The commit of the client build' })
  @IsString()
  @MaxLength(CLIENT_ERROR_LIMITS.release)
  release: string;

  @ApiProperty({
    description: 'The time of the error, by the clock of the browser',
    example: '2026-12-22T10:00:00.000Z'
  })
  @IsISO8601()
  occurredAt: string;

  @ApiProperty({ description: 'The inner width of the window', example: 1440 })
  @IsInt()
  @Min(0)
  @Max(CLIENT_ERROR_LIMITS.windowSize)
  windowWidth: number;

  @ApiProperty({ description: 'The inner height of the window', example: 900 })
  @IsInt()
  @Min(0)
  @Max(CLIENT_ERROR_LIMITS.windowSize)
  windowHeight: number;

  @ApiProperty({ example: 'ru-RU' })
  @IsString()
  @MaxLength(CLIENT_ERROR_LIMITS.language)
  language: string;

  @ApiProperty({ description: 'False when the browser had no network' })
  @IsBoolean()
  online: boolean;
}

export class ClientErrorReportRequestDto implements ClientErrorReportRequest {
  @ApiProperty({ type: [ClientErrorReportDto] })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(CLIENT_ERROR_LIMITS.reports)
  @ValidateNested({ each: true })
  @Type(() => ClientErrorReportDto)
  reports: ClientErrorReportDto[];
}
