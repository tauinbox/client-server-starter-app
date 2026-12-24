# Audit log

- **Audit logging.** The server records a security-sensitive operation in the `audit_logs` table.
  Examples are a login, a registration, a password change, user and role management, and an OAuth
  event. A nightly cleanup removes an entry that is older than `AUDIT_LOG_RETENTION_DAYS` days. The
  default is 90.
- **What an entry holds.** Each entry holds the action, the actor ID and email, the target, the IP
  address, the request ID and the time. The request ID is the value of the response header and of
  the log line of the same request.
- **Each data region keeps its own log.** The log of a pool holds the entries of its region only.

## In the admin panel

- **The audit log screen.** The "Audit log" section is at `/admin/audit-log` and needs
  `search:AuditLog`. No role has the grant by default, so only a super role sees it.
- The list shows the newest entry first. A search finds the actor email, the target ID, the IP
  address or the request ID. A select filters the list by the action.
- A desktop shows a table, and a row opens its details: the actor ID and the request ID. A handset
  shows a list of cards. A tablet shows the same list.
- An error event of the error tracking screen links each of its requests to this search. The history
  of an error issue links to the entries of that issue. Refer to
  [Error tracking](error-tracking.md).

The routes are in [API Documentation](../api.md), "Audit log". The server module is in
[Server modules](../server/modules.md), "audit".
