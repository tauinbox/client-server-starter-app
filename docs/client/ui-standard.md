# UI standard

This page is the measure for each page and each dialog of the client. The SCSS layer that supplies
these values is on the page [Styling](./styling.md).

## Grounds

A ground is the colour behind the content. Each ground is a token of `client/src/styles/theme/_theme.scss`
and has a value for the light theme and for the dark theme.

- **Grounds**: the page, the header and the sidenav use `--app-page-background`. A card, a table,
  an expansion panel and a dialog use `--app-card-background`. A quiet block in a card uses `--app-inset-background`.
  A form field uses `--app-field-background`. Use an inset block only on a card, because the light page has the
  same colour. Do not put
  a `--mat-sys-surface-container-low` block on a card, because the dark card has that colour.
- **A block on the page** that looks like a card is a `<mat-card appearance="outlined">`, which brings the
  ground, the line and the corners together. `npm run check:styles` refuses the ground of a card with no line.

Two more tokens are for a surface that is not a ground:

| Token | Use |
|-------|-----|
| `--app-inner-background` | A small mark on a card or in an inset block: a tag, the track of a bar, raw details, a skeleton cell |
| `--app-flyout-background` | A panel that opens over the page, such as the flyout of the rail |

Stylelint rejects a `--mat-sys-surface*` token in a `background` property. If no token in this section
fits, add a token with a name to the theme.

## Text colours

The main text uses `--mat-sys-on-surface`. Secondary text uses `--mat-sys-on-surface-variant`, which is
quieter than the main text in the two themes. The subtitle of a card and the label of a field are examples.

## Spacing

Use the scale of `client/src/styles/abstracts/_variables.scss` for each margin, padding and gap.

| Variable | Size |
|----------|------|
| `$spacing-xxs` | 4 px |
| `$spacing-xs` | 8 px |
| `$spacing-sm` | 12 px |
| `$spacing-md` | 16 px |
| `$spacing-lg` | 24 px |
| `$spacing-xl` | 32 px |
| `$spacing-xxl` | 48 px |

Prefer a semantic name when it fits: `$space-component-gap`, `$space-form-row-gap` or
`$space-section-gap`. Stylelint rejects `func.rem()` with a size of the scale in a `margin`, a `padding`
or a `gap`. A size that is not on the scale can use `func.rem()`.

## Buttons

| Action | Button |
|--------|--------|
| The main action of a view | `matButton="filled"`, one in a view |
| A second action, also one that opens another page | `matButton="outlined"` |
| A destructive action | The class `app-btn-danger` on an outlined button. The button that confirms the action in a dialog is filled |
| "Cancel" and a small action in a row of a list | `matButton="text"` |
| The reset of the filters in the header of a list | `matButton="text"`, and `matIconButton` on a handset |
| An action that shows only an icon | `matIconButton`, with the class `app-btn-danger` for a destructive action |

A view is a page, a card with its own form, or a dialog with all its panels. A card in a row of equal
cards, such as a plan, is also a view. A destructive action deletes a record, a link or a payment method,
or cancels a subscription. The end of a session is a second action.

## The left edge of a form

The title, the fields, the checkboxes and the buttons of a card or a dialog share one left edge.

- The box of a checkbox stands on the edge, not its larger touch area. Use the mixin `checkbox-edge`
  of `client/src/styles/abstracts/_mixins.scss`.
- On a handset, the header and the content of a card have the same smaller side padding.
- A group of buttons can stand at the right edge. No filled or outlined button goes past the edges of
  the fields.
- An expansion panel in a form has an edge of its own.

## Long values

A name, an email address, a key and an ID can be long. The page shows each one in full.

- Wrap a long value. Cut it with an ellipsis only when a tooltip gives the full text.
- A chip that shows a name from a user or an administrator has the class `app-chip-wrap`. Without the class,
  Material cuts the name. In a table, the chip has a maximum width and a tooltip.
- An icon or an avatar beside a long value keeps its size.
- A table that is too wide for a tablet becomes a list of cards, or it hides its less important columns.
- A table does not scroll sideways in its card.

## A load that failed

A page that cannot load its data says so and has a "Retry" button. It does not show the text of an empty
list. A list page gets this state from `<nxs-list-empty>`: bind `failed` and `retry`. A card with a request
of its own obeys the same rule. A dialog and the summary beside an error event show the failure without
the button.

## An error of a field

A `<mat-error>` shows only when its field is in the error state. A `matInput` without a form control never
gets this state, so bind `[nxsFieldError]` on it. `npm run check:form-fields` finds a field that cannot
show its error.

## The next page of a list

The spinner of the next page stands in the middle below the rows. Put it in a block with the class
`app-load-more`.

## Checks

- `npm run lint` fails on a spacing or a background that this page does not permit
  (`declaration-property-value-disallowed-list` in `client/.stylelintrc.json`).
- `client/e2e/visual/form-layout.spec.ts` opens each form of its list `FORMS`. It uses 1366 px and 375 px,
  in the light theme and in the dark theme. It compares the left edges with a tolerance of 1 px. It also
  fails on a second filled button in a card or a dialog. A page that scrolls sideways and a text with too
  little contrast fail too.
- `client/e2e/visual/long-text.spec.ts` opens the pages that show the longest values, at 1366 px, 768 px
  and 375 px. It fails on a text or an icon that is cut without a tooltip. A control that covers a
  different control and a page that scrolls sideways fail too. A table that scrolls sideways in its card also
  fails. Add a page that shows a new long value to its list `CASES`.
- `client/e2e/visual/screen-states.spec.ts` opens the states that a plain visit does not show. Examples are
  a failed request, a missing permission, a cancelled plan and an invalid value.
- `client/e2e/list-infinite-scroll.spec.ts` compares the place of the spinner with its block in each list.

Add each new form to `FORMS`. A form with more than one step is there with its first step. The permissions dialog of a role is not in the list, because its two columns
have no common edge. No check judges a composition. A person does this in the review.
