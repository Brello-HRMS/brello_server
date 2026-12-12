import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { DepartmentService } from './department.service';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { Status } from '../../../common/enums';
import { DepartmentRepository } from '../repositories/department.repository';
import { UserService } from '../../user/services/user.service';
import { UserRepository } from '../../user/repositories/user.repository';
import { SearchIndexingService } from '../../global-search/services/search-indexing.service';
import { AuditContextService } from '../../audit/services/audit-context.service';
import { CreateDepartmentDto } from '../dto/create-department.dto';
import { ListDepartmentsDto } from '../dto/list-departments.dto';
import { UpdateDepartmentDto } from '../dto/update-department.dto';

const user: LoggedInUser = {
  userId: 'user-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

interface MockQueryBuilder {
  andWhere: jest.Mock;
  orderBy: jest.Mock;
  skip: jest.Mock;
  take: jest.Mock;
  getCount: jest.Mock;
  getMany: jest.Mock;
}

describe('DepartmentService', () => {
  let departmentRepository: {
    findByCode: jest.Mock;
    create: jest.Mock;
    getListingQueryBuilder: jest.Mock;
    findOneByOrg: jest.Mock;
    update: jest.Mock;
    softDelete: jest.Mock;
  };
  let userService: Record<string, never>;
  let userRepository: {
    findAvatarsByDepartmentIds: jest.Mock;
    countByDepartment: jest.Mock;
  };
  let searchIndexingService: {
    indexDepartment: jest.Mock;
    removeDepartment: jest.Mock;
  };
  let auditContext: {
    setPreValue: jest.Mock;
  };
  let service: DepartmentService;

  const makeQueryBuilder = (
    rows: Record<string, unknown>[] = [],
    total = 0,
  ): MockQueryBuilder => {
    const qb: MockQueryBuilder = {
      andWhere: jest.fn(),
      orderBy: jest.fn(),
      skip: jest.fn(),
      take: jest.fn(),
      getCount: jest.fn().mockResolvedValue(total),
      getMany: jest.fn().mockResolvedValue(rows),
    };
    qb.andWhere.mockReturnValue(qb);
    qb.orderBy.mockReturnValue(qb);
    qb.skip.mockReturnValue(qb);
    qb.take.mockReturnValue(qb);
    return qb;
  };

  beforeEach(() => {
    departmentRepository = {
      findByCode: jest.fn().mockResolvedValue(null),
      create: jest.fn((data: Record<string, unknown>) =>
        Promise.resolve({ id: 'dept-1', ...data }),
      ),
      getListingQueryBuilder: jest.fn(() => makeQueryBuilder()),
      findOneByOrg: jest.fn(),
      update: jest.fn((id: string, data: Record<string, unknown>) =>
        Promise.resolve({ id, ...data }),
      ),
      softDelete: jest.fn().mockResolvedValue(undefined),
    };
    userService = {};
    userRepository = {
      findAvatarsByDepartmentIds: jest.fn().mockResolvedValue({}),
      countByDepartment: jest.fn().mockResolvedValue(0),
    };
    searchIndexingService = {
      indexDepartment: jest.fn(),
      removeDepartment: jest.fn(),
    };
    auditContext = {
      setPreValue: jest.fn(),
    };

    service = new DepartmentService(
      departmentRepository as unknown as DepartmentRepository,
      userService as unknown as UserService,
      userRepository as unknown as UserRepository,
      searchIndexingService as unknown as SearchIndexingService,
      auditContext as unknown as AuditContextService,
    );
  });

  describe('create', () => {
    it('creates department with default ACTIVE status and indexes it', async () => {
      const dto = { name: 'Engineering', code: 'ENG' } as CreateDepartmentDto;

      const res = await service.create(user, dto);

      expect(departmentRepository.findByCode).toHaveBeenCalledWith(
        'org-1',
        'ENG',
      );
      expect(departmentRepository.create).toHaveBeenCalledWith({
        name: 'Engineering',
        code: 'ENG',
        organization_id: 'org-1',
        enterprise_id: 'ent-1',
        status: Status.ACTIVE,
        is_deleted: false,
        modified_by: 'user-1',
      });
      expect(searchIndexingService.indexDepartment).toHaveBeenCalledWith(
        res,
        'ent-1',
        'org-1',
      );
      expect(res.id).toBe('dept-1');
    });

    it('preserves explicit status when provided', async () => {
      const res = await service.create(user, {
        name: 'Legal',
        code: 'LEG',
        status: Status.INACTIVE,
      } as CreateDepartmentDto);

      expect(res.status).toBe(Status.INACTIVE);
    });

    it('throws ConflictException when department code already exists in org', async () => {
      departmentRepository.findByCode.mockResolvedValueOnce({ id: 'existing' });

      await expect(
        service.create(user, {
          name: 'Eng',
          code: 'ENG',
        } as CreateDepartmentDto),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(departmentRepository.create).not.toHaveBeenCalled();
    });
  });

  describe('findAll', () => {
    it('enforces org-scoping even for platform admins and attaches memberAvatars', async () => {
      const depts = [
        { id: 'd-1', name: 'Eng' },
        { id: 'd-2', name: 'HR' },
      ];
      const qb = makeQueryBuilder(depts, 2);
      departmentRepository.getListingQueryBuilder.mockReturnValueOnce(qb);
      userRepository.findAvatarsByDepartmentIds.mockResolvedValueOnce({
        'd-1': ['https://cdn/1.png'],
      });

      const adminUser: LoggedInUser = { ...user, isPlatformAdmin: true };
      const res = await service.findAll(adminUser, {
        page: 1,
        limit: 10,
      } as ListDepartmentsDto);

      expect(qb.andWhere).toHaveBeenCalledWith(
        'department.organization_id = :orgId',
        { orgId: 'org-1' },
      );
      expect(userRepository.findAvatarsByDepartmentIds).toHaveBeenCalledWith([
        'd-1',
        'd-2',
      ]);
      expect(res.data).toEqual([
        { id: 'd-1', name: 'Eng', memberAvatars: ['https://cdn/1.png'] },
        { id: 'd-2', name: 'HR', memberAvatars: [] },
      ]);
    });
  });

  describe('findOne', () => {
    it('returns department when found in user org', async () => {
      const dept = { id: 'd-1', organization_id: 'org-1' };
      departmentRepository.findOneByOrg.mockResolvedValueOnce(dept);

      const res = await service.findOne(user, 'd-1');
      expect(departmentRepository.findOneByOrg).toHaveBeenCalledWith(
        'd-1',
        'org-1',
      );
      expect(res).toBe(dept);
    });

    it('throws NotFoundException when department is not found', async () => {
      departmentRepository.findOneByOrg.mockResolvedValueOnce(null);

      await expect(service.findOne(user, 'missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('update', () => {
    const existing = { id: 'd-1', name: 'Eng', organization_id: 'org-1' };

    it('sets audit preValue, updates department, and reindexes it', async () => {
      departmentRepository.findOneByOrg.mockResolvedValueOnce(existing);
      const updated = { ...existing, name: 'Platform Eng' };
      departmentRepository.update.mockResolvedValueOnce(updated);

      const res = await service.update(user, 'd-1', {
        name: 'Platform Eng',
      } as UpdateDepartmentDto);

      expect(auditContext.setPreValue).toHaveBeenCalledWith(existing);
      expect(departmentRepository.update).toHaveBeenCalledWith('d-1', {
        name: 'Platform Eng',
        modified_by: 'user-1',
      });
      expect(searchIndexingService.indexDepartment).toHaveBeenCalledWith(
        updated,
        'ent-1',
        'org-1',
      );
      expect(res).toBe(updated);
    });

    it('throws NotFoundException if department not found or update returns null', async () => {
      departmentRepository.findOneByOrg.mockResolvedValueOnce(null);
      await expect(
        service.update(user, 'missing', { name: 'X' } as UpdateDepartmentDto),
      ).rejects.toBeInstanceOf(NotFoundException);

      departmentRepository.findOneByOrg.mockResolvedValueOnce(existing);
      departmentRepository.update.mockResolvedValueOnce(null);
      await expect(
        service.update(user, 'd-1', { name: 'X' } as UpdateDepartmentDto),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('remove', () => {
    const existing = { id: 'd-1', name: 'Eng', organization_id: 'org-1' };

    it('soft deletes department and removes from search index when no active employees exist', async () => {
      departmentRepository.findOneByOrg.mockResolvedValueOnce(existing);
      userRepository.countByDepartment.mockResolvedValueOnce(0);

      await service.remove(user, 'd-1');

      expect(auditContext.setPreValue).toHaveBeenCalledWith(existing);
      expect(userRepository.countByDepartment).toHaveBeenCalledWith('d-1');
      expect(departmentRepository.softDelete).toHaveBeenCalledWith('d-1');
      expect(searchIndexingService.removeDepartment).toHaveBeenCalledWith(
        'd-1',
        'ent-1',
      );
    });

    it('throws BadRequestException when department still has active employees', async () => {
      departmentRepository.findOneByOrg.mockResolvedValueOnce(existing);
      userRepository.countByDepartment.mockResolvedValueOnce(3);

      await expect(service.remove(user, 'd-1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(departmentRepository.softDelete).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when department does not exist', async () => {
      departmentRepository.findOneByOrg.mockResolvedValueOnce(null);

      await expect(service.remove(user, 'missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});
