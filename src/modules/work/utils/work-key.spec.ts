import { ConflictException, NotFoundException } from '@nestjs/common';

import { WorkService } from '../services/work.service';

import { firstFreePrefix, parseTaskKey, suggestKeyPrefix } from './work-key';

describe('work task keys', () => {
  it('suggests a prefix from the project name', () => {
    expect(suggestKeyPrefix('Mobile Banking App')).toBe('MBA');
    expect(suggestKeyPrefix('Payroll')).toBe('PAYR');
    expect(suggestKeyPrefix('2026 roadmap')).toBe('P2R');
    expect(suggestKeyPrefix('!!')).toBe('PWK');
  });

  it('steps past taken prefixes', () => {
    expect(firstFreePrefix('WEB', new Set(['WEB', 'WEB2']))).toBe('WEB3');
    expect(firstFreePrefix('ABCDEFGHIJ', new Set(['ABCDEFGHIJ']))).toBe(
      'ABCDEFGHI2',
    );
  });

  it('parses keys case-insensitively', () => {
    expect(parseTaskKey(' web-12 ')).toEqual({ prefix: 'WEB', number: 12 });
    expect(parseTaskKey('WEB12')).toBeNull();
    expect(parseTaskKey('1A-2')).toBeNull();
  });
});

describe('WorkService task keys', () => {
  const user = {
    userId: 'u-1',
    organizationId: 'org-1',
    enterpriseId: 'ent-1',
  } as never;

  const otherProjects = [
    {
      id: 'p-2',
      name: 'Website',
      key_prefix: 'WEB',
      previous_key_prefixes: [],
    },
    {
      id: 'p-3',
      name: 'Shop',
      key_prefix: 'SHOP',
      previous_key_prefixes: ['STORE'],
    },
  ];

  const make = (overrides: Record<string, unknown> = {}) => {
    const project = {
      id: 'p-1',
      name: 'Brello App',
      key_prefix: 'BRL',
      previous_key_prefixes: [],
      organization_id: 'org-1',
      status: 'ACTIVE',
    };
    const em = {
      createQueryBuilder: jest.fn(() => {
        const qb = {
          setLock: () => qb,
          where: () => qb,
          getOne: jest.fn().mockResolvedValue(project),
        };
        return qb;
      }),
      query: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
    };
    const projectRepo = {
      findOne: jest.fn().mockResolvedValue(project),
      find: jest.fn().mockResolvedValue([project, ...otherProjects]),
      create: jest.fn((x) => ({ id: 'p-new', ...x })),
      save: jest.fn(async (x) => x),
      manager: { transaction: jest.fn(async (fn) => fn(em)) },
      ...overrides,
    };
    const statusRepo = {
      find: jest.fn().mockResolvedValue([{ id: 'st-1' }]),
      save: jest.fn(async (x) => x),
      create: jest.fn((x) => x),
    };
    const taskRepo = { findOne: jest.fn() };
    const service = new WorkService(
      projectRepo as never,
      {} as never,
      statusRepo as never,
      {} as never,
      taskRepo as never,
      {} as never,
      {} as never,
    );
    return { service, projectRepo, taskRepo, em };
  };

  it('refuses a key another project uses, now or before a rename', async () => {
    const { service } = make();
    await expect(
      service.createProject(user, { name: 'New site', key_prefix: 'web' }),
    ).rejects.toThrow(ConflictException);
    await expect(
      service.createProject(user, { name: 'Shop 2', key_prefix: 'STORE' }),
    ).rejects.toThrow(ConflictException);
  });

  it('derives a free key when none is given', async () => {
    const { service } = make();
    const created = await service.createProject(user, { name: 'Website' });
    expect(created.key_prefix).toBe('WEBS');
    const again = await service.createProject(user, { name: 'Web' });
    expect(again.key_prefix).toBe('WEB2');
  });

  it('renames task keys and remembers the old prefix', async () => {
    const { service, em } = make();
    await service.updateProject(user, 'p-1', { key_prefix: 'app' });
    expect(em.query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE "work_tasks"'),
      ['APP', 'BRL', 'p-1', 'org-1', 'BRL-%'],
    );
    expect(em.update).toHaveBeenCalledWith(
      expect.anything(),
      { id: 'p-1', organization_id: 'org-1' },
      expect.objectContaining({
        key_prefix: 'APP',
        previous_key_prefixes: ['BRL'],
      }),
    );
  });

  it('finds a task by an old key', async () => {
    const getMany = jest
      .fn()
      .mockResolvedValue([{ id: 'p-3', key_prefix: 'SHOP' }]);
    const qb = { where: () => qb, andWhere: () => qb, getMany };
    const { service, taskRepo } = make({ createQueryBuilder: () => qb });
    taskRepo.findOne.mockResolvedValue({
      id: 't-9',
      project_id: 'p-3',
      task_key: 'SHOP-9',
    });
    await expect(service.findTaskByKey(user, 'store-9')).resolves.toEqual({
      id: 't-9',
      project_id: 'p-3',
      task_key: 'SHOP-9',
    });
    expect(taskRepo.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ task_key: 'SHOP-9' }),
      }),
    );
    await expect(service.findTaskByKey(user, 'nonsense')).rejects.toThrow(
      NotFoundException,
    );
  });
});
