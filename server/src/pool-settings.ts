/** The connections of the two pools of one node, together. */
export const DEFAULT_DB_POOL_MAX = 10;
/** One connection for each of the two pools. */
export const MIN_DB_POOL_MAX = 2;
/** The server nodes that the pool runs outside a rolling deploy. */
export const DEFAULT_SERVER_NODES = 1;
/** An idle connection of a pool closes after this time. */
export const DEFAULT_DB_POOL_IDLE_TIMEOUT_MS = 30_000;
/** A pool gives up a new connection after this time. */
export const DEFAULT_DB_POOL_CONNECTION_TIMEOUT_MS = 5000;
