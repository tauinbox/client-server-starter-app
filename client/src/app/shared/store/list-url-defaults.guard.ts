import { inject } from '@angular/core';
import { type CanActivateFn, Router } from '@angular/router';
import { DEFAULT_SORT_BY, DEFAULT_SORT_ORDER } from '@app/shared/constants';
import type { ListFilters, ListQuerySpec } from '@app/shared/types';
import { type ListUrlKey, listUrlParam, listUrlParams } from './list-url-state';

/**
 * Opens a list with `filters` when the URL holds no param of the list. A
 * guard runs when the route is entered, not on a change of its query, so a
 * filter that the user clears on the page stays cleared.
 */
export function listUrlDefaultsGuard<S extends ListQuerySpec>(config: {
  key: ListUrlKey;
  spec: S;
  filters: Partial<ListFilters<S>>;
}): CanActivateFn {
  return (_route, state) => {
    const router = inject(Router);
    const url = router.parseUrl(state.url);
    const prefix = listUrlParam(config.key, '');

    if (Object.keys(url.queryParams).some((name) => name.startsWith(prefix))) {
      return true;
    }

    const defaults = Object.entries(
      listUrlParams(config.key, config.spec, {
        filters: config.filters,
        sortBy: DEFAULT_SORT_BY,
        sortOrder: DEFAULT_SORT_ORDER
      })
    ).filter(([, value]) => value !== null);

    url.queryParams = { ...url.queryParams, ...Object.fromEntries(defaults) };

    return url;
  };
}
