import { BadRequestException } from '@nestjs/common';
import { OfferAnalyticsService } from './offer-analytics.service';
import { OfferStatus } from '../enums/offer-status.enum';

describe('OfferAnalyticsService', () => {
  const user = {
    userId: 'u-1',
    organizationId: 'org-1',
    enterpriseId: 'ent-1',
    appId: 'app-1',
    isPlatformAdmin: false,
  };

  function make() {
    const offerRepo = {
      countByStatus: jest.fn().mockResolvedValue({
        [OfferStatus.SENT]: 2,
        [OfferStatus.ACCEPTED]: 1,
      }),
      countByWeek: jest.fn().mockResolvedValue([]),
      avgAcceptanceDays: jest.fn().mockResolvedValue(3),
      funnelCounts: jest.fn().mockResolvedValue({
        sent: 10,
        viewed: 8,
        accepted: 5,
        joined: 2,
        awaiting: 3,
        avg_days_to_accept: 2.5,
      }),
    };
    return {
      offerRepo,
      service: new OfferAnalyticsService(offerRepo as any, {} as any),
    };
  }

  it('returns the funnel for the requested sent-date range, keeping the old all-time fields', async () => {
    const { service, offerRepo } = make();
    const result = await service.getAnalytics(user, {
      from: '2026-01-01',
      to: '2026-03-31',
    });

    const [, range] = offerRepo.funnelCounts.mock.calls[0];
    expect(range.from.toISOString()).toBe('2026-01-01T00:00:00.000Z');
    // date-only "to" covers the whole day
    expect(range.to.toISOString()).toBe('2026-03-31T23:59:59.999Z');

    expect(result.funnel).toEqual({
      sent: 10,
      viewed: 8,
      accepted: 5,
      joined: 2,
      awaiting: 3,
    });
    expect(result.avg_days_to_accept).toBe(2.5);
    expect(result.range).toEqual({
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-03-31T23:59:59.999Z',
    });
    expect(result.total).toBe(3);
    expect(result.avg_acceptance_days).toBe(3);
  });

  it('treats a missing range as all time', async () => {
    const { service, offerRepo } = make();
    const result = await service.getAnalytics(user);
    expect(offerRepo.funnelCounts).toHaveBeenCalledWith('org-1', {
      from: undefined,
      to: undefined,
    });
    expect(result.range).toEqual({ from: null, to: null });
  });

  it('rejects an inverted range', async () => {
    const { service } = make();
    await expect(
      service.getAnalytics(user, { from: '2026-05-01', to: '2026-01-01' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
