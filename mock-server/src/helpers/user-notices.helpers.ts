import { randomUUID } from 'crypto';
import type {
  UserNotificationContent,
  UserNotificationResponse
} from '@app/shared/types';
import type { AuditContext } from './audit-context.helpers';
import { getState, logAudit } from '../state';
import { pushToUser } from '../sse-hub';
import type { MockUser, MockUserNotification } from '../types';

/** Mirrors the stored row of `UserNotificationsService.store`. */
export function storeUserNotification(
  userId: string,
  content: UserNotificationContent
): MockUserNotification {
  const state = getState();
  const user = state.users.get(userId);
  const notice: MockUserNotification = {
    ...content,
    id: randomUUID(),
    userId,
    createdAt: new Date().toISOString(),
    readAt: null
  };

  // A deleted user gets nothing. The mock sends no mail.
  if (!user || user.deletedAt) return notice;

  state.userNotifications.set(notice.id, notice);
  pushToUser(userId, { type: 'notification_created' });

  return notice;
}

export function toUserNotificationResponse({
  userId: _userId,
  ...notice
}: MockUserNotification): UserNotificationResponse {
  return notice;
}

/**
 * Account recovery (a password reset, or an administrator who sets a new
 * password or address) removes every linked provider, as the server does: a
 * provider that the previous holder linked must not keep signing in. An owner
 * who replaces the password on the profile can ask for the same.
 */
export function removeLinkedProviders(
  user: Pick<MockUser, 'id' | 'email'>,
  {
    actor,
    source,
    context
  }: {
    actor: { id: string; email: string };
    source: 'password_reset' | 'admin' | 'self';
    context: AuditContext;
  }
): void {
  const removed = getState().oauthAccounts.get(user.id) ?? [];

  getState().oauthAccounts.delete(user.id);

  for (const { provider } of removed) {
    logAudit('OAUTH_UNLINK', {
      actorId: actor.id,
      actorEmail: actor.email,
      targetId: user.id,
      targetType: 'User',
      details: { provider, source },
      context
    });
    console.log(
      `[PROVIDER UNLINKED] To: ${user.email}\n  Provider: ${provider} | IP: ${context.ip}`
    );
    storeUserNotification(user.id, {
      kind: 'provider_unlinked',
      payload: {
        provider,
        source: source === 'password_reset' ? 'reset' : source
      }
    });
  }
}
