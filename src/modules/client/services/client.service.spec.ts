import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ClientService } from './client.service';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { ClientRepository } from '../repositories/client.repository';
import { SearchIndexingService } from '../../global-search/services/search-indexing.service';
import { AuditContextService } from '../../audit/services/audit-context.service';
import { CreateClientDto } from '../dto/create-client.dto';
import { ListClientsDto } from '../dto/list-clients.dto';
import { UpdateClientDto } from '../dto/update-client.dto';

const user: LoggedInUser = {
  userId: 'user-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

interface MockQueryBuilder {
  loadRelationCountAndMap: jest.Mock;
  andWhere: jest.Mock;
  orderBy: jest.Mock;
  skip: jest.Mock;
  take: jest.Mock;
  getCount: jest.Mock;
  getMany: jest.Mock;
}

describe('ClientService', () => {
  let clientRepository: {
    findOne: jest.Mock;
    create: jest.Mock;
    getQueryBuilder: jest.Mock;
    findById: jest.Mock;
    update: jest.Mock;
    delete: jest.Mock;
  };
  let searchIndexingService: {
    indexClient: jest.Mock;
    removeClient: jest.Mock;
  };
  let auditContext: {
    setPreValue: jest.Mock;
  };
  let service: ClientService;

  const makeQueryBuilder = (
    rows: Record<string, unknown>[] = [],
    total = 0,
  ): MockQueryBuilder => {
    const qb: MockQueryBuilder = {
      loadRelationCountAndMap: jest.fn(),
      andWhere: jest.fn(),
      orderBy: jest.fn(),
      skip: jest.fn(),
      take: jest.fn(),
      getCount: jest.fn().mockResolvedValue(total),
      getMany: jest.fn().mockResolvedValue(rows),
    };
    qb.loadRelationCountAndMap.mockReturnValue(qb);
    qb.andWhere.mockReturnValue(qb);
    qb.orderBy.mockReturnValue(qb);
    qb.skip.mockReturnValue(qb);
    qb.take.mockReturnValue(qb);
    return qb;
  };

  beforeEach(() => {
    clientRepository = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((data: Record<string, unknown>) =>
        Promise.resolve({ id: 'client-1', ...data }),
      ),
      getQueryBuilder: jest.fn(() => makeQueryBuilder()),
      findById: jest.fn(),
      update: jest.fn((id: string, data: Record<string, unknown>) =>
        Promise.resolve({ id, ...data }),
      ),
      delete: jest.fn().mockResolvedValue(true),
    };
    searchIndexingService = {
      indexClient: jest.fn(),
      removeClient: jest.fn(),
    };
    auditContext = {
      setPreValue: jest.fn(),
    };

    service = new ClientService(
      clientRepository as unknown as ClientRepository,
      searchIndexingService as unknown as SearchIndexingService,
      auditContext as unknown as AuditContextService,
    );
  });

  describe('create', () => {
    it('creates a client in user tenant context and indexes it', async () => {
      const dto = {
        name: 'Acme Corp',
        poc_name: 'Jane Doe',
        poc_email: 'jane@acme.com',
      } as CreateClientDto;

      const res = await service.create(dto, user);

      expect(clientRepository.findOne).toHaveBeenCalledWith({
        where: {
          name: 'Acme Corp',
          organization_id: 'org-1',
          enterprise_id: 'ent-1',
        },
      });
      expect(clientRepository.create).toHaveBeenCalledWith({
        ...dto,
        organization_id: 'org-1',
        enterprise_id: 'ent-1',
        created_by: 'user-1',
      });
      expect(searchIndexingService.indexClient).toHaveBeenCalledWith(
        res,
        'ent-1',
        'org-1',
      );
      expect(res.id).toBe('client-1');
    });

    it('throws BadRequestException when client with same name already exists in org', async () => {
      clientRepository.findOne.mockResolvedValueOnce({ id: 'existing-1' });

      await expect(
        service.create({ name: 'Acme Corp' } as CreateClientDto, user),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(clientRepository.create).not.toHaveBeenCalled();
    });
  });

  describe('findAll', () => {
    it('loads project counts and delegates listing to ListingHelper', async () => {
      const rows = [{ id: 'c-1', name: 'Acme', projects_count: 2 }];
      const qb = makeQueryBuilder(rows, 1);
      clientRepository.getQueryBuilder.mockReturnValueOnce(qb);

      const res = await service.findAll(
        {
          search: 'Acme',
          status: 'ACTIVE',
          page: 1,
          limit: 10,
        } as ListClientsDto,
        user,
      );

      expect(clientRepository.getQueryBuilder).toHaveBeenCalledWith('client');
      expect(qb.loadRelationCountAndMap).toHaveBeenCalledWith(
        'client.projects_count',
        'client.projects',
      );
      expect(qb.andWhere).toHaveBeenCalledWith(
        'client.organization_id = :orgId',
        { orgId: 'org-1' },
      );
      expect(res).toEqual({
        data: rows,
        meta: { total: 1, page: 1, limit: 10, totalPages: 1 },
      });
    });
  });

  describe('findOne', () => {
    it('returns client and computes projects_count when projects relation is loaded', async () => {
      const client = {
        id: 'client-1',
        organization_id: 'org-1',
        projects: [{ id: 'p-1' }, { id: 'p-2' }],
      };
      clientRepository.findById.mockResolvedValueOnce(client);

      const res = await service.findOne('client-1', user);
      expect(res.projects_count).toBe(2);
    });

    it('throws NotFoundException when client does not exist or belongs to another org', async () => {
      clientRepository.findById.mockResolvedValueOnce(null);
      await expect(service.findOne('missing', user)).rejects.toBeInstanceOf(
        NotFoundException,
      );

      clientRepository.findById.mockResolvedValueOnce({
        id: 'client-2',
        organization_id: 'org-other',
      });
      await expect(service.findOne('client-2', user)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('update', () => {
    const existing = {
      id: 'client-1',
      name: 'Acme',
      organization_id: 'org-1',
      enterprise_id: 'ent-1',
    };

    it('sets audit preValue, updates client with modified_by/modified_at, and reindexes', async () => {
      clientRepository.findById.mockResolvedValueOnce(existing);
      const updated = { ...existing, name: 'Acme Updated' };
      clientRepository.update.mockResolvedValueOnce(updated);

      const res = await service.update(
        'client-1',
        { name: 'Acme Updated' } as UpdateClientDto,
        user,
      );

      expect(auditContext.setPreValue).toHaveBeenCalledWith(existing);
      expect(clientRepository.update).toHaveBeenCalledWith(
        'client-1',
        expect.objectContaining({
          name: 'Acme Updated',
          modified_by: 'user-1',
          modified_at: expect.any(Date) as Date,
        }),
      );
      expect(searchIndexingService.indexClient).toHaveBeenCalledWith(
        updated,
        'ent-1',
        'org-1',
      );
      expect(res).toBe(updated);
    });

    it('throws NotFoundException if client is missing or update returns null', async () => {
      clientRepository.findById.mockResolvedValueOnce(null);
      await expect(
        service.update('missing', { name: 'X' } as UpdateClientDto, user),
      ).rejects.toBeInstanceOf(NotFoundException);

      clientRepository.findById.mockResolvedValueOnce(existing);
      clientRepository.update.mockResolvedValueOnce(null);
      await expect(
        service.update('client-1', { name: 'X' } as UpdateClientDto, user),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('remove', () => {
    const existing = {
      id: 'client-1',
      organization_id: 'org-1',
      enterprise_id: 'ent-1',
    };

    it('sets audit preValue, deletes client, and removes from search index', async () => {
      clientRepository.findById.mockResolvedValueOnce(existing);

      await service.remove('client-1', user);

      expect(auditContext.setPreValue).toHaveBeenCalledWith(existing);
      expect(clientRepository.delete).toHaveBeenCalledWith('client-1');
      expect(searchIndexingService.removeClient).toHaveBeenCalledWith(
        'client-1',
        'ent-1',
      );
    });

    it('throws NotFoundException when client does not exist or delete returns false', async () => {
      clientRepository.findById.mockResolvedValueOnce(null);
      await expect(service.remove('missing', user)).rejects.toBeInstanceOf(
        NotFoundException,
      );

      clientRepository.findById.mockResolvedValueOnce(existing);
      clientRepository.delete.mockResolvedValueOnce(false);
      await expect(service.remove('client-1', user)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});
