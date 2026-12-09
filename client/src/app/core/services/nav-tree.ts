import type { Signal } from '@angular/core';

/**
 * The sidenav is a tree of at most three levels: a top link, a page and a tab
 * of that page. The types stop at the third level, so a fourth does not
 * compile. Every node is a route, so a link to a page or to a tab of it opens
 * the same place from the menu, a bookmark or a pasted URL. A tab of a page
 * is a child route that the page shows in a `mat-tab-nav-bar`, never a tab
 * whose selection lives only in the component.
 */

/** A node of the third level: a tab of a page. */
export type NavLeaf = {
  /** The absolute URL that the node opens. */
  readonly route: string;
  readonly labelKey: string;
  /** Absent means always visible to an account that sees the parent. */
  readonly visible?: Signal<boolean>;
};

/** A node of the second level: a page, with its tabs. */
export type NavBranch = NavLeaf & {
  readonly children?: readonly NavLeaf[];
};

/** A node of the first level: a link of the rail, with its pages. */
export type NavRoot = NavLeaf & {
  readonly icon: string;
  readonly visible: Signal<boolean>;
  readonly children?: readonly NavBranch[];
};

/** A node that the account may open now, with its visible children. */
export type NavItem = {
  readonly route: string;
  readonly labelKey: string;
  readonly icon?: string;
  readonly children: readonly NavItem[];
};

type NavNode = NavLeaf & {
  readonly icon?: string;
  readonly children?: readonly NavNode[];
};

/**
 * The nodes that the account may open. A node with children but no visible
 * child is hidden too: its page would only redirect to a child.
 */
export function visibleNavItems(nodes: readonly NavNode[]): NavItem[] {
  return nodes.flatMap(({ route, labelKey, icon, visible, children = [] }) => {
    if (visible && !visible()) return [];

    const shown = visibleNavItems(children);

    if (children.length > 0 && shown.length === 0) return [];

    return [{ route, labelKey, ...(icon && { icon }), children: shown }];
  });
}

/**
 * Why a route that renders a page has no node in the sidenav tree:
 * - `detail`: a page of one record of a list (`/admin/users/:id/edit`);
 * - `flow`: a step of a flow (sign-in, a checkout return, a mailed link);
 * - `entry`: a page with its own entry point outside the tree (the profile
 *   at the foot of the rail, the notices behind the bell, the legal links);
 * - `alias`: another URL of a page that the tree holds (`/users`);
 * - `fallback`: an error page (`/forbidden`, the not-found page).
 */
export const NAV_EXEMPTIONS = [
  'detail',
  'flow',
  'entry',
  'alias',
  'fallback'
] as const;

export type NavExemption = (typeof NAV_EXEMPTIONS)[number];

/** The route `data` of a page that the sidenav tree does not hold. */
export function navExempt(kind: NavExemption): { nav: NavExemption } {
  return { nav: kind };
}
