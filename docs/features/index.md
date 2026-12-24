# Feature map

Each server module and each client feature has a feature page, or the table gives the reason that
it has no page of its own. A directory has the name of its feature page. When the names are
different, the third column gives the reason.

<!-- doc-inventory: table source=feature-areas -->
| Area | Feature page | Other name because |
|---|---|---|
| `server/src/modules/audit` | [Audit log](audit-log.md) | The module writes the audit entries, and the page shows their log |
| `server/src/modules/auth` | [Authentication](authentication.md), [Access control](access-control.md) | The module holds two features |
| `server/src/modules/billing` | [Billing](billing.md) | |
| `server/src/modules/core` | No page: the infrastructure of the server. Refer to [Server modules](../server/modules.md) | Not a feature |
| `server/src/modules/entitlements` | [Billing](billing.md): the entitlements are a part of billing | A part of billing |
| `server/src/modules/error-tracking` | [Error tracking](error-tracking.md) | |
| `server/src/modules/feature-flags` | [Feature flags](feature-flags.md) | |
| `server/src/modules/mail` | No page: the mail delivery of the server. Refer to [Email](../server/email.md) | Not a feature |
| `server/src/modules/notifications` | [Notifications](notifications.md) | |
| `server/src/modules/users` | [User management](users.md) | |
| `client/src/app/features/admin` | No page: the screens of several features. Each feature page has an "In the admin panel" part | The screens of several features |
| `client/src/app/features/auth` | [Authentication](authentication.md), [Access control](access-control.md) | The feature folder holds two features |
| `client/src/app/features/billing` | [Billing](billing.md) | |
| `client/src/app/features/feature-flags` | [Feature flags](feature-flags.md) | |
| `client/src/app/features/legal` | [Legal documents](legal.md) | |
| `client/src/app/features/notifications` | [Notifications](notifications.md) | |
| `client/src/app/features/users` | [User management](users.md) | |

## Admin panel sections

Each section of the admin menu has the name that its page shows. The feature page uses the same
name for the section.

<!-- doc-inventory: table source=admin-sections -->
| Section | Feature page |
|---|---|
| **Users** | [User management](users.md) |
| **Roles** | [Access control](access-control.md) |
| **Resources** | [Access control](access-control.md) |
| **Feature flags** | [Feature flags](feature-flags.md) |
| **Subscriptions** | [Billing](billing.md) |
| **Audit log** | [Audit log](audit-log.md) |
| **Error tracking** | [Error tracking](error-tracking.md) |
