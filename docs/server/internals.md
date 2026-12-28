# Server internals

This page describes the path of a request through the server, the code that the server shares with
the other workspaces, and the technology stack.

## Request Pipeline

```
Request -> Global Middleware (Compression, CookieParser, CORS)
        -> CoreModule Middleware (RequestIdMiddleware,
           RequestLoggingMiddleware, HttpMetricsMiddleware,
           NoStoreMiddleware, OriginGuardMiddleware)
        -> Guards (JwtAuthGuard and LoginThrottlerGuard global,
           LocalAuthGuard, PermissionsGuard)
        -> Interceptors (global ClassSerializer with @SerializeOptions, custom)
        -> Pipes (ApiValidationPipe: body 422, query and path 400; custom)
        -> Controller Handler
        -> Interceptors (response phase)
        -> Response
```

On an exception, `GlobalExceptionFilter` catches each error. It returns a standard error response
with a timestamp, the path and a message for the user. It maps a TypeORM error by its PG error code.
A body-parser 4xx with `expose` set, such as the 413 for a body over 100 kB, keeps its status and
message. An unknown error becomes a generic 500. The filter also reports the error to error tracking
(`ErrorCaptureService`, [the error-tracking module](modules.md#error-tracking)).


## Shared Module

The server imports the common types and constants from the root `shared/` directory. It uses the
`@app/shared/*` path alias, which maps to `../shared/src/*` in `tsconfig.json`.

The import covers:

- **Types.** `UserResponse` is the public form. `AdminUserResponse` is the administrator superset,
  with `lockedUntil` and `roles: RoleAdminResponse[]`. The other types are `OAuthAccountResponse`,
  `TokensResponse`, `AuthResponse`, `CursorPaginationMeta`, `CursorPaginatedResponse<T>` and
  `SortOrder`.

  `RoleResponse` is the public form, with no `isSystem` and no `isSuper`. `RoleAdminResponse` is the
  administrator superset. The other role types are `PermissionResponse`, `RolePermissionResponse`,
  `RoleWithPermissionsResponse`, `PermissionCondition`, `PermissionEffect`, `ResolvedPermission`,
  `UserPermissionsResponse` and `UserEffectivePermissionsResponse`.

  The RBAC types are `ResourceResponse` and `ActionResponse`.
- **Constants.** They are `MIN_PASSWORD_LENGTH`,
  `MAX_PASSWORD_LENGTH`,
  `MAX_FAILED_ATTEMPTS`, `LOCKOUT_DURATION_MS`, `MAX_CONCURRENT_SESSIONS`,
  `MAX_PAGE_SIZE`, `DEFAULT_CURSOR_PAGE_SIZE`, the user sort columns, `SYSTEM_ROLES` and
  `SystemRole`.

  The password DTOs read these length constants, thus `@MinLength` and `@MaxLength` cannot drift
  away from the client form rules. Every field that sets a password uses one decorator,
  `IsNewPassword()` (`server/src/common/validators/is-new-password.ts`), so every route gives the same 400
  list for the same value. Every password field, one that sets a password and one that
  verifies it, caps at `MAX_PASSWORD_LENGTH`, which is 128 characters. The byte count does not
  matter: `server/src/common/utils/password-hash.ts` pre-hashes the value with HMAC-SHA-256 before bcrypt,
  so bcrypt always reads a 44-character input. `users.password_hash_version` records the format; only
  version 2 matches, and a migration removed each version 1 password (bcrypt over the raw value).

  Note that `PERMISSIONS` and `Permission` are gone. The code uses a typed `[Actions, Subjects]`
  tuple instead.
- **Utils.** `@app/shared/utils/time` is the single import site. It re-exports `Temporal` from the
  `temporal-polyfill` package (1.x, ESM only, loaded through `require(esm)`). From 1.x the polyfill
  defers to the native Temporal API when the runtime has it.

  `@app/shared/utils/money` holds `Money`. That is a BigInt value object over integer minor units.
  Its `toNumber()` method has an overflow guard for the JSON wire. There is no floating-point
  arithmetic.

  `@app/shared/utils/cursor` holds `encodeCursor` and `parseCursor`. That is the token codec of the
  keyset pagination, and the mock server shares it. `server/src/common/utils/cursor.util.ts` wraps `parseCursor`
  and raises a `BadRequestException` on a malformed token.

The NestJS build compiles the shared files into `dist/shared/`, beside `dist/server/`. Thus a
migration script and a seed script use a path such as `dist/server/src/...`, which reflects the
nested output structure.


## Tech Stack

| Technology | Version |
|------------|---------|
| NestJS | 12.7.6 |
| TypeORM | 1.1.4 |
| PostgreSQL | through `pg` 8.23.1 |
| Passport | 0.7.0 |
| bcrypt | 6.0.0 |
| class-validator | 0.15.1 |
| @nestjs/swagger | 12.2.0 |
| @nestjs/schedule | 12.0.5 |
| cache-manager | 7.2.12 |
| @keyv/redis | 5.1.6 |
| ioredis | 6.2.0 |
| TypeScript | 6.0.3 |
| Jest | 30.5.2 |
| ESLint | 10.17.0 |
| Prettier | 3.10.3 |
