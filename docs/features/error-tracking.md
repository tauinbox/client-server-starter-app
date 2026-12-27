# Error tracking

- **Sources.** The server records a failed request (`server_http`) and each log line at the `error`
  or `fatal` level (`server_background`). The browser reports its uncaught errors, its unhandled
  rejections and its failed network calls (`client`). A 4xx refusal is a `warning` event with no
  stack.
- **Source maps.** The server maps each frame of a browser stack to the TypeScript source. It uses
  the hidden source maps of the client build.
- **Issues.** A fingerprint groups the events of one error into one issue. An issue shows the count
  of its events and the time of its last event. The issue page also shows the time of the first
  event, and the release of the first and of the last event.
- **Regressions.** A new event of a resolved issue sets the issue to `unresolved` again and records
  the regression with the release of that event. The issue page names that release. The
  "Regressions only" filter shows such issues.
- **Distribution.** The issue page shows the share of each release and of each browser in the newest
  200 stored events. It names the 5 most frequent values and puts the others together. It also shows
  the number of distinct signed-in users.
- **History.** The issue page lists the newest 20 status changes, down to the first event. Each change
  shows its time, its release and the administrator who made it. A regression has no administrator.
  The changes come from the audit log, so an old change goes away with its audit entry.
- **Retention.** A nightly cleanup deletes an event that is older than `ERROR_TRACKING_RETENTION_DAYS`
  days. The default is 30. The newest 200 events of each issue stay longer.
- **Each data region keeps its own log.** The issues and the events of a pool belong to its region
  only.

## In the admin panel

- **The error tracking screen.** The "Error tracking" section is at `/admin/error-tracking` and
  needs `search:ErrorTracking`.
  It lists the error issues of the pool and opens on the unresolved errors. The subtitle names the
  data region of the pool. The filters are a
  search, the status, the level, the source and "Regressions only".
  The "Request ID" field finds the issues that hold a stored event of that exact request id.
  A browser error matches when one of its actions is that request.
  The request then came before the error, and it is not always the cause.
  The page of an issue shows the event that `?event=` selects, the newest by default. The "Previous
  event" and "Next event" buttons open the older and the newer event in the same tab. Its tabs show
  the stack, the actions before the error, the context and all events. Each request of the actions
  links to the audit log search for its request id. The actions tab states how many actions an event
  keeps. For a browser error, the context tab also shows the page and the last API call.
  Its "Browser and device" group shows the browser, the operating system and the window size. It also
  shows the language, the network state and the browser time of the error. The operating system has no version,
  because the browsers do not send the correct one. The list of all events has a "Browser" column. For
  a failed request, that column reads the `User-Agent` header of the request. The stack
  tab names the release when a source map gave the frames.
  If the shown event did not load, each tab of the event says so and has a "Retry" button.
  The distribution and the history are beside the event, and below it on a narrow screen. A reader
  with `search:AuditLog` also gets a link to the audit entries of the issue.
  Resolve, ignore and reopen need `update:ErrorTracking`. "Copy as Markdown" copies the issue and the
  shown event as text for an analysis.

The routes are in [API Documentation](../api.md), "Error tracking". The server module is in
[Server modules](../server/modules.md), "error-tracking".
