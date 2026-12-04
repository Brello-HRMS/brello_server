import { BadRequestException } from '@nestjs/common';
import { PlatformAdminAuthService } from './platform-admin-auth.service';
import { OtpPurpose } from '../../../common/enums';

describe('PlatformAdminAuthService', () => {
  it('deletes OTP record and throws BadRequestException when attempts reach otp.maxAttempts', async () => {
    const otpRepository = {
      findByIdentifierAndPurpose: jest.fn().mockResolvedValueOnce({
        id: 'otp-1',
        identifier: 'root@brello.io',
        otp_hash: 'hash',
        expires_at: new Date(Date.now() + 60_000),
        attempts_count: 5,
      }),
      delete: jest.fn().mockResolvedValueOnce(undefined),
      incrementAttempts: jest.fn(),
    };
    const configService = {
      get: jest.fn((key: string, def: unknown) => {
        if (key === 'otp.maxAttempts') return 5;
        return def;
      }),
    };

    const service = new PlatformAdminAuthService(
      {} as any,
      {} as any,
      otpRepository as any,
      {} as any,
      configService as any,
      {} as any,
    );

    await expect(
      service.verifyLoginPlatformAdmin({
        email: 'root@brello.io',
        otp: '123456',
      } as any),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(otpRepository.delete).toHaveBeenCalledWith('otp-1');
    expect(otpRepository.incrementAttempts).not.toHaveBeenCalled();
  });
});
