import { RecentSearchRepository } from './recent-search.repository';

describe('RecentSearchRepository', () => {
  let dataSource: any;
  let repo: RecentSearchRepository;

  beforeEach(() => {
    dataSource = {
      getMetadata: jest.fn(() => ({
        schema: 'brello_v2',
        tableName: 'recent_searches',
      })),
      query: jest.fn().mockResolvedValue([]),
    };
    repo = new RecentSearchRepository(dataSource);
  });

  it('deduplicates entity recent searches, inserts newest row, and enforces MAX_PER_USER=10 cap', async () => {
    await repo.save({
      enterprise_id: 'ent-1',
      organization_id: ' ',
      user_id: 'user-1',
      entity_id: 'emp-1',
      entity_type: 'employee',
      title: 'Asha Rao',
      route: '/employee/profile/emp-1',
    });

    expect(dataSource.query).toHaveBeenCalledTimes(3);
    expect(dataSource.query.mock.calls[0][0]).toContain('AND entity_id = $3');
    expect(dataSource.query.mock.calls[1][1][1]).toBeNull();
    expect(dataSource.query.mock.calls[2][1]).toEqual(['user-1', 'ent-1', 10]);
  });

  it('deduplicates query-only recent searches case-insensitively', async () => {
    await repo.save({
      enterprise_id: 'ent-1',
      user_id: 'user-1',
      query: 'Engineering',
    });

    expect(dataSource.query).toHaveBeenCalledTimes(3);
    expect(dataSource.query.mock.calls[0][0]).toContain(
      "entity_id IS NULL\n          AND LOWER(coalesce(query, '')) = LOWER($3)",
    );
  });

  it('scopes deleteById and clearAll strictly to user_id and enterprise_id, and skips blank IDs', async () => {
    await repo.deleteById('rs-1', 'user-1', 'ent-1');
    expect(dataSource.query).toHaveBeenCalledWith(
      expect.stringContaining(
        'WHERE id = $1 AND user_id = $2 AND enterprise_id = $3',
      ),
      ['rs-1', 'user-1', 'ent-1'],
    );

    await repo.clearAll('user-1', 'ent-1');
    expect(dataSource.query).toHaveBeenCalledWith(
      expect.stringContaining('WHERE user_id = $1 AND enterprise_id = $2'),
      ['user-1', 'ent-1'],
    );

    dataSource.query.mockClear();
    await repo.save({ enterprise_id: '', user_id: 'user-1', query: 'x' });
    await repo.deleteById('', 'user-1', 'ent-1');
    await repo.clearAll('', 'ent-1');
    await expect(repo.findByUser('user-1', '')).resolves.toEqual([]);
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('reports whether deleteById removed a row', async () => {
    dataSource.query.mockResolvedValueOnce([[{ id: 'rs-1' }], 1]);
    await expect(repo.deleteById('rs-1', 'user-1', 'ent-1')).resolves.toBe(
      true,
    );
    dataSource.query.mockResolvedValueOnce([[], 0]);
    await expect(repo.deleteById('rs-x', 'user-1', 'ent-1')).resolves.toBe(
      false,
    );
  });

  it('clamps findByUser limit between 1 and 50', async () => {
    await repo.findByUser('user-1', 'ent-1', -4);
    expect(dataSource.query.mock.calls[0][1][2]).toBe(1);

    await repo.findByUser('user-1', 'ent-1', 999);
    expect(dataSource.query.mock.calls[1][1][2]).toBe(50);
  });
});
