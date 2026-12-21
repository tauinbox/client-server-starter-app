import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import {
  ERROR_ISSUE_STATUSES,
  ERROR_LEVELS,
  ERROR_SOURCES,
  type ErrorIssueStatus,
  type ErrorLevel,
  type ErrorSource
} from '@app/shared/constants';
import { bigintNumberTransformer } from '../../../common/utils/bigint-number.transformer';

/** The events of one fingerprint. */
@Entity('error_issues')
export class ErrorIssue {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 64, unique: true })
  fingerprint: string;

  @Column({ type: 'enum', enum: ERROR_SOURCES })
  source: ErrorSource;

  @Column({ type: 'enum', enum: ERROR_LEVELS })
  level: ErrorLevel;

  @Column({ type: 'varchar', length: 200 })
  type: string;

  @Column({ type: 'text' })
  message: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  culprit: string | null;

  @Column({ type: 'enum', enum: ERROR_ISSUE_STATUSES, default: 'unresolved' })
  status: ErrorIssueStatus;

  @Column({
    name: 'event_count',
    type: 'bigint',
    transformer: bigintNumberTransformer
  })
  eventCount: number;

  // The time of the first event. Named `createdAt`, the default sort key of
  // every list.
  @Column({ name: 'first_seen', type: 'timestamptz', precision: 3 })
  createdAt: Date;

  @Column({ name: 'last_seen', type: 'timestamptz', precision: 3 })
  lastSeen: Date;

  @Column({
    name: 'first_release',
    type: 'varchar',
    length: 64,
    nullable: true
  })
  firstRelease: string | null;

  @Column({ name: 'last_release', type: 'varchar', length: 64, nullable: true })
  lastRelease: string | null;

  @Column({ name: 'regressed_at', type: 'timestamptz', nullable: true })
  regressedAt: Date | null;

  @Column({
    name: 'regressed_release',
    type: 'varchar',
    length: 64,
    nullable: true
  })
  regressedRelease: string | null;
}
