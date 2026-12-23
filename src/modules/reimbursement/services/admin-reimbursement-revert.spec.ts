import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { AdminReimbursementService } from './admin-reimbursement.service';
import { ReimbursementRepository } from '../repositories/reimbursement.repository';
import { ReimbursementStatus } from '../enums/reimbursement.enum';

describe('AdminReimbursementService.revertToPending (undo)', () => {
  let repo: any;
  let service: AdminReimbursementService;

  const decided = (over: Record<string, unknown> = {}) => ({
    id: 'r-1',
    organization_id: 'org-1',
    employee_id: 'emp-1',
    reimb_status: ReimbursementStatus.APPROVED,
    is_paid: false,
    processed_in_payroll_id: null,
    reviewed_by: 'admin-1',
    reviewed_at: new Date(Date.now() - 20_000),
    ...over,
  });

  beforeEach(() => {
    repo = {
      findById: jest.fn(),
      revertToPending: jest.fn(async (r: any) => ({
        ...r,
        reimb_status: ReimbursementStatus.PENDING,
      })),
    };
    service = new AdminReimbursementService(repo, {} as any, {} as any);
  });

  it('puts a just-approved or just-rejected claim back to pending', async () => {
    repo.findById.mockResolvedValueOnce(decided());
    const res = await service.revertToPending('r-1', 'admin-1', 'org-1');
    expect(res.reimb_status).toBe(ReimbursementStatus.PENDING);
    expect(repo.revertToPending).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'r-1' }),
      'admin-1',
      expect.any(Date),
    );

    repo.findById.mockResolvedValueOnce(
      decided({ reimb_status: ReimbursementStatus.REJECTED }),
    );
    await expect(
      service.revertToPending('r-1', 'admin-1', 'org-1'),
    ).resolves.toBeTruthy();
  });

  it('refuses when paid, decided by someone else, past the window, pending, other org, or changed concurrently', async () => {
    repo.findById.mockResolvedValueOnce(decided({ is_paid: true }));
    await expect(
      service.revertToPending('r-1', 'admin-1', 'org-1'),
    ).rejects.toBeInstanceOf(ConflictException);

    repo.findById.mockResolvedValueOnce(
      decided({ processed_in_payroll_id: 'run-1' }),
    );
    await expect(
      service.revertToPending('r-1', 'admin-1', 'org-1'),
    ).rejects.toBeInstanceOf(ConflictException);

    repo.findById.mockResolvedValueOnce(decided({ reviewed_by: 'admin-2' }));
    await expect(
      service.revertToPending('r-1', 'admin-1', 'org-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);

    repo.findById.mockResolvedValueOnce(
      decided({ reviewed_at: new Date(Date.now() - 5 * 60_000) }),
    );
    await expect(
      service.revertToPending('r-1', 'admin-1', 'org-1'),
    ).rejects.toThrow(/undo window/);

    repo.findById.mockResolvedValueOnce(
      decided({ reimb_status: ReimbursementStatus.PENDING }),
    );
    await expect(
      service.revertToPending('r-1', 'admin-1', 'org-1'),
    ).rejects.toBeInstanceOf(ConflictException);

    repo.findById.mockResolvedValueOnce(decided({ organization_id: 'org-2' }));
    await expect(
      service.revertToPending('r-1', 'admin-1', 'org-1'),
    ).rejects.toBeInstanceOf(NotFoundException);

    repo.findById.mockResolvedValueOnce(decided());
    repo.revertToPending.mockResolvedValueOnce(null);
    await expect(
      service.revertToPending('r-1', 'admin-1', 'org-1'),
    ).rejects.toThrow(/changed in the meantime/);
  });
});

describe('ReimbursementRepository.findAll search', () => {
  it('searches title, employee name and code across all pages, escaping wildcards', async () => {
    const qb: any = {
      leftJoinAndSelect: jest.fn(() => qb),
      where: jest.fn(() => qb),
      andWhere: jest.fn(() => qb),
      orderBy: jest.fn(() => qb),
      skip: jest.fn(() => qb),
      take: jest.fn(() => qb),
      getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
    };
    const repo = new ReimbursementRepository(
      { createQueryBuilder: jest.fn(() => qb) } as any,
      {} as any,
      {} as any,
    );

    await repo.findAll('ent-1', 'org-1', {
      search: '50%_off',
      category: 'TRAVEL' as any,
      page: 2,
      limit: 20,
    });

    const searchCall = qb.andWhere.mock.calls.find((c: any[]) =>
      String(c[0]).includes('r.title ILIKE :term'),
    );
    expect(searchCall).toBeTruthy();
    expect(searchCall[0]).toContain('u.code ILIKE :term');
    expect(searchCall[0]).toContain('up.employee_id ILIKE :term');
    expect(searchCall[1]).toEqual({ term: '%50\\%\\_off%' });
    expect(qb.andWhere).toHaveBeenCalledWith('r.category = :category', {
      category: 'TRAVEL',
    });
    expect(qb.skip).toHaveBeenCalledWith(20);
  });
});
