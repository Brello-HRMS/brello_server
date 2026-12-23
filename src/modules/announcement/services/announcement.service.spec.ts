import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { AnnouncementService } from './announcement.service';
import {
  AnnouncementPriority,
  AnnouncementPublishType,
  AnnouncementStatus,
  AnnouncementTargetType,
} from '../enums/announcement.enum';
import { Status } from '../../../common/enums';

describe('AnnouncementService', () => {
  let announcementRepository: any;
  let userRepo: any;
  let qb: any;
  let searchIndexingService: any;
  let auditContext: any;
  let announcementNotificationService: any;
  let service: AnnouncementService;

  beforeEach(() => {
    qb = {
      leftJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([]),
    };
    announcementRepository = {
      create: jest.fn(async (data, audience) => ({
        id: 'ann-1',
        ...data,
        targets:
          audience?.type === AnnouncementTargetType.ALL
            ? [{ target_type: AnnouncementTargetType.ALL, target_id: null }]
            : [],
      })),
      findAll: jest.fn().mockResolvedValue([[], 0]),
      getReadCounts: jest.fn().mockResolvedValue({}),
      findById: jest.fn().mockResolvedValue(null),
      update: jest.fn(async (a, changes) => ({ ...a, ...changes })),
      findDueScheduled: jest.fn().mockResolvedValue([]),
      getReaders: jest.fn().mockResolvedValue([]),
      softDelete: jest.fn().mockResolvedValue(undefined),
    };
    userRepo = {
      findByIds: jest.fn().mockResolvedValue([]),
      createQueryBuilder: jest.fn(() => qb),
    };
    searchIndexingService = {
      indexAnnouncement: jest.fn(),
      removeAnnouncement: jest.fn(),
    };
    auditContext = {
      setPreValue: jest.fn(),
    };
    announcementNotificationService = {
      notifyPublished: jest.fn().mockResolvedValue(undefined),
    };

    service = new AnnouncementService(
      announcementRepository,
      userRepo,
      searchIndexingService,
      auditContext,
      announcementNotificationService,
    );
  });

  describe('create', () => {
    it('throws BadRequestException when SCHEDULED without scheduled_at', async () => {
      await expect(
        service.create('ent-1', 'org-1', 'u-1', {
          title: 'Town Hall',
          description_html: '<p>Join us</p>',
          publish_type: AnnouncementPublishType.SCHEDULED,
          audience: { type: AnnouncementTargetType.ALL },
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('throws BadRequestException when SCHEDULED with past scheduled_at', async () => {
      await expect(
        service.create('ent-1', 'org-1', 'u-1', {
          title: 'Town Hall',
          description_html: '<p>Join us</p>',
          publish_type: AnnouncementPublishType.SCHEDULED,
          scheduled_at: '2020-01-01T00:00:00.000Z',
          audience: { type: AnnouncementTargetType.ALL },
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('creates SCHEDULED announcement without indexing or notifying', async () => {
      const future = new Date(Date.now() + 86_400_000).toISOString();

      const res = await service.create('ent-1', 'org-1', 'u-1', {
        title: 'Future Event',
        description_html: '<p>Soon</p>',
        priority: AnnouncementPriority.IMPORTANT,
        publish_type: AnnouncementPublishType.SCHEDULED,
        scheduled_at: future,
        audience: { type: AnnouncementTargetType.ALL },
      });

      expect(res).toEqual({
        id: 'ann-1',
        status: AnnouncementStatus.SCHEDULED,
      });
      expect(searchIndexingService.indexAnnouncement).not.toHaveBeenCalled();
      expect(
        announcementNotificationService.notifyPublished,
      ).not.toHaveBeenCalled();
    });

    it('creates INSTANT announcement as PUBLISHED, indexes, and notifies resolved audience', async () => {
      qb.getMany.mockResolvedValueOnce([
        { id: 'emp-1', email: 'emp1@acme.com' },
        { id: 'emp-2', email: 'emp2@acme.com' },
      ]);

      const res = await service.create('ent-1', 'org-1', 'u-1', {
        title: 'Office Update',
        description_html: '<p>Live</p>',
        publish_type: AnnouncementPublishType.INSTANT,
        audience: { type: AnnouncementTargetType.ALL },
      });

      expect(res).toEqual({
        id: 'ann-1',
        status: AnnouncementStatus.PUBLISHED,
      });
      expect(searchIndexingService.indexAnnouncement).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'ann-1' }),
        'ent-1',
        'org-1',
      );
      expect(qb.where).toHaveBeenCalledWith('u.organization_id = :orgId', {
        orgId: 'org-1',
      });
      expect(qb.andWhere).toHaveBeenCalledWith(
        'u.enterprise_id = :enterpriseId',
        {
          enterpriseId: 'ent-1',
        },
      );
      expect(qb.andWhere).toHaveBeenCalledWith('u.status = :status', {
        status: Status.ACTIVE,
      });
      expect(
        announcementNotificationService.notifyPublished,
      ).toHaveBeenCalledWith(expect.objectContaining({ id: 'ann-1' }), [
        { id: 'emp-1', email: 'emp1@acme.com' },
        { id: 'emp-2', email: 'emp2@acme.com' },
      ]);
    });

    it('filters recipients by department, location, and employee targets when not ALL', async () => {
      announcementRepository.create.mockResolvedValueOnce({
        id: 'ann-2',
        enterprise_id: 'ent-1',
        organization_id: 'org-1',
        ann_status: AnnouncementStatus.PUBLISHED,
        targets: [
          {
            target_type: AnnouncementTargetType.DEPARTMENT,
            target_id: 'dept-1',
          },
          { target_type: AnnouncementTargetType.LOCATION, target_id: 'loc-1' },
          { target_type: AnnouncementTargetType.EMPLOYEE, target_id: 'emp-9' },
        ],
      });
      qb.getMany.mockResolvedValueOnce([
        { id: 'emp-9', email: 'emp9@acme.com' },
      ]);

      await service.create('ent-1', 'org-1', 'u-1', {
        title: 'Targeted',
        description_html: '<p>Hi</p>',
        publish_type: AnnouncementPublishType.INSTANT,
        audience: {
          type: AnnouncementTargetType.DEPARTMENT,
          department_ids: ['dept-1'],
        },
      });

      expect(qb.andWhere).toHaveBeenCalledWith(
        '(u.department_id IN (:...departmentIds) OR up.work_location IN (:...locationIds) OR u.id IN (:...employeeIds))',
        {
          departmentIds: ['dept-1'],
          locationIds: ['loc-1'],
          employeeIds: ['emp-9'],
        },
      );
      expect(
        announcementNotificationService.notifyPublished,
      ).toHaveBeenCalledTimes(1);
    });

    it('skips notifyPublished when targets are empty', async () => {
      announcementRepository.create.mockResolvedValueOnce({
        id: 'ann-empty',
        enterprise_id: 'ent-1',
        organization_id: 'org-1',
        ann_status: AnnouncementStatus.PUBLISHED,
        targets: [],
      });

      await service.create('ent-1', 'org-1', 'u-1', {
        title: 'No Targets',
        description_html: '<p>Hi</p>',
        publish_type: AnnouncementPublishType.INSTANT,
        audience: { type: AnnouncementTargetType.EMPLOYEE },
      });

      expect(
        announcementNotificationService.notifyPublished,
      ).not.toHaveBeenCalled();
    });
  });

  describe('findAll', () => {
    it('maps creator names, read counts, and pagination metadata', async () => {
      announcementRepository.findAll.mockResolvedValueOnce([
        [
          {
            id: 'ann-1',
            title: 'One',
            priority: AnnouncementPriority.NORMAL,
            ann_status: AnnouncementStatus.PUBLISHED,
            publish_type: AnnouncementPublishType.INSTANT,
            scheduled_at: null,
            published_at: new Date('2026-01-01'),
            created_by: 'u-1',
            created_at: new Date('2026-01-01'),
          },
          {
            id: 'ann-2',
            title: 'Two',
            priority: AnnouncementPriority.URGENT,
            ann_status: AnnouncementStatus.DRAFT,
            publish_type: AnnouncementPublishType.INSTANT,
            scheduled_at: null,
            published_at: null,
            created_by: 'u-missing',
            created_at: new Date('2026-01-02'),
          },
        ],
        2,
      ]);
      announcementRepository.getReadCounts.mockResolvedValueOnce({
        'ann-1': 5,
      });
      userRepo.findByIds.mockResolvedValueOnce([
        { id: 'u-1', first_name: 'Asha', last_name: 'Rao' },
      ]);

      const res = await service.findAll('ent-1', 'org-1', {
        page: 2,
        limit: 10,
      });

      expect(announcementRepository.findAll).toHaveBeenCalledWith(
        'ent-1',
        'org-1',
        {
          page: 2,
          limit: 10,
        },
      );
      expect(res.items[0]).toMatchObject({
        id: 'ann-1',
        created_by_name: 'Asha Rao',
        read_count: 5,
      });
      expect(res.items[1]).toMatchObject({
        id: 'ann-2',
        created_by_name: null,
        read_count: 0,
      });
      expect(res.pagination).toEqual({ page: 2, limit: 10, total: 2 });
    });

    it('skips userRepo.findByIds when there are no announcements', async () => {
      const res = await service.findAll('ent-1', 'org-1', {});

      expect(userRepo.findByIds).not.toHaveBeenCalled();
      expect(res).toEqual({
        items: [],
        pagination: { page: 1, limit: 20, total: 0 },
      });
    });
  });

  describe('findOne', () => {
    it('throws NotFoundException when announcement does not exist', async () => {
      await expect(service.findOne('missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('returns detailed announcement with formatted audience and read analytics', async () => {
      announcementRepository.findById.mockResolvedValueOnce({
        id: 'ann-1',
        title: 'Dept News',
        description_html: '<p>Hello</p>',
        priority: AnnouncementPriority.NORMAL,
        ann_status: AnnouncementStatus.PUBLISHED,
        publish_type: AnnouncementPublishType.INSTANT,
        scheduled_at: null,
        published_at: null,
        archived_at: null,
        send_push: true,
        send_email: false,
        targets: [
          { target_type: 'DEPARTMENT', target_id: 'd-1' },
          { target_type: 'DEPARTMENT', target_id: 'd-2' },
        ],
        attachments: [],
        created_at: new Date(),
        updated_at: new Date(),
      });
      announcementRepository.getReadCounts.mockResolvedValueOnce({
        'ann-1': 12,
      });

      const res = await service.findOne('ann-1');

      expect(res.audience).toEqual({
        type: 'DEPARTMENT',
        department_ids: ['d-1', 'd-2'],
      });
      expect(res.analytics).toEqual({ read_count: 12 });
    });
  });

  describe('update', () => {
    it('throws NotFoundException when announcement is missing', async () => {
      await expect(
        service.update('missing', 'u-1', { title: 'New' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('throws ForbiddenException when announcement is PUBLISHED or ARCHIVED', async () => {
      const published = {
        id: 'ann-1',
        ann_status: AnnouncementStatus.PUBLISHED,
      };
      announcementRepository.findById.mockResolvedValueOnce(published);

      await expect(
        service.update('ann-1', 'u-1', { title: 'Edit' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(auditContext.setPreValue).toHaveBeenCalledWith(published);
    });

    it('throws BadRequestException when updating SCHEDULED announcement with past scheduled_at', async () => {
      announcementRepository.findById.mockResolvedValueOnce({
        id: 'ann-1',
        ann_status: AnnouncementStatus.SCHEDULED,
      });

      await expect(
        service.update('ann-1', 'u-1', {
          publish_type: AnnouncementPublishType.SCHEDULED,
          scheduled_at: '2020-01-01T00:00:00.000Z',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('updates DRAFT announcement and returns id and status', async () => {
      const draft = { id: 'ann-1', ann_status: AnnouncementStatus.DRAFT };
      announcementRepository.findById.mockResolvedValueOnce(draft);

      const res = await service.update('ann-1', 'u-1', {
        title: 'Updated Title',
        send_email: false,
      });

      expect(auditContext.setPreValue).toHaveBeenCalledWith(draft);
      expect(announcementRepository.update).toHaveBeenCalledWith(
        draft,
        { title: 'Updated Title', send_email: false },
        undefined,
        undefined,
        'u-1',
      );
      expect(res).toEqual({ id: 'ann-1', status: AnnouncementStatus.DRAFT });
    });
  });

  describe('publish & publishDueScheduled', () => {
    it('throws NotFoundException if missing and ForbiddenException if ARCHIVED', async () => {
      await expect(service.publish('missing', 'u-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );

      announcementRepository.findById.mockResolvedValueOnce({
        id: 'ann-1',
        ann_status: AnnouncementStatus.ARCHIVED,
      });
      await expect(service.publish('ann-1', 'u-1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('returns immediately if already PUBLISHED', async () => {
      announcementRepository.findById.mockResolvedValueOnce({
        id: 'ann-1',
        ann_status: AnnouncementStatus.PUBLISHED,
      });

      const res = await service.publish('ann-1', 'u-1');

      expect(res).toEqual({
        id: 'ann-1',
        status: AnnouncementStatus.PUBLISHED,
      });
      expect(announcementRepository.update).not.toHaveBeenCalled();
    });

    it('publishes DRAFT announcement, indexes, and notifies audience', async () => {
      const draft = {
        id: 'ann-1',
        enterprise_id: 'ent-1',
        organization_id: 'org-1',
        description_html: '<p>Body</p>',
        ann_status: AnnouncementStatus.DRAFT,
        targets: [{ target_type: AnnouncementTargetType.ALL, target_id: null }],
      };
      announcementRepository.findById.mockResolvedValueOnce(draft);
      qb.getMany.mockResolvedValueOnce([{ id: 'emp-1', email: 'e1@acme.com' }]);

      const res = await service.publish('ann-1', 'u-1');

      expect(announcementRepository.update).toHaveBeenCalledWith(draft, {
        ann_status: AnnouncementStatus.PUBLISHED,
        published_at: expect.any(Date),
        updated_by: 'u-1',
      });
      expect(searchIndexingService.indexAnnouncement).toHaveBeenCalledWith(
        draft,
        'ent-1',
        'org-1',
      );
      expect(
        announcementNotificationService.notifyPublished,
      ).toHaveBeenCalled();
      expect(res).toEqual({
        id: 'ann-1',
        status: AnnouncementStatus.PUBLISHED,
      });
    });

    it('publishes all due scheduled announcements and returns count', async () => {
      const due = [
        {
          id: 'ann-1',
          enterprise_id: 'ent-1',
          organization_id: 'org-1',
          targets: [
            { target_type: AnnouncementTargetType.ALL, target_id: null },
          ],
        },
        {
          id: 'ann-2',
          enterprise_id: 'ent-1',
          organization_id: 'org-1',
          targets: [],
        },
      ];
      announcementRepository.findDueScheduled.mockResolvedValueOnce(due);
      qb.getMany.mockResolvedValueOnce([{ id: 'emp-1', email: 'e1@acme.com' }]);

      const count = await service.publishDueScheduled();

      expect(count).toBe(2);
      expect(announcementRepository.update).toHaveBeenCalledTimes(2);
      expect(searchIndexingService.indexAnnouncement).toHaveBeenCalledTimes(2);
      expect(
        announcementNotificationService.notifyPublished,
      ).toHaveBeenCalledTimes(1);
    });
  });

  describe('getReaders', () => {
    it('throws NotFoundException if announcement does not exist', async () => {
      await expect(service.getReaders('missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('maps readers with employee names and falls back to Unknown', async () => {
      announcementRepository.findById.mockResolvedValueOnce({ id: 'ann-1' });
      const viewedAt = new Date('2026-01-05');
      announcementRepository.getReaders.mockResolvedValueOnce([
        { employee_id: 'emp-1', viewed_at: viewedAt },
        { employee_id: 'emp-2', viewed_at: viewedAt },
      ]);
      userRepo.findByIds.mockResolvedValueOnce([
        { id: 'emp-1', first_name: 'Maya', last_name: 'Sen' },
      ]);

      const readers = await service.getReaders('ann-1');

      expect(readers).toEqual([
        { employee_id: 'emp-1', name: 'Maya Sen', viewed_at: viewedAt },
        { employee_id: 'emp-2', name: 'Unknown', viewed_at: viewedAt },
      ]);
    });
  });

  describe('archive & remove', () => {
    it('throws ForbiddenException when archiving non-PUBLISHED announcement', async () => {
      announcementRepository.findById.mockResolvedValueOnce({
        id: 'ann-1',
        ann_status: AnnouncementStatus.DRAFT,
      });

      await expect(service.archive('ann-1', 'u-1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('archives PUBLISHED announcement and removes it from search index', async () => {
      const pub = {
        id: 'ann-1',
        enterprise_id: 'ent-1',
        ann_status: AnnouncementStatus.PUBLISHED,
      };
      announcementRepository.findById.mockResolvedValueOnce(pub);

      const res = await service.archive('ann-1', 'u-1');

      expect(announcementRepository.update).toHaveBeenCalledWith(pub, {
        ann_status: AnnouncementStatus.ARCHIVED,
        archived_at: expect.any(Date),
        updated_by: 'u-1',
      });
      expect(searchIndexingService.removeAnnouncement).toHaveBeenCalledWith(
        'ann-1',
        'ent-1',
      );
      expect(res).toEqual({ id: 'ann-1', status: AnnouncementStatus.ARCHIVED });
    });

    it('throws ForbiddenException when deleting non-DRAFT announcement', async () => {
      announcementRepository.findById.mockResolvedValueOnce({
        id: 'ann-1',
        ann_status: AnnouncementStatus.PUBLISHED,
      });

      await expect(service.remove('ann-1', 'u-1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('sets audit pre-value and soft-deletes DRAFT announcement', async () => {
      const draft = { id: 'ann-1', ann_status: AnnouncementStatus.DRAFT };
      announcementRepository.findById.mockResolvedValueOnce(draft);

      const res = await service.remove('ann-1', 'u-1');

      expect(auditContext.setPreValue).toHaveBeenCalledWith(draft);
      expect(announcementRepository.softDelete).toHaveBeenCalledWith(
        draft,
        'u-1',
      );
      expect(res).toEqual({ success: true });
    });

    it('rejects cross-tenant read/update/publish/archive/remove and invalid scheduled_at', async () => {
      announcementRepository.findById.mockResolvedValue({
        id: 'ann-other',
        organization_id: 'org-other',
        ann_status: AnnouncementStatus.DRAFT,
      });

      await expect(
        service.findOne('ann-other', 'org-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.getReaders('ann-other', 'org-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.update('ann-other', 'u-1', { title: 'Hijack' }, 'org-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.publish('ann-other', 'u-1', 'org-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.archive('ann-other', 'u-1', 'org-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.remove('ann-other', 'u-1', 'org-1'),
      ).rejects.toBeInstanceOf(NotFoundException);

      await expect(
        service.create('ent-1', 'org-1', 'u-1', {
          title: 'Bad Date',
          description_html: '<p>x</p>',
          publish_type: AnnouncementPublishType.SCHEDULED,
          scheduled_at: 'not-a-date',
          audience: { type: AnnouncementTargetType.ALL },
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('drafts', () => {
    const draftRow = () => ({
      id: 'ann-d',
      organization_id: 'org-1',
      enterprise_id: 'ent-1',
      title: 'Policy update',
      description_html: '<p>Details</p>',
      ann_status: AnnouncementStatus.DRAFT,
      publish_type: AnnouncementPublishType.INSTANT,
      scheduled_at: null,
      targets: [{ target_type: AnnouncementTargetType.ALL, target_id: null }],
    });

    it('saves a draft without description, indexing or notifying anyone', async () => {
      const res = await service.create('ent-1', 'org-1', 'u-1', {
        title: 'Half written',
        publish_type: AnnouncementPublishType.SCHEDULED,
        audience: { type: AnnouncementTargetType.ALL },
        save_as_draft: true,
      });

      expect(res.status).toBe(AnnouncementStatus.DRAFT);
      expect(announcementRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          ann_status: AnnouncementStatus.DRAFT,
          description_html: '',
          published_at: null,
        }),
        expect.anything(),
        [],
      );
      expect(searchIndexingService.indexAnnouncement).not.toHaveBeenCalled();
      expect(
        announcementNotificationService.notifyPublished,
      ).not.toHaveBeenCalled();
    });

    it('still requires a description to publish', async () => {
      await expect(
        service.create('ent-1', 'org-1', 'u-1', {
          title: 'No body',
          publish_type: AnnouncementPublishType.INSTANT,
          audience: { type: AnnouncementTargetType.ALL },
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('editing a draft keeps it a draft and silent', async () => {
      announcementRepository.findById.mockResolvedValueOnce(draftRow());
      const res = await service.update(
        'ann-d',
        'u-1',
        { title: 'Policy update v2' },
        'org-1',
      );
      expect(res.status).toBe(AnnouncementStatus.DRAFT);
      expect(
        announcementNotificationService.notifyPublished,
      ).not.toHaveBeenCalled();
    });

    it('save_as_draft: false publishes a draft now and notifies', async () => {
      announcementRepository.findById.mockResolvedValueOnce(draftRow());
      qb.getMany.mockResolvedValueOnce([{ id: 'u-2', email: 'b@x.io' }]);

      const res = await service.update(
        'ann-d',
        'u-1',
        { save_as_draft: false },
        'org-1',
      );

      expect(res.status).toBe(AnnouncementStatus.PUBLISHED);
      expect(announcementRepository.update).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          ann_status: AnnouncementStatus.PUBLISHED,
          published_at: expect.any(Date),
        }),
        undefined,
        undefined,
        'u-1',
      );
      expect(searchIndexingService.indexAnnouncement).toHaveBeenCalled();
      expect(
        announcementNotificationService.notifyPublished,
      ).toHaveBeenCalled();
    });

    it('save_as_draft: false with a future time schedules the draft without notifying', async () => {
      announcementRepository.findById.mockResolvedValueOnce(draftRow());
      const future = new Date(Date.now() + 86_400_000).toISOString();

      const res = await service.update(
        'ann-d',
        'u-1',
        {
          save_as_draft: false,
          publish_type: AnnouncementPublishType.SCHEDULED,
          scheduled_at: future,
        },
        'org-1',
      );

      expect(res.status).toBe(AnnouncementStatus.SCHEDULED);
      expect(
        announcementNotificationService.notifyPublished,
      ).not.toHaveBeenCalled();
    });

    it('a scheduled announcement can be moved back to draft', async () => {
      announcementRepository.findById.mockResolvedValueOnce({
        ...draftRow(),
        ann_status: AnnouncementStatus.SCHEDULED,
      });
      const res = await service.update(
        'ann-d',
        'u-1',
        { save_as_draft: true },
        'org-1',
      );
      expect(res.status).toBe(AnnouncementStatus.DRAFT);
    });

    it('publishing an empty draft is refused', async () => {
      announcementRepository.findById.mockResolvedValueOnce({
        ...draftRow(),
        description_html: '',
      });
      await expect(
        service.publish('ann-d', 'u-1', 'org-1'),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
