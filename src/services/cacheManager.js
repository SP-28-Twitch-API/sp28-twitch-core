 

// small in-memory cache so the dashboard doesn't hit twitch on every refresh (sdd 5.3)
// key -> { value, expiresAt }, nothing here is written to disk
const SWEEP_EVERY_MS = 60 * 1000;

class CacheManager {
  constructor() {
    this.entries = new Map();
    this.inFlight = new Map(); // key -> promise, so two tabs asking at once share one twitch call

    // drop expired entries now and then, unref so it never keeps the server or jest alive
    this.sweeper = setInterval(() => this.sweep(), SWEEP_EVERY_MS);
    this.sweeper.unref();
  }

  get(key) {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (Date.now() >= entry.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key, value, ttlMs) {
    this.entries.set(key, { value, expiresAt: Date.now() + ttlMs });
    return value;
  }

  delete(key) {
    this.entries.delete(key);
    this.inFlight.delete(key);
  }

  // forget everything for one streamer, e.g. "stats:12345:"
  clearPrefix(prefix) {
    for (const key of [...this.entries.keys()]) if (key.startsWith(prefix)) this.entries.delete(key);
    for (const key of [...this.inFlight.keys()]) if (key.startsWith(prefix)) this.inFlight.delete(key);
  }

  // cached value if fresh, otherwise run fetchFn once and cache what it returns
  // errors are never cached, the next request just tries again
  getOrFetch(key, ttlMs, fetchFn) {
    const cached = this.get(key);
    if (cached !== undefined) return Promise.resolve(cached);
    if (this.inFlight.has(key)) return this.inFlight.get(key);

    const promise = Promise.resolve()
      .then(fetchFn)
      .then((value) => {
        // only save it if nobody cleared this key while we were waiting (disconnect, delete)
        if (this.inFlight.get(key) === promise) this.set(key, value, ttlMs);
        return value;
      })
      .finally(() => {
        if (this.inFlight.get(key) === promise) this.inFlight.delete(key);
      });

    this.inFlight.set(key, promise);
    return promise;
  }

  sweep() {
    const now = Date.now();
    for (const [key, entry] of this.entries) if (now >= entry.expiresAt) this.entries.delete(key);
  }

  get size() {
    return this.entries.size;
  }
}

module.exports = new CacheManager();
module.exports.CacheManager = CacheManager;