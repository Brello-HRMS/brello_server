import { BadRequestException, NotFoundException } from '@nestjs/common';
import { HolidayService } from './holiday.service';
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

describe('HolidayService', () => {
  let holidayRepo: any;
  let calendarRepo: any;
  let searchIndexingService: any;
  let auditContext: any;
  let materialization: any;
  let service: HolidayService;

  beforeEach(() => {
    holidayRepo = {
      create: jest.fn(async (d) => ({ id: 'hol-1', ...d })),
      findByCalendar: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue(null),
      update: jest.fn(async (id, d) => ({ id, ...d })),
      softDelete: jest.fn().mockResolvedValue(undefined),
      findByOrgAndYear: jest.fn().mockResolvedValue([]),
    };
    calendarRepo = {
      findOneByOrg: jest.fn().mockResolvedValue({
        id: 'cal-1',
        organization_id: 'org-1',
        status: Status.PENDING,
      }),
    };
    searchIndexingService = {
      indexHoliday: jest.fn(),
      removeHoliday: jest.fn(),
    };
    auditContext = {
      setPreValue: jest.fn(),
    };
    materialization = {
      syncHolidayToAttendance: jest.fn().mockResolvedValue(undefined),
      reverseHolidaySync: jest.fn().mockResolvedValue(undefined),
    };

    service = new HolidayService(
      holidayRepo,
      calendarRepo,
      searchIndexingService,
      auditContext,
      materialization,
    );
  });

  describe('create', () => {
    const dto = {
      name: 'Republic Day',
      date: '2026-01-26',
      type: HolidayType.PUBLIC,
      color: '#FF0000',
    };

    it('creates a holiday, indexes it, and triggers attendance materialization', async () => {
      const result = await service.create(user, 'cal-1', dto);

      expect(calendarRepo.findOneByOrg).toHaveBeenCalledWith('cal-1', 'org-1');
      expect(holidayRepo.create).toHaveBeenCalledWith({
        ...dto,
        calendar_id: 'cal-1',
        organization_id: 'org-1',
        enterprise_id: 'ent-1',
        modified_by: 'u-1',
      });
      expect(searchIndexingService.indexHoliday).toHaveBeenCalledWith(
        result,
        'ent-1',
        'org-1',
      );
      expect(materialization.syncHolidayToAttendance).toHaveBeenCalledWith(
        'hol-1',
      );
      expect(result.id).toBe('hol-1');
    });

    it('throws NotFoundException when calendar is missing or belongs to another org', async () => {
      calendarRepo.findOneByOrg.mockResolvedValueOnce(null);

      await expect(
        service.create(user, 'cal-other', dto),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(holidayRepo.create).not.toHaveBeenCalled();
    });

    it('does not fail holiday creation if attendance materialization rejects', async () => {
      materialization.syncHolidayToAttendance.mockRejectedValueOnce(
        new Error('sync error'),
      );

      const result = await service.create(user, 'cal-1', dto);
      await new Promise((r) => setImmediate(r));

      expect(result.id).toBe('hol-1');
    });
  });

  describe('findAll', () => {
    it('throws NotFoundException if calendar does not belong to user org', async () => {
      calendarRepo.findOneByOrg.mockResolvedValueOnce(null);

      await expect(service.findAll(user, 'cal-1', {})).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('returns holidays for the org calendar', async () => {
      const holidays = [{ id: 'hol-1', name: 'New Year' }];
      holidayRepo.findByCalendar.mockResolvedValueOnce(holidays);

      const result = await service.findAll(user, 'cal-1', { month: 1 } as any);

      expect(holidayRepo.findByCalendar).toHaveBeenCalledWith('cal-1', {
        month: 1,
      });
      expect(result).toEqual(holidays);
    });
  });

  describe('findOne', () => {
    it('returns holiday when found within the same organization', async () => {
      const holiday = { id: 'hol-1', organization_id: 'org-1', name: 'Diwali' };
      holidayRepo.findOne.mockResolvedValueOnce(holiday);

      const result = await service.findOne(user, 'hol-1');
      expect(result).toEqual(holiday);
    });

    it('throws NotFoundException when holiday does not exist', async () => {
      holidayRepo.findOne.mockResolvedValueOnce(null);

      await expect(service.findOne(user, 'missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('throws NotFoundException when holiday belongs to a different organization', async () => {
      holidayRepo.findOne.mockResolvedValueOnce({
        id: 'hol-1',
        organization_id: 'org-other',
      });

      await expect(service.findOne(user, 'hol-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('update', () => {
    it('sets audit pre-value, updates holiday, and re-indexes in search', async () => {
      const existing = {
        id: 'hol-1',
        organization_id: 'org-1',
        date: '2026-01-26',
        name: 'Republic Day',
        calendar: { status: Status.PENDING },
      };
      holidayRepo.findOne.mockResolvedValueOnce(existing);
      holidayRepo.update.mockResolvedValueOnce({
        ...existing,
        date: '2026-01-27',
        name: 'Updated Day',
      });

      const result = await service.update(user, 'hol-1', {
        date: '2026-01-27',
        name: 'Updated Day',
      });

      expect(auditContext.setPreValue).toHaveBeenCalledWith(existing);
      expect(holidayRepo.update).toHaveBeenCalledWith('hol-1', {
        date: '2026-01-27',
        name: 'Updated Day',
        modified_by: 'u-1',
      });
      expect(searchIndexingService.indexHoliday).toHaveBeenCalledWith(
        result,
        'ent-1',
        'org-1',
      );
    });

    it('throws BadRequestException when changing date on an ACTIVE calendar', async () => {
      holidayRepo.findOne.mockResolvedValueOnce({
        id: 'hol-1',
        organization_id: 'org-1',
        date: '2026-01-26',
        calendar: { status: Status.ACTIVE },
      });

      await expect(
        service.update(user, 'hol-1', { date: '2026-01-27' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(holidayRepo.update).not.toHaveBeenCalled();
    });

    it('allows updating name or keeping the same date on an ACTIVE calendar', async () => {
      const existing = {
        id: 'hol-1',
        organization_id: 'org-1',
        date: '2026-01-26',
        name: 'Old Name',
        calendar: { status: Status.ACTIVE },
      };
      holidayRepo.findOne.mockResolvedValueOnce(existing);
      holidayRepo.update.mockResolvedValueOnce({
        ...existing,
        name: 'New Name',
      });

      const result = await service.update(user, 'hol-1', {
        date: '2026-01-26',
        name: 'New Name',
      });

      expect(result.name).toBe('New Name');
      expect(holidayRepo.update).toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('reverses attendance sync, sets audit pre-value, soft-deletes, and removes from search', async () => {
      const existing = { id: 'hol-1', organization_id: 'org-1' };
      holidayRepo.findOne.mockResolvedValue(existing);

      await service.remove(user, 'hol-1');

      expect(auditContext.setPreValue).toHaveBeenCalledWith(existing);
      expect(materialization.reverseHolidaySync).toHaveBeenCalledWith('hol-1');
      expect(holidayRepo.softDelete).toHaveBeenCalledWith('hol-1', 'u-1');
      expect(searchIndexingService.removeHoliday).toHaveBeenCalledWith(
        'hol-1',
        'ent-1',
      );
    });

    it('continues soft-delete even if reverseHolidaySync fails', async () => {
      const existing = { id: 'hol-1', organization_id: 'org-1' };
      holidayRepo.findOne.mockResolvedValue(existing);
      materialization.reverseHolidaySync.mockRejectedValueOnce(
        new Error('reverse fail'),
      );

      await service.remove(user, 'hol-1');

      expect(holidayRepo.softDelete).toHaveBeenCalledWith('hol-1', 'u-1');
      expect(searchIndexingService.removeHoliday).toHaveBeenCalledWith(
        'hol-1',
        'ent-1',
      );
    });

    it('throws NotFoundException when holiday is missing or in another org', async () => {
      holidayRepo.findOne.mockResolvedValueOnce({
        id: 'hol-1',
        organization_id: 'org-other',
      });

      await expect(service.remove(user, 'hol-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(holidayRepo.softDelete).not.toHaveBeenCalled();
    });
  });

  describe('getMonthView', () => {
    it('throws NotFoundException when calendar is not in user org', async () => {
      calendarRepo.findOneByOrg.mockResolvedValueOnce(null);

      await expect(
        service.getMonthView(user, 'cal-1', 1, 2026),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('groups holidays by date for the requested month and year', async () => {
      holidayRepo.findByCalendar.mockResolvedValueOnce([
        {
          id: 'hol-1',
          name: 'Republic Day',
          date: '2026-01-26',
          type: HolidayType.PUBLIC,
          color: '#FF0000',
        },
      ]);

      const view = await service.getMonthView(user, 'cal-1', 1, 2026);

      expect(holidayRepo.findByCalendar).toHaveBeenCalledWith('cal-1', {
        month: 1,
      });
      expect(view).toEqual({
        month: 1,
        year: 2026,
        days: [
          {
            date: '2026-01-26',
            holidays: [
              {
                id: 'hol-1',
                name: 'Republic Day',
                type: HolidayType.PUBLIC,
                color: '#FF0000',
              },
            ],
          },
        ],
      });
    });
  });

  describe('getEmployeeHolidays', () => {
    it('separates upcoming and all holidays with weekday formatting', async () => {
      const pastDate = '2020-01-01';
      const futureDate = '2099-12-25';
      holidayRepo.findByOrgAndYear.mockResolvedValueOnce([
        {
          id: 'h-past',
          name: 'Past Day',
          date: pastDate,
          type: HolidayType.PUBLIC,
        },
        {
          id: 'h-fut',
          name: 'Future Day',
          date: futureDate,
          type: HolidayType.COMPANY,
        },
      ]);

      const res = await service.getEmployeeHolidays(user, 2026);

      expect(holidayRepo.findByOrgAndYear).toHaveBeenCalledWith('org-1', 2026);
      expect(res.all).toHaveLength(2);
      expect(res.upcoming).toHaveLength(1);
      expect(res.upcoming[0]).toEqual({
        id: 'h-fut',
        name: 'Future Day',
        date: futureDate,
        day: new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(
          new Date(futureDate),
        ),
        type: HolidayType.COMPANY,
      });
    });
  });
});
