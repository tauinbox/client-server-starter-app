import { register } from '@prometheus-io/client';
import {
  BILLING_CATALOG_CHANGE_METRIC_NAME,
  BILLING_CATALOG_WATCH_METRIC_NAME,
  BILLING_WEBHOOK_DEAD_LETTER_METRIC_NAME,
  createBillingCatalogChangeGauge,
  createBillingCatalogWatchGauge,
  createBillingWebhookDeadLetterGauge
} from './billing-catalog.gauges';

describe('billing catalog gauges', () => {
  afterEach(() => {
    register.removeSingleMetric(BILLING_CATALOG_CHANGE_METRIC_NAME);
    register.removeSingleMetric(BILLING_CATALOG_WATCH_METRIC_NAME);
    register.removeSingleMetric(BILLING_WEBHOOK_DEAD_LETTER_METRIC_NAME);
  });

  it.each([
    {
      name: BILLING_CATALOG_CHANGE_METRIC_NAME,
      create: createBillingCatalogChangeGauge,
      empty: [{ value: null }]
    },
    {
      name: BILLING_CATALOG_WATCH_METRIC_NAME,
      create: createBillingCatalogWatchGauge,
      empty: []
    }
  ])(
    '$name is the age that the database gives, with no series before the first one',
    async ({ name, create, empty }) => {
      const query = jest
        .fn()
        .mockResolvedValueOnce(empty)
        .mockResolvedValueOnce([{ value: 12.5 }]);

      create({ query });

      expect(await register.metrics()).not.toMatch(new RegExp(`^${name}`, 'm'));
      expect(await register.metrics()).toContain(`${name} 12.5`);
    }
  );

  it('counts the dead_letter webhook deliveries at each scrape', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ value: 0 }])
      .mockResolvedValueOnce([{ value: 2 }]);

    createBillingWebhookDeadLetterGauge({ query });

    expect(await register.metrics()).toContain(
      `${BILLING_WEBHOOK_DEAD_LETTER_METRIC_NAME} 0`
    );
    expect(await register.metrics()).toContain(
      `${BILLING_WEBHOOK_DEAD_LETTER_METRIC_NAME} 2`
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining(`"status" = 'dead_letter'`)
    );
  });
});
