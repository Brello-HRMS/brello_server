export enum ReimbursementStatus {
  PENDING = 'Pending',
  APPROVED = 'Approved',
  REJECTED = 'Rejected',
}

/** Optional expense category on a claim. */
export enum ReimbursementCategory {
  TRAVEL = 'TRAVEL',
  FOOD = 'FOOD',
  ACCOMMODATION = 'ACCOMMODATION',
  OFFICE_SUPPLIES = 'OFFICE_SUPPLIES',
  INTERNET_PHONE = 'INTERNET_PHONE',
  OTHER = 'OTHER',
}

export enum AuditAction {
  CREATED = 'Created',
  UPDATED = 'Updated',
  APPROVED = 'Approved',
  REJECTED = 'Rejected',
  PAID = 'Paid',
  DELETED = 'Deleted',
}
