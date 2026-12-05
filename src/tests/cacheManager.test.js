// in-memory cache used for helix stats (SDD 5.3)
const { CacheManager } = require('../services/cacheManager');

let cache;
let now;

beforeEach(() => {
  cache = new CacheManager();
  now = 1_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(() => {
  clearInterval(cache.sweeper);
  jest.restoreAllMocks();
});

describe('CacheManager', () => {
  test('returns a value until its time runs out', () => {
    cache.set('a', 5, 1000);
    now += 999;
    expect(cache.get('a')).toBe(5);
    now += 1;
    expect(cache.get('a')).toBeUndefined();
  });

  test('getOrFetch only calls Twitch once while the value is fresh', async () => {
    const fetchFn = jest.fn().mockResolvedValue(42);
    expect(await cache.getOrFetch('k', 1000, fetchFn)).toBe(42);
    expect(await cache.getOrFetch('k', 1000, fetchFn)).toBe(42);
    expect(fetchFn).toHaveBeenCalledTimes(1);

    now += 1000;
    await cache.getOrFetch('k', 1000, fetchFn);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  test('two requests at the same moment share one fetch', async () => {
    const fetchFn = jest.fn().mockResolvedValue('shared');
    const [a, b] = await Promise.all([cache.getOrFetch('k', 1000, fetchFn), cache.getOrFetch('k', 1000, fetchFn)]);
    expect(a).toBe('shared');
    expect(b).toBe('shared');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  test('errors are not cached, the next request tries again', async () => {
    const fetchFn = jest.fn().mockRejectedValueOnce(new Error('twitch down')).mockResolvedValueOnce(7);
    await expect(cache.getOrFetch('k', 1000, fetchFn)).rejects.toThrow('twitch down');
    expect(await cache.getOrFetch('k', 1000, fetchFn)).toBe(7);
  });

  test('clearPrefix forgets one streamer and keeps the rest', () => {
    cache.set('stats:1:followers', 10, 1000);
    cache.set('stats:1:stream', {}, 1000);
    cache.set('stats:2:followers', 20, 1000);
    cache.clearPrefix('stats:1:');
    expect(cache.get('stats:1:followers')).toBeUndefined();
    expect(cache.get('stats:1:stream')).toBeUndefined();
    expect(cache.get('stats:2:followers')).toBe(20);
  });

  test('a fetch that finishes after clearPrefix is not saved', async () => {
    let finish;
    const pending = cache.getOrFetch('stats:3:followers', 1000, () => new Promise((resolve) => { finish = resolve; }));
    await new Promise((resolve) => setImmediate(resolve)); // let the fetch start
    cache.clearPrefix('stats:3:'); // streamer disconnected mid-request
    finish(99);
    expect(await pending).toBe(99);
    expect(cache.get('stats:3:followers')).toBeUndefined();
  });

  test('sweep removes expired entries', () => {
    cache.set('old', 1, 10);
    cache.set('new', 2, 5000);
    now += 100;
    cache.sweep();
    expect(cache.size).toBe(1);
  });
});