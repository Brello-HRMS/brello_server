import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Inject,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v4 as uuidv4 } from 'uuid';
import { DocumentRepository } from '../repositories/document.repository';
import { StorageService } from './storage.service';
import { EnterpriseService } from '../../enterprise/services/enterprise.service';
import { OrganizationService } from '../../organization/services/organization.service';
import { GenerateUploadUrlDto } from '../dto/generate-upload-url.dto';
import { FolderType, StorageProvider } from '../enums/document.enum';
import { Status } from '../../../common/enums';
import { Document } from '../entities/document.entity';
import { Organization } from 'src/modules/organization/entities/organization.entity';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import {
  appendSignatureToPath,
  signDocumentView,
} from '../utils/document-signature.util';
import { AuditContextService } from '../../audit/services/audit-context.service';
import { PermissionResolverService } from '../../rbac/services/permission-resolver.service';

@Injectable()
export class DocumentService {
  private readonly logger = new Logger(DocumentService.name);

  constructor(
    private readonly documentRepository: DocumentRepository,
    private readonly storageService: StorageService,
    private readonly enterpriseService: EnterpriseService,
    private readonly configService: ConfigService,
    @Inject(forwardRef(() => OrganizationService))
    private readonly organizationService: OrganizationService,
    private readonly auditContext: AuditContextService,
    @Optional()
    private readonly permissionResolver?: PermissionResolverService,
  ) {}

  private async isDocumentAdmin(user: LoggedInUser): Promise<boolean> {
    if (user?.isPlatformAdmin) return true;
    if (
      !this.permissionResolver ||
      !user?.userId ||
      !user?.organizationId ||
      !user?.appId
    ) {
      return false;
    }
    const adminChecks: [string, string][] = [
      ['ACCESS_USERS', 'view'],
      ['REIMBURSEMENT', 'view'],
      ['ORG_POLICIES', 'view'],
      ['ANNOUNCEMENT', 'view'],
      ['LETTER_ISSUED', 'view'],
    ];
    for (const [mod, act] of adminChecks) {
      if (await this.permissionResolver.hasPermission(user, mod, act)) {
        return true;
      }
    }
    return false;
  }

  private async assertDocumentAccess(
    document: Document,
    user: LoggedInUser,
    isWrite = false,
  ): Promise<void> {
    if (user?.isPlatformAdmin) return;

    if (
      document.organization_id &&
      user?.organizationId &&
      document.organization_id !== user.organizationId
    ) {
      throw new ForbiddenException('You do not have access to this document.');
    }

    const isOwner =
      document.employee_id === user.userId ||
      document.modified_by === user.userId;
    if (isOwner) return;

    // Org-wide shared folders (logos, org docs) are readable within the same org
    const orgReadableFolders = new Set<FolderType>([
      FolderType.ENTERPRISE_LOGO,
      FolderType.ORGANIZATION_LOGO,
      FolderType.ORGANIZATION_DOCUMENT,
      FolderType.LETTER_SIGNATURE,
    ]);
    if (!isWrite && orgReadableFolders.has(document.folder_type)) {
      return;
    }

    const hasOwnershipFields = !!(document.employee_id || document.modified_by);
    if (!hasOwnershipFields) return;

    if (await this.isDocumentAdmin(user)) {
      return;
    }

    throw new ForbiddenException('You do not have access to this document.');
  }

  private getStorageProvider(): StorageProvider {
    const provider =
      this.configService.get<StorageProvider>('storage.provider');
    if (provider) return provider;

    // Default to DATABASE for development if S3 is not explicitly configured
    return StorageProvider.DATABASE;
  }

  /**
   * Build a URL the browser can fetch directly. For S3 we return the public
   * object URL; for DB-backed storage we return the view route signed with a
   * short-lived HMAC so the route works without an Authorization header
   * (which `<img>` tags can't send).
   */
  buildViewUrl(document: Document): string {
    if (document.storage_provider === StorageProvider.S3) {
      const region = 'us-east-1';
      return `https://${document.bucket}.s3.${region}.amazonaws.com/${document.object_key}`;
    }
    const secret = this.configService.get<string>('auth.JWT_SECRET');
    if (!secret) {
      // Without a secret we can't sign — fall back to the unsigned path
      // (will fail auth but at least produces a deterministic URL).
      return `/api/v1/documents/${document.id}/view`;
    }
    const signed = signDocumentView(document.id, secret);
    return appendSignatureToPath(
      `/api/v1/documents/${document.id}/view`,
      signed,
    );
  }

  private slugify(text: string): string {
    return text
      .toString()
      .toLowerCase()
      .replace(/\s+/g, '-') // Replace spaces with -
      .replace(/[^\w-]+/g, '') // Remove all non-word chars
      .replace(/--+/g, '-') // Replace multiple - with single -
      .replace(/^-+/, '') // Trim - from start of text
      .replace(/-+$/, ''); // Trim - from end of text
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async generateObjectKey(params: {
    enterpriseCode: string;
    organizationCode?: string | null;
    employeeId?: string;
    folderType: FolderType;
    fileName: string;
  }): Promise<string> {
    const enterprise = this.slugify(params.enterpriseCode);
    const organization = params.organizationCode
      ? this.slugify(params.organizationCode)
      : null;

    switch (params.folderType) {
      case FolderType.ENTERPRISE_LOGO:
        return `${enterprise}/logo/${params.fileName}`;

      case FolderType.ORGANIZATION_LOGO:
        if (!organization)
          throw new BadRequestException(
            'Organization context required for ORGANIZATION_LOGO',
          );
        return `${enterprise}/${organization}/logo/${params.fileName}`;

      case FolderType.EMPLOYEE_IMAGE:
        if (!organization || !params.employeeId)
          throw new BadRequestException(
            'Organization and Employee context required for EMPLOYEE_IMAGE',
          );
        return `${enterprise}/${organization}/employee/${params.employeeId}/images/${params.fileName}`;

      case FolderType.EMPLOYEE_DOCUMENT:
        if (!organization || !params.employeeId)
          throw new BadRequestException(
            'Organization and Employee context required for EMPLOYEE_DOCUMENT',
          );
        return `${enterprise}/${organization}/employee/${params.employeeId}/documents/${params.fileName}`;

      case FolderType.ORGANIZATION_DOCUMENT:
        if (!organization)
          throw new BadRequestException(
            'Organization context required for ORGANIZATION_DOCUMENT',
          );
        return `${enterprise}/${organization}/documents/${params.fileName}`;

      case FolderType.REIMBURSEMENT_DOCUMENT:
        if (!organization)
          throw new BadRequestException(
            'Organization context required for REIMBURSEMENT_DOCUMENT',
          );
        return `${enterprise}/${organization}/reimbursements/${params.fileName}`;

      case FolderType.FEEDBACK_ATTACHMENT:
        if (!organization)
          throw new BadRequestException(
            'Organization context required for FEEDBACK_ATTACHMENT',
          );
        return `${enterprise}/${organization}/feedback/${params.fileName}`;

      case FolderType.LETTER_SIGNATURE:
        if (!organization)
          throw new BadRequestException(
            'Organization context required for LETTER_SIGNATURE',
          );
        return `${enterprise}/${organization}/letters/signatures/${params.fileName}`;

      case FolderType.LETTER_DOCUMENT:
        if (!organization || !params.employeeId)
          throw new BadRequestException(
            'Organization and Employee context required for LETTER_DOCUMENT',
          );
        return `${enterprise}/${organization}/employee/${params.employeeId}/letters/${params.fileName}`;

      case FolderType.OFFER_DOCUMENT:
        if (!organization)
          throw new BadRequestException(
            'Organization context required for OFFER_DOCUMENT',
          );
        return `${enterprise}/${organization}/offers/${params.fileName}`;

      default:
        throw new BadRequestException('Invalid folder type');
    }
  }

  async generateUploadUrl(user: LoggedInUser, dto: GenerateUploadUrlDto) {
    this.logger.log(
      `Generating upload URL for ${dto.folderType} requested by user ${user.userId}`,
    );

    const provider = this.getStorageProvider();

    const enterpriseId = dto.enterpriseId ?? user.enterpriseId;
    const organizationId = dto.organizationId ?? user.organizationId;

    // Validate Enterprise (and get code for slug)
    const enterprise = await this.enterpriseService.findOneById(
      enterpriseId,
      user,
    );

    // Validate Organization (if provided)
    let organization: Organization | null = null;
    if (organizationId) {
      organization = await this.organizationService.findOne(
        organizationId,
        user,
      );
    }

    // Generate safe file name (uuid + extension)
    const extension = dto.originalName.includes('.')
      ? dto.originalName.split('.').pop()!
      : '';
    const fileName = extension ? `${uuidv4()}.${extension}` : uuidv4();

    const isPersonalFolder =
      dto.folderType === FolderType.REIMBURSEMENT_DOCUMENT ||
      dto.folderType === FolderType.EMPLOYEE_DOCUMENT ||
      dto.folderType === FolderType.EMPLOYEE_IMAGE ||
      dto.folderType === FolderType.FEEDBACK_ATTACHMENT;
    const isAdmin = await this.isDocumentAdmin(user);
    const resolvedEmployeeId =
      isAdmin && dto.employeeId
        ? dto.employeeId
        : dto.employeeId === user.userId
          ? dto.employeeId
          : isPersonalFolder
            ? user.userId
            : dto.employeeId;

    // Generate dynamic folder path (object key)
    const objectKey = await this.generateObjectKey({
      enterpriseCode: enterprise.name, // Using name as code for slugification since base entity code might be optional
      organizationCode: organization?.name,
      employeeId: resolvedEmployeeId,
      folderType: dto.folderType,
      fileName: fileName,
    });

    // Create document record in INACTIVE state
    const document = await this.documentRepository.create({
      enterprise_id: enterpriseId,
      organization_id: organizationId,
      employee_id: resolvedEmployeeId,
      original_name: dto.originalName,
      file_name: fileName,
      extension: extension,
      mime_type: dto.mimeType,
      size: dto.size,
      storage_provider: provider,
      bucket: this.storageService.getBucketName(),
      object_key: objectKey,
      folder_type: dto.folderType,
      status: Status.INACTIVE,
      modified_by: user.userId,
      created_by: user.userId,
    } as Partial<Document>);

    let uploadUrl = '';
    if (provider === StorageProvider.S3) {
      // Generate S3 Pre-signed URL
      uploadUrl = await this.storageService.generatePresignedUploadUrl(
        objectKey,
        dto.mimeType,
      );
    } else {
      // For local/db, point to our new dedicated upload endpoint
      uploadUrl = `/api/v1/documents/${document.id}/upload`;
    }

    return {
      documentId: document.id,
      uploadUrl,
      objectKey,
      expiresIn: 300,
    };
  }

  async uploadFileContent(id: string, buffer: Buffer, user: LoggedInUser) {
    const document = await this.documentRepository.findById(id);
    if (!document) {
      throw new NotFoundException(`Document ${id} not found`);
    }
    await this.assertDocumentAccess(document, user, true);

    // Update document with binary data and mark as ACTIVE
    await this.documentRepository.update(id, {
      file_data: buffer,
      status: Status.ACTIVE,
      modified_by: user.userId,
    } as any);

    return {
      success: true,
      id,
      url: `/api/v1/documents/${id}/view`,
    };
  }

  async confirmUpload(id: string, user: LoggedInUser) {
    this.logger.log(
      `Confirming upload for document ${id} by user ${user.userId}`,
    );

    const document = await this.documentRepository.findById(id);
    if (!document) {
      throw new NotFoundException(`Document ${id} not found`);
    }
    await this.assertDocumentAccess(document, user, true);

    // Mark as ACTIVE
    const updatedDoc = await this.documentRepository.update(id, {
      status: Status.ACTIVE,
      modified_by: user.userId,
    });

    const url = this.buildViewUrl(document);

    return {
      id: updatedDoc!.id,
      url,
      status: updatedDoc!.status,
    };
  }

  async findOne(id: string, user: LoggedInUser) {
    const document = await this.documentRepository.findById(id);
    if (!document) {
      throw new NotFoundException(`Document ${id} not found`);
    }
    await this.assertDocumentAccess(document, user, false);

    const url = this.buildViewUrl(document);

    return {
      id: document.id,
      originalName: document.original_name,
      mimeType: document.mime_type,
      size: document.size,
      folderType: document.folder_type,
      isPublic: document.is_public,
      createdAt: document.created_at,
      url,
    };
  }

  async getSignedUrl(id: string, user: LoggedInUser) {
    const document = await this.documentRepository.findById(id);
    if (!document) {
      throw new NotFoundException(`Document ${id} not found`);
    }
    await this.assertDocumentAccess(document, user, false);

    if (document.status !== Status.ACTIVE) {
      throw new BadRequestException(
        'Document upload was not confirmed or is inactive',
      );
    }

    if (document.storage_provider === StorageProvider.DATABASE) {
      return { url: this.buildViewUrl(document) };
    }

    const url = await this.storageService.generatePresignedDownloadUrl(
      document.object_key,
    );

    return { url };
  }

  async uploadDocument(
    user: LoggedInUser,
    file: {
      buffer: Buffer;
      originalname: string;
      mimetype: string;
      size: number;
    },
    folderType: FolderType,
    employeeId?: string,
  ): Promise<Document> {
    this.logger.log(`Directly uploading ${folderType} for user ${user.userId}`);

    const provider = this.getStorageProvider();

    // 1. Validate/Get Enterprise context
    const enterprise = await this.enterpriseService.findOneById(
      user.enterpriseId,
      user,
    );

    // 2. Validate/Get Organization context (if required by folder type or token)
    let organization: Organization | null = null;
    if (user.organizationId) {
      organization = await this.organizationService.findOne(
        user.organizationId,
        user,
      );
    }

    // 3. Generate safe file name and object key
    const extension = file.originalname.includes('.')
      ? file.originalname.split('.').pop()!
      : '';
    const fileName = extension ? `${uuidv4()}.${extension}` : uuidv4();

    const objectKey = await this.generateObjectKey({
      enterpriseCode: enterprise.name,
      organizationCode: organization?.name,
      employeeId,
      folderType,
      fileName,
    });

    // 4. Upload to S3 or DB
    if (provider === StorageProvider.S3) {
      await this.storageService.uploadFile(
        file.buffer,
        objectKey,
        file.mimetype,
      );
    }

    // 5. Create Document record as ACTIVE
    return this.documentRepository.create({
      enterprise_id: user.enterpriseId,
      organization_id: user.organizationId,
      employee_id: employeeId,
      original_name: file.originalname,
      file_name: fileName,
      extension: extension,
      mime_type: file.mimetype,
      size: file.size,
      storage_provider: provider,
      bucket: this.storageService.getBucketName(),
      object_key: objectKey,
      folder_type: folderType,
      status: Status.ACTIVE,
      created_by: user.userId,
      file_data: provider === StorageProvider.DATABASE ? file.buffer : null,
    } as Partial<Document>);
  }

  async getFileData(id: string, user?: LoggedInUser) {
    const document = await this.documentRepository.findByIdWithContent(id);
    if (!document || document.status === Status.DELETED) {
      throw new NotFoundException(`Document ${id} not found`);
    }
    if (user) {
      await this.assertDocumentAccess(document, user, false);
    }

    if (document.storage_provider !== StorageProvider.DATABASE) {
      throw new BadRequestException('Document is not stored in the database');
    }

    return {
      buffer: document.file_data,
      mimeType: document.mime_type,
      fileName: document.original_name,
    };
  }

  async remove(id: string, user: LoggedInUser) {
    this.logger.log(`Soft deleting document ${id} by user ${user.userId}`);

    const document = await this.documentRepository.findById(id);
    if (!document) {
      throw new NotFoundException(`Document ${id} not found`);
    }
    await this.assertDocumentAccess(document, user, true);

    this.auditContext.setPreValue(
      document as unknown as Record<string, unknown>,
    );

    await this.documentRepository.update(id, {
      status: Status.DELETED,
      deleted_by: user.userId,
      deleted_at: new Date(),
    } as unknown as Partial<Document>);

    return { success: true };
  }
}
