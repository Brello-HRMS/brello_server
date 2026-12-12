import {
  buildPrefixTsQuery,
  escapeLikePattern,
  GlobalSearchDocumentRepository,
} from './global-search-document.repository';

describe('GlobalSearchDocumentRepository', () => {
  let dataSource: any;
  let repo: GlobalSearchDocumentRepository;

  beforeEach(() => {
    dataSource = {
      getMetadata: jest.fn(() => ({
        schema: 'brello_v2',
        tableName: 'global_search_documents',
      })),
      query: jest.fn().mockResolvedValue([]),
    };
    repo = new GlobalSearchDocumentRepository(dataSource);
  });

  it('builds sanitized prefix tsquery tokens and caps token count at 10', () => {
    expect(buildPrefixTsQuery('ash rao')).toBe('ash:* & rao:*');
    expect(buildPrefixTsQuery('  john&doe!  eng* ')).toBe('johndoe:* & eng:*');
    expect(buildPrefixTsQuery('   &|!*()<>";  ')).toBeNull();
    const twelveTokens = 't1 t2 t3 t4 t5 t6 t7 t8 t9 t10 t11 t12';
    expect(buildPrefixTsQuery(twelveTokens)?.split(' & ')).toHaveLength(10);
  });

  it('escapes LIKE wildcard metacharacters safely', () => {
    expect(escapeLikePattern('50% _test\\path')).toBe('50\\% \\_test\\\\path');
  });

  it('upserts search document and computes search_vector in a single query restoring is_deleted', async () => {
    await repo.upsert({
      enterprise_id: 'ent-1',
      organization_id: 'org-1',
      entity_id: 'd-1',
      entity_type: 'department',
      module_key: 'departments',
      title: '  Engineering  ',
      subtitle: 'Core tech',
      keywords: 'Engineering Core tech',
      route: '/organisation/department/d-1',
      permissions: ['ORG_DEPARTMENTS'],
    });

    expect(dataSource.query).toHaveBeenCalledTimes(1);
    const [sql, params] = dataSource.query.mock.calls[0];
    expect(sql).toContain('is_deleted      = false');
    expect(sql).toContain('search_vector   = EXCLUDED.search_vector');
    expect(sql).toContain('organization_id = EXCLUDED.organization_id');
    expect(params[5]).toBe('Engineering');
  });

  it('skips upsert and softDelete cleanly when required identifiers or title are blank', async () => {
    await repo.upsert({
      enterprise_id: '',
      entity_id: 'd-1',
      entity_type: 'department',
      module_key: 'departments',
      title: 'Engineering',
      route: '/organisation/department/d-1',
    });
    await repo.upsert({
      enterprise_id: 'ent-1',
      entity_id: 'd-1',
      entity_type: 'department',
      module_key: 'departments',
      title: '   ',
      route: '/organisation/department/d-1',
    });
    await repo.softDelete('', 'd-1', 'department');

    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('executes prefix + trigram search with escaped LIKE wildcards, clamped limit, module filter, and platform admin flag', async () => {
    await repo.search('ent-1', '  ', 'ash_50%', ['EMP_DIRECTORY'], 99, {
      isPlatformAdmin: true,
      moduleKey: 'employees',
    });

    const [sql, params] = dataSource.query.mock.calls[0];
    expect(sql).toContain("to_tsquery('simple', $6)");
    expect(sql).toContain("keywords ILIKE '%' || $9 || '%' ESCAPE '\\'");
    expect(params).toEqual([
      'ent-1',
      null,
      'ash_50%',
      30,
      ['EMP_DIRECTORY'],
      'ash_50%:*',
      true,
      'employees',
      'ash\\_50\\%',
    ]);
  });

  it('returns empty array without querying DB when enterpriseId or query is empty, and clamps negative/NaN limits', async () => {
    await expect(repo.search('', 'org-1', 'ash', [])).resolves.toEqual([]);
    await expect(repo.search('ent-1', 'org-1', '   ', [])).resolves.toEqual([]);
    expect(dataSource.query).not.toHaveBeenCalled();

    await repo.search(
      'ent-1',
      'org-1',
      'ash',
      undefined as unknown as string[],
      -5,
    );
    expect(dataSource.query.mock.calls[0][1][3]).toBe(1);
    expect(dataSource.query.mock.calls[0][1][4]).toEqual([]);

    await repo.search('ent-1', 'org-1', 'ash', [], Number.NaN);
    expect(dataSource.query.mock.calls[1][1][3]).toBe(12);
  });
});
