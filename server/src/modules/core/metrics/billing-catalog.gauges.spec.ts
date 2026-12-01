import { register } from 'prom-client';
import {
  BILLING_CATALOG_CHANGE_METRIC_NAME,
  BILLING_CATALOG_WATCH_METRIC_NAME,
  createBillingCatalogChangeGauge,
  createBillingCatalogWatchGauge
} from './billing-catalog.gauges';

describe('billing catalog gauges', () => {
  afterEach(() => {
    register.removeSingleMetric(BILLING_CATALOG_CHANGE_METRIC_NAME);
    register.removeSingleMetric(BILLING_CATALOG_WATCH_METRIC_NAME);
  });

  it.each([
    {
      name: BILLING_CATALOG_CHANGE_METRIC_NAME,
      create: createBillingCatalogChangeGauge,
      empty: [{ age: null }]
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
        .mockResolvedValueOnce([{ age: 12.5 }]);

      create({ query });

      expect(await register.metrics()).not.toMatch(new RegExp(`^${name}`, 'm'));
      expect(await register.metrics()).toContain(`${name} 12.5`);
    }
  );
});
