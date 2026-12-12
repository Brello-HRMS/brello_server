import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { DocumentService } from './document.service';
import { FolderType, StorageProvider } from '../enums/document.enum';
import { Status } from '../../../common/enums';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { Document } from '../entities/document.entity';
import { verifyDocumentView } from '../utils/document-signature.util';

const user: LoggedInUser = {
  userId: 'user-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

describe('DocumentService', () => {
  let documentRepository: any;
  let storageService: any;
  let enterpriseService: any;
  let configService: any;
  let organizationService: any;
  let auditContext: any;
  let service: DocumentService;

  beforeEach(() => {
    documentRepository = {
      create: jest.fn(async (data) => ({ id: 'doc-1', ...data })),
      findById: jest.fn(),
      findByIdWithContent: jest.fn(),
      update: jest.fn(async (id, data) => ({ id, ...data })),
    };
    storageService = {
      getBucketName: jest.fn(() => 'brello-bucket'),
      generatePresignedUploadUrl: jest
        .fn()
        .mockResolvedValue('https://s3.example.com/upload-presigned'),
      generatePresignedDownloadUrl: jest
        .fn()
        .mockResolvedValue('https://s3.example.com/download-presigned'),
      uploadFile: jest.fn().mockResolvedValue(undefined),
    };
    enterpriseService = {
      findOneById: jest
        .fn()
        .mockResolvedValue({ id: 'ent-1', name: 'Acme Corp!' }),
    };
    configService = {
      get: jest.fn((key: string) => {
        if (key === 'storage.provider') return StorageProvider.DATABASE;
        if (key === 'auth.JWT_SECRET') return 'test-secret-key';
        return undefined;
      }),
    };
    organizationService = {
      findOne: jest
        .fn()
        .mockResolvedValue({ id: 'org-1', name: 'Acme  India Pvt' }),
    };
    auditContext = {
      setPreValue: jest.fn(),
    };

    service = new DocumentService(
      documentRepository,
      storageService,
      enterpriseService,
      configService,
      organizationService,
      auditContext,
    );
  });

  describe('buildViewUrl', () => {
    it('returns public S3 URL for S3 documents', () => {
      const doc = {
        id: 'doc-1',
        storage_provider: StorageProvider.S3,
        bucket: 'my-bucket',
        object_key: 'acme/logo/a.png',
      } as Document;

      expect(service.buildViewUrl(doc)).toBe(
        'https://my-bucket.s3.us-east-1.amazonaws.com/acme/logo/a.png',
      );
    });

    it('returns signed view URL for DATABASE documents when JWT_SECRET is configured', () => {
      const doc = {
        id: 'doc-1',
        storage_provider: StorageProvider.DATABASE,
      } as Document;

      const url = service.buildViewUrl(doc);
      expect(url).toMatch(
        /^\/api\/v1\/documents\/doc-1\/view\?sig=.+&exp=\d+$/,
      );

      const parsed = new URL(url, 'http://localhost');
      const sig = parsed.searchParams.get('sig')!;
      const exp = Number(parsed.searchParams.get('exp'));
      expect(verifyDocumentView('doc-1', sig, exp, 'test-secret-key')).toBe(
        true,
      );
    });

    it('falls back to unsigned view path when JWT_SECRET is missing', () => {
      configService.get.mockReturnValue(undefined);
      const doc = {
        id: 'doc-1',
        storage_provider: StorageProvider.DATABASE,
      } as Document;

      expect(service.buildViewUrl(doc)).toBe('/api/v1/documents/doc-1/view');
    });
  });

  describe('generateObjectKey', () => {
    it('builds slugified keys for every valid folder type', async () => {
      await expect(
        service.generateObjectKey({
          enterpriseCode: 'Acme -- Corp!!',
          folderType: FolderType.ENTERPRISE_LOGO,
          fileName: 'logo.png',
        }),
      ).resolves.toBe('acme-corp/logo/logo.png');

      await expect(
        service.generateObjectKey({
          enterpriseCode: 'Acme',
          organizationCode: 'India Unit',
          folderType: FolderType.ORGANIZATION_LOGO,
          fileName: 'org.png',
        }),
      ).resolves.toBe('acme/india-unit/logo/org.png');

      await expect(
        service.generateObjectKey({
          enterpriseCode: 'Acme',
          organizationCode: 'India',
          employeeId: 'emp-1',
          folderType: FolderType.EMPLOYEE_IMAGE,
          fileName: 'pic.jpg',
        }),
      ).resolves.toBe('acme/india/employee/emp-1/images/pic.jpg');

      await expect(
        service.generateObjectKey({
          enterpriseCode: 'Acme',
          organizationCode: 'India',
          employeeId: 'emp-1',
          folderType: FolderType.EMPLOYEE_DOCUMENT,
          fileName: 'id.pdf',
        }),
      ).resolves.toBe('acme/india/employee/emp-1/documents/id.pdf');

      await expect(
        service.generateObjectKey({
          enterpriseCode: 'Acme',
          organizationCode: 'India',
          folderType: FolderType.ORGANIZATION_DOCUMENT,
          fileName: 'policy.pdf',
        }),
      ).resolves.toBe('acme/india/documents/policy.pdf');

      await expect(
        service.generateObjectKey({
          enterpriseCode: 'Acme',
          organizationCode: 'India',
          folderType: FolderType.REIMBURSEMENT_DOCUMENT,
          fileName: 'receipt.pdf',
        }),
      ).resolves.toBe('acme/india/reimbursements/receipt.pdf');

      await expect(
        service.generateObjectKey({
          enterpriseCode: 'Acme',
          organizationCode: 'India',
          folderType: FolderType.FEEDBACK_ATTACHMENT,
          fileName: 'shot.png',
        }),
      ).resolves.toBe('acme/india/feedback/shot.png');

      await expect(
        service.generateObjectKey({
          enterpriseCode: 'Acme',
          organizationCode: 'India',
          folderType: FolderType.LETTER_SIGNATURE,
          fileName: 'sig.png',
        }),
      ).resolves.toBe('acme/india/letters/signatures/sig.png');

      await expect(
        service.generateObjectKey({
          enterpriseCode: 'Acme',
          organizationCode: 'India',
          employeeId: 'emp-1',
          folderType: FolderType.LETTER_DOCUMENT,
          fileName: 'offer.pdf',
        }),
      ).resolves.toBe('acme/india/employee/emp-1/letters/offer.pdf');

      await expect(
        service.generateObjectKey({
          enterpriseCode: 'Acme',
          organizationCode: 'India',
          folderType: FolderType.OFFER_DOCUMENT,
          fileName: 'offer.pdf',
        }),
      ).resolves.toBe('acme/india/offers/offer.pdf');
    });

    it('throws BadRequestException when required context is missing or folderType is invalid', async () => {
      const orgRequiredTypes = [
        FolderType.ORGANIZATION_LOGO,
        FolderType.ORGANIZATION_DOCUMENT,
        FolderType.REIMBURSEMENT_DOCUMENT,
        FolderType.FEEDBACK_ATTACHMENT,
        FolderType.LETTER_SIGNATURE,
        FolderType.OFFER_DOCUMENT,
      ];

      for (const folderType of orgRequiredTypes) {
        await expect(
          service.generateObjectKey({
            enterpriseCode: 'Acme',
            folderType,
            fileName: 'a.pdf',
          }),
        ).rejects.toBeInstanceOf(BadRequestException);
      }

      const empRequiredTypes = [
        FolderType.EMPLOYEE_IMAGE,
        FolderType.EMPLOYEE_DOCUMENT,
        FolderType.LETTER_DOCUMENT,
      ];

      for (const folderType of empRequiredTypes) {
        await expect(
          service.generateObjectKey({
            enterpriseCode: 'Acme',
            organizationCode: 'India',
            folderType,
            fileName: 'a.pdf',
          }),
        ).rejects.toBeInstanceOf(BadRequestException);

        await expect(
          service.generateObjectKey({
            enterpriseCode: 'Acme',
            employeeId: 'emp-1',
            folderType,
            fileName: 'a.pdf',
          }),
        ).rejects.toBeInstanceOf(BadRequestException);
      }

      await expect(
        service.generateObjectKey({
          enterpriseCode: 'Acme',
          folderType: 'UNKNOWN_FOLDER' as FolderType,
          fileName: 'a.pdf',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('generateUploadUrl', () => {
    it('creates an INACTIVE document and returns local upload URL for DATABASE storage', async () => {
      configService.get.mockReturnValue(undefined); // defaults to DATABASE

      const result = await service.generateUploadUrl(user, {
        originalName: 'avatar.png',
        mimeType: 'image/png',
        size: 1024,
        folderType: FolderType.ORGANIZATION_LOGO,
      });

      expect(enterpriseService.findOneById).toHaveBeenCalledWith('ent-1', user);
      expect(organizationService.findOne).toHaveBeenCalledWith('org-1', user);
      expect(documentRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          enterprise_id: 'ent-1',
          organization_id: 'org-1',
          original_name: 'avatar.png',
          extension: 'png',
          storage_provider: StorageProvider.DATABASE,
          status: Status.INACTIVE,
          created_by: 'user-1',
        }),
      );
      expect(result).toEqual({
        documentId: 'doc-1',
        uploadUrl: '/api/v1/documents/doc-1/upload',
        objectKey: expect.stringMatching(
          /^acme-corp\/acme-india-pvt\/logo\/.+\.png$/,
        ),
        expiresIn: 300,
      });
    });

    it('returns presigned S3 upload URL and uses dto overrides when S3 is configured', async () => {
      configService.get.mockImplementation((key: string) =>
        key === 'storage.provider' ? StorageProvider.S3 : undefined,
      );

      const userWithoutOrg: LoggedInUser = { ...user, organizationId: '' };
      const result = await service.generateUploadUrl(userWithoutOrg, {
        originalName: 'README',
        mimeType: 'application/octet-stream',
        size: 512,
        folderType: FolderType.ENTERPRISE_LOGO,
        enterpriseId: 'ent-override',
      });

      expect(enterpriseService.findOneById).toHaveBeenCalledWith(
        'ent-override',
        userWithoutOrg,
      );
      expect(organizationService.findOne).not.toHaveBeenCalled();
      expect(storageService.generatePresignedUploadUrl).toHaveBeenCalledWith(
        expect.stringMatching(/^acme-corp\/logo\/[^.]+$/),
        'application/octet-stream',
      );
      expect(result.uploadUrl).toBe('https://s3.example.com/upload-presigned');
    });
  });

  describe('uploadFileContent', () => {
    it('throws NotFoundException when document does not exist', async () => {
      documentRepository.findById.mockResolvedValue(null);

      await expect(
        service.uploadFileContent('missing-id', Buffer.from('abc'), user),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('stores buffer, activates document, and returns view URL', async () => {
      const buffer = Buffer.from('file-bytes');
      documentRepository.findById.mockResolvedValue({ id: 'doc-1' });

      const result = await service.uploadFileContent('doc-1', buffer, user);

      expect(documentRepository.update).toHaveBeenCalledWith('doc-1', {
        file_data: buffer,
        status: Status.ACTIVE,
        modified_by: 'user-1',
      });
      expect(result).toEqual({
        success: true,
        id: 'doc-1',
        url: '/api/v1/documents/doc-1/view',
      });
    });
  });

  describe('confirmUpload', () => {
    it('throws NotFoundException when document is not found', async () => {
      documentRepository.findById.mockResolvedValue(null);

      await expect(
        service.confirmUpload('missing', user),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('marks document ACTIVE and returns built view URL', async () => {
      const doc = {
        id: 'doc-1',
        storage_provider: StorageProvider.S3,
        bucket: 'bkt',
        object_key: 'ent/logo/1.png',
      } as Document;
      documentRepository.findById.mockResolvedValue(doc);
      documentRepository.update.mockResolvedValue({
        ...doc,
        status: Status.ACTIVE,
      });

      const result = await service.confirmUpload('doc-1', user);

      expect(documentRepository.update).toHaveBeenCalledWith('doc-1', {
        status: Status.ACTIVE,
        modified_by: 'user-1',
      });
      expect(result).toEqual({
        id: 'doc-1',
        url: 'https://bkt.s3.us-east-1.amazonaws.com/ent/logo/1.png',
        status: Status.ACTIVE,
      });
    });
  });

  describe('findOne', () => {
    it('throws NotFoundException when document is missing', async () => {
      documentRepository.findById.mockResolvedValue(null);

      await expect(service.findOne('doc-404', user)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('returns document metadata and view url', async () => {
      const createdAt = new Date('2026-01-01T00:00:00Z');
      documentRepository.findById.mockResolvedValue({
        id: 'doc-1',
        original_name: 'offer.pdf',
        mime_type: 'application/pdf',
        size: 2048,
        folder_type: FolderType.OFFER_DOCUMENT,
        is_public: false,
        created_at: createdAt,
        storage_provider: StorageProvider.S3,
        bucket: 'brello-bucket',
        object_key: 'acme/india/offers/1.pdf',
      });

      const result = await service.findOne('doc-1', user);

      expect(result).toEqual({
        id: 'doc-1',
        originalName: 'offer.pdf',
        mimeType: 'application/pdf',
        size: 2048,
        folderType: FolderType.OFFER_DOCUMENT,
        isPublic: false,
        createdAt,
        url: 'https://brello-bucket.s3.us-east-1.amazonaws.com/acme/india/offers/1.pdf',
      });
    });
  });

  describe('getSignedUrl', () => {
    it('throws NotFoundException when document is missing', async () => {
      documentRepository.findById.mockResolvedValue(null);

      await expect(
        service.getSignedUrl('doc-404', user),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('throws BadRequestException when document is not ACTIVE', async () => {
      documentRepository.findById.mockResolvedValue({
        id: 'doc-1',
        status: Status.INACTIVE,
      });

      await expect(service.getSignedUrl('doc-1', user)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('returns signed view route for DATABASE storage', async () => {
      documentRepository.findById.mockResolvedValue({
        id: 'doc-1',
        status: Status.ACTIVE,
        storage_provider: StorageProvider.DATABASE,
      });

      const result = await service.getSignedUrl('doc-1', user);

      expect(result.url).toMatch(/^\/api\/v1\/documents\/doc-1\/view\?sig=/);
      expect(
        storageService.generatePresignedDownloadUrl,
      ).not.toHaveBeenCalled();
    });

    it('returns presigned S3 download URL for S3 storage', async () => {
      documentRepository.findById.mockResolvedValue({
        id: 'doc-1',
        status: Status.ACTIVE,
        storage_provider: StorageProvider.S3,
        object_key: 'acme/india/documents/a.pdf',
      });

      const result = await service.getSignedUrl('doc-1', user);

      expect(storageService.generatePresignedDownloadUrl).toHaveBeenCalledWith(
        'acme/india/documents/a.pdf',
      );
      expect(result).toEqual({
        url: 'https://s3.example.com/download-presigned',
      });
    });
  });

  describe('uploadDocument', () => {
    const file = {
      buffer: Buffer.from('hello'),
      originalname: 'contract.pdf',
      mimetype: 'application/pdf',
      size: 5,
    };

    it('saves file_data directly when provider is DATABASE', async () => {
      const result = await service.uploadDocument(
        user,
        file,
        FolderType.EMPLOYEE_DOCUMENT,
        'emp-9',
      );

      expect(storageService.uploadFile).not.toHaveBeenCalled();
      expect(documentRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          enterprise_id: 'ent-1',
          organization_id: 'org-1',
          employee_id: 'emp-9',
          original_name: 'contract.pdf',
          extension: 'pdf',
          storage_provider: StorageProvider.DATABASE,
          status: Status.ACTIVE,
          file_data: file.buffer,
        }),
      );
      expect(result.id).toBe('doc-1');
    });

    it('uploads to S3 and stores null file_data when provider is S3', async () => {
      configService.get.mockImplementation((key: string) =>
        key === 'storage.provider' ? StorageProvider.S3 : undefined,
      );
      const noOrgUser: LoggedInUser = { ...user, organizationId: '' };

      await service.uploadDocument(
        noOrgUser,
        { ...file, originalname: 'noext' },
        FolderType.ENTERPRISE_LOGO,
      );

      expect(organizationService.findOne).not.toHaveBeenCalled();
      expect(storageService.uploadFile).toHaveBeenCalledWith(
        file.buffer,
        expect.stringMatching(/^acme-corp\/logo\/[^.]+$/),
        'application/pdf',
      );
      expect(documentRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          extension: '',
          storage_provider: StorageProvider.S3,
          file_data: null,
        }),
      );
    });
  });

  describe('getFileData', () => {
    it('throws NotFoundException when document does not exist', async () => {
      documentRepository.findByIdWithContent.mockResolvedValue(null);

      await expect(service.getFileData('doc-404')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('throws BadRequestException when document is not stored in DATABASE', async () => {
      documentRepository.findByIdWithContent.mockResolvedValue({
        id: 'doc-1',
        storage_provider: StorageProvider.S3,
      });

      await expect(service.getFileData('doc-1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('returns buffer, mimeType, and fileName for DATABASE document', async () => {
      const buf = Buffer.from('pdf-content');
      documentRepository.findByIdWithContent.mockResolvedValue({
        id: 'doc-1',
        storage_provider: StorageProvider.DATABASE,
        file_data: buf,
        mime_type: 'application/pdf',
        original_name: 'payslip.pdf',
      });

      await expect(service.getFileData('doc-1')).resolves.toEqual({
        buffer: buf,
        mimeType: 'application/pdf',
        fileName: 'payslip.pdf',
      });
    });
  });

  describe('remove', () => {
    it('throws NotFoundException when document does not exist', async () => {
      documentRepository.findById.mockResolvedValue(null);

      await expect(service.remove('doc-404', user)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('records audit pre-value, soft-deletes document, and returns success', async () => {
      const existing = { id: 'doc-1', status: Status.ACTIVE };
      documentRepository.findById.mockResolvedValue(existing);

      const result = await service.remove('doc-1', user);

      expect(auditContext.setPreValue).toHaveBeenCalledWith(existing);
      expect(documentRepository.update).toHaveBeenCalledWith('doc-1', {
        status: Status.DELETED,
        deleted_by: 'user-1',
        deleted_at: expect.any(Date),
      });
      expect(result).toEqual({ success: true });
    });
  });

  describe('access control & IDOR protection', () => {
    it('blocks non-admin employee from viewing or deleting another employee personal document', async () => {
      documentRepository.findById.mockResolvedValue({
        id: 'doc-other',
        organization_id: 'org-1',
        employee_id: 'other-user',
        modified_by: 'other-user',
        folder_type: FolderType.EMPLOYEE_DOCUMENT,
        status: Status.ACTIVE,
      });

      await expect(service.findOne('doc-other', user)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(service.remove('doc-other', user)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('blocks cross-organization document access even on org-readable folder types', async () => {
      documentRepository.findById.mockResolvedValue({
        id: 'doc-org2',
        organization_id: 'org-2',
        folder_type: FolderType.ORGANIZATION_DOCUMENT,
        status: Status.ACTIVE,
      });

      await expect(service.findOne('doc-org2', user)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('defaults personal upload employeeId to requester userId when omitted', async () => {
      await service.generateUploadUrl(user, {
        folderType: FolderType.EMPLOYEE_DOCUMENT,
        originalName: 'id.pdf',
        mimeType: 'application/pdf',
        size: 512,
      });

      expect(documentRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          employee_id: 'user-1',
          folder_type: FolderType.EMPLOYEE_DOCUMENT,
        }),
      );
    });
  });
});
