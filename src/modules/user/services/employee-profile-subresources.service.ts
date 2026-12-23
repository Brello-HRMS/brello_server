import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { Status } from '../../../common/enums';
import { AuditContextService } from '../../audit/services/audit-context.service';
import {
  AddAssetDto,
  AddDocumentDto,
  AddEducationDto,
  AddExperienceDto,
  EditEmergencyContactDto,
  UpdateBankInfoDto,
  UpdateEmergencyContactDto,
  UpdateGovInfoDto,
  UploadDocumentsDto,
} from '../dto';
import { UserProfile } from '../entities/user-profile.entity';
import { UserEmergencyPerson } from '../entities/user-emergency-person.entity';
import { DocumentCategory } from '../enums/user.enum';
import { AuditLogRepository } from '../repositories/audit-log.repository';
import { UserAssetsRepository } from '../repositories/user-assets.repository';
import { UserBankInfoRepository } from '../repositories/user-bank-info.repository';
import { UserDocumentRepository } from '../repositories/user-document.repository';
import { UserEducationRepository } from '../repositories/user-education.repository';
import { UserEmergencyPersonRepository } from '../repositories/user-emergency-person.repository';
import { UserExperienceRepository } from '../repositories/user-experience.repository';
import { UserGovInfoRepository } from '../repositories/user-gov-info.repository';
import { UserProfileRepository } from '../repositories/user-profile.repository';
import { UserRepository } from '../repositories/user.repository';

/**
 * Manages employee profile sub-resources: education, experience, assets,
 * government/bank info, documents, and emergency contacts.
 */
@Injectable()
export class EmployeeProfileSubresourcesService {
  constructor(
    private readonly userRepository: UserRepository,
    private readonly profileRepository: UserProfileRepository,
    private readonly educationRepository: UserEducationRepository,
    private readonly experienceRepository: UserExperienceRepository,
    private readonly assetsRepository: UserAssetsRepository,
    private readonly govInfoRepository: UserGovInfoRepository,
    private readonly bankInfoRepository: UserBankInfoRepository,
    private readonly emergencyRepository: UserEmergencyPersonRepository,
    private readonly documentRepository: UserDocumentRepository,
    private readonly auditLogRepository: AuditLogRepository,
    private readonly auditContext: AuditContextService,
  ) {}

  private async validateProfileAccess(userId: string): Promise<UserProfile> {
    const user = await this.userRepository.findById(userId);
    if (!user || !user.user_profile_id) {
      throw new NotFoundException('Employee or Profile not found.');
    }
    const profile = await this.profileRepository.findByUserId(userId);
    if (!profile) throw new NotFoundException('Profile record not found.');
    return profile;
  }

  async addEducation(id: string, dto: AddEducationDto): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    await this.educationRepository.create({
      school_name: dto.schoolName,
      degree: dto.degree,
      field_of_study: dto.fieldOfStudy,
      completion_date: new Date(dto.completionDate),
      completion_year: dto.completionYear,
      additional_detail: dto.additionalDetail,
      user_profile_id: profile.id,
      enterprise_id: profile.enterprise_id,
      organization_id: profile.organization_id,
      status: Status.ACTIVE,
    });
    return { success: true };
  }

  async updateEducation(
    id: string,
    educationId: string,
    dto: AddEducationDto,
  ): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    const existingEdu = await this.educationRepository.findById(educationId);
    if (!existingEdu) {
      throw new NotFoundException('Education record not found.');
    }
    if (existingEdu.user_profile_id !== profile.id) {
      throw new ForbiddenException(
        'You do not have permission to update this education record.',
      );
    }
    this.auditContext.setPreValue(
      existingEdu as unknown as Record<string, unknown>,
    );
    await this.educationRepository.update(educationId, {
      school_name: dto.schoolName,
      degree: dto.degree,
      field_of_study: dto.fieldOfStudy,
      completion_date: new Date(dto.completionDate),
      additional_detail: dto.additionalDetail,
    });
    return { success: true };
  }

  async deleteEducation(id: string, educationId: string): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    const education = await this.educationRepository.findById(educationId);
    if (!education) {
      throw new NotFoundException('Education record not found.');
    }
    if (education.user_profile_id !== profile.id) {
      throw new ForbiddenException(
        'You do not have permission to delete this education record.',
      );
    }
    this.auditContext.setPreValue(
      education as unknown as Record<string, unknown>,
    );
    await this.educationRepository.softDelete(educationId);
    return { success: true };
  }

  async addExperience(id: string, dto: AddExperienceDto): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    await this.experienceRepository.create({
      designation: dto.designation,
      company: dto.company,
      description: dto.description,
      from_date: new Date(dto.fromDate),
      to_date: dto.toDate ? new Date(dto.toDate) : undefined,
      is_current: dto.isCurrent || false,
      user_profile_id: profile.id,
      enterprise_id: profile.enterprise_id,
      organization_id: profile.organization_id,
      status: Status.ACTIVE,
    });
    return { success: true };
  }

  async updateExperience(
    id: string,
    experienceId: string,
    dto: AddExperienceDto,
  ): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    const existingExp = await this.experienceRepository.findById(experienceId);
    if (!existingExp) {
      throw new NotFoundException('Experience record not found.');
    }
    if (existingExp.user_profile_id !== profile.id) {
      throw new ForbiddenException(
        'You do not have permission to update this experience record.',
      );
    }
    this.auditContext.setPreValue(
      existingExp as unknown as Record<string, unknown>,
    );
    await this.experienceRepository.update(experienceId, {
      designation: dto.designation,
      company: dto.company,
      description: dto.description,
      from_date: new Date(dto.fromDate),
      to_date: dto.toDate ? new Date(dto.toDate) : undefined,
      is_current: dto.isCurrent || false,
    });
    return { success: true };
  }

  async deleteExperience(id: string, experienceId: string): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    const experience = await this.experienceRepository.findById(experienceId);
    if (!experience) {
      throw new NotFoundException('Experience record not found.');
    }
    if (experience.user_profile_id !== profile.id) {
      throw new ForbiddenException(
        'You do not have permission to delete this experience record.',
      );
    }
    this.auditContext.setPreValue(
      experience as unknown as Record<string, unknown>,
    );
    await this.experienceRepository.softDelete(experienceId);
    return { success: true };
  }

  async addAsset(id: string, dto: AddAssetDto): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    await this.assetsRepository.create({
      name: dto.name,
      user_profile_id: profile.id,
      enterprise_id: profile.enterprise_id,
      organization_id: profile.organization_id,
      status: Status.ACTIVE,
    });
    return { success: true };
  }

  async deleteAsset(id: string, assetId: string): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    const asset = await this.assetsRepository.findById(assetId);
    if (!asset) {
      throw new NotFoundException('Asset not found.');
    }
    if (asset.user_profile_id !== profile.id) {
      throw new ForbiddenException(
        'You do not have permission to remove this asset.',
      );
    }
    this.auditContext.setPreValue(asset as unknown as Record<string, unknown>);
    await this.assetsRepository.softDelete(assetId);
    return { success: true };
  }

  async updateGovInfo(id: string, dto: UpdateGovInfoDto): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    await this.govInfoRepository.upsert({
      uan: dto.uan,
      aadhaar: dto.aadhaar,
      pan: dto.pan,
      esi: dto.esi,
      passport: dto.passport,
      driving_licence: dto.drivingLicence,
      user_profile_id: profile.id,
      enterprise_id: profile.enterprise_id,
      organization_id: profile.organization_id,
      status: Status.ACTIVE,
    });
    return { success: true };
  }

  async updateBankInfo(id: string, dto: UpdateBankInfoDto): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    await this.bankInfoRepository.upsert({
      account_number: dto.accountNumber,
      ifsc_code: dto.ifscCode,
      bank_name: dto.bankName,
      user_profile_id: profile.id,
      enterprise_id: profile.enterprise_id,
      organization_id: profile.organization_id,
      status: Status.ACTIVE,
    });
    return { success: true };
  }

  async attachDocument(id: string, dto: AddDocumentDto): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    await this.documentRepository.create({
      name: dto.name,
      doc_id: dto.docId,
      user_profile_id: profile.id,
      enterprise_id: profile.enterprise_id,
      organization_id: profile.organization_id,
      status: Status.ACTIVE,
    });
    return { success: true };
  }

  async uploadDocuments(
    id: string,
    dto: UploadDocumentsDto,
    actorId: string,
  ): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    for (const doc of dto.documents) {
      await this.documentRepository.create({
        name: doc.name,
        doc_id: doc.docId,
        category: doc.category || DocumentCategory.OTHER,
        user_profile_id: profile.id,
        enterprise_id: profile.enterprise_id,
        organization_id: profile.organization_id,
        status: Status.ACTIVE,
      });
    }

    await this.auditLogRepository.save({
      actor_id: actorId,
      action: 'UPLOAD_DOCUMENTS',
      old_value: null,
      new_value: dto.documents,
      target_id: id,
      target_type: 'user',
    });

    return { success: true };
  }

  async removeDocument(id: string, docId: string): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    const existing = await this.documentRepository.findById(docId);
    if (!existing) {
      throw new NotFoundException('Document record not found.');
    }
    if (existing.user_profile_id !== profile.id) {
      throw new ForbiddenException(
        'You do not have permission to remove this document.',
      );
    }
    this.auditContext.setPreValue(
      existing as unknown as Record<string, unknown>,
    );
    await this.documentRepository.softDelete(docId);
    return { success: true };
  }

  async updateEmergencyContact(
    id: string,
    dto: UpdateEmergencyContactDto,
  ): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    await this.emergencyRepository.create({
      name: dto.name,
      email: dto.email,
      phone: dto.phone,
      relation: dto.relation,
      user_profile_id: profile.id,
      enterprise_id: profile.enterprise_id,
      organization_id: profile.organization_id,
      status: Status.ACTIVE,
    });
    return { success: true };
  }

  async editEmergencyContact(
    id: string,
    contactId: string,
    dto: EditEmergencyContactDto,
  ): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    const contact = await this.findOwnEmergencyContact(profile, contactId);
    this.auditContext.setPreValue(
      contact as unknown as Record<string, unknown>,
    );
    const changes: Partial<UserEmergencyPerson> = {};
    if (dto.name !== undefined) changes.name = dto.name;
    if (dto.email !== undefined) changes.email = dto.email;
    if (dto.phone !== undefined) changes.phone = dto.phone;
    if (dto.relation !== undefined) changes.relation = dto.relation;
    if (Object.keys(changes).length > 0) {
      await this.emergencyRepository.update(contactId, changes);
    }
    return { success: true };
  }

  async deleteEmergencyContact(id: string, contactId: string): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    const contact = await this.findOwnEmergencyContact(profile, contactId);
    this.auditContext.setPreValue(
      contact as unknown as Record<string, unknown>,
    );
    await this.emergencyRepository.softDelete(contactId);
    return { success: true };
  }

  private async findOwnEmergencyContact(
    profile: UserProfile,
    contactId: string,
  ): Promise<UserEmergencyPerson> {
    const contact = await this.emergencyRepository.findById(contactId);
    if (!contact) {
      throw new NotFoundException('Emergency contact not found.');
    }
    if (contact.user_profile_id !== profile.id) {
      throw new ForbiddenException(
        'You do not have permission to change this emergency contact.',
      );
    }
    return contact;
  }
}
