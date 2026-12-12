import { BadRequestException } from '@nestjs/common';
import { PlatformAuditController } from './platform-audit.controller';

describe('PlatformAuditController', () => {
  it('rejects getEntityHistory with BadRequestException when organization_id is empty', () => {
    const auditService = { getEntityHistory: jest.fn() };
    const controller = new PlatformAuditController(auditService as any);

    expect(() =>
      controller.getEntityHistory(
        '',
        'offer',
        '11111111-1111-1111-1111-111111111111',
      ),
    ).toThrow(BadRequestException);
    expect(auditService.getEntityHistory).not.toHaveBeenCalled();
  });
});
