import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ProjectService } from './project.service';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'u-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

describe('ProjectService', () => {
  let projectRepo: any;
  let clientService: any;
  let documentService: any;
  let searchIndexing: any;
  let auditContext: any;
  let service: ProjectService;

  beforeEach(() => {
    projectRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      findById: jest.fn(),
      create: jest.fn(async (d) => ({ id: 'proj-1', ...d })),
    };
    clientService = { findOne: jest.fn().mockResolvedValue({ id: 'cli-1' }) };
    documentService = {};
    searchIndexing = { indexProject: jest.fn() };
    auditContext = { setPreValue: jest.fn() };

    service = new ProjectService(
      projectRepo,
      clientService,
      documentService,
      searchIndexing,
      auditContext,
    );
  });

  it('rejects duplicate client project name and inverted date ranges', async () => {
    projectRepo.findOne.mockResolvedValueOnce({ id: 'existing' });
    await expect(
      service.create('cli-1', { name: 'Alpha' } as any, user),
    ).rejects.toBeInstanceOf(ConflictException);

    await expect(
      service.create(
        'cli-1',
        {
          name: 'Beta',
          start_date: '2026-06-10',
          end_date: '2026-06-01',
        } as any,
        user,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('creates project, indexes for search, and 404s missing projects', async () => {
    const project = await service.create(
      'cli-1',
      {
        name: 'Portal',
        start_date: '2026-06-01',
        end_date: '2026-07-01',
      } as any,
      user,
    );

    expect(project.id).toBe('proj-1');
    expect(searchIndexing.indexProject).toHaveBeenCalled();

    projectRepo.findById.mockResolvedValueOnce(null);
    await expect(service.findOne('missing', user)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
