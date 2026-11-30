export const STORE_NAME = 'Omran play store';
export const ADMIN_EMAIL = 'mahmoudomran324@gmail.com';

export const LEGACY_DEMO_APP_IDS = new Set<string>([
  'app-atlas-tasks',
  'app-qalam-docs',
  'app-sada-audio',
  'app-nabd-finance',
  'app-bayan-learn',
  'app-mirat-camera',
]);

export function isAdminEmail(email?: string | null): boolean {
  return typeof email === 'string' && email.trim().toLowerCase() === ADMIN_EMAIL;
}

export function isAdminUser(user?: { email?: string | null; isAdmin?: boolean } | null): boolean {
  return Boolean(user && (user.isAdmin || isAdminEmail(user.email)));
}
