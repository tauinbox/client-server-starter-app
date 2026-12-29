# User management

- **One users page.** The "Users" section of the admin panel is at `/admin/users` and needs
  `search:User`. The shared filter bar is on the same page as the user list. It has one
  unified search field and the selects Role, Status, Email (verified), Two-factor, Lock and Sign-in
  (has a password or provider only), plus Include deleted. Each filter applies at once (the search
  after 350 ms of idle time), with no Search button. While a filter is active, the
  Reset button in the card header clears all filters. Empty filters load all users. Filled
  filters start a search through `GET /users/search/cursor`. The `q` value matches with an OR across
  the id, the email and the name. The `role` filter narrows the list to the users
  that have a role with that exact name. The page shows this filter only to a user with `read:Role`,
  or when the page URL has a role filter.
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
