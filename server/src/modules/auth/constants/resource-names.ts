/**
 * The resource of each `@RegisterResource`. The step of a deploy that orphans
 * the other resources reads this list, because it loads no controller:
 * `npm run check:permissions` fails when the list and the decorators differ.
 */
export const RESOURCE_NAMES = [
  'audit',
  'billing',
  'error-tracking',
  'feature-flags',
  'permissions',
  'profile',
  'regions',
  'roles',
  'users'
] as const;

export type ResourceName = (typeof RESOURCE_NAMES)[number];
