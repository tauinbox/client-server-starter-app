import { BeforeApplicationShutdown, Injectable } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  FeatureFlagChangedListener,
  FLAGS_BROADCAST_COALESCE_MS
} from './feature-flag-changed.listener';
import { FeatureFlagResolverService } from '../services/feature-flag-resolver.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { settingsChangedEvent } from '../../core/settings-change-log/testing/settings-changed-event';

// Drives only the Nest lifecycle, so the case does not depend on the name of
// the hook that clears the timer.
describe('FeatureFlagChangedListener at shutdown', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('leaves no broadcast after the close for a change in the shutdown wait', async () => {
    jest.useFakeTimers();
    const resolver = { invalidateAll: jest.fn().mockResolvedValue(undefined) };
    const notifications = { pushToAll: jest.fn() };
    const query = jest.fn().mockResolvedValue([]);

    // Stands for an apply of the change log that ends in the shutdown wait.
    @Injectable()
    class ApplyInShutdownWait implements BeforeApplicationShutdown {
      constructor(private readonly flags: FeatureFlagChangedListener) {}

      beforeApplicationShutdown(): Promise<void> {
        return this.flags.handleSettingsChanged(
          settingsChangedEvent(
            { tables: ['feature_flags'] },
            // @ts-expect-error the listener calls only `query` of the managers
            { managers: { regional: { query }, settings: { query } } }
          )
        );
      }
    }
    const app = await Test.createTestingModule({
      providers: [
        FeatureFlagChangedListener,
        ApplyInShutdownWait,
        { provide: FeatureFlagResolverService, useValue: resolver },
        { provide: NotificationsService, useValue: notifications }
      ]
    }).compile();

    await app.init();
    await app.close();
    jest.advanceTimersByTime(FLAGS_BROADCAST_COALESCE_MS);

    expect(resolver.invalidateAll).toHaveBeenCalledTimes(1);
    expect(notifications.pushToAll).not.toHaveBeenCalled();
  });
});
