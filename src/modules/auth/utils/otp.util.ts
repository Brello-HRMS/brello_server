import { randomInt } from 'crypto';

const OTP_LENGTH = 6;

export function generateOtp(): string {
  const min = Math.pow(10, OTP_LENGTH - 1);
  const max = Math.pow(10, OTP_LENGTH);
  return randomInt(min, max).toString();
}
