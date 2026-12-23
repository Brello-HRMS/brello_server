/**
 * What an attendance correction request asks to fix.
 *
 * AUTO_CHECKOUT is the original flow: the employee disputes the time the
 * auto-checkout engine closed their session at. The other types are "fix this
 * day" requests that can target any past day, with or without a record.
 */
export enum CorrectionType {
  AUTO_CHECKOUT = 'AUTO_CHECKOUT',
  MISSED_CHECK_IN = 'MISSED_CHECK_IN',
  MISSED_CHECK_OUT = 'MISSED_CHECK_OUT',
  WRONG_TIME = 'WRONG_TIME',
  ABSENT = 'ABSENT',
}
