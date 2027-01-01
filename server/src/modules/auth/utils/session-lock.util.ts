import { type EntityManager, In } from 'typeorm';
import { User } from '../../users/entities/user.entity';

/**
 * Runs `operation` in a transaction that holds the session lock of each named
 * user: the `users` row. A rotation, a sign-in and each end of a named session
 * take it, because a delete that waits for a row which a rotation replaces does
 * not see the successor row, and the session would outlive its reported end.
 * `AuthService.revokeAllUserSessions` does not take it: there the
 * `tokenRevokedAt` stamp ends a successor row that its delete missed.
 *
 * The rows are locked in the order of their ids, so two sign-ins that replace
 * the sessions of each other cannot deadlock. `FOR NO KEY UPDATE` does not wait
 * for the key-share locks that an insert with a foreign key to the user takes.
 * A soft-deleted account has sessions to end too.
 */
export function withSessionLock<T>(
  source: Pick<EntityManager, 'transaction'>,
  userIds: string[],
  operation: (manager: EntityManager) => Promise<T>
): Promise<T> {
  return source.transaction(async (manager) => {
    await manager.find(User, {
      select: { id: true },
      where: { id: In(userIds) },
      order: { id: 'ASC' },
      withDeleted: true,
      lock: { mode: 'for_no_key_update' }
    });

    return operation(manager);
  });
}
