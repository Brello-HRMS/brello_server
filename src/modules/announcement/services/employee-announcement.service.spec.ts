import { NotFoundException } from '@nestjs/common';
import { EmployeeAnnouncementService } from './employee-announcement.service';
import { AnnouncementPriority, AnnouncementStatus } from '../enums/announcement.enum';

describe('EmployeeAnnouncementService', () => {
  let announcementRepository: any;
  let userRepo: any;
  let service: EmployeeAnnouncementService;

  beforeEach(() => {
    announcementRepository = {
      findPublishedForEmployee: jest.fn().mockResolvedValue([[], 0]),
      getReadStatusForEmployee: jest.fn().mockResolvedValue(new Set()),
      findById: jest.fn().mockResolvedValue(null),
      upsertRead: jest.fn().mockResolvedValue(undefined),
    };
    userRepo = {
      findOne: jest.fn().mockResolvedValue(null),
    };

    service = new EmployeeAnnouncementService(announcementRepository, userRepo);
  });

  describe('findForEmployee', () => {
    it('resolves employee department and work_location, maps is_read, and returns pagination', async () => {
      userRepo.findOne.mockResolvedValueOnce({
        id: 'emp-1',
        department_id: 'dept-1',
        user_profile: { work_location: 'loc-1' },
      });
      const publishedAt = new Date('2026-02-01');
      announcementRepository.findPublishedForEmployee.mockResolvedValueOnce([
        [
          {
            id: 'ann-1',
            title: 'Policy Update',
            description_html: '<p>Read me</p>',
            priority: AnnouncementPriority.IMPORTANT,
            published_at: publishedAt,
            attachments: [],
          },
          {
            id: 'ann-2',
            title: 'Holiday Notice',
            description_html: '<p>Day off</p>',
            priority: AnnouncementPriority.NORMAL,
            published_at: publishedAt,
            attachments: [],
          },
        ],
        2,
      ]);
      announcementRepository.getReadStatusForEmployee.mockResolvedValueOnce(
        new Set(['ann-1']),
      );

      const res = await service.findForEmployee('emp-1', 'ent-1', 'org-1', {
        page: 2,
        limit: 10,
      });

      expect(userRepo.findOne).toHaveBeenCalledWith({
        where: { id: 'emp-1' },
        relations: ['user_profile'],
      });
      expect(announcementRepository.findPublishedForEmployee).toHaveBeenCalledWith(
        'ent-1',
        'org-1',
        'emp-1',
        'dept-1',
        'loc-1',
        2,
        10,
      );
      expect(announcementRepository.getReadStatusForEmployee).toHaveBeenCalledWith(
        ['ann-1', 'ann-2'],
        'emp-1',
      );
      expect(res).toEqual({
        items: [
          {
            id: 'ann-1',
            title: 'Policy Update',
            description_html: '<p>Read me</p>',
            priority: AnnouncementPriority.IMPORTANT,
            published_at: publishedAt,
            attachments: [],
            is_read: true,
          },
          {
            id: 'ann-2',
            title: 'Holiday Notice',
            description_html: '<p>Day off</p>',
            priority: AnnouncementPriority.NORMAL,
            published_at: publishedAt,
            attachments: [],
            is_read: false,
          },
        ],
        pagination: { page: 2, limit: 10, total: 2 },
      });
    });

    it('falls back to null department/location and default pagination when user or query fields missing', async () => {
      userRepo.findOne.mockResolvedValueOnce(null);

      const res = await service.findForEmployee('emp-1', 'ent-1', 'org-1', {});

      expect(announcementRepository.findPublishedForEmployee).toHaveBeenCalledWith(
        'ent-1',
        'org-1',
        'emp-1',
        null,
        null,
        1,
        20,
      );
      expect(res).toEqual({
        items: [],
        pagination: { page: 1, limit: 20, total: 0 },
      });
    });
  });

  describe('markRead', () => {
    it('throws NotFoundException when announcement does not exist', async () => {
      announcementRepository.findById.mockResolvedValueOnce(null);

      await expect(service.markRead('ann-1', 'emp-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(announcementRepository.upsertRead).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when announcement is not PUBLISHED', async () => {
      announcementRepository.findById.mockResolvedValueOnce({
        id: 'ann-1',
        ann_status: AnnouncementStatus.DRAFT,
      });

      await expect(service.markRead('ann-1', 'emp-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(announcementRepository.upsertRead).not.toHaveBeenCalled();
    });

    it('records read receipt and returns success when announcement is PUBLISHED', async () => {
      announcementRepository.findById.mockResolvedValueOnce({
        id: 'ann-1',
        ann_status: AnnouncementStatus.PUBLISHED,
      });

      const res = await service.markRead('ann-1', 'emp-1');

      expect(announcementRepository.upsertRead).toHaveBeenCalledWith('ann-1', 'emp-1');
      expect(res).toEqual({ success: true });
    });
  });
});
