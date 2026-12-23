import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Offer } from '../entities/offer.entity';
import { OfferStatus } from '../enums/offer-status.enum';

export interface OfferFilters {
  offer_status?: OfferStatus;
  candidate_id?: string;
  recruiter_id?: string;
  search?: string;
  /** Funnel stage (see OFFER_STAGE_SQL); implies the offer was sent. */
  stage?: OfferFunnelStage;
  /** Inclusive lower bound on sent_at. */
  sent_from?: Date;
  /** Inclusive upper bound on sent_at. */
  sent_to?: Date;
}

export const OFFER_FUNNEL_STAGES = [
  'sent',
  'viewed',
  'accepted',
  'joined',
  'awaiting',
] as const;
export type OfferFunnelStage = (typeof OFFER_FUNNEL_STAGES)[number];

/**
 * SQL predicate (alias `o`) for each funnel stage. A stage counts offers that
 * reached it even if they later moved on (an accepted offer was also viewed).
 */
export const OFFER_STAGE_SQL: Record<OfferFunnelStage, string> = {
  sent: 'o.sent_at IS NOT NULL',
  viewed: `(o.viewed_at IS NOT NULL OR o.offer_status IN ('VIEWED','NEGOTIATING','ACCEPTED','REJECTED','SYNCED'))`,
  accepted: `(o.accepted_at IS NOT NULL OR o.offer_status IN ('ACCEPTED','SYNCED'))`,
  joined: `(o.synced_at IS NOT NULL OR o.offer_status = 'SYNCED')`,
  awaiting: `o.offer_status IN ('SENT','VIEWED','NEGOTIATING')`,
};

export interface OfferFunnelCounts {
  sent: number;
  viewed: number;
  accepted: number;
  joined: number;
  awaiting: number;
  avg_days_to_accept: number | null;
}

@Injectable()
export class OfferRepository {
  constructor(
    @InjectRepository(Offer)
    private readonly repo: Repository<Offer>,
  ) {}

  async create(data: Partial<Offer>): Promise<Offer> {
    const offer = this.repo.create(data);
    return this.repo.save(offer);
  }

  async findAllByOrg(
    organizationId: string,
    filters: OfferFilters = {},
    pagination: { page: number; limit: number } = { page: 1, limit: 10 },
  ): Promise<{ data: Offer[]; total: number }> {
    const qb = this.repo
      .createQueryBuilder('o')
      .leftJoinAndMapOne(
        'o.candidate',
        'offer_candidates',
        'c',
        'c.id = o.candidate_id',
      )
      .where('o.organization_id = :organizationId', { organizationId });

    if (filters.offer_status) {
      qb.andWhere('o.offer_status = :status', { status: filters.offer_status });
    }
    if (filters.candidate_id) {
      qb.andWhere('o.candidate_id = :candidateId', {
        candidateId: filters.candidate_id,
      });
    }
    if (filters.stage || filters.sent_from || filters.sent_to) {
      qb.andWhere(OFFER_STAGE_SQL.sent);
    }
    if (filters.stage) {
      qb.andWhere(OFFER_STAGE_SQL[filters.stage]);
    }
    if (filters.sent_from) {
      qb.andWhere('o.sent_at >= :sentFrom', { sentFrom: filters.sent_from });
    }
    if (filters.sent_to) {
      qb.andWhere('o.sent_at <= :sentTo', { sentTo: filters.sent_to });
    }

    const [data, total] = await qb
      .orderBy('o.updated_at', 'DESC')
      .skip((pagination.page - 1) * pagination.limit)
      .take(pagination.limit)
      .getManyAndCount();

    return { data, total };
  }

  async findOneByOrg(
    id: string,
    organizationId: string,
  ): Promise<Offer | null> {
    return this.repo.findOne({
      where: { id, organization_id: organizationId },
    });
  }

  async findByCandidateAndOrg(
    candidateId: string,
    organizationId: string,
  ): Promise<Offer | null> {
    return this.repo.findOne({
      where: { candidate_id: candidateId, organization_id: organizationId },
    });
  }

  async findById(id: string): Promise<Offer | null> {
    return this.repo.findOne({ where: { id } });
  }

  async update(id: string, data: Partial<Offer>): Promise<Offer | null> {
    await this.repo.update(id, data);
    return this.repo.findOne({ where: { id } });
  }

  /** Fetch all offers where expiry is past and status is still SENT/VIEWED. */
  async findExpired(): Promise<Offer[]> {
    return this.repo
      .createQueryBuilder('o')
      .where('o.expires_at < NOW()')
      .andWhere('o.offer_status IN (:...statuses)', {
        statuses: [
          OfferStatus.SENT,
          OfferStatus.VIEWED,
          OfferStatus.NEGOTIATING,
        ],
      })
      .getMany();
  }

  /** Fetch offers where reminders should be sent today. */
  async findNeedingReminder(
    daysBeforeExpiry: number,
  ): Promise<{ offer: Offer; candidate: any; activeVersion: any }[]> {
    const rows = await this.repo
      .createQueryBuilder('o')
      .leftJoinAndMapOne(
        'o.candidate',
        'offer_candidates',
        'c',
        'c.id = o.candidate_id',
      )
      .leftJoinAndMapOne(
        'o.activeVersion',
        'offer_versions',
        'v',
        'v.offer_id = o.id AND v.is_active = true',
      )
      .where(
        `DATE(o.expires_at) = DATE(NOW() + INTERVAL '${daysBeforeExpiry} days')`,
      )
      .andWhere('o.offer_status IN (:...statuses)', {
        statuses: [
          OfferStatus.SENT,
          OfferStatus.VIEWED,
          OfferStatus.NEGOTIATING,
        ],
      })
      .getMany();

    // Return mapped objects so consumers have clear typings without needing 'any' if possible,
    // though getMany() will attach them to o.candidate and o.activeVersion.
    return rows.map((r) => ({
      offer: r,
      candidate: (r as any).candidate || null,
      activeVersion: (r as any).activeVersion || null,
    }));
  }

  async countByStatus(
    organizationId: string,
  ): Promise<Record<OfferStatus, number>> {
    const rows = await this.repo
      .createQueryBuilder('o')
      .select('o.offer_status', 'status')
      .addSelect('COUNT(*)', 'count')
      .where('o.organization_id = :organizationId', { organizationId })
      .groupBy('o.offer_status')
      .getRawMany<{ status: OfferStatus; count: string }>();

    const result = {} as Record<OfferStatus, number>;
    for (const row of rows) {
      result[row.status] = parseInt(row.count, 10);
    }
    return result;
  }

  async countByWeek(
    organizationId: string,
    weeks: number,
  ): Promise<{ week: string; count: number }[]> {
    const rows = await this.repo
      .createQueryBuilder('o')
      .select("DATE_TRUNC('week', o.created_at)", 'week')
      .addSelect('COUNT(*)', 'count')
      .where('o.organization_id = :organizationId', { organizationId })
      .andWhere(`o.created_at >= NOW() - INTERVAL '${weeks} weeks'`)
      .groupBy("DATE_TRUNC('week', o.created_at)")
      .orderBy("DATE_TRUNC('week', o.created_at)", 'ASC')
      .getRawMany();

    return rows.map((r) => ({
      week: new Date(r.week).toISOString(),
      count: parseInt(r.count, 10),
    }));
  }

  async avgAcceptanceDays(organizationId: string): Promise<number | null> {
    const result = await this.repo
      .createQueryBuilder('o')
      .select(
        'AVG(EXTRACT(EPOCH FROM (o.accepted_at - o.sent_at)) / 86400)',
        'avg_days',
      )
      .where('o.organization_id = :organizationId', { organizationId })
      .andWhere('o.offer_status = :status', { status: OfferStatus.ACCEPTED })
      .andWhere('o.sent_at IS NOT NULL')
      .andWhere('o.accepted_at IS NOT NULL')
      .getRawOne();

    if (!result || result.avg_days === null) return null;
    return parseFloat(Number(result.avg_days).toFixed(1));
  }

  /**
   * Funnel for offers SENT within [from, to] (either bound optional): how
   * many were sent, viewed, accepted, joined, and are still awaiting a
   * response, plus the average days from send to acceptance.
   */
  async funnelCounts(
    organizationId: string,
    range: { from?: Date; to?: Date } = {},
  ): Promise<OfferFunnelCounts> {
    const qb = this.repo
      .createQueryBuilder('o')
      .select(`COUNT(*) FILTER (WHERE ${OFFER_STAGE_SQL.sent})`, 'sent')
      .addSelect(`COUNT(*) FILTER (WHERE ${OFFER_STAGE_SQL.viewed})`, 'viewed')
      .addSelect(
        `COUNT(*) FILTER (WHERE ${OFFER_STAGE_SQL.accepted})`,
        'accepted',
      )
      .addSelect(`COUNT(*) FILTER (WHERE ${OFFER_STAGE_SQL.joined})`, 'joined')
      .addSelect(
        `COUNT(*) FILTER (WHERE ${OFFER_STAGE_SQL.awaiting})`,
        'awaiting',
      )
      .addSelect(
        'AVG(EXTRACT(EPOCH FROM (o.accepted_at - o.sent_at)) / 86400) FILTER (WHERE o.accepted_at IS NOT NULL)',
        'avg_days',
      )
      .where('o.organization_id = :organizationId', { organizationId })
      .andWhere(OFFER_STAGE_SQL.sent);

    if (range.from) qb.andWhere('o.sent_at >= :from', { from: range.from });
    if (range.to) qb.andWhere('o.sent_at <= :to', { to: range.to });

    const row = await qb.getRawOne<{
      sent: string;
      viewed: string;
      accepted: string;
      joined: string;
      awaiting: string;
      avg_days: string | null;
    }>();

    const n = (v: string | undefined) => parseInt(v ?? '0', 10) || 0;
    return {
      sent: n(row?.sent),
      viewed: n(row?.viewed),
      accepted: n(row?.accepted),
      joined: n(row?.joined),
      awaiting: n(row?.awaiting),
      avg_days_to_accept:
        row?.avg_days === null || row?.avg_days === undefined
          ? null
          : parseFloat(Number(row.avg_days).toFixed(1)),
    };
  }
}
