const VERIFIED_EMAILS = new Set([
  'alanvwrk@gmail.com',
  'alanvictorsms@gmail.com',
  'melainevictor10@gmail.com',
  'dosanjosdavi016@gmail.com',
]);

export function isVerifiedAccount(email?: string | null): boolean {
  return Boolean(email && VERIFIED_EMAILS.has(email.trim().toLowerCase()));
}
