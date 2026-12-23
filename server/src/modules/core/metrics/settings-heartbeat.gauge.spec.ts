import { register } from '@prometheus-io/client';
import {
  SETTINGS_HEARTBEAT_METRIC_NAME,
  createSettingsHeartbeatGauge
} from './settings-heartbeat.gauge';

const SERIES = new RegExp(`^${SETTINGS_HEARTBEAT_METRIC_NAME}`, 'm');

describe('settings heartbeat gauge', () => {
  afterEach(() => {
    register.removeSingleMetric(SETTINGS_HEARTBEAT_METRIC_NAME);
  });

  it('emits the age that the settings database gives at each scrape', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ value: 3.5 }])
      .mockResolvedValueOnce([{ value: 90 }]);

    createSettingsHeartbeatGauge({ query });

    expect(await register.metrics()).toContain(
      `${SETTINGS_HEARTBEAT_METRIC_NAME} 3.5`
    );
    expect(await register.metrics()).toContain(
      `${SETTINGS_HEARTBEAT_METRIC_NAME} 90`
    );
  });

  it.each([
    ['the settings cannot be read', () => Promise.reject(new Error('denied'))],
    ['the replica holds no row yet', () => Promise.resolve([])]
  ])('emits no series while %s', async (_case, read) => {
    const query = jest
      .fn()
      .mockImplementationOnce(read)
      .mockResolvedValueOnce([{ value: 1 }])
      .mockImplementationOnce(read);

    createSettingsHeartbeatGauge({ query });

    expect(await register.metrics()).not.toMatch(SERIES);
    expect(await register.metrics()).toMatch(SERIES);
    expect(await register.metrics()).not.toMatch(SERIES);
  });

  it('reuses an already-registered metric', () => {
    const query = jest.fn();

    expect(createSettingsHeartbeatGauge({ query })).toBe(
      createSettingsHeartbeatGauge({ query })
    );
  });
});
