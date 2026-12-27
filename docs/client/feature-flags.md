# Feature flags: use of the client primitives

On the server, a flag is an entity with optional rules. A rule has the type user, role, percentage or
attribute. A rule includes or excludes.

A client sees the **evaluated booleans** only. It never sees the raw rules. The rule set is
administrator-only configuration, and it can show the segmentation strategy.

The client core is in `client/src/app/features/feature-flags/`.

| Piece | Use it for |
|-------|------------|
| `FeatureFlagsStore` (`providedIn: 'root'`) | To read the evaluated flag map from any place. `flags()` gives a `Record<string, boolean>`. `loaded()` gives a `boolean`. `isEnabled(key)` gives a `Signal<boolean>`. Each call makes a new computed signal over `flags()`; the store keeps no cache of them, because a computed signal is cheap |
| `featureFlagGuard(key, redirectTo?)` | To gate a route: `canActivate: [featureFlagGuard('new-dashboard')]`. The guard runs `ensureAuthenticated()` first, and then `isEnabled(key)`. On a miss it goes to `redirectTo`. The default is `/forbidden` |
| `HasFeatureDirective`, that is `*nxsHasFeature` | To gate a template. The optional `nxsHasFeatureElse` input takes a fallback `<ng-template>`. The directive reacts to a store update through `effect()` |
| `FeatureEnabledPipe`, that is `\| featureEnabled` | To gate an attribute binding. The pipe sets `pure: false`, because the value comes from the store signal and not from the pipe argument. The cost is one property read for each check cycle |

## Typical patterns

To gate a route, put a flag on an admin page that loads on demand:

```ts
// app.routes.ts
{
  path: 'new-dashboard',
  loadComponent: () => import('./features/dashboard/new-dashboard.component')
    .then((c) => c.NewDashboardComponent),
  canActivate: [featureFlagGuard('new-dashboard')]
}
```

To gate a template, add a "coming soon" placeholder:

```html
<ng-template #placeholder>
  <p class="muted">{{ t('common.comingSoon') }}</p>
</ng-template>

<nxs-new-dashboard *nxsHasFeature="'new-dashboard'; else placeholder" />
```

To gate an attribute binding, disable an action while the flag is off:

```html
<button matButton="filled"
  [disabled]="!('beta-export' | featureEnabled)"
  (click)="exportToCSV()">
  {{ t('reports.exportButton') }}
</button>
```

## Lifecycle

At bootstrap, a restored session reloads the flags through `completeAuthentication()`, together with
`fetchPermissions()`. `FeatureFlagsStore.load()` runs for an anonymous
visitor. For an anonymous visitor the load does not block, thus a public flag can gate a
placeholder in the first paint. On logout the app calls `clear()` on the store.

The flags stay live. `NotificationsService.featureFlagsUpdated$` is a filter on the SSE stream. It
starts `featureFlagsStore.reload()` each time the server sends `{ type: 'feature_flags_updated' }`.
`AuthService` waits a random 0 to 5 s before the reload, because the server sends the event to all
connected clients at the same time. A new event in that wait replaces the waiting one, and a
session that ends in the wait reloads nothing. Thus the UI can show a flag change up to 5 s later.
The server checks of a flag are not delayed.
The computed signal of each key sends the new value to its consumers. Thus `*nxsHasFeature` and
`featureEnabled` show the new value with no page reload.

A role change is a special condition. `permissionsUpdated$` also calls `reload()`, because a
role-bound rule can change for that user when their roles change.

## Admin

`/admin/feature-flags` is the management UI. It uses `permissionGuard('search', 'FeatureFlag')`, and
the list shows the create, toggle, edit and delete controls only for `create`, `update` and `delete`
on `FeatureFlag`. It is the fourth admin section in the sidenav (`ADMIN_SECTIONS`). Its components are in
`client/src/app/features/admin/components/feature-flags/`.

**`FeatureFlagListComponent`** shows a `mat-table` on a desktop. On a handset it shows a `mat-card`
list with a `mat-fab` at the bottom. A tablet shows the same list without the `mat-fab`.
`LayoutService.isHandset()` and `LayoutService.isTablet()` select the layout. Each row has a
toggle, an edit action and a delete action. The toggle sends `PATCH /admin/feature-flags/:id` with
the target value `{ enabled }` and the version of the row in `If-Match`. A repeated click therefore
does not revert the flag. On HTTP 412 (`errors.featureFlags.versionConflict`) the list shows the
error and loads the row again.

If a flag has no include-effect rules, a change of the toggle to **on** first asks for a
confirmation. Such a flag evaluates to `true` for each authenticated user, because the shared
evaluator defaults to on when there is no include rule. A change to off does not ask. A flag that
already targets a subset also does not ask.

**`FeatureFlagFormDialogComponent`** has a top form and an embedded rules editor. The top form holds
the key, the description, the environments, the enabled state and the public state. On edit the key
is read-only and the update body carries no `key`, because the server rejects a key change: the
percentage bucket hashes the key. One form model holds these values and the rules, and the form
checks each rule.

The environments chip grid gives options only and permits no free text. It gives exactly the
`APP_ENVIRONMENTS` names that the API accepts. Thus a user cannot type an invented name and get a 422
at save time.

The dialog opens at `DialogSize.Wide` on a desktop. On a handset it uses the
`.app-dialog-fullscreen-mobile` panel class from `_dialogs.scss`. That class gives an edge-to-edge
layout of `100vw` by `100dvh`, with a sticky title and sticky actions.

The dialog sends the rules in the rendered order, and the server keeps that order. The order does not
change the result, because the evaluator reads every exclude rule before the include rules. It only
selects the rule that the preview shows as the match.

The `public` field has helper text. The text says that the field controls **anonymous** visibility
only. A save of an enabled flag with no include rules asks for the same "enable for everyone"
confirmation as the toggle in the list.

**`FeatureFlagPreviewComponent`** is the expandable panel at the bottom of the dialog. It builds a
synthetic context, from structured fields or from raw JSON, and posts it to
`POST /admin/feature-flags/:id/preview`. The dialog also gives it a `draft` input, which holds the
rule drafts, the enabled switch and the environment chips that are on screen. The panel merges that
draft into the request in both modes, thus the server evaluates the unsaved editor state and not the
stored flag. The server validates a supplied rule set with the validator of the save path, so an
incomplete rule gets the same 422 that a save would give.

The environment field of the panel is a select. It gives the server default and the
`APP_ENVIRONMENTS` names only, because the server rejects any other `env` with a 422.

The panel shows the reason as a chip. The reason `excluded` and the reason `not-included` are
different. The first one says that an exclude rule matched, and the chip beside it gives that
rule. The second one says that include rules exist and that no rule matched the context.

**`FeatureFlagRuleRowComponent`** edits one rule. Each type has its own payload editor. A `user` rule
and a `role` rule use comma-separated IDs. A `percentage` rule uses a `mat-slider` with a numeric
input. An `attribute` rule uses a field, an op and a value, plus a conditional `customKey`. That box is an
autocomplete. The dialog reads the registered keys once through
`FeatureFlagsAdminService.getAttributeKeys()` and passes them to every row, thus a flag with three
rules makes one request. The dialog also blocks a save that names a key outside that set, because the
set is a runtime fact of the server and a wrong key is a 422 that lands after the flag itself was
written.

The state and the HTTP calls are in `client/src/app/features/admin/{store,services}`:

- **`FeatureFlagsAdminStore`** is a route-level `signalStore` with
  `withEntities<FeatureFlagResponse>`. It has the same structure as `RolesStore`. `load()` uses
  `rxMethod`. Each CRUD method returns an `Observable`, thus a caller can show its own notification.
  On a version conflict, `updateFlag()` loads the row again and then rethrows the error, so the next
  edit from the list switch or the edit dialog sends the current version.
- **`FeatureFlagsAdminService`** is the HTTP wrapper for `/api/v1/admin/feature-flags/*`. `update()`
  sets `If-Match: "<expectedVersion>"` (`versionEtag`, an RFC 9110 entity tag) for optimistic
  locking. If the version is stale, the server answers HTTP 412 with
  `errors.featureFlags.versionConflict`.
