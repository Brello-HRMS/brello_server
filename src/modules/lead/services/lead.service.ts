import {
  Injectable,
  ConflictException,
  BadRequestException,
  NotFoundException,
  Logger,
  InternalServerErrorException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, Not } from 'typeorm';
import { randomInt } from 'crypto';
import * as bcrypt from 'bcrypt';
import { LeadRepository } from '../repositories/lead.repository';
import { OtpRepository } from '../../auth/repositories/otp.repository';
import { NotificationService } from '../../notification/services/notification.service';
import { CreateLeadDto } from '../dto/create-lead.dto';
import { VerifyLeadOtpDto } from '../dto/verify-lead-otp.dto';
import { Lead } from '../entities/lead.entity';
import { User } from '../../user/entities/user.entity';
import { Plan } from '../../plan/entities/plan.entity';
import { LeadSource } from '../enums/lead-source.enum';
import { LeadStatus } from '../enums/lead-status.enum';
import { OtpPurpose } from '../../../common/enums';
import { NotificationType } from '../../../common/enums/notification-type.enum';
import { Status } from '../../../common/enums';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

@Injectable()
export class LeadService {
  private readonly logger = new Logger(LeadService.name);
  private readonly SALT_ROUNDS = 10;

  constructor(
    private readonly leadRepository: LeadRepository,
    private readonly otpRepository: OtpRepository,
    private readonly notificationService: NotificationService,
    private readonly configService: ConfigService,
    private readonly dataSource: DataSource,
  ) {}

  // Register a new lead and send OTP
  async registerLead(
    createLeadDto: CreateLeadDto,
    _user?: LoggedInUser,
  ): Promise<void> {
    this.logger.log(
      `Lead registration initiated for email: ${createLeadDto.email}`,
    );

    const phone = createLeadDto.phone?.trim() || '';
    await this.ensureEmailNotTaken(createLeadDto.email);
    await this.ensurePhoneNotTaken(phone);
    await this.ensureValidActivePlan(createLeadDto.plan_id);

    const lead = await this.leadRepository.create({
      email: createLeadDto.email,
      first_name: createLeadDto.first_name,
      // Optional at sign-up. The columns are NOT NULL, so a missing value is
      // stored as '' (leads.phone has no unique index).
      last_name: createLeadDto.last_name?.trim() || '',
      phone,
      location: createLeadDto.location || undefined,
      device: createLeadDto.device || undefined,
      source: LeadSource.WEBSITE,
      lead_status: LeadStatus.NEW,
      is_verified: false,
      plan_id: createLeadDto.plan_id,
      enterprise_id: undefined,
    });

    await this.generateAndSendOtp(lead.email);

    this.logger.log(`Lead registered successfully: ${lead.id}`);
  }

  /**
   * Verify OTP and create the user transactionally. Returns the new user so the
   * caller can start a session (sign-up doesn't need a second login code).
   */
  async verifyLeadOtp(
    verifyDto: VerifyLeadOtpDto,
    _user?: LoggedInUser,
  ): Promise<User> {
    this.logger.log(`Lead OTP verification for email: ${verifyDto.email}`);

    const lead = await this.findLeadByEmailOrFail(verifyDto.email);

    if (lead.is_verified) {
      throw new BadRequestException('Lead is already verified');
    }

    await this.validateAndConsumeOtp(verifyDto.email, verifyDto.otp);

    const user = await this.verifyLeadAndCreateUser(lead);

    this.logger.log(`Lead ${lead.id} verified and user created successfully`);
    return user;
  }

  // --- Admin Methods ---

  async findAll(
    filters?: { status?: LeadStatus; source?: LeadSource },
    _user?: LoggedInUser,
  ): Promise<Omit<Lead, 'verification_token'>[]> {
    const leads = await this.leadRepository.findAll(filters);
    return leads.map(({ verification_token, ...rest }) => rest);
  }

  async findOne(
    id: string,
    _user?: LoggedInUser,
  ): Promise<Omit<Lead, 'verification_token'>> {
    const lead = await this.leadRepository.findById(id);
    if (!lead) throw new NotFoundException(`Lead ${id} not found`);
    const { verification_token, ...rest } = lead;
    return rest;
  }

  async updateStatus(
    id: string,
    status: LeadStatus,
    _user?: LoggedInUser,
  ): Promise<Omit<Lead, 'verification_token'>> {
    await this.findOne(id);
    const updated = await this.leadRepository.update(id, {
      lead_status: status,
    });
    const { verification_token, ...rest } = updated!;
    return rest;
  }

  // --- Private Helpers ---

  private async ensureEmailNotTaken(email: string): Promise<void> {
    const existingLead = await this.leadRepository.findByEmail(email);
    if (existingLead) {
      throw new ConflictException(`Lead with email '${email}' already exists`);
    }

    const existingUser = await this.dataSource.getRepository(User).findOne({
      where: { email, status: Not(Status.DELETED) },
    });
    if (existingUser) {
      throw new ConflictException(`User with email '${email}' already exists`);
    }
  }

  private async ensurePhoneNotTaken(phone: string): Promise<void> {
    if (!phone) return;
    const existingUser = await this.dataSource.getRepository(User).findOne({
      where: { phone, status: Not(Status.DELETED) },
    });
    if (existingUser) {
      throw new ConflictException(`User with phone '${phone}' already exists`);
    }
  }

  private async ensureValidActivePlan(planId: string): Promise<Plan> {
    const uuidRegex =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(planId)) {
      throw new BadRequestException('Selected plan ID is invalid');
    }

    const plan = await this.dataSource.getRepository(Plan).findOne({
      where: { id: planId, status: Status.ACTIVE },
    });
    if (!plan) {
      throw new BadRequestException(
        'Selected plan was not found or is inactive',
      );
    }
    return plan;
  }

  private async findLeadByEmailOrFail(email: string): Promise<Lead> {
    const lead = await this.leadRepository.findByEmail(email);
    if (!lead) {
      throw new BadRequestException('No lead found with this email');
    }
    return lead;
  }

  private async hashValue(value: string): Promise<string> {
    return bcrypt.hash(value, this.SALT_ROUNDS);
  }

  private async verifyHash(value: string, hash: string): Promise<boolean> {
    return bcrypt.compare(value, hash);
  }

  private generateOtp(): string {
    return randomInt(100000, 1000000).toString();
  }

  private calculateOtpExpiration(): Date {
    const minutes = this.configService.get<number>('otp.expirationMinutes', 10);
    const expiresAt = new Date();
    expiresAt.setMinutes(expiresAt.getMinutes() + minutes);
    return expiresAt;
  }

  private async generateAndSendOtp(email: string): Promise<void> {
    // Clean up existing OTPs
    await this.otpRepository.deleteByIdentifierAndPurpose(
      email,
      OtpPurpose.LEAD_VERIFICATION,
    );

    const otp = this.generateOtp();
    const otpHash = await this.hashValue(otp);

    await this.otpRepository.create({
      identifier: email,
      otp_hash: otpHash,
      purpose: OtpPurpose.LEAD_VERIFICATION,
      expires_at: this.calculateOtpExpiration(),
      attempts_count: 0,
    });

    await this.notificationService.send({
      type: NotificationType.EMAIL,
      target_email: email,
      event_type: 'auth.otp',
      title: 'Verify Your Email',
      message: `Your verification OTP is ${otp}. It will expire in 10 minutes.`,
      metadata: {
        template: 'otp',
        otp,
        purpose: 'signup',
        expiresInMinutes: 10,
      },
    });
  }

  private async validateAndConsumeOtp(
    email: string,
    otp: string,
  ): Promise<void> {
    const otpRecord = await this.otpRepository.findByIdentifierAndPurpose(
      email,
      OtpPurpose.LEAD_VERIFICATION,
    );

    if (!otpRecord) {
      throw new BadRequestException('Invalid or expired OTP');
    }

    if (new Date() > otpRecord.expires_at) {
      await this.otpRepository.delete(otpRecord.id);
      throw new BadRequestException('OTP has expired');
    }

    const maxAttempts = this.configService.get<number>('otp.maxAttempts', 5);
    if (otpRecord.attempts_count >= maxAttempts) {
      await this.otpRepository.delete(otpRecord.id);
      throw new BadRequestException('Maximum OTP attempts exceeded');
    }

    const allowBypass = this.configService.get<boolean>(
      'otp.allowBypass',
      false,
    );
    const isDevBypass =
      allowBypass &&
      this.configService.get<string>('brello.environment') === 'dev' &&
      otp === '123456';
    const isOtpValid =
      isDevBypass || (await this.verifyHash(otp, otpRecord.otp_hash));
    if (!isOtpValid) {
      await this.otpRepository.incrementAttempts(otpRecord.id);
      throw new BadRequestException('Invalid OTP');
    }

    await this.otpRepository.delete(otpRecord.id);
  }

  private async verifyLeadAndCreateUser(lead: Lead): Promise<User> {
    try {
      return await this.dataSource.transaction(async (manager) => {
        // Mark lead as verified
        await manager.update(Lead, lead.id, { is_verified: true });

        // Create user from lead details
        const userRepo = manager.getRepository(User);
        const newUser = userRepo.create({
          first_name: lead.first_name,
          // users.last_name is NOT NULL: keep '' when it wasn't given
          last_name: lead.last_name || '',
          email: lead.email,
          // users.phone is unique and nullable: never store ''
          phone: lead.phone || undefined,
          status: Status.ACTIVE,
          plan_id: lead.plan_id,
          enterprise_id: lead.enterprise_id,
        });
        return userRepo.save(newUser);
      });
    } catch (error) {
      this.logger.error(
        `Failed to verify lead and create user for email: ${lead.email}`,
        error.stack,
      );
      throw new InternalServerErrorException(
        'Verification failed. Please try again.',
      );
    }
  }
}
