import {
  applyRemoteInvalidation,
  invalidateCache,
  onCacheInvalidation,
  registerCacheBusPublisher,
} from './cache-bus';

describe('cache bus', () => {
  afterEach(() => registerCacheBusPublisher(null));

  it('clears locally at once and publishes one message per tick', async () => {
    const local = jest.fn();
    onCacheInvalidation('test-a', local);
    const publish = jest.fn();
    registerCacheBusPublisher(publish);

    invalidateCache('test-a');
    invalidateCache('test-a');
    expect(local).toHaveBeenCalledTimes(2);
    expect(publish).not.toHaveBeenCalled();

    await new Promise((r) => setImmediate(r));
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(['test-a']);
  });

  it('applies invalidations from other processes', () => {
    const local = jest.fn();
    onCacheInvalidation('test-b', local);
    applyRemoteInvalidation(['test-b', 'unknown']);
    expect(local).toHaveBeenCalledTimes(1);
  });
});
