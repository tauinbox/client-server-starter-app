import { Logger } from '@nestjs/common';
import type { Cache } from 'cache-manager';
import { redisClientOf, ThrottledFailureLog } from './redis-client';

type ClaimOutcome = 'claimed' | 'spent' | 'unrecorded';

/**
 * Records that a short-lived bearer credential was spent, so a second
 * presentation of the same value is refused.
 *
 * With Redis available the claim is a single `SET NX PX`: the reply says
 * whether this caller won the key, so two simultaneous presentations cannot
 * both read "unspent" and both proceed. A read-then-write through cache-manager
 * loses exactly that race, and the race is the one an attacker replaying a
 * captured value fires on purpose. The raw client is used rather than
 * cache-manager because Keyv exposes no conditional write - the same reason the
 * version counter reaches for the raw client.
 *
 * Without Redis (in-memory fallback, no `REDIS_URL`) a single process owns the
 * ledger. The read there still runs before the write, so the claims in flight
 * are reserved synchronously as well: the check and the reservation have no
 * await between them, which closes the window the two cache awaits would
 * otherwise open. That
 * fallback is per instance: a deployment that runs several instances without
 * Redis records the claim on one of them only.
 *
 * A ledger that cannot record the claim fails closed: the claim is refused.
 * A full Redis under `noeviction` refuses writes, and an attacker can push
 * Redis toward that state, so a failure that accepted the claim would reopen
 * every spent value. The flow that presents the value stops until the ledger
 * can write again.
 */
export class SingleUseTokenLedger {
  readonly #cache: Cache;
  readonly #keyPrefix: string;
  readonly #failureLog: ThrottledFailureLog;
  readonly #inFlight = new Set<string>();

  /**
   * @param keyPrefix namespace for the claim keys, e.g. `oauth-data:spent:`
   */
  constructor(cache: Cache, keyPrefix: string, logger: Logger) {
    this.#cache = cache;
    this.#keyPrefix = keyPrefix;
    this.#failureLog = new ThrottledFailureLog(
      logger,
      `Single-use ledger "${keyPrefix}" cannot record a claim, the claim is refused`
    );
  }

  /**
   * Claims `id` for the caller. Returns true when this call spent it, and false
   * when it was already spent or when the claim cannot be recorded.
   *
   * @param ttlMs how long the claim is kept. The token expiry refuses anything
   * older, so the maximum age of the token is enough.
   * @param onSpent runs only when the value was already spent, so a cache
   * failure is never reported as a replay.
   */
  async claim(
    id: string,
    ttlMs: number,
    onSpent?: () => void
  ): Promise<boolean> {
    const outcome = await this.#record(id, ttlMs);

    if (outcome === 'spent') onSpent?.();

    return outcome === 'claimed';
  }

  async #record(id: string, ttlMs: number): Promise<ClaimOutcome> {
    const key = `${this.#keyPrefix}${id}`;
    const redis = await redisClientOf(this.#cache);

    if (redis) {
      try {
        const reply = await redis.set(key, '1', {
          condition: 'NX',
          expiration: { type: 'PX', value: ttlMs }
        });

        return reply === null ? 'spent' : 'claimed';
      } catch (error: unknown) {
        this.#failureLog.log(error);

        return 'unrecorded';
      }
    }

    if (this.#inFlight.has(key)) return 'spent';

    this.#inFlight.add(key);

    try {
      if (await this.#cache.get(key)) return 'spent';

      await this.#cache.set(key, true, ttlMs);

      return 'claimed';
    } catch (error: unknown) {
      this.#failureLog.log(error);

      return 'unrecorded';
    } finally {
      // The cache holds the claim from here on, so the reservation is only
      // needed for the two awaits above.
      this.#inFlight.delete(key);
    }
  }
}
