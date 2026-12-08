import { mockId } from './ids';

import { createMockUser } from '../../../mock-server/src/factories';

export {
  createMockUser,
  createOAuthAccount
} from '../../../mock-server/src/factories';

import type { MockUser } from '../../../mock-server/src/types';
export type { MockUser };

export const defaultUser: MockUser = createMockUser({
  id: mockId('user-1'),
  email: 'test@example.com',
  name: 'John Doe',
  password: 'Password1',
  isActive: true,
  roles: ['user'],
  isEmailVerified: true,
  failedLoginAttempts: 0,
  lockedUntil: null,
  tokenRevokedAt: null,
  createdAt: '2025-01-01T00:00:00.000Z',
  updatedAt: '2025-01-01T00:00:00.000Z',
  deletedAt: null
});
