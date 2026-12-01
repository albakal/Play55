export const STORE_NAME = 'Omran play store';
export const ADMIN_EMAIL = 'mahmoudomran324@gmail.com';
export const GITHUB_LINKED_EMAIL = 'omranyehya210@gmail.com';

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

export function isGitHubStoreOwnerEmail(email?: string | null): boolean {
  return typeof email === 'string' && email.trim().toLowerCase() === GITHUB_LINKED_EMAIL;
}

export function isAdminUser(
  user?: {
    email?: string | null;
    isAdmin?: boolean;
    provider?: string | null;
    githubEmail?: string | null;
  } | null
): boolean {
  return Boolean(
    user &&
      (user.isAdmin ||
        isAdminEmail(user.email) ||
        (user.provider === 'github' && isGitHubStoreOwnerEmail(user.email)) ||
        isGitHubStoreOwnerEmail(user.githubEmail))
  );
}

