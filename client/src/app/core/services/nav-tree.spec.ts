import { signal } from '@angular/core';
import { describe, it, expect } from 'vitest';
import { type NavRoot, visibleNavItems } from './nav-tree';

describe('visibleNavItems', () => {
  const tree = (pageVisible: boolean, tabVisible: boolean): NavRoot[] => [
    {
      route: '/admin',
      labelKey: 'admin',
      icon: 'admin_panel_settings',
      visible: signal(true),
      children: [
        {
          route: '/admin/roles',
          labelKey: 'roles',
          visible: signal(pageVisible),
          children: [
            { route: '/admin/roles/list', labelKey: 'list' },
            {
              route: '/admin/roles/audit',
              labelKey: 'audit',
              visible: signal(tabVisible)
            }
          ]
        },
        { route: '/admin/users', labelKey: 'users' }
      ]
    },
    {
      route: '/billing',
      labelKey: 'billing',
      icon: 'credit_card',
      visible: signal(false)
    }
  ];

  it('keeps the visible nodes of each level, in order', () => {
    expect(visibleNavItems(tree(true, false))).toEqual([
      {
        route: '/admin',
        labelKey: 'admin',
        icon: 'admin_panel_settings',
        children: [
          {
            route: '/admin/roles',
            labelKey: 'roles',
            children: [
              { route: '/admin/roles/list', labelKey: 'list', children: [] }
            ]
          },
          { route: '/admin/users', labelKey: 'users', children: [] }
        ]
      }
    ]);
  });

  it('drops a hidden page together with its tabs', () => {
    const [admin] = visibleNavItems(tree(false, true));

    expect(admin.children.map(({ route }) => route)).toEqual(['/admin/users']);
  });

  it('hides a node whose children are all hidden', () => {
    const roots: NavRoot[] = [
      {
        route: '/admin',
        labelKey: 'admin',
        icon: 'admin_panel_settings',
        visible: signal(true),
        children: [
          { route: '/admin/users', labelKey: 'users', visible: signal(false) }
        ]
      }
    ];

    expect(visibleNavItems(roots)).toEqual([]);
  });

  it('refuses a fourth level at compile time', () => {
    const roots: NavRoot[] = [
      {
        route: '/a',
        labelKey: 'a',
        icon: 'x',
        visible: signal(true),
        children: [
          {
            route: '/a/b',
            labelKey: 'b',
            children: [
              {
                route: '/a/b/c',
                labelKey: 'c',
                // @ts-expect-error A tab of a page has no children.
                children: [{ route: '/a/b/c/d', labelKey: 'd' }]
              }
            ]
          }
        ]
      }
    ];

    expect(roots).toHaveLength(1);
  });
});
