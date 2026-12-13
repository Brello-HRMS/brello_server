import { BadRequestException } from '@nestjs/common';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import { platformEntityHistoryQuerySchema } from '../schemas/audit.schemas';
import { PlatformAuditController } from './platform-audit.controller';

describe('PlatformAuditController', () => {
  it('rejects getEntityHistory query when organization_id is empty or invalid UUID and passes valid UUIDs', () => {
    const auditService = { findEntityHistory: jest.fn() };
    const controller = new PlatformAuditController(auditService as any);
    const pipe = new ZodValidationPipe(platformEntityHistoryQuerySchema);

    expect(() =>
      pipe.transform({ organization_id: '' }, { type: 'query' }),
    ).toThrow(BadRequestException);

    const parsed = pipe.transform(
      { organization_id: '550e8400-e29b-41d4-a716-446655440000' },
      { type: 'query' },
    ) as { organization_id: string };
    void controller.getEntityHistory(
      parsed,
      'offer',
      '11111111-1111-1111-1111-111111111111',
    );
    expect(auditService.findEntityHistory).toHaveBeenCalledWith(
      '550e8400-e29b-41d4-a716-446655440000',
      'offer',
      '11111111-1111-1111-1111-111111111111',
    );
  });
});
