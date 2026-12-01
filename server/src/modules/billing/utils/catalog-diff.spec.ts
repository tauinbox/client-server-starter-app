import { diffCatalog, type CatalogEntry } from './catalog-diff';

function plan(id: string, row: Record<string, unknown>): CatalogEntry {
  return { type: 'Plan', id, row };
}

describe('diffCatalog', () => {
  it('finds nothing in an equal catalog, whatever the order of the rows and fields', () => {
    expect(
      diffCatalog(
        [
          plan('a', { key: 'pro', prices: { paddle: { amountMinor: 1 } } }),
          plan('b', { key: 'free' })
        ],
        [
          plan('b', { key: 'free' }),
          plan('a', { prices: { paddle: { amountMinor: 1 } }, key: 'pro' })
        ]
      )
    ).toEqual([]);
  });

  it('gives only the fields that differ, nested values included', () => {
    expect(
      diffCatalog(
        [plan('a', { key: 'pro', prices: { paddle: { amountMinor: 900 } } })],
        [plan('a', { key: 'pro', prices: { paddle: { amountMinor: 1 } } })]
      )
    ).toEqual([
      {
        type: 'Plan',
        id: 'a',
        operation: 'update',
        before: { prices: { paddle: { amountMinor: 900 } } },
        after: { prices: { paddle: { amountMinor: 1 } } }
      }
    ]);
  });

  it('gives the whole row of a created and of a deleted record', () => {
    expect(
      diffCatalog([plan('a', { key: 'old' })], [plan('b', { key: 'new' })])
    ).toEqual([
      {
        type: 'Plan',
        id: 'b',
        operation: 'create',
        before: null,
        after: { key: 'new' }
      },
      {
        type: 'Plan',
        id: 'a',
        operation: 'delete',
        before: { key: 'old' },
        after: null
      }
    ]);
  });

  it('keeps a plan and a product with one id apart', () => {
    expect(
      diffCatalog(
        [plan('a', { key: 'x' })],
        [
          plan('a', { key: 'x' }),
          { type: 'Product', id: 'a', row: { key: 'y' } }
        ]
      )
    ).toEqual([
      {
        type: 'Product',
        id: 'a',
        operation: 'create',
        before: null,
        after: { key: 'y' }
      }
    ]);
  });

  it('ignores a column that a migration added or dropped', () => {
    expect(
      diffCatalog(
        [plan('a', { key: 'pro', dropped: 1 })],
        [plan('a', { key: 'pro', added: 2 })]
      )
    ).toEqual([]);
  });
});
