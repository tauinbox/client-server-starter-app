import { ErrorKeys } from '@app/shared/constants';
import { thrownBy } from '../testing/thrown-by';
import { encodeCursor, decodeCursor } from './cursor.util';

describe('cursor.util', () => {
  describe('round-trip', () => {
    it('should encode and decode a sort value', () => {
      const payload = { sortValue: 'user+test@exam.com', id: 'uuid-4' };

      expect(decodeCursor(encodeCursor(payload))).toEqual(payload);
    });
  });

  // The kinds of invalid input belong to the shared codec (cursor.spec.ts).
  describe('decodeCursor — invalid input', () => {
    it('carries an errorKey, so the client can translate the refusal', () => {
      expect(thrownBy(() => decodeCursor('not-valid!!!'))).toMatchObject({
        response: {
          message: 'Invalid cursor',
          errorKey: ErrorKeys.GENERAL.INVALID_CURSOR
        }
      });
    });
  });
});
