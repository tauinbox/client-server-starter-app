# Fullstack Starter App

A full-stack TypeScript SaaS platform with an Angular client and a NestJS server. The source is
on [GitHub](https://github.com/tauinbox/client-server-starter-app). The sections in the sidebar
hold the documentation of each part.

## What the platform does

- **Authentication and access control.** Email and password, OAuth, two-factor sign-in, role- and
  attribute-based access control. See [Authentication](/features/authentication) and
  [Access control](/features/access-control).
- **Billing.** Subscriptions with YooKassa and Paddle, credits, usage and webhooks. See
  [Billing](/features/billing).
- **Data residency.** Each data region keeps the personal data of its users in its own database.
  See [Data-region cells](/operations/data-regions).
- **Operations.** Feature flags, an audit log, error tracking, real-time notifications over SSE, metrics and
  alerts. See [Audit log](/features/audit-log), [Error tracking](/features/error-tracking),
  [Feature flags](/features/feature-flags), [Notifications](/features/notifications) and
  [Server modules](/server/modules).

## Where to start

| Task | Start with |
|------|------------|
| Learn what a user and an administrator can do | [Features](/features/authentication) |
| Call the HTTP API | [API documentation](/api) |
| Change the server | [Server modules](/server/modules) |
| Change the client | [Client structure and routes](/client/structure) |
| Deploy and operate the platform | [Docker deployment](/operations/deployment) |
| Learn the system design | [System design](/design/architecture) and the [interactive architecture views](architecture/){target="_self"} |
