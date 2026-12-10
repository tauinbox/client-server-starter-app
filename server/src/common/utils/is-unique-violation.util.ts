const PG_UNIQUE_VIOLATION = '23505';
const PG_LOCK_NOT_AVAILABLE = '55P03';

/**
 * The SQLSTATE of a PostgreSQL error. TypeORM copies the driver error's
 * properties onto QueryFailedError, but the pg driver's own errors arrive
 * unwrapped, so both shapes are accepted.
 */
function pgErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;

  const { code, driverError } = error as {
    code?: string;
    driverError?: { code?: string };
  };

  return code ?? driverError?.code;
}

/** True when the error is a PostgreSQL unique_violation. */
export function isUniqueViolation(error: unknown): boolean {
  return pgErrorCode(error) === PG_UNIQUE_VIOLATION;
}

/** True when a statement stopped at its `lock_timeout` (lock_not_available). */
export function isLockNotAvailable(error: unknown): boolean {
  return pgErrorCode(error) === PG_LOCK_NOT_AVAILABLE;
}
