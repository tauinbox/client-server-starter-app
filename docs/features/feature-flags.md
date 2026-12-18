# Feature flags

- **Feature flags.** This subsystem hides functionality that is in development. It also rolls
  functionality out progressively to a specific user, a role, a percentage, an attribute or an
  environment. The evaluation, the administrator API and the client surface are in
  [API Documentation](../api.md), "Feature Flags".
- **Public flags.** A public flag is visible to an anonymous visitor too. The sign-in provider
  buttons are public flags. Refer to [Authentication](authentication.md).

## In the admin panel

- **The feature flags screen.** The "Feature flags" section is at `/admin/feature-flags` and needs
  `search:FeatureFlag`. The create, toggle, edit and delete controls need `create`, `update` and
  `delete` on `FeatureFlag`.
- The form of a flag holds the key, the description, the environments, the enabled state, the
  public state and the rules.
- A preview evaluates the flag for a sample context. It uses the rules that are on the screen,
  before the save.

The screen and the use of a flag in the client code are in
[Feature flags](../client/feature-flags.md).
