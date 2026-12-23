import { BadRequestException, Injectable } from '@nestjs/common';
import {
  OfferRepository,
  type OfferFunnelCounts,
} from '../repositories/offer.repository';
import { OfferTimelineRepository } from '../repositories/offer-timeline.repository';
import { OfferStatus } from '../enums/offer-status.enum';
import type { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

export interface OfferAnalytics {
  total: number;
  by_status: Partial<Record<OfferStatus, number>>;
  acceptance_rate: number;
  negotiation_rate: number;
  avg_acceptance_days: number | null;
  weekly_counts: { week: string; count: number }[];
  timeline: OfferTimeline[];
  /** The period the funnel covers (offers SENT in it). Null bound = open. */
  range: { from: string | null; to: string | null };
  /** Sent → viewed → accepted → joined for offers sent in `range`, plus those still awaiting a reply. */
  funnel: Omit<OfferFunnelCounts, 'avg_days_to_accept'>;
  /** Average days from send to acceptance, for offers sent in `range`. */
  avg_days_to_accept: number | null;
}

interface OfferTimeline {
  event: string;
  label: string;
  created_at: string;
}

@Injectable()
export class OfferAnalyticsService {
  constructor(
    private readonly offerRepo: OfferRepository,
    private readonly timelineRepo: OfferTimelineRepository,
  ) {}

  async getAnalytics(
    user: LoggedInUser,
    range: { from?: string; to?: string } = {},
  ): Promise<OfferAnalytics> {
    const from = range.from ? new Date(range.from) : undefined;
    // A date-only `to` (YYYY-MM-DD) means "through the end of that day".
    const to = range.to
      ? /^\d{4}-\d{2}-\d{2}$/.test(range.to)
        ? new Date(`${range.to}T23:59:59.999Z`)
        : new Date(range.to)
      : undefined;
    if (from && to && from > to) {
      throw new BadRequestException('"from" must be on or before "to"');
    }

    const byStatus = await this.offerRepo.countByStatus(user.organizationId);
    const total = Object.values(byStatus).reduce((sum, n) => sum + n, 0);

    const accepted = byStatus[OfferStatus.ACCEPTED] ?? 0;
    const synced = byStatus[OfferStatus.SYNCED] ?? 0;
    const negotiating = byStatus[OfferStatus.NEGOTIATING] ?? 0;

    // Denominator = every offer that was actually sent to the candidate (i.e. every
    // status except the pre-send ones), so rejected/expired/withdrawn offers still
    // count against the rate instead of silently dropping out of both sides.
    const draft = byStatus[OfferStatus.DRAFT] ?? 0;
    const pendingApproval = byStatus[OfferStatus.PENDING_APPROVAL] ?? 0;
    const approved = byStatus[OfferStatus.APPROVED] ?? 0;
    const acceptanceDenominator =
      total - draft - pendingApproval - approved || 1;

    const acceptance_rate = Math.round(
      ((accepted + synced) / acceptanceDenominator) * 100,
    );
    const negotiation_rate = Math.round(
      (negotiating / acceptanceDenominator) * 100,
    );

    const weekly_counts = await this.offerRepo.countByWeek(
      user.organizationId,
      7,
    );
    const avg_acceptance_days = await this.offerRepo.avgAcceptanceDays(
      user.organizationId,
    );

    const { avg_days_to_accept, ...funnel } = await this.offerRepo.funnelCounts(
      user.organizationId,
      { from, to },
    );

    return {
      total,
      by_status: byStatus,
      acceptance_rate,
      negotiation_rate,
      avg_acceptance_days,
      weekly_counts,
      timeline: [],
      range: {
        from: from ? from.toISOString() : null,
        to: to ? to.toISOString() : null,
      },
      funnel,
      avg_days_to_accept,
    };
  }
}
