import { BadRequestException, NotFoundException } from '@nestjs/common';
import { HolidayCalendarService } from './holiday-calendar.service';
import { Status } from '../../../common/enums';
import { HolidayType } from '../enums/holiday-type.enum';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'u-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

describe('HolidayCalendarService', () => {
  let calendarRepo: any;
  let holidayRepo: any;
  let auditContext: any;
  let userRepo: any;
  let notificationService: any;
  let service: HolidayCalendarService;

  beforeEach(() => {
    calendarRepo = {
      create: jest.fn(async (d) => ({ id: 'cal-new', ...d })),
      findOneByOrg: jest.fn().mockResolvedValue(null),
      findAllByOrg: jest.fn().mockResolvedValue([]),
      update: jest.fn(async (id, d) => ({ id, ...d })),
      deactivateOthersInYear: jest.fn().mockResolvedValue(undefined),
      softDelete: jest.fn().mockResolvedValue(undefined),
    };
    holidayRepo = {
      findByCalendar: jest.fn().mockResolvedValue([]),
      create: jest.fn(async (d) => ({ id: 'hol-cloned', ...d })),
      createMany: jest.fn(async (rows) => rows),
      softDeleteByCalendar: jest.fn().mockResolvedValue(undefined),
    };
    auditContext = {
      setPreValue: jest.fn(),
    };
    userRepo = {
      findByOrganizationId: jest.fn().mockResolvedValue([]),
    };
    notificationService = {
      broadcastAllChannels: jest.fn().mockResolvedValue(undefined),
    };

    service = new HolidayCalendarService(
      calendarRepo,
      holidayRepo,
      auditContext,
      userRepo,
      notificationService,
    );
  });

  describe('create', () => {
    it('creates a PENDING calendar scoped to user organization and enterprise', async () => {
      const result = await service.create(user, {
        name: 'India 2026',
        year: 2026,
      });

      expect(calendarRepo.create).toHaveBeenCalledWith({
        name: 'India 2026',
        year: 2026,
        organization_id: 'org-1',
        enterprise_id: 'ent-1',
        status: Status.PENDING,
        modified_by: 'u-1',
      });
      expect(holidayRepo.findByCalendar).not.toHaveBeenCalled();
      expect(result.status).toBe(Status.PENDING);
    });

    it('clones holidays from source calendar when clone_from_calendar_id is provided', async () => {
      calendarRepo.findOneByOrg.mockResolvedValueOnce({
        id: 'cal-src',
        organization_id: 'org-1',
      });
      holidayRepo.findByCalendar.mockResolvedValueOnce([
        {
          name: 'New Year',
          date: '2026-01-01',
          type: HolidayType.PUBLIC,
          color: '#00AA00',
          description: 'First day',
        },
      ]);

      await service.create(user, {
        name: 'India 2027',
        year: 2027,
        clone_from_calendar_id: 'cal-src',
      });

      expect(calendarRepo.findOneByOrg).toHaveBeenCalledWith(
        'cal-src',
        'org-1',
      );
      expect(holidayRepo.createMany).toHaveBeenCalledWith([
        {
          calendar_id: 'cal-new',
          name: 'New Year',
          date: '2026-01-01',
          type: HolidayType.PUBLIC,
          color: '#00AA00',
          description: 'First day',
          organization_id: 'org-1',
          enterprise_id: 'ent-1',
          modified_by: 'u-1',
        },
      ]);
    });

    it('throws NotFoundException if clone_from_calendar_id does not exist in user org', async () => {
      calendarRepo.findOneByOrg.mockResolvedValueOnce(null);

      await expect(
        service.create(user, {
          name: 'India 2027',
          year: 2027,
          clone_from_calendar_id: 'cal-missing',
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('findAll & findOne', () => {
    it('lists calendars scoped to organization', async () => {
      const list = [{ id: 'cal-1', name: 'HQ 2026' }];
      calendarRepo.findAllByOrg.mockResolvedValueOnce(list);

      const res = await service.findAll(user, { year: 2026 } as any);

      expect(calendarRepo.findAllByOrg).toHaveBeenCalledWith('org-1', {
        year: 2026,
      });
      expect(res).toEqual(list);
    });

    it('returns calendar when found in org and throws NotFoundException otherwise', async () => {
      calendarRepo.findOneByOrg.mockResolvedValueOnce({ id: 'cal-1' });
      await expect(service.findOne(user, 'cal-1')).resolves.toEqual({
        id: 'cal-1',
      });

      calendarRepo.findOneByOrg.mockResolvedValueOnce(null);
      await expect(service.findOne(user, 'cal-missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('update', () => {
    it('sets audit pre-value and updates calendar', async () => {
      const existing = { id: 'cal-1', name: 'Old', year: 2026 };
      calendarRepo.findOneByOrg.mockResolvedValueOnce(existing);
      calendarRepo.update.mockResolvedValueOnce({
        ...existing,
        name: 'Updated',
      });

      const res = await service.update(user, 'cal-1', { name: 'Updated' });

      expect(auditContext.setPreValue).toHaveBeenCalledWith(existing);
      expect(calendarRepo.update).toHaveBeenCalledWith('cal-1', {
        name: 'Updated',
        modified_by: 'u-1',
      });
      expect(res.name).toBe('Updated');
    });

    it('throws NotFoundException when calendar is missing', async () => {
      calendarRepo.findOneByOrg.mockResolvedValueOnce(null);

      await expect(
        service.update(user, 'cal-1', { name: 'Updated' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('activate & deactivate', () => {
    it('deactivates other calendars for the year, activates target, and notifies org users', async () => {
      calendarRepo.findOneByOrg.mockResolvedValueOnce({
        id: 'cal-1',
        year: 2026,
        status: Status.PENDING,
      });
      userRepo.findByOrganizationId.mockResolvedValueOnce([
        { id: 'emp-1' },
        { id: 'emp-2' },
      ]);
      notificationService.broadcastAllChannels
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('push failed'));

      await service.activate(user, 'cal-1');
      await new Promise((r) => setImmediate(r));

      expect(calendarRepo.deactivateOthersInYear).toHaveBeenCalledWith(
        'org-1',
        2026,
        'cal-1',
      );
      expect(calendarRepo.update).toHaveBeenCalledWith('cal-1', {
        status: Status.ACTIVE,
        modified_by: 'u-1',
      });
      expect(userRepo.findByOrganizationId).toHaveBeenCalledWith('org-1');
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledTimes(2);
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith({
        user_id: 'emp-1',
        title: 'New Holiday Calendar Published',
        message: 'The holiday calendar for 2026 is now active.',
        event_type: 'HOLIDAY_PUBLISHED',
      });
    });

    it('deactivates a calendar when found', async () => {
      calendarRepo.findOneByOrg.mockResolvedValueOnce({
        id: 'cal-1',
        status: Status.ACTIVE,
      });

      await service.deactivate(user, 'cal-1');

      expect(calendarRepo.update).toHaveBeenCalledWith('cal-1', {
        status: Status.INACTIVE,
        modified_by: 'u-1',
      });
    });
  });

  describe('remove', () => {
    it('throws BadRequestException when trying to delete an ACTIVE calendar', async () => {
      calendarRepo.findOneByOrg.mockResolvedValueOnce({
        id: 'cal-1',
        status: Status.ACTIVE,
      });

      await expect(service.remove(user, 'cal-1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(calendarRepo.softDelete).not.toHaveBeenCalled();
    });

    it('sets audit pre-value and soft-deletes calendar and its holidays', async () => {
      const cal = { id: 'cal-1', status: Status.INACTIVE };
      calendarRepo.findOneByOrg.mockResolvedValueOnce(cal);

      await service.remove(user, 'cal-1');

      expect(auditContext.setPreValue).toHaveBeenCalledWith(cal);
      expect(calendarRepo.softDelete).toHaveBeenCalledWith('cal-1', 'u-1');
      expect(holidayRepo.softDeleteByCalendar).toHaveBeenCalledWith(
        'cal-1',
        'u-1',
      );
    });
  });

  describe('clone', () => {
    it('clones calendar and holidays without activating when set_active is false', async () => {
      calendarRepo.findOneByOrg.mockResolvedValue({
        id: 'cal-src',
        year: 2025,
        organization_id: 'org-1',
      });
      holidayRepo.findByCalendar.mockResolvedValueOnce([
        { name: 'Diwali', date: '2025-10-20', type: HolidayType.PUBLIC },
      ]);

      const res = await service.clone(user, 'cal-src', {
        name: 'India 2026',
        year: 2026,
      });

      expect(res.id).toBe('cal-new');
      expect(holidayRepo.createMany).toHaveBeenCalledTimes(1);
      expect(calendarRepo.deactivateOthersInYear).not.toHaveBeenCalled();
    });

    it('activates cloned calendar when set_active is true', async () => {
      calendarRepo.findOneByOrg
        .mockResolvedValueOnce({ id: 'cal-src', year: 2025 })
        .mockResolvedValueOnce({ id: 'cal-src', year: 2025 })
        .mockResolvedValueOnce({
          id: 'cal-new',
          year: 2026,
          status: Status.PENDING,
        });
      holidayRepo.findByCalendar.mockResolvedValueOnce([]);
      userRepo.findByOrganizationId.mockResolvedValueOnce([{ id: 'emp-1' }]);

      await service.clone(user, 'cal-src', {
        name: 'India 2026',
        year: 2026,
        set_active: true,
      });

      expect(calendarRepo.deactivateOthersInYear).toHaveBeenCalledWith(
        'org-1',
        2026,
        'cal-new',
      );
      expect(calendarRepo.update).toHaveBeenCalledWith('cal-new', {
        status: Status.ACTIVE,
        modified_by: 'u-1',
      });
    });

    it('throws NotFoundException when source calendar does not exist in org', async () => {
      calendarRepo.findOneByOrg.mockResolvedValueOnce(null);

      await expect(
        service.clone(user, 'missing', { name: 'Copy', year: 2026 }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
