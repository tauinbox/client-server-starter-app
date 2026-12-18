# Notifications

- **Real-time notifications through SSE.** `GET /api/v1/notifications/stream` is JWT-protected. The
  events and the client connection are in [API Documentation](../api.md), "Notifications".
- **Stored notices.** The server stores a billing notice for its user. It pushes
  `notification_created` to that user and sends the notice by email.
- **The header bell.** The bell shows the count of the unread notices. It shows only for a
  signed-in user while the billing flag is on.
- **The notices page.** The bell opens `/billing/notifications`. The page lists the notices of the
  user, the newest first. "Mark as read" marks an unread notice as read.
