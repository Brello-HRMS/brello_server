jest.mock('@react-email/render', () => ({
  render: async (el: any) =>
    require('react-dom/server').renderToStaticMarkup(el),
}));

import { NotificationService } from './notification.service';
import { EmailNotificationService } from './email-notification.service';
import { NotificationType } from '../../../common/enums/notification-type.enum';
import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';

describe('NotificationService & EmailNotificationService', () => {
  let emailQueue: any;
  let inAppQueue: any;
  let pushQueue: any;
  let prefRepo: any;
  let userRepo: any;
  let userRoleMapRepo: any;
  let configService: any;
  let service: NotificationService;

  beforeEach(() => {
    const queue = () => ({
      add: jest.fn(async () => undefined),
      addBulk: jest.fn(async () => undefined),
    });
    emailQueue = queue();
    inAppQueue = queue();
    pushQueue = queue();
    prefRepo = {
      findPreference: jest.fn(async () => null),
      findDisabled: jest.fn(async () => new Set<string>()),
    };
    userRepo = {
      findOne: jest.fn(async ({ where }: any) => {
        if (where.id === 'u-emp') {
          return {
            id: 'u-emp',
            email: 'emp@acme.com',
            organization_id: 'org-1',
            first_name: 'Jane',
            last_name: 'Doe',
            reports_to_id: 'u-mgr',
          };
        }
        if (where.id === 'u-mgr') {
          return {
            id: 'u-mgr',
            email: 'mgr@acme.com',
            organization_id: 'org-1',
            first_name: 'Bob',
            last_name: 'Manager',
            reports_to_id: null,
          };
        }
        return null;
      }),
    };
    const qb = {
      innerJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawMany: jest.fn(async () => [
        { userId: 'u-mgr', email: 'mgr@acme.com' },
        { userId: 'u-hr', email: 'hr@acme.com' },
      ]),
    };
    userRoleMapRepo = { createQueryBuilder: jest.fn(() => qb) };
    configService = { get: jest.fn(() => 'http://localhost:5173') };

    service = new NotificationService(
      emailQueue,
      inAppQueue,
      pushQueue,
      prefRepo,
      userRepo,
      userRoleMapRepo,
      configService,
    );
  });

  it('broadcastAllChannels auto-resolves target_email and organization_id from user_id and enqueues all 3 channels', async () => {
    await service.broadcastAllChannels({
      user_id: 'u-emp',
      title: 'Leave Approved',
      message: 'Your leave was approved.',
      event_type: NotificationEventType.LEAVE_APPROVED,
    });

    expect(inAppQueue.add).toHaveBeenCalledTimes(1);
    expect(pushQueue.add).toHaveBeenCalledTimes(1);
    expect(emailQueue.add).toHaveBeenCalledWith(
      'send',
      expect.objectContaining({
        user_id: 'u-emp',
        target_email: 'emp@acme.com',
        organization_id: 'org-1',
        type: NotificationType.EMAIL,
      }),
      expect.anything(),
    );
  });

  it('broadcastAllChannels respects per-channel notification preferences and skips disabled EMAIL only', async () => {
    prefRepo.findPreference.mockImplementation(
      async (_uid: string, channel: NotificationType) =>
        channel === NotificationType.EMAIL ? { enabled: false } : null,
    );

    await service.broadcastAllChannels({
      user_id: 'u-emp',
      title: 'Leave Approved',
      message: 'Approved.',
      event_type: NotificationEventType.LEAVE_APPROVED,
    });

    expect(inAppQueue.add).toHaveBeenCalledTimes(1);
    expect(pushQueue.add).toHaveBeenCalledTimes(1);
    expect(emailQueue.add).not.toHaveBeenCalled();
  });

  it('notifyManagerAndOrgAdmins deduplicates reporting manager and org ADMIN users and excludes submitter', async () => {
    await service.notifyManagerAndOrgAdmins({
      employeeId: 'u-emp',
      organizationId: 'org-1',
      title: 'Leave submitted',
      message: 'Jane submitted leave.',
      event_type: NotificationEventType.LEAVE_SUBMITTED,
    });

    // u-mgr + u-hr = 2 recipients -> 2 emails
    // One bulk add per channel, one job per recipient
    expect(emailQueue.addBulk).toHaveBeenCalledTimes(1);
    const emailedAddresses = emailQueue.addBulk.mock.calls[0][0].map(
      (j: any) => j.data.target_email,
    );
    expect(emailedAddresses).toHaveLength(2);
    expect(emailedAddresses).toEqual(
      expect.arrayContaining(['mgr@acme.com', 'hr@acme.com']),
    );
  });

  it('notifyOrgAdmins broadcasts to all active org ADMIN users', async () => {
    await service.notifyOrgAdmins({
      organizationId: 'org-1',
      title: 'Payroll Reminder',
      message: 'Resolve pending approvals.',
      event_type: NotificationEventType.PAYROLL_REMINDER,
    });

    // One bulk add per channel, one job per recipient
    expect(emailQueue.addBulk).toHaveBeenCalledTimes(1);
    const emailedAddresses = emailQueue.addBulk.mock.calls[0][0].map(
      (j: any) => j.data.target_email,
    );
    expect(emailedAddresses).toHaveLength(2);
    expect(emailedAddresses).toEqual(
      expect.arrayContaining(['mgr@acme.com', 'hr@acme.com']),
    );
  });

  it('admin fan-out applies preferences from one batched lookup', async () => {
    prefRepo.findDisabled.mockResolvedValue(new Set(['u-hr:EMAIL']));
    await service.notifyOrgAdmins({
      organizationId: 'org-1',
      title: 'Payroll Reminder',
      message: 'Resolve pending approvals.',
      event_type: NotificationEventType.PAYROLL_REMINDER,
    });
    expect(prefRepo.findDisabled).toHaveBeenCalledTimes(1);
    expect(prefRepo.findPreference).not.toHaveBeenCalled();
    const emails = emailQueue.addBulk.mock.calls[0][0].map(
      (j: any) => j.data.user_id,
    );
    expect(emails).toEqual(['u-mgr']);
    expect(inAppQueue.addBulk.mock.calls[0][0]).toHaveLength(2);
  });

  it('admin notices are queued as one fan-out job when the queue exists', async () => {
    const fanoutQueue = { add: jest.fn(async () => undefined) };
    const queued = new NotificationService(
      emailQueue,
      inAppQueue,
      pushQueue,
      prefRepo,
      userRepo,
      userRoleMapRepo,
      configService,
      fanoutQueue as any,
    );
    await queued.notifyOrgAdmins({
      organizationId: 'org-1',
      title: 'Payroll Reminder',
      message: 'Resolve pending approvals.',
    });
    expect(fanoutQueue.add).toHaveBeenCalledWith(
      'ORG_ADMINS',
      expect.objectContaining({ kind: 'ORG_ADMINS' }),
      expect.anything(),
    );
    expect(emailQueue.addBulk).not.toHaveBeenCalled();
    expect(userRoleMapRepo.createQueryBuilder).not.toHaveBeenCalled();
  });

  it('EmailNotificationService renders branded NotificationEmail HTML for non-specialized templates', async () => {
    const emailService = new EmailNotificationService(
      { get: jest.fn((_k: string, def?: any) => def ?? '') } as any,
      { sendForOrganization: jest.fn(async () => true) } as any,
    );

    const html = await (emailService as any).renderTemplate({
      title: 'Leave Request Approved',
      message: 'Your leave has been approved.',
      type: NotificationType.EMAIL,
      target_email: 'emp@acme.com',
      metadata: {
        category: 'Leave Request',
        greeting: 'Hi Jane,',
        details: [{ label: 'Duration', value: '2 day(s)' }],
        highlightText: 'Approver note: Enjoy your break',
        highlightTone: 'success',
        ctaLabel: 'View My Leaves',
        ctaUrl: 'http://localhost:5173/leave/me',
      },
    });

    expect(html).toContain('Leave Request Approved');
    expect(html).toContain('Brello');
    expect(html).toContain('Hi Jane,');
    expect(html).toContain('Duration');
    expect(html).toContain('Approver note: Enjoy your break');
    expect(html).toContain('http://localhost:5173/leave/me');
  });
});
