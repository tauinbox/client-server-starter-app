import type { ErrorEvent } from './error-event.entity';
import type { ErrorEventResponse, _AssertNever } from '@app/shared/types';

/** `issue` is the relation of `issueId`; no query of the list loads it. */
type _ExcludedFields = 'issue';

type _EntityFieldCoverage = _AssertNever<
  Exclude<keyof ErrorEvent, keyof ErrorEventResponse | _ExcludedFields>
>;

type _ResponseFieldCoverage = _AssertNever<
  Exclude<keyof ErrorEventResponse, keyof ErrorEvent>
>;
