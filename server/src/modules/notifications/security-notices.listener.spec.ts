import { Logger } from '@nestjs/common';
import { AccountSecurityChangedEvent } from '../auth/events/account-security-changed.event';
import { SecurityNoticesListener } from './security-notices.listener';

const EVENT = new AccountSecurityChangedEvent('user-1', {
  kind: 'password_changed',
  payload: { source: 'self' }
});

describe('SecurityNoticesListener', () => {
  let store: jest.Mock;
  let notify: jest.Mock;
  let error: jest.SpyInstance;
  let listener: SecurityNoticesListener;

  beforeEach(() => {
    store = jest.fn().mockResolvedValue(null);
    notify = jest.fn();
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    // @ts-expect-error only `store` and `notify` can be called
    listener = new SecurityNoticesListener({ store, notify });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('stores the notice and does not take the path that mails', async () => {
    await listener.onAccountSecurityChanged(EVENT);

    expect(store).toHaveBeenCalledWith('user-1', EVENT.notice);
    expect(notify).not.toHaveBeenCalled();
  });

  it('logs a failed store and does not throw it to the emitter', async () => {
    store.mockRejectedValue(new Error('db down'));

    await expect(
      listener.onAccountSecurityChanged(EVENT)
    ).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
  });
});
