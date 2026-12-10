import { QueryFailedError } from 'typeorm';
import {
  isLockNotAvailable,
  isUniqueViolation
} from './is-unique-violation.util';

describe('isLockNotAvailable', () => {
  it('detects the code on a raw driver error and on a QueryFailedError', () => {
    const driverError = Object.assign(new Error('lock timeout'), {
      code: '55P03'
    });

    expect(isLockNotAvailable({ code: '55P03' })).toBe(true);
    expect(
      isLockNotAvailable(new QueryFailedError('ALTER ...', [], driverError))
    ).toBe(true);
  });

  it('rejects other codes and errors with no code', () => {
    expect(isLockNotAvailable({ code: '57014' })).toBe(false);
    expect(isLockNotAvailable(new Error('connection lost'))).toBe(false);
    expect(isLockNotAvailable(null)).toBe(false);
  });
});

describe('isUniqueViolation', () => {
  it('detects the code on a raw driver error', () => {
    expect(isUniqueViolation({ code: '23505' })).toBe(true);
  });

  it('detects the code on a wrapped QueryFailedError', () => {
    const driverError = Object.assign(new Error('duplicate key value'), {
      code: '23505'
    });
    const error = new QueryFailedError('INSERT ...', [], driverError);

    expect(isUniqueViolation(error)).toBe(true);
  });

  it('rejects other PostgreSQL error codes', () => {
    expect(isUniqueViolation({ code: '23503' })).toBe(false);
    expect(isUniqueViolation({ driverError: { code: '23502' } })).toBe(false);
  });

  it('rejects errors carrying no code at all', () => {
    expect(isUniqueViolation(new Error('connection lost'))).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
    expect(isUniqueViolation('23505')).toBe(false);
  });
});
