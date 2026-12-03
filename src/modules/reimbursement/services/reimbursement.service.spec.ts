import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { ReimbursementService } from './reimbursement.service';
import { AdminReimbursementService } from './admin-reimbursement.service';
import { ReimbursementStatus } from '../enums/reimbursement.enum';

describe('Reimbursement & AdminReimbursement Services', () => {
  describe('ReimbursementService', () => {
    let repo: any;
    let searchIndexing: any;
    let auditContext: any;
    let documentRepo: any;
    let notificationService: any;
    let service: ReimbursementService;

    beforeEach(() => {
      repo = {
        createWithAttachments: jest.fn(async (d) => ({ id: 'reimb-1', ...d })),
      };
      searchIndexing = { indexReimbursement: jest.fn() };
      auditContext = { setPreValue: jest.fn() };
      documentRepo = { findBy: jest.fn() };
      notificationService = {
        resolveUserInfo: jest.fn().mockResolvedValue({ name: 'Asha' }),
        notifyManagerAndOrgAdmins: jest.fn().mockResolvedValue(undefined),
        getFrontendUrl: jest.fn(() => 'http://localhost:5173'),
      };
      service = new ReimbursementService(
        repo,
        searchIndexing,
        auditContext,
        documentRepo,
        notificationService,
      );
    });

    it('rejects empty attachments, future dates, and unauthorized attachments', async () => {
      await expect(
        service.create('u-1', 'ent-1', 'org-1', {
          title: 'Cab',
          amount: 400,
          expense_date: '2025-01-10',
          document_ids: [],
        } as any),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        service.create('u-1', 'ent-1', 'org-1', {
          title: 'Future Cab',
          amount: 400,
          expense_date: '2099-01-10',
          document_ids: ['doc-1'],
        } as any),
      ).rejects.toBeInstanceOf(BadRequestException);

      documentRepo.findBy.mockResolvedValueOnce([
        { id: 'doc-1', organization_id: 'org-1', employee_id: 'other-user' },
      ]);
      await expect(
        service.create('u-1', 'ent-1', 'org-1', {
          title: 'Cab',
          amount: 400,
          expense_date: '2025-01-10',
          document_ids: ['doc-1'],
        } as any),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('creates reimbursement with owned receipts and indexes for search', async () => {
      documentRepo.findBy.mockResolvedValueOnce([
        { id: 'doc-1', organization_id: 'org-1', employee_id: 'u-1' },
      ]);

      const created = await service.create('u-1', 'ent-1', 'org-1', {
        title: 'Travel',
        amount: 950,
        expense_date: '2025-01-10',
        document_ids: ['doc-1'],
      } as any);

      expect(created.id).toBe('reimb-1');
      expect(searchIndexing.indexReimbursement).toHaveBeenCalled();
    });
  });

  describe('AdminReimbursementService', () => {
    it('enforces pending status before approval/rejection, rejection reason, and approved status before payout', async () => {
      const repo: any = {
        findById: jest.fn(),
        updateStatus: jest.fn(async (r, status) => ({ ...r, reimb_status: status })),
        markPaid: jest.fn(async (r) => ({ ...r, is_paid: true })),
      };
      const notif: any = {
        broadcastAllChannels: jest.fn().mockResolvedValue(undefined),
        getFrontendUrl: jest.fn(() => 'http://localhost:5173'),
      };
      const admin = new AdminReimbursementService(repo, {} as any, notif);

      repo.findById.mockResolvedValueOnce({
        id: 'r-1',
        reimb_status: ReimbursementStatus.APPROVED,
      });
      await expect(
        admin.updateStatus('r-1', { status: ReimbursementStatus.APPROVED }, 'admin-1'),
      ).rejects.toBeInstanceOf(ConflictException);

      repo.findById.mockResolvedValueOnce({
        id: 'r-1',
        reimb_status: ReimbursementStatus.PENDING,
      });
      await expect(
        admin.updateStatus('r-1', { status: ReimbursementStatus.REJECTED }, 'admin-1'),
      ).rejects.toBeInstanceOf(BadRequestException);

      repo.findById.mockResolvedValueOnce({
        id: 'r-1',
        reimb_status: ReimbursementStatus.PENDING,
        is_paid: false,
      });
      await expect(admin.markPaid('r-1', 'admin-1')).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
