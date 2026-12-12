import { ForbiddenException } from '@nestjs/common';
import { OfferSyncService } from './offer-sync.service';
import { OfferStatus } from '../enums/offer-status.enum';

describe('OfferSyncService', () => {
  it('blocks linking an employee from another organization via assertSameOrgEmployee', async () => {
    const offerRepo = {
      findOneByOrg: jest.fn().mockResolvedValueOnce({
        id: 'off-1',
        offer_status: OfferStatus.ACCEPTED,
        enterprise_id: 'ent-1',
        organization_id: 'org-1',
        salary_components: [],
      }),
      update: jest.fn(),
    };
    const employeeService = {
      assertSameOrgEmployee: jest
        .fn()
        .mockRejectedValueOnce(
          new ForbiddenException('Employee belongs to another org'),
        ),
    };

    const service = new OfferSyncService(
      offerRepo as any,
      {} as any,
      {} as any,
      employeeService as any,
      {} as any,
    );

    await expect(
      service.linkEmployeeAndAssignSalary('off-1', 'org-1', 'emp-other'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(employeeService.assertSameOrgEmployee).toHaveBeenCalledWith(
      'emp-other',
      expect.objectContaining({
        organizationId: 'org-1',
        enterpriseId: 'ent-1',
      }),
    );
    expect(offerRepo.update).not.toHaveBeenCalled();
  });
});
