import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import { LoginSource } from '../enums/login-source.enum';
import { Status } from '../../../common/enums';
import { EmployeeStatus } from '../../user/enums/user.enum';
import * as utils from '../utils';

describe('AuthService', () => {
  let userService: any;
  let sessionRepo: any;
  let otpRepo: any;
  let tokenService: any;
  let configService: any;
  let userRoleMapRepo: any;
  let notificationService: any;
  let employeeService: any;
  let auditService: any;
  let service: AuthService;

  beforeEach(() => {
    userService = {
      findByEmail: jest.fn(),
      verifyPassword: jest.fn(),
    };
    sessionRepo = {};
    otpRepo = {
      deleteByIdentifierAndPurpose: jest.fn().mockResolvedValue(undefined),
      create: jest.fn().mockResolvedValue({ id: 'otp-1' }),
      findByIdentifierAndPurpose: jest.fn(),
      delete: jest.fn().mockResolvedValue(undefined),
      incrementAttempts: jest.fn().mockResolvedValue(undefined),
    };
    tokenService = {
      createSessionAndTokens: jest.fn().mockResolvedValue({
        access_token: 'acc-tok',
        refresh_token: 'ref-tok',
        expires_in: 900,
      }),
    };
    configService = {
      get: jest.fn((key: string, def?: any) => {
        if (key === 'otp.expirationMinutes') return 10;
        if (key === 'otp.allowBypass') return false;
        if (key === 'otp.maxAttempts') return 5;
        return def;
      }),
    };
    userRoleMapRepo = {
      createQueryBuilder: jest.fn(() => ({
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        innerJoin: jest.fn().mockReturnThis(),
        innerJoinAndSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        distinct: jest.fn().mockReturnThis(),
        getCount: jest.fn().mockResolvedValue(1),
        getRawMany: jest
          .fn()
          .mockResolvedValue([
            { id: 'app-emp', name: 'EMPLOYEE', priority: 1 },
          ]),
        getMany: jest.fn().mockResolvedValue([]),
      })),
    };
    notificationService = { send: jest.fn().mockResolvedValue(undefined) };
    employeeService = {
      findProfileByUserId: jest.fn(),
      activateEmployee: jest.fn().mockResolvedValue(undefined),
    };
    auditService = { log: jest.fn().mockResolvedValue(undefined) };

    service = new AuthService(
      userService,
      sessionRepo,
      otpRepo,
      tokenService,
      configService,
      userRoleMapRepo,
      notificationService,
      employeeService,
      auditService,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('sends OTP email with otp template and translates unknown-account message on loginSendOtp', async () => {
    userService.findByEmail.mockResolvedValueOnce(null);
    await expect(
      service.loginSendOtp({ email: 'missing@acme.com' }),
    ).rejects.toThrow(/No account found/);

    userService.findByEmail.mockResolvedValueOnce({
      id: 'u-1',
      email: 'a@acme.com',
      status: Status.ACTIVE,
      organization_id: null,
      is_platform_admin: false,
    });
    await expect(
      service.loginSendOtp({
        email: 'a@acme.com',
        login_source: LoginSource.MOBILE,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    userService.findByEmail.mockResolvedValueOnce({
      id: 'u-1',
      email: 'a@acme.com',
      status: Status.ACTIVE,
      organization_id: 'org-1',
      is_platform_admin: false,
    });
    await service.loginSendOtp({ email: 'a@acme.com' });
    expect(otpRepo.create).toHaveBeenCalled();
    expect(notificationService.send).toHaveBeenCalledWith(
      expect.objectContaining({
        target_email: 'a@acme.com',
        metadata: expect.objectContaining({ template: 'otp' }),
      }),
    );
  });

  it('validates expired or wrong OTP and auto-activates INVITED employee on valid OTP', async () => {
    const invitedUser = {
      id: 'u-inv',
      email: 'inv@acme.com',
      first_name: 'Sam',
      last_name: 'Lee',
      status: Status.PENDING,
      user_profile_id: 'prof-1',
      enterprise_id: 'ent-1',
      organization_id: 'org-1',
      is_platform_admin: false,
    };
    userService.findByEmail.mockResolvedValue(invitedUser);
    employeeService.findProfileByUserId.mockResolvedValue({
      employee_status: EmployeeStatus.INVITED,
    });

    otpRepo.findByIdentifierAndPurpose.mockResolvedValueOnce({
      id: 'otp-exp',
      expires_at: new Date(Date.now() - 60_000),
      attempts_count: 0,
    });
    await expect(
      service.loginWithOtp({ email: 'inv@acme.com', otp: '111111' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    otpRepo.findByIdentifierAndPurpose.mockResolvedValueOnce({
      id: 'otp-max',
      expires_at: new Date(Date.now() + 60_000),
      attempts_count: 5,
    });
    await expect(
      service.loginWithOtp({ email: 'inv@acme.com', otp: '111111' }),
    ).rejects.toThrow(/Maximum OTP attempts/);

    jest.spyOn(utils, 'verifyHash').mockResolvedValueOnce(false);
    otpRepo.findByIdentifierAndPurpose.mockResolvedValueOnce({
      id: 'otp-bad',
      otp_hash: 'h',
      expires_at: new Date(Date.now() + 60_000),
      attempts_count: 1,
    });
    await expect(
      service.loginWithOtp({ email: 'inv@acme.com', otp: '000000' }),
    ).rejects.toThrow(/Invalid OTP/);
    expect(otpRepo.incrementAttempts).toHaveBeenCalledWith('otp-bad');

    jest.spyOn(utils, 'verifyHash').mockResolvedValueOnce(true);
    otpRepo.findByIdentifierAndPurpose.mockResolvedValueOnce({
      id: 'otp-ok',
      otp_hash: 'h',
      expires_at: new Date(Date.now() + 60_000),
      attempts_count: 0,
    });

    const auth = await service.loginWithOtp({
      email: 'inv@acme.com',
      otp: '654321',
    });
    expect(employeeService.activateEmployee).toHaveBeenCalledWith(
      'u-inv',
      'u-inv',
    );
    expect(auth.access_token).toBe('acc-tok');
  });

  it('blocks login when employee_status is INACTIVE and invalidates session on refreshToken for deactivated users', async () => {
    userService.findByEmail.mockResolvedValueOnce({
      id: 'u-term',
      email: 'term@acme.com',
      status: Status.ACTIVE,
      user_profile_id: 'prof-term',
      password_hash: 'hash',
    });
    employeeService.findProfileByUserId.mockResolvedValueOnce({
      employee_status: EmployeeStatus.INACTIVE,
    });

    await expect(
      service.loginSendOtp({ email: 'term@acme.com' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    sessionRepo.findById = jest.fn().mockResolvedValue({
      id: 'sess-1',
      logout_time: null,
      expires_at: new Date(Date.now() + 60_000),
      refresh_token_hash: 'h',
    });
    sessionRepo.logout = jest.fn().mockResolvedValue(undefined);
    jest.spyOn(utils, 'verifyHash').mockResolvedValueOnce(true);
    userService.findOne = jest.fn().mockResolvedValueOnce({
      id: 'u-term',
      status: Status.INACTIVE,
    });

    await expect(
      service.refreshToken({
        userId: 'u-term',
        sessionId: 'sess-1',
        organizationId: 'org-1',
        enterpriseId: 'ent-1',
        appId: 'app-1',
        isPlatformAdmin: false,
        refreshToken: 'raw-tok',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(sessionRepo.logout).toHaveBeenCalledWith('sess-1');
  });

  describe('loginAfterSignupVerification', () => {
    it('issues a setup-required session through the normal token path and logs the login', async () => {
      userService.findByEmail.mockResolvedValueOnce({
        id: 'u-new',
        email: 'owner@acme.com',
        status: Status.ACTIVE,
        organization_id: null,
        enterprise_id: null,
        is_platform_admin: false,
      });

      const res = await service.loginAfterSignupVerification(
        'owner@acme.com',
        'web',
        { ip: '1.2.3.4' },
      );

      expect(tokenService.createSessionAndTokens).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'u-new', deviceFingerprint: 'web' }),
      );
      expect(res.access_token).toBe('acc-tok');
      expect(res.refresh_token).toBe('ref-tok');
      expect(res.setup_required).toBe(true);
      expect(auditService.log).toHaveBeenCalled();
    });

    it('refuses an inactive account like a normal login', async () => {
      userService.findByEmail.mockResolvedValueOnce({
        id: 'u-x',
        email: 'x@acme.com',
        status: Status.INACTIVE,
      });
      await expect(
        service.loginAfterSignupVerification('x@acme.com'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(tokenService.createSessionAndTokens).not.toHaveBeenCalled();
    });
  });
});
