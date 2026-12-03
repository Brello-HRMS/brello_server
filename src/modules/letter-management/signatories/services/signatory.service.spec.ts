import { ConflictException, NotFoundException } from '@nestjs/common';
import { SignatoryService } from './signatory.service';
import type { SignatoryRepository } from '../repositories/signatory.repository';
import type { DocumentService } from '../../../document/services/document.service';
import type { AuditContextService } from '../../../audit/services/audit-context.service';
import { Status } from '../../../../common/enums';
import { FolderType } from '../../../document/enums/document.enum';
import type { LoggedInUser } from '../../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'user-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

const signatureFile = {
  buffer: Buffer.from('png-data'),
  originalname: 'signature.png',
  mimetype: 'image/png',
  size: 8,
};

describe('SignatoryService', () => {
  let signatoryRepository: {
    clearDefaultForOrg: jest.Mock;
    create: jest.Mock;
    findAllByOrg: jest.Mock;
    findOneByOrg: jest.Mock;
    update: jest.Mock;
  };
  let documentService: { uploadDocument: jest.Mock };
  let auditContext: { setPreValue: jest.Mock };
  let service: SignatoryService;

  const baseSignatory = {
    id: 'sig-1',
    name: 'Sarah Thomas',
    designation: 'HR Manager',
    is_default: false,
    signature_document_id: 'doc-sig-1',
    organization_id: 'org-1',
    enterprise_id: 'ent-1',
    modified_by: 'user-1',
    status: Status.ACTIVE,
  };

  beforeEach(() => {
    signatoryRepository = {
      clearDefaultForOrg: jest.fn().mockResolvedValue(undefined),
      create: jest.fn((data: Record<string, unknown>) =>
        Promise.resolve({ id: 'sig-1', ...data }),
      ),
      findAllByOrg: jest.fn().mockResolvedValue([baseSignatory]),
      findOneByOrg: jest.fn().mockResolvedValue({ ...baseSignatory }),
      update: jest.fn((id: string, data: Record<string, unknown>) =>
        Promise.resolve({ ...baseSignatory, id, ...data }),
      ),
    };
    documentService = {
      uploadDocument: jest.fn().mockResolvedValue({ id: 'doc-sig-1' }),
    };
    auditContext = {
      setPreValue: jest.fn(),
    };

    service = new SignatoryService(
      signatoryRepository as unknown as SignatoryRepository,
      documentService as unknown as DocumentService,
      auditContext as unknown as AuditContextService,
    );
  });

  describe('create', () => {
    it('uploads signature and creates a non-default signatory without clearing defaults', async () => {
      const created = await service.create(
        user,
        { name: 'Sarah Thomas', designation: 'HR Manager' },
        signatureFile,
      );

      expect(documentService.uploadDocument).toHaveBeenCalledWith(
        user,
        signatureFile,
        FolderType.LETTER_SIGNATURE,
      );
      expect(signatoryRepository.clearDefaultForOrg).not.toHaveBeenCalled();
      expect(signatoryRepository.create).toHaveBeenCalledWith({
        name: 'Sarah Thomas',
        designation: 'HR Manager',
        is_default: false,
        signature_document_id: 'doc-sig-1',
        organization_id: 'org-1',
        enterprise_id: 'ent-1',
        modified_by: 'user-1',
        status: Status.ACTIVE,
      });
      expect(created.is_default).toBe(false);
    });

    it('clears existing org default before creating when is_default is true', async () => {
      const created = await service.create(
        user,
        { name: 'Sarah Thomas', designation: 'HR Manager', is_default: true },
        signatureFile,
      );

      expect(signatoryRepository.clearDefaultForOrg).toHaveBeenCalledWith(
        'org-1',
      );
      expect(created.is_default).toBe(true);
    });
  });

  describe('findAll and findOne', () => {
    it('lists signatories with filters', async () => {
      await service.findAll(user);
      expect(signatoryRepository.findAllByOrg).toHaveBeenCalledWith(
        'org-1',
        {},
      );

      const filters = { status: Status.ACTIVE, search: 'Sarah' };
      await service.findAll(user, filters);
      expect(signatoryRepository.findAllByOrg).toHaveBeenCalledWith(
        'org-1',
        filters,
      );
    });

    it('returns signatory by id or throws NotFoundException', async () => {
      const found = await service.findOne(user, 'sig-1');
      expect(found.id).toBe('sig-1');

      signatoryRepository.findOneByOrg.mockResolvedValueOnce(null);
      await expect(service.findOne(user, 'missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('update', () => {
    it('updates signatory fields without clearing defaults when is_default is not newly enabled', async () => {
      const updated = await service.update(user, 'sig-1', {
        designation: 'VP HR',
      });

      expect(auditContext.setPreValue).toHaveBeenCalled();
      expect(signatoryRepository.clearDefaultForOrg).not.toHaveBeenCalled();
      expect(signatoryRepository.update).toHaveBeenCalledWith('sig-1', {
        designation: 'VP HR',
        modified_by: 'user-1',
      });
      expect(updated.designation).toBe('VP HR');
    });

    it('clears other defaults when promoting a non-default signatory to default', async () => {
      await service.update(user, 'sig-1', { is_default: true });

      expect(signatoryRepository.clearDefaultForOrg).toHaveBeenCalledWith(
        'org-1',
        'sig-1',
      );
    });

    it('does not clear defaults if signatory is already default', async () => {
      signatoryRepository.findOneByOrg.mockResolvedValueOnce({
        ...baseSignatory,
        is_default: true,
      });

      await service.update(user, 'sig-1', { is_default: true });
      expect(signatoryRepository.clearDefaultForOrg).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when update returns null', async () => {
      signatoryRepository.update.mockResolvedValueOnce(null);
      await expect(
        service.update(user, 'sig-1', { name: 'X' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('setDefault', () => {
    it('clears other defaults and marks signatory as default', async () => {
      const updated = await service.setDefault(user, 'sig-1');

      expect(auditContext.setPreValue).toHaveBeenCalled();
      expect(signatoryRepository.clearDefaultForOrg).toHaveBeenCalledWith(
        'org-1',
        'sig-1',
      );
      expect(signatoryRepository.update).toHaveBeenCalledWith('sig-1', {
        is_default: true,
        modified_by: 'user-1',
      });
      expect(updated.is_default).toBe(true);
    });

    it('throws NotFoundException when update returns null', async () => {
      signatoryRepository.update.mockResolvedValueOnce(null);
      await expect(service.setDefault(user, 'sig-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('archive and unarchive', () => {
    it('archives a non-default signatory', async () => {
      const archived = await service.archive(user, 'sig-1');

      expect(auditContext.setPreValue).toHaveBeenCalled();
      expect(signatoryRepository.update).toHaveBeenCalledWith('sig-1', {
        status: Status.ARCHIVED,
        modified_by: 'user-1',
      });
      expect(archived.status).toBe(Status.ARCHIVED);
    });

    it('throws ConflictException when archiving the default signatory', async () => {
      signatoryRepository.findOneByOrg.mockResolvedValueOnce({
        ...baseSignatory,
        is_default: true,
      });

      await expect(service.archive(user, 'sig-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(signatoryRepository.update).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when archive update returns null', async () => {
      signatoryRepository.update.mockResolvedValueOnce(null);
      await expect(service.archive(user, 'sig-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('unarchives an archived signatory back to ACTIVE', async () => {
      signatoryRepository.findOneByOrg.mockResolvedValueOnce({
        ...baseSignatory,
        status: Status.ARCHIVED,
      });

      const restored = await service.unarchive(user, 'sig-1');

      expect(auditContext.setPreValue).toHaveBeenCalled();
      expect(signatoryRepository.update).toHaveBeenCalledWith('sig-1', {
        status: Status.ACTIVE,
        modified_by: 'user-1',
      });
      expect(restored.status).toBe(Status.ACTIVE);
    });

    it('throws ConflictException when unarchiving a non-archived signatory', async () => {
      await expect(service.unarchive(user, 'sig-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('throws NotFoundException when unarchive update returns null', async () => {
      signatoryRepository.findOneByOrg.mockResolvedValueOnce({
        ...baseSignatory,
        status: Status.ARCHIVED,
      });
      signatoryRepository.update.mockResolvedValueOnce(null);

      await expect(service.unarchive(user, 'sig-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});
