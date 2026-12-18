import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn
} from 'typeorm';
import { ErrorIssue } from './error-issue.entity';

/** One occurrence of an issue, with the context of its source. */
@Entity('error_events')
@Index('IDX_error_events_issue_created', ['issueId', 'createdAt'])
export class ErrorEvent {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'issue_id', type: 'uuid' })
  issueId: string;

  @ManyToOne(() => ErrorIssue, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'issue_id' })
  issue?: ErrorIssue;

  @Index('IDX_error_events_created_at')
  @Column({ name: 'created_at', type: 'timestamptz', precision: 3 })
  createdAt: Date;

  @Column({ type: 'varchar', length: 64, nullable: true })
  release: string | null;

  @Column({ name: 'request_id', type: 'varchar', length: 64, nullable: true })
  requestId: string | null;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId: string | null;

  /**
   * The stack and the context; never a body, a cookie or a credential.
   * `object`, as the insert types of TypeORM refuse an `unknown` leaf.
   */
  @Column({ type: 'jsonb' })
  payload: object;
}
