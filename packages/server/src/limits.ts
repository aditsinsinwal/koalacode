/**
 * KC-111. Counts requests per token or per address, in memory (D-111).
 *
 * Reads and writes: only its own table. The time is an argument.
 */
export class Limits {
  /** When each key has its whole allowance back. The key used last is last. */
  readonly #fullAt = new Map<string, number>();
  readonly #burst: number;
  readonly #every: number;
  readonly #most: number;

  /** `burst` requests at once, then one every `every` milliseconds, for at most `most` keys. */
  constructor({ burst, every, most }: { burst: number; every: number; most: number }) {
    this.#burst = burst;
    this.#every = every;
    this.#most = most;
  }

  /** Counts a request. Returns 0, or the seconds to wait if it is refused, which does not count. */
  take(key: string, now: number): number {
    const before = Math.max(now, this.#fullAt.get(key) ?? now);
    const after = before + this.#every;
    const wait = after - now - this.#burst * this.#every;
    this.#fullAt.delete(key);
    if (this.#fullAt.size >= this.#most) this.#makeRoom(now);
    this.#fullAt.set(key, wait > 0 ? before : after);
    return wait > 0 ? Math.ceil(wait / 1000) : 0;
  }

  /** Forgets the keys that lose nothing by it, or else the one that was used longest ago. */
  #makeRoom(now: number): void {
    for (const [key, fullAt] of this.#fullAt) if (fullAt <= now) this.#fullAt.delete(key);
    if (this.#fullAt.size < this.#most) return;
    for (const key of this.#fullAt.keys()) {
      this.#fullAt.delete(key);
      return;
    }
  }
}
