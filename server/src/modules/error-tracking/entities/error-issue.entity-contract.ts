import type { ErrorIssue } from './error-issue.entity';
import type { ErrorIssueResponse, _AssertNever } from '@app/shared/types';

type _EntityFieldCoverage = _AssertNever<
  Exclude<keyof ErrorIssue, keyof ErrorIssueResponse>
>;

type _ResponseFieldCoverage = _AssertNever<
  Exclude<keyof ErrorIssueResponse, keyof ErrorIssue>
>;
