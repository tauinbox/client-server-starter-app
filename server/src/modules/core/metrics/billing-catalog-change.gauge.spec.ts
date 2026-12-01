import { register } from 'prom-client';
import {
  BILLING_CATALOG_CHANGE_METRIC_NAME,
  createBillingCatalogChangeGauge
} from './billing-catalog-change.gauge';

const SERIES = new RegExp(`^${BILLING_CATALOG_CHANGE_METRIC_NAME}`, 'm');

describe('billing catalog change gauge', () => {
  afterEach(() => {
    register.removeSingleMetric(BILLING_CATALOG_CHANGE_METRIC_NAME);
  });

  it('emits the age of the last recorded change, and no series before the first one', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ age: null }])
      .mockResolvedValueOnce([{ age: 12.5 }]);

    createBillingCatalogChangeGauge({ query });

    expect(await register.metrics()).not.toMatch(SERIES);
    expect(await register.metrics()).toContain(
      `${BILLING_CATALOG_CHANGE_METRIC_NAME} 12.5`
    );
  });
});
