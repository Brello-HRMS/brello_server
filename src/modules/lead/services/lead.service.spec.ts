import { BadRequestException, ConflictException } from '@nestjs/common';
import { LeadService } from './lead.service';
import { User } from '../../user/entities/user.entity';
import { Plan } from '../../plan/entities/plan.entity';
import { Lead } from '../entities/lead.entity';

describe('LeadService', () => {
  let leadRepository: any;
  let otpRepository: any;
  let notificationService: any;
  let configService: any;
  let userRepo: any;
  let planRepo: any;
  let dataSource: any;
  let service: LeadService;

  const validPlanId = '11111111-1111-4111-8111-111111111111';

  beforeEach(() => {
    leadRepository = {
      findByEmail: jest.fn().mockResolvedValue(null),
      create: jest.fn((data) => Promise.resolve({ id: 'lead-1', ...data })),
    };
    otpRepository = {
      deleteByIdentifierAndPurpose: jest.fn().mockResolvedValue(undefined),
      create: jest.fn().mockResolvedValue({ id: 'otp-1' }),
      findByIdentifierAndPurpose: jest.fn(),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    notificationService = { send: jest.fn() };
    configService = {
      get: jest.fn((key: string, def?: any) => {
        if (key === 'otp.expirationMinutes') return 10;
        if (key === 'otp.maxAttempts') return 5;
        if (key === 'otp.allowBypass') return true;
        if (key === 'brello.environment') return 'dev';
        return def;
      }),
    };
    userRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((d) => d),
      save: jest.fn((d) => Promise.resolve({ id: 'u-new', ...d })),
    };
    planRepo = {
      findOne: jest
        .fn()
        .mockResolvedValue({ id: validPlanId, name: 'Standard' }),
    };
    dataSource = {
      getRepository: jest.fn((entity) => {
        if (entity === User) return userRepo;
        if (entity === Plan) return planRepo;
        return {};
      }),
      transaction: jest.fn(async (cb) => {
        const manager = {
          update: jest.fn().mockResolvedValue(undefined),
          getRepository: jest.fn((entity) => (entity === User ? userRepo : {})),
        };
        return cb(manager);
      }),
    };

    service = new LeadService(
      leadRepository,
      otpRepository,
      notificationService,
      configService,
      dataSource,
    );
  });

  const baseDto = {
    email: 'owner@acme.com',
    first_name: 'Ada',
    last_name: 'Lovelace',
    phone: '+919876543210',
    password: 'Password@1',
    source: 'website',
    plan_id: validPlanId,
  };

  it('rejects duplicate email/phone in users and invalid/missing plan during registerLead', async () => {
    userRepo.findOne.mockResolvedValueOnce({ id: 'existing-u' });
    await expect(service.registerLead(baseDto as any)).rejects.toBeInstanceOf(
      ConflictException,
    );

    userRepo.findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'existing-phone-u' });
    await expect(service.registerLead(baseDto as any)).rejects.toBeInstanceOf(
      ConflictException,
    );

    await expect(
      service.registerLead({ ...baseDto, plan_id: 'not-a-uuid' } as any),
    ).rejects.toBeInstanceOf(BadRequestException);

    planRepo.findOne.mockResolvedValueOnce(null);
    await expect(service.registerLead(baseDto as any)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('registers lead with valid active plan, sends signup OTP, and preserves plan_id on user verification', async () => {
    await service.registerLead(baseDto as any);

    expect(leadRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'owner@acme.com',
        plan_id: validPlanId,
        is_verified: false,
      }),
    );
    expect(otpRepository.create).toHaveBeenCalled();
    expect(notificationService.send).toHaveBeenCalledWith(
      expect.objectContaining({
        target_email: 'owner@acme.com',
      }),
    );

    leadRepository.findByEmail.mockResolvedValueOnce({
      id: 'lead-1',
      email: 'owner@acme.com',
      first_name: 'Ada',
      last_name: 'Lovelace',
      phone: '+919876543210',
      plan_id: validPlanId,
      enterprise_id: 'ent-1',
      is_verified: false,
    } as Partial<Lead>);
    otpRepository.findByIdentifierAndPurpose.mockResolvedValueOnce({
      id: 'otp-1',
      otp_hash: 'irrelevant-dev-bypass',
      expires_at: new Date(Date.now() + 60_000),
      attempts_count: 0,
    });

    await service.verifyLeadOtp({ email: 'owner@acme.com', otp: '123456' });

    expect(userRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'owner@acme.com',
        plan_id: validPlanId,
        enterprise_id: 'ent-1',
      }),
    );
  });

  it('accepts a sign-up without last name or phone and returns the new user on verification', async () => {
    const { last_name: _l, phone: _p, ...minimal } = baseDto;
    await service.registerLead(minimal as any);

    expect(leadRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ last_name: '', phone: '' }),
    );
    // No phone: no phone-uniqueness lookup (only the email one)
    expect(userRepo.findOne).toHaveBeenCalledTimes(1);

    leadRepository.findByEmail.mockResolvedValueOnce({
      id: 'lead-1',
      email: 'owner@acme.com',
      first_name: 'Ada',
      last_name: '',
      phone: '',
      plan_id: validPlanId,
      is_verified: false,
    } as Partial<Lead>);
    otpRepository.findByIdentifierAndPurpose.mockResolvedValueOnce({
      id: 'otp-1',
      otp_hash: 'irrelevant-dev-bypass',
      expires_at: new Date(Date.now() + 60_000),
      attempts_count: 0,
    });

    const user = await service.verifyLeadOtp({
      email: 'owner@acme.com',
      otp: '123456',
    });

    expect(user).toEqual(
      expect.objectContaining({ id: 'u-new', email: 'owner@acme.com' }),
    );
    const saved = userRepo.save.mock.calls[0][0];
    expect(saved.last_name).toBe('');
    // users.phone is unique: an empty phone must be stored as null, never ''
    expect(saved.phone).toBeUndefined();
  });
});
