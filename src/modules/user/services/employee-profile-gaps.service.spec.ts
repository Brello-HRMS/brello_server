import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { EmployeeService } from './employee.service';
import { Status } from '../../../common/enums';
import { EmergencyRelation, WorkLocation } from '../enums/user.enum';
import { ListingHelper } from '../../../common/utils/listing.helper';

/**
 * Manager clearing, employment date, emergency contact edit/remove, admin
 * removal of documents/assets, soft-deleted sub-records and the location
 * filter on the employee list.
 */
describe('EmployeeService — profile editing gaps', () => {
  let service: EmployeeService;
  let userRepository: any;
  let profileRepository: any;
  let assetsRepository: any;
  let emergencyRepository: any;
  let documentRepository: any;
  let notificationService: any;

  const employee = {
    id: 'u-1',
    first_name: 'Asha',
    last_name: 'Rao',
    email: 'asha@brello.io',
    organization_id: 'org-1',
    user_profile_id: 'prof-1',
    reports_to_id: 'mgr-1',
  };

  beforeEach(() => {
    userRepository = {
      findById: jest.fn().mockResolvedValue(employee),
      update: jest.fn().mockResolvedValue(employee),
    };
    profileRepository = {
      findByUserId: jest.fn().mockResolvedValue({ id: 'prof-1' }),
      update: jest.fn().mockResolvedValue({}),
    };
    assetsRepository = {
      findById: jest.fn(),
      softDelete: jest.fn().mockResolvedValue(true),
    };
    emergencyRepository = {
      findById: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
      softDelete: jest.fn().mockResolvedValue(true),
    };
    documentRepository = {
      findById: jest.fn(),
      softDelete: jest.fn().mockResolvedValue(true),
    };
    notificationService = {
      broadcastAllChannels: jest.fn().mockResolvedValue(undefined),
      getFrontendUrl: jest.fn().mockReturnValue('https://app'),
    };

    service = new EmployeeService(
      { getRepository: jest.fn(() => ({ find: jest.fn() })) } as any,
      userRepository,
      profileRepository,
      {} as any,
      {} as any,
      assetsRepository,
      {} as any,
      {} as any,
      emergencyRepository,
      documentRepository,
      {} as any,
      { save: jest.fn().mockResolvedValue({}) } as any,
      { indexEmployee: jest.fn() } as any,
      { buildViewUrl: jest.fn(() => '/view') } as any,
      notificationService,
      { get: jest.fn() } as any,
      { log: jest.fn() } as any,
      { setPreValue: jest.fn() } as any,
      {} as any,
    );
  });

  describe('updateEmploymentDetails', () => {
    it('clears the reporting manager when reportsTo is null', async () => {
      await service.updateEmploymentDetails('u-1', { reportsTo: null }, 'a-1');
      expect(userRepository.update).toHaveBeenCalledWith('u-1', {
        reports_to_id: null,
      });
    });

    it('leaves the manager alone when reportsTo is omitted', async () => {
      await service.updateEmploymentDetails(
        'u-1',
        { departmentId: '11111111-1111-4111-8111-111111111111' },
        'a-1',
      );
      expect(userRepository.update.mock.calls[0][1]).not.toHaveProperty(
        'reports_to_id',
      );
    });

    it('rejects making an employee their own manager', async () => {
      await expect(
        service.updateEmploymentDetails('u-1', { reportsTo: 'u-1' }, 'a-1'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(userRepository.update).not.toHaveBeenCalled();
    });

    it('persists employmentDate separately from joiningDate', async () => {
      await service.updateEmploymentDetails(
        'u-1',
        { joiningDate: '2026-01-05', employmentDate: '2026-02-01' },
        'a-1',
      );
      expect(profileRepository.update).toHaveBeenCalledWith(
        'prof-1',
        expect.objectContaining({
          joining_date: new Date('2026-01-05'),
          employment_date: new Date('2026-02-01'),
        }),
      );
    });
  });

  describe('emergency contacts', () => {
    it('edits only the fields sent', async () => {
      emergencyRepository.findById.mockResolvedValueOnce({
        id: 'ec-1',
        user_profile_id: 'prof-1',
      });
      await service.editEmergencyContact('u-1', 'ec-1', {
        phone: '+919876543210',
        relation: EmergencyRelation.RELATIVE,
      });
      expect(emergencyRepository.update).toHaveBeenCalledWith('ec-1', {
        phone: '+919876543210',
        relation: EmergencyRelation.RELATIVE,
      });
    });

    it("refuses to edit or remove someone else's contact", async () => {
      emergencyRepository.findById.mockResolvedValue({
        id: 'ec-9',
        user_profile_id: 'prof-other',
      });
      await expect(
        service.editEmergencyContact('u-1', 'ec-9', { name: 'X' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.deleteEmergencyContact('u-1', 'ec-9'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(emergencyRepository.softDelete).not.toHaveBeenCalled();
    });

    it('soft-deletes an own contact and 404s on a missing one', async () => {
      emergencyRepository.findById.mockResolvedValueOnce({
        id: 'ec-1',
        user_profile_id: 'prof-1',
      });
      await service.deleteEmergencyContact('u-1', 'ec-1');
      expect(emergencyRepository.softDelete).toHaveBeenCalledWith('ec-1');

      emergencyRepository.findById.mockResolvedValueOnce(null);
      await expect(
        service.deleteEmergencyContact('u-1', 'ec-x'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('admin removal of documents and assets', () => {
    it("removes an employee's asset but not one on another profile", async () => {
      assetsRepository.findById.mockResolvedValueOnce({
        id: 'as-1',
        user_profile_id: 'prof-1',
      });
      await service.deleteAsset('u-1', 'as-1');
      expect(assetsRepository.softDelete).toHaveBeenCalledWith('as-1');

      assetsRepository.findById.mockResolvedValueOnce({
        id: 'as-2',
        user_profile_id: 'prof-other',
      });
      await expect(service.deleteAsset('u-1', 'as-2')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it("removes an employee's document", async () => {
      documentRepository.findById.mockResolvedValueOnce({
        id: 'ud-1',
        user_profile_id: 'prof-1',
      });
      await service.removeDocument('u-1', 'ud-1');
      expect(documentRepository.softDelete).toHaveBeenCalledWith('ud-1');
    });
  });

  it('leaves soft-deleted sub-records out of the profile aggregate', async () => {
    profileRepository.findByUserId.mockResolvedValueOnce({
      id: 'prof-1',
      educations: [
        { id: 'e-1', status: Status.ACTIVE },
        { id: 'e-2', status: Status.DELETED },
      ],
      experiences: [{ id: 'x-1', status: Status.DELETED }],
      assets: [{ id: 'a-1', status: Status.ACTIVE }],
      documents: [{ id: 'd-1', status: Status.DELETED }],
      emergency_contacts: [
        { id: 'c-1', status: Status.DELETED },
        { id: 'c-2', status: Status.ACTIVE },
      ],
    });

    const agg = await service.getEmployeeAggregate('u-1');
    expect(agg.education.map((e: any) => e.id)).toEqual(['e-1']);
    expect(agg.experience).toEqual([]);
    expect(agg.assets.map((a: any) => a.id)).toEqual(['a-1']);
    expect(agg.documents).toEqual([]);
    expect(agg.emergencyContact.map((c: any) => c.id)).toEqual(['c-2']);
  });

  it('filters the employee list by work location and returns it', async () => {
    const qb = { andWhere: jest.fn().mockReturnThis() };
    userRepository.getListingQueryBuilder = jest.fn(() => qb);
    const applySpy = jest.spyOn(ListingHelper, 'apply').mockResolvedValue({
      data: [
        {
          id: 'u-1',
          first_name: 'Asha',
          status: Status.ACTIVE,
          user_profile: { work_location: WorkLocation.REMOTE },
        },
      ],
      meta: {},
    } as any);

    const res = await service.listEmployees(
      { userId: 'a-1', organizationId: 'org-1' } as any,
      { workLocation: WorkLocation.REMOTE } as any,
    );

    expect(qb.andWhere).toHaveBeenCalledWith(
      'profile.work_location = :workLocation',
      { workLocation: WorkLocation.REMOTE },
    );
    expect(res.data[0].workLocation).toBe(WorkLocation.REMOTE);
    applySpy.mockRestore();
  });
});
