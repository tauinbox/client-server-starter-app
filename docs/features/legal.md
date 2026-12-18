# Legal documents

- A public page `/legal/:jurisdiction/:kind` shows the terms, the privacy policy, the refund policy
  and the contacts of the seller. There is one set for each jurisdiction: `ru` (YooKassa, 152-FZ)
  and `intl` (Paddle, GDPR), each in English and Russian. The texts are JSON files in
  `client/src/assets/legal/`, and the page renders them as text.
- The app footer, the registration card and the pricing page link the documents. A signed-in user
  follows the billing region, and an anonymous visitor follows the UI language.
- `LEGAL_DOCUMENTS` (`shared/src/constants`) holds the version and the status of each document. A
  production build shows only a `published` version, so the current drafts show only in a
  development build.
