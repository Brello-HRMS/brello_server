import { TtlCache } from './ttl-cache';

describe('TtlCache', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('shares one load between concurrent callers and expires after the TTL', async () => {
    const cache = new TtlCache<number>(1000);
    const load = jest.fn().mockResolvedValue(1);
    await Promise.all([cache.get('a', load), cache.get('a', load)]);
    expect(load).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1001);
    await cache.get('a', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('does not keep a failed load', async () => {
    const cache = new TtlCache<number>(1000);
    await expect(
      cache.get('a', () => Promise.reject(new Error('boom'))),
    ).rejects.toThrow('boom');
    await Promise.resolve();
    const load = jest.fn().mockResolvedValue(2);
    await expect(cache.get('a', load)).resolves.toBe(2);
  });

  it('drops keys by prefix', async () => {
    const cache = new TtlCache<number>(1000);
    const load = jest.fn().mockResolvedValue(1);
    await cache.get('org1:x', load);
    await cache.get('org2:x', load);
    cache.deletePrefix('org1:');
    await cache.get('org1:x', load);
    await cache.get('org2:x', load);
    expect(load).toHaveBeenCalledTimes(3);
  });
});
