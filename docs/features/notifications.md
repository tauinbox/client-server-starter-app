# Notifications

- **Real-time notifications through SSE.** `GET /api/v1/notifications/stream` is JWT-protected. The
  events and the client connection are in [API Documentation](../api.md), "Notifications".
- **Stored notices.** The server stores a billing notice for its user. It pushes
  `notification_created` to that user and sends the notice by email.
- **Notices of account security.** The server also stores a notice for each change of a credential
  or a sign-in method:
  - a changed password or email address
  - a linked or removed sign-in provider
  - two-factor authentication turned on or off, and new recovery codes
  - a changed country of residence.

  The notice names the kind of the change, who made it and the provider. It holds no IP address and
  no email address. The change has an email of its own, thus the notice sends no second email.
- **The header bell.** The bell shows the count of the unread notices. It shows for each
  signed-in user, with billing on or off.
- **The notices page.** The bell opens `/notifications`. The page lists the notices of the
  user, the newest first. "Mark as read" marks an unread notice as read.
