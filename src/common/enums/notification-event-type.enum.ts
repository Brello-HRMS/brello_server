export enum NotificationEventType {
  // Leave
  LEAVE_SUBMITTED = 'leave.submitted',
  LEAVE_APPROVED = 'leave.approved',
  LEAVE_REJECTED = 'leave.rejected',
  LEAVE_CANCELLED = 'leave.cancelled',
  LEAVE_BALANCE_ADJUSTED = 'leave.balance_adjusted',

  // Reimbursement
  REIMBURSEMENT_SUBMITTED = 'reimbursement.submitted',
  REIMBURSEMENT_APPROVED = 'reimbursement.approved',
  REIMBURSEMENT_REJECTED = 'reimbursement.rejected',
  REIMBURSEMENT_PAID = 'reimbursement.paid',

  // Attendance
  ATTENDANCE_AUTO_CHECKOUT = 'attendance.auto_checkout',
  ATTENDANCE_CORRECTION_SUBMITTED = 'attendance.correction.submitted',
  ATTENDANCE_CORRECTION_APPROVED = 'attendance.correction.approved',
  ATTENDANCE_CORRECTION_REJECTED = 'attendance.correction.rejected',
  ATTENDANCE_REMOTE_SUBMITTED = 'attendance.remote.submitted',
  ATTENDANCE_REMOTE_APPROVED = 'attendance.remote.approved',
  ATTENDANCE_REMOTE_REJECTED = 'attendance.remote.rejected',

  // Payroll
  PAYROLL_REMINDER = 'payroll.reminder',
  PAYROLL_LOCKED = 'payroll.locked',
  PAYROLL_AUTO_RUN = 'payroll.auto_run',
  PAYROLL_SALARY_REVISED = 'payroll.salary_revised',

  // Employee
  EMPLOYEE_INVITED = 'employee.invited',
  EMPLOYEE_ACTIVATED = 'employee.activated',
  EMPLOYEE_UPDATED = 'employee.updated',
  EMPLOYEE_OFFBOARDING_INITIATED = 'employee.offboarding_initiated',
  EMPLOYEE_OFFBOARDING_CANCELLED = 'employee.offboarding_cancelled',

  // Billing
  BILLING_TRIAL_REMINDER = 'billing.trial_reminder',
  BILLING_PLAN_EXPIRY_REMINDER = 'billing.plan_expiry_reminder',
  BILLING_INVOICE_SENT = 'billing.invoice_sent',
  BILLING_INVOICE_OVERDUE = 'billing.invoice_overdue',
  BILLING_PAYMENT_SUCCESS = 'billing.payment_success',
  BILLING_PAYMENT_FAILED = 'billing.payment_failed',
  BILLING_PLAN_CHANGE_SCHEDULED = 'billing.plan_change_scheduled',
  BILLING_PLAN_CHANGE_CANCELLED = 'billing.plan_change_cancelled',
  BILLING_SUBSCRIPTION_CANCELLED = 'billing.subscription_cancelled',
  BILLING_SUBSCRIPTION_EXPIRED = 'billing.subscription_expired',
  BILLING_GRACE_PERIOD = 'billing.grace_period',

  // Auth — always enabled, cannot be turned off by users
  AUTH_OTP = 'auth.otp',

  // Letter Management
  LETTER_ISSUED = 'letter.issued',
  LETTER_VIEWED = 'letter.viewed',
  LETTER_ACKNOWLEDGED = 'letter.acknowledged',

  // Feedback
  FEEDBACK_SUBMITTED = 'feedback.submitted',
  FEEDBACK_STATUS_UPDATED = 'feedback.status_updated',
  FEEDBACK_REPLIED = 'feedback.replied',

  // Offer Management (HR-facing)
  OFFER_VIEWED = 'offer.viewed',
  OFFER_ACCEPTED = 'offer.accepted',
  OFFER_REJECTED = 'offer.rejected',
  OFFER_CHANGE_REQUESTED = 'offer.change_requested',
  OFFER_EXPIRED = 'offer.expired',
  OFFER_EMPLOYEE_SYNCED = 'offer.employee_synced',
  OFFER_APPROVAL_PENDING = 'offer.approval_pending',
  OFFER_APPROVAL_COMPLETED = 'offer.approval_completed',

  // Offer Management (Candidate-facing)
  OFFER_SENT = 'offer.sent',
  OFFER_REMINDER = 'offer.reminder',
  OFFER_UPDATED = 'offer.updated',
  OFFER_WITHDRAWN = 'offer.withdrawn',

  // Announcements
  ANNOUNCEMENT_PUBLISHED = 'announcement.published',

  // Work (project management)
  WORK_TASK_ASSIGNED = 'work.task_assigned',
  WORK_MENTIONED = 'work.mentioned',
  WORK_STATUS_CHANGED = 'work.status_changed',
  WORK_TASK_UNASSIGNED = 'work.task_unassigned',
  WORK_COMMENT_ADDED = 'work.comment_added',
  WORK_TASK_UPDATED = 'work.task_updated',
  WORK_TASK_DELETED = 'work.task_deleted',
  WORK_SPRINT_STARTED = 'work.sprint_started',
  WORK_SPRINT_COMPLETED = 'work.sprint_completed',
  WORK_INTAKE_RECEIVED = 'work.intake_received',
  WORK_DUE_REMINDER = 'work.due_reminder',
}
