# Administration

## Admin Panel

- **Role management.** The sections of `/admin` (users, roles, resources, feature flags,
  subscriptions, audit log, error logs) are pages under "Admin panel" in the sidenav. The role list has create, edit and
  delete dialogs.
  `RolePermissionsDialogComponent` assigns the permissions to a role with optional CASL conditions:
  ownership, fieldMatch, userAttr and custom.
- **Resource management.** The resources section is at `/admin/resources` and needs
  `read:Permission`. The Resources table edits the display name, the description and the offered
  actions of each resource (`allowedActionNames`). An admin can offer fewer actions than the code
  checks, but never an action that the code does not check: the server answers 422
  `errors.resources.actionNotDeclared`.
- **Actions come from the code.** Each `@RegisterResource` declares the actions that its `@Authorize`
  decorators check (`actions`) and the actions whose checks read the record (`conditionalActions`).
  The startup sync writes both lists to the resource row and creates a missing action row. No admin
  creates, renames or deletes an action. The permission matrix shows each action through the client
  translation `rbacActions.<name>`. `npm run check:permissions` fails when a declared list, a check in
  the server, the client or the mock server, or a translation drifts apart.
- **Billing console.** The "Subscriptions" section of the admin menu is at `/admin/billing`. It needs `search:Billing`, and the
  public `billing` flag hides it. A cancel needs `update:Billing` and a refund needs
  `refund:Billing`, so a role can cancel subscriptions without the right to return money. It shows read-only tables of the subscriptions and the invoices of
  each customer, as a table on a desktop and as cards on a handset.

  It has the two M1 mutations. The first cancels a subscription, at the end of the period or
  immediately, through a confirmation dialog. If the subscription is no longer open, the server
  answers with a conflict and does not cancel it a second time. A period-end cancel is offered only
  for a paid row with no scheduled cancel; the server refuses a repeat with a conflict. The second
  refunds a paid invoice. It is offered only for a paid invoice with an amount above zero; the server
  refuses a paid invoice with nothing left as not refundable.

  Each list is cursor-paginated behind an infinite scroll, and each has its own store. Thus the page
  never reads a whole table. The console has full EN and RU translations.
- **Error logs.** The "Error logs" section is at `/admin/error-logs` and needs `search:ErrorLog`.
  It lists the error issues of the pool and opens on the unresolved errors. The filters are a
  search, the status, the level, the source and "Regressions only".
  The page of an issue shows the event that `?event=` selects, the newest by default. Its tabs show
  the stack, the actions before the error, the context and all events. Each request of the actions
  links to the audit log search for its request id.
  Resolve, ignore and reopen need `update:ErrorLog`. "Copy as Markdown" copies the issue and the
  shown event as text for an analysis.
- **CASL condition editors.** The permissions dialog supports the four condition types. `ownership`
  is a checkbox. `fieldMatch` and `userAttr` are JSON editors. `custom` is a visual condition builder
  with a field, operator and value form, nested `$or` and `$and` groups, a JSON preview, and a toggle
  to raw JSON.

  The `ownership`, `fieldMatch` and `userAttr` editors validate the shape of the condition inline. They
  use the shared finders of `permission-condition-shape.ts`, which are the rules that the server DTO
  applies. Thus a malformed condition blocks the save with a translated error and needs no 422 round
  trip. An example of a malformed condition is a `fieldMatch` value that is not a non-empty array.
- **Operator-safe `custom` conditions.** The `custom` branch runs `validateMongoQueryKeys()` on the
  parsed JSON from the user before any merge. That is the same allow-list that
  `PermissionConditionDto` applies on a write.

  Three inputs veto the whole permission: a `__proto__`, `constructor` or `prototype` key; a
  `$`-operator outside `ALLOWED_MONGO_OPERATORS`, such as `$where`, `$regex`, `$exists` or a typo; and
  a `$in` or `$nin` whose value is not an array of JSON scalars.

  The runtime layer uses the allow-list of the write layer. Thus a stored row cannot mean one thing to
  CASL and a different thing to the SQL list-filter translator. That translator cannot reproduce those
  operators. It also cannot bind anything except a scalar into `IN (:...p)`. For that reason the
  element rule of `fieldMatch` now also applies to raw `custom` JSON.
- **Condition translation.** `resolveConditions()` in
  `shared/src/utils/resolve-conditions.ts` translates each branch of `PermissionCondition`
  to a MongoQuery. The branches are ownership, fieldMatch, userAttr and custom. The function merges
  them in that fixed order, and a later branch wins. The `ownership.userField` key is protected: a
  collision on it vetoes the permission. To add a new condition type, add a branch to
  `resolveConditions()` and extend `PermissionCondition` in `shared/src/types/role.types.ts`.
- **Fail-closed condition resolution.** A condition that the system cannot honor as it is authored
  vetoes the whole permission. It never degrades into a wider grant.

  These inputs veto the permission: a malformed branch shape, an unknown `userAttr` attribute, invalid
  or non-object `custom` JSON, a `custom` operator outside `ALLOWED_MONGO_OPERATORS`, and a
  restriction branch that resolves to an empty query. A malformed branch shape is a `fieldMatch` value
  that is not an array or that is an empty array, a `userAttr` attribute that is not a string, an
  `ownership.userField` that is empty or not a string, a prototype-pollution key, or a `$`-prefixed
  key or attribute name.

  A condition that is not an object vetoes the permission too. The permission-write routes refuse
  one with a 422, but a row written before that check can hold an array. A deny in any entry of such
  an array makes the whole row a deny.

  The system never registers a partial resolution. A drop of the malformed part alone widens the
  intended restriction silently.

  A vetoed `deny` registers as an unconditional `cannot()`. Thus a broken deny rule never disappears
  silently. Only a condition object with no branch (a bare `effect`) registers unconditionally.
- **A delegated grant cannot widen the condition of the caller.** An administrator can hold a
  permission under a condition, for example `update:User` restricted to themselves. That administrator
  can give the permission to a role under an equal condition or a stricter condition. They cannot give
  it under a broader condition.

  The server compares the two as resolved queries. It rejects anything that is not provably narrower
  with a 403 and `errors.roles.conditionBroaderThanCaller`. Thus a delegated administrator cannot make
  a role with a wider condition and give that role to themselves. A super role is not affected.
- **The server rejects an identity-bound condition on a `create` grant.** `ownership` and `userAttr`
  both resolve to the id of the acting user. A record that does not exist yet can never carry that id.
  Thus one of these conditions on a `create` permission denies each create instead of restricting it.

  `RoleService` rejects such a grant with a 422 and `errors.roles.conditionNotApplicable`. It does this
  on the two permission-write routes, `PUT /roles/:id/permissions` and `POST /roles/:id/permissions`,
  for each caller and for a super role. The mock server mirrors the rule.

  `fieldMatch` and `custom` stay usable on `create`. The instance-level check on `POST /users` and
  `POST /roles` evaluates them against the submitted payload.
- **A condition names only the fields of its subject.** `CONDITION_FIELDS` in
  `shared/src/constants/permission.constants.ts` lists the record fields that a condition on each
  subject can use. No condition can read a column that no response sends, such as the password hash.
  A deny on a misspelt field cannot silently deny nothing. A write with another field gets a 422 with
  `errors.roles.conditionFieldUnknown`, for a super role too. A stored row with such a field fails
  closed: the allow grants nothing, and the deny denies everything. The permissions dialog shows the
  allowed fields, and the mock server mirrors the rule.
- **A condition only where a check reads the record.** CASL answers a route check on a subject type
  from the rule alone, so a conditional allow passes it as a full grant and a conditional deny stops
  nothing. A grant can carry a restriction (`ownership`, `fieldMatch`, `userAttr`, `custom`) only on an
  action that its resource lists in `conditionalActions`; elsewhere the write answers 422
  `errors.roles.conditionNotSupported`. An allow on an action that the resource does not offer answers
  422 `errors.roles.actionNotGrantable`. A stored row that breaks either rule fails closed: an allow
  grants nothing and a deny denies the whole action. `npm run check:grant-scope` lists such rows.
- **Condition shape validation at the input.** `PermissionConditionDto` enforces the inner shape of
  `ownership`, `fieldMatch` and `userAttr`. It uses the shared finders in
  `shared/src/utils/permission-condition-shape.ts`, which the client editors and the mock server also
  use.

  Thus the server rejects a partly malformed condition with a 422 at authoring time. It does not
  register a wider rule silently. An example is `{"status": ["active"], "dept": "sales"}`, where the
  author forgot the array brackets.

  A key that starts with `$` is rejected in the same way in the three branches. Such a key lands in
  the field position of the resolved MongoQuery, and the engine reads it as an operator. An allow
  grant then gives nothing, and a deny rule then stops denying.

## CASL Permission Conditions

The project uses [CASL](https://casl.js.org) (`@casl/ability` v7) with `MongoAbility`. That variant
evaluates a condition with the **MongoDB query syntax**, which has operators such as `$in`, `$lt` and
`$or`. This is a pure in-memory evaluation engine, through `@ucast/mongo2js` inside CASL v7. **No
MongoDB database is involved.**

### How conditions work

Each permission on a role can have an optional `conditions` object. The database keeps it as JSONB in
`role_permissions.conditions`.

When the server builds the CASL ability of a user, it translates each condition into a MongoDB-style
query. CASL then evaluates that query against an entity instance at run time.

```
Without conditions:  can('update', 'User')
                    -> allows updating ANY user
With conditions:    can('update', 'User', { id: currentUserId })
                    -> allows updating ONLY own record
```

The client reads the packed CASL rules from `GET /api/v1/auth/permissions`. It unpacks them into
`AppAbility` and evaluates the same conditions locally. Thus a UI element, such as an Edit button or a
Delete button, appears exactly when the server permits the operation.

### Condition types

The type definition is in `shared/src/types/role.types.ts`:

```typescript
type PermissionCondition = {
  effect?: 'allow' | 'deny';                // default 'allow'
  ownership?: { userField: string };
  fieldMatch?: Record<string, unknown[]>;
  userAttr?: Record<string, unknown>;
  custom?: string;  // JSON-stringified MongoDB query
};
```

You can combine the four condition types on one permission. The system merges them into one query
with an implicit AND. The separate `effect` flag says whether the rule becomes a CASL `can()` (allow)
or a CASL `cannot()` (deny). Refer to "Deny rules" below.

---

**Type 1: `ownership`.** It restricts access to the records that the current user owns.

It sets `query[userField] = userId`, where `userId` is the id of the authenticated user.

| Admin UI | JSON stored |  Generated CASL rule |
|----------|-------------|---------------------|
| Checkbox with a field-name input (default: `"id"`) | `{ "ownership": { "userField": "id" } }` | `can('update', 'User', { id: '<userId>' })` |

Examples:

| Scenario | userField | Effect |
|----------|-----------|--------|
| A user edits their own profile | `"id"` | `User.id` must be equal to the id of the current user |
| An author edits their own posts | `"authorId"` | `Post.authorId` must be equal |
| A manager sees their own team | `"managerId"` | `Team.managerId` must be equal |

---

**Type 2: `fieldMatch`.** It restricts access by the values of a field. It is an allowlist.

The system translates each field to a `$in` operator: `query[field] = { $in: values }`.

| Admin UI | JSON stored | Generated CASL rule |
|----------|-------------|---------------------|
| JSON textarea | `{ "fieldMatch": { "status": ["active", "pending"] } }` | `can('read', 'Order', { status: { $in: ['active', 'pending'] } })` |

Examples:

| Scenario | Configuration | Effect |
|----------|--------------|--------|
| Support sees the active users only | `{ "isActive": [true] }` | Can read a user only when `isActive === true` |
| An editor manages draft and review posts | `{ "status": ["draft", "review"] }` | Cannot touch a published post |
| A regional manager | `{ "region": ["EU", "NA"] }` | Access is limited to the EU and NA records |

---

**Type 3: `userAttr`.** It maps a field of a record to an attribute of the user.

It resolves the attribute name from a user context object: `query[field] = userContext[attrName]`.

| Admin UI | JSON stored | Generated CASL rule |
|----------|-------------|---------------------|
| JSON textarea | `{ "userAttr": { "createdBy": "id" } }` | `can('update', 'User', { createdBy: '<userId>' })` |

The user context currently has one attribute: `{ id: userId }`. To add more, for example
`departmentId` or `tenantId`, extend the `userContext` object in `resolveConditions()`
(`shared/src/utils/resolve-conditions.ts`).

The difference from `ownership`: `ownership` always maps to `userId`. `userAttr` maps to any attribute
of the user. When the user context has more attributes, this becomes the most flexible built-in type.

---

**Type 4: `custom`.** It is a raw MongoDB query for a complex condition.

The value is a **JSON string**, that is a MongoDB query in string form. The system parses it and
merges it into the condition query key by key.

| Admin UI | JSON stored | Generated CASL rule |
|----------|-------------|---------------------|
| JSON textarea with validation | `{ "custom": "{\"price\":{\"$lt\":100}}" }` | `can('update', 'Product', { price: { $lt: 100 } })` |

**Supported MongoDB operators.** These are the only operators that a `custom` condition accepts. The
set is intentionally small. It holds only the operators that the SQL list-filter on the server can
reproduce exactly. Refer to the note below. Thus a condition behaves the same against one record and
as a filter on a list.

| Operator | Meaning | Example |
|----------|---------|---------|
| `$eq` | Equals | `{ "status": { "$eq": "active" } }` or `{ "status": "active" }` |
| `$ne` | Not equals | `{ "status": { "$ne": "archived" } }` |
| `$lt` | Less than | `{ "price": { "$lt": 100 } }` |
| `$lte` | Less than or equal | `{ "price": { "$lte": 100 } }` |
| `$gt` | Greater than | `{ "quantity": { "$gt": 0 } }` |
| `$gte` | Greater than or equal | `{ "rating": { "$gte": 4 } }` |
| `$in` | In array | `{ "status": { "$in": ["active", "pending"] } }` |
| `$nin` | Not in array | `{ "role": { "$nin": ["admin", "super"] } }` |

**Logical operators.** They combine two or more conditions:

| Operator | Meaning | Example |
|----------|---------|---------|
| `$and` | All must match | `{ "$and": [{ "price": { "$lt": 100 } }, { "status": "active" }] }` |
| `$or` | Any must match | `{ "$or": [{ "status": "draft" }, { "status": "review" }] }` |
| `$nor` | None must match | `{ "$nor": [{ "status": "archived" }, { "status": "deleted" }] }` |
| `$not` | Negation | `{ "price": { "$not": { "$gt": 1000 } } }` |

Security: the parser skips a prototype-pollution key silently. Those keys are `__proto__`,
`constructor` and `prototype`.

> **SQL translation on the server (`apply-ability.util.ts`).** The translator makes an SQL `WHERE`
> fragment from the CASL conditions for the user listing. It supports exactly the operators above,
> that is `$eq`, `$ne`, `$gt`, `$gte`, `$lt`, `$lte`, `$in`, `$nin`, `$and`, `$or`, `$nor` and `$not`.
> It supports them against the user fields `id`, `email`, `name` and `isActive`.
>
> The input validation rejects each other operator at the start. Thus the accepted set and the
> translatable set are identical, and a drift-guard test enforces this.
>
> An operand must be a scalar on the two sides. The translator checks a comparison value and each
> element of a `$in` or `$nin` array, because only a scalar can go into `IN (:...p)`.
>
> As defense in depth for data that already exists, the translator **drops** a rule that uses an
> operator or a field that it does not support, and a rule with a list that holds a non-scalar
> element. This is fail-closed, and the server logs a warning. Run
> `npm run check:role-conditions` in `server/` against a staging dump. It shows each existing row that
> this rule affects.
>
> The translator also translates a `deny` rule. It builds the allow group and the deny group
> separately and combines them as `allow AND NOT deny`. Thus a deny narrows the listing exactly as it
> narrows a check on one record. An unconditional deny reduces the listing to no rows.
>
> The fail-closed rule is asymmetric. A drop of an untranslatable allow only narrows the result. A
> drop of a deny widens it. Thus an untranslatable deny reduces the whole query to no rows, and the
> translator does not skip it.

### Combining more than one condition type

The system merges the types on one permission into one query with an AND:

```json
{
  "ownership": { "userField": "id" },
  "fieldMatch": { "isActive": [true] },
  "custom": "{\"email\":{\"$in\":[\"a@company.com\",\"b@company.com\"]}}"
}
```

This gives:
```
can('update', 'User', {
  id: '<userId>',                              // from ownership
  isActive: { $in: [true] },                   // from fieldMatch
  email: { $in: ['a@company.com', ...] }       // from custom
})
```

The meaning: the user can update only their own record, only while that record is active, and only
when the email address is in the company domain.

**Conflict resolution.** If the same field key is in more than one condition type, a later type
overwrites an earlier type. The processing order is ownership, then fieldMatch, then userAttr, then
custom.

There is one exception. The `ownership.userField` key is protected. A `fieldMatch`, `userAttr` or
`custom` entry on that key replaces the owner-scoping predicate with a broader predicate. Thus the
system vetoes the whole permission and fails closed.

### Practical examples

| # | Scenario | Resource | Action | Condition | Result |
|---|----------|----------|--------|-----------|--------|
| 1 | A user edits their own profile | User | update | `{ "ownership": { "userField": "id" } }` | The Edit button appears on their own record only. The name changes there; the email and the password change on the profile. This is the default seed configuration |
| 2 | A moderator deletes inactive users | User | delete | `{ "fieldMatch": { "isActive": [false] } }` | The Delete button appears on an inactive record only |
| 3 | An editor updates inexpensive products | Product | update | `{ "custom": "{\"price\":{\"$lt\":100}}" }` | The edit is permitted only while `price < 100` |
| 4 | Support sees active EU and NA users | User | read | `{ "fieldMatch": { "isActive": [true] }, "custom": "{\"$or\":[{\"region\":\"EU\"},{\"region\":\"NA\"}]}" }` | The list holds the active users in the EU or in NA |
| 5 | A manager manages the users that they made | User | update | `{ "userAttr": { "createdBy": "id" } }` | Only a record where `createdBy === managerId` |

### Instance-level checks

**On the server,** a controller injects `@CurrentAbility()` and gives it to the service. The service
loads the entity and calls `ability.can(action, entity)`. It returns a 403 on a denial.

On `UsersService`, `RoleService`, `ResourceService` and `FeatureFlagService` the ability parameter
is **necessary**, and its type is `AbilityOrSystem`. Thus a new caller cannot omit it and skip the
filter or the instance check, and no controller calls `assertCan` itself. A caller that truly acts
with no requesting principal gives the explicit `SYSTEM_ABILITY` sentinel. The self-service routes
(`GET` and `PATCH /auth/profile`, the MFA and session routes) are such callers, because their
target is the authenticated user.

A write runs its instance check twice: before its transaction, to answer early, and again inside
it on the row read `FOR UPDATE`. Thus a concurrent change that moves the record out of the rights
of the caller cannot slip in between the check and the write. `npm run check:race` refuses a check
that runs only before the transaction.

**On the client** there are three mechanisms.

1. The **`*appRequirePermissions` directive** works in a template. It evaluates for each row. It
   supports an optional `else` template, which shows a fallback when access is denied. An example is a
   disabled button with a tooltip instead of no button at all:
   ```html
   <button
     *appRequirePermissions="
       { action: 'update', subject: 'User', instance: user };
       else denied
     "
     (click)="edit(user)"
   >Edit</button>
   <ng-template #denied>
     <span [matTooltip]="'You do not have permission to edit this user'">
       <button disabled>Edit</button>
     </span>
   </ng-template>
   ```

2. **`permissionGuard`** works on a route. It checks the type only, because the route has an id and
   not the record. The page loads the record and checks it; a 403 on the load goes to `/forbidden`:
   ```typescript
   canActivate: [permissionGuard('update', 'User')]
   ```

3. A **computed property or a row method** works in a component. A check of an action in
   `conditionalActions` passes the whole record, because a condition can name any field of it:
   ```typescript
   canManageUser = computed(() => {
     const u = this.user();
     if (!u) return false;
     return this.authStore.hasPermissions({
       action: 'update', subject: 'User', instance: u
     });
   });
   ```

### Super roles

A role with `isSuper: true` gets `can('manage', 'all')`. That is a CASL wildcard, and it bypasses each
condition check. Each button is visible, each route is available, and each API call is permitted,
with one exception: no caller can assign or remove a super role through the API.

In the other direction, an account that holds a super role is out of reach of every actor that is not
super. `PATCH /users/:id`, `DELETE /users/:id`, `POST /users/:id/restore`, `POST /users/:id/mfa/reset`,
`POST /users/:id/sessions/revoke` and the two role-assignment routes answer 403 with `errors.users.superTargetForbidden` for such an actor. Without that rule, a
delegated role with `update:User` could set the password of the super account and sign in as it, or
keep it signed out, because each role change ends every session of the target.

This is the only path to a wildcard rule. `npm run check:permissions` rejects `manage` and `all` in
an `@Authorize` check and in a client or mock-server check, the startup sync never creates an action
with either name, and `ResourceService` rejects `all` as a resource subject. The server rejects them
again when it builds the rules. A stored permission that carries one of the two keywords is skipped when it is an allow, and
the server logs this at `error` level. Such a permission is kept when it is a deny, because an
inverted wildcard can only restrict. The rule packer of the mock server applies the same guard.

### Deny rules (`effect: 'deny'`)

Any permission on a role can set `effect: 'deny'` in its `conditions`. The factory then registers a
CASL `cannot()` rule instead of a `can()` rule.

The factory puts the allow rules first and the deny rules last. CASL uses the last matching rule.
Thus a deny always overrides an earlier allow for the same pair of resource and action.

A deny rule can carry the same MongoQuery conditions as an allow rule, that is ownership, fieldMatch,
userAttr and custom. Thus you can express these patterns:

- A blanket deny after an allow. Role A has `update:User` as an allow with no conditions. Role B has
  `update:User` with `{ effect: 'deny' }`. The net result: the user cannot update any user.
- A conditional deny. Role A has `update:User` with `{ ownership: { userField: 'createdBy' } }`, which
  is an allow for their own records. Role B has `update:User` with
  `{ effect: 'deny', fieldMatch: { status: ['locked'] } }`. The net result: the user can update their
  own records, except when `status === 'locked'`.

The administrator UI shows the flag as the "Deny" toggle. The toggle is at the top of the condition
block of each permission in `RolePermissionsDialogComponent`.

### More than one role, and condition precedence

When a user has more than one role, the system removes a permission entry only when an earlier entry
has the same effect, resource, action and conditions. Thus every rule with different conditions stays a
separate entry: an allow and a deny for the same pair of resource and action, and also two allows or
two denies from two different roles.

Allow entries add up: the user gets the union of their scopes. The system does **not** intersect the
conditions across two roles.

Example: Role A grants `update:User` with `{ ownership: { userField: "id" } }`. Role B grants
`update:User` with no conditions. The user then gets **unrestricted** `update:User`, because Role B
already allows every record.

Deny entries also add up: each deny removes its own records from the grant. To apply more than one
restriction at the same time, use one of two methods. Use `$and` in one `custom` condition on one
role. Or put each additional restriction on a separate role with `effect: 'deny'`. Two such roles on
the same permission both apply.

## User Management (Admin)

- **One Manage Users page.** The shared filter bar is on the same page as the user list. It has one
  unified search field and the selects Role, Status, Email (verified), Two-factor, Lock and Sign-in
  (has a password or provider only), plus Include deleted. Each filter applies at once (the search
  after 350 ms of idle time), with no Search button. Empty filters load all users. Filled
  filters start a search through `GET /users/search/cursor`. The `q` value matches with an OR across
  the id, the email and the name. The `role` filter narrows the list to the users
  that have a role with that exact name.
- **Infinite scroll** with column sorting. The page loads 20 users at a time through the cursor
  endpoints. The shared `nxsInfiniteScroll` sentinel requests the next page while the user scrolls. It
  continues until the page fills the viewport or the server gives no more cursors.
- A user detail page, a user edit page, and a **soft delete**. A soft delete keeps the record and sets
  a `deleted_at` timestamp. It revokes each active session. The count decreases in place and needs no
  reload.
- **Restore** a soft-deleted user with `POST /users/:id/restore`. The restore clears `deleted_at`
  only. An account that a person deactivated before the delete comes back deactivated. Reactivation
  stays a `PATCH /users/:id { "isActive": true }` operation. Thus `users:delete` alone cannot enable a
  disabled account through a delete and restore sequence. A restore of a user that is not deleted
  answers 409 `errors.users.notDeleted` and writes no audit row.
- An **"Include deleted users"** checkbox is in the filter form of the list. It sends
  `includeDeleted=true` on the list and on the search. A deleted row shows a "Deleted" status chip and
  offers restore as its only action, because the detail endpoint and the edit endpoint exclude a
  soft-deleted row. A delete while the filter is on changes the row in place and does not remove it.
- Role assignment is in the user edit form. It is a multi-select field, and it is visible to a user
  with the `assign:Role` permission. On a save it compares the initial roles with the selected roles.
  Then it sends `POST /roles/assign/:userId` and `DELETE /roles/assign/:userId/:roleId` calls.
- **Effective permissions preview.** The read-only page is at `/admin/users/:id/permissions`, and the
  user detail page links to it. It shows the assigned roles and the allow, deny and conditional
  summary chips. It also shows a `mat-accordion` list of the resolved permissions, grouped by
  resource. Each rule has an action chip and an effect chip, and its CASL condition JSON expands. A
  user with a super role sees one "full access" note.
- **Cursor pagination is the standard for each list.** Each list endpoint takes `cursor`, `limit`
  (with a cap of 100), `sortBy` and `sortOrder`. `sortBy` has a whitelist for each entity in
  `shared/src/constants/sort-columns.constants.ts`. Each endpoint answers
  `{ data, meta: { nextCursor, hasMore, limit } }`.

  One definition for each list (`shared/src/constants/list-query.constants.ts`) holds its search,
  filters and sort whitelist. The server builds the query DTO from it (`ListCursorQueryDto`) and
  `applyList` runs the filters and `applyKeysetPagination`, which works on a tuple of
  `(sortColumn, id)`. On the client, each list has one store composed with `withList`, which works
  with the `nxsInfiniteScroll` sentinel. The filters and the sort of a list are in the URL, with
  the prefix of the list (`users.q`, `flags.sortBy`); the cursor is not.

  A sortable column must be NOT NULL. It must also hold no precision that the cursor cannot carry.
  Thus a timestamp sort key is a `timestamptz(3)` column, because the cursor encodes the value with
  millisecond precision.

  This standard covers the users, the three billing lists, and the catalogs of the roles, the
  resources, the actions and the feature flags. **Offset pagination does not exist in this
  repository.** No list endpoint reports a `total`, because a keyset query cannot produce one without
  a second COUNT over the whole table.

  **A picker is the intentional exception.** A select, an autocomplete or a checkbox list that offers
  a whole catalog reads the unpaginated sibling endpoint: `GET /roles`, `GET /admin/feature-flags`
  or `GET /admin/feature-flags/attribute-keys`. If you feed a picker from
  a page of the cursor list, the picker drops each item after the first page silently.
- **Sticky header.** The toolbar stays at the top while the user scrolls through a long list.
