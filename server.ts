import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import JSZip from 'jszip';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import type {
  AppCategory,
  AppVersionRecord,
  ReviewItem,
  ShortLinkRecord,
  StoreApp,
} from './src/types.ts';
import {
  ADMIN_EMAIL,
  LEGACY_DEMO_APP_IDS,
  STORE_NAME,
} from './src/config/storeConfig.ts';
import {
  inspectApkSignatureDetails,
  signUnsignedApkBuffer,
} from './server/apkSigner.ts';
import {
  assertPublicHttpsUrlSafe,
  createGithubServerSession,
  deleteGithubServerSession,
  exchangeGithubOAuthCode,
  fetchGithubProfileWithRepos,
  getGithubServerSession,
  GITHUB_COOKIE_NAME,
  GITHUB_DEFAULT_REPO,
  GITHUB_TARGET_EMAIL,
  isAllowedOAuthOrigin,
  normalizeGithubRepoSlug,
  signGithubOAuthState,
  streamExternalApkSafely,
  uploadApkBufferToGithubRelease,
  verifyGithubOAuthState,
} from './server/githubService.ts';
import { sanitizePublicHttpsApkUrl } from './src/utils/urlValidation.ts';

const ROOT_DIR = process.cwd();
const DATA_DIR = path.join(ROOT_DIR, 'data');
const STORE_FILE = path.join(DATA_DIR, 'store.json');
const UPLOADS_DIR = path.join(ROOT_DIR, 'uploads');
const PUBLIC_UPLOADS_DIR = path.join(ROOT_DIR, 'public/uploads');
const APKS_DIR = path.join(UPLOADS_DIR, 'apks');
const ICONS_DIR = path.join(UPLOADS_DIR, 'icons');
const SCREENSHOTS_DIR = path.join(UPLOADS_DIR, 'screenshots');
const PUBLIC_ICONS_DIR = path.join(PUBLIC_UPLOADS_DIR, 'icons');
const PUBLIC_SCREENSHOTS_DIR = path.join(PUBLIC_UPLOADS_DIR, 'screenshots');

for (const dir of [
  DATA_DIR,
  UPLOADS_DIR,
  PUBLIC_UPLOADS_DIR,
  APKS_DIR,
  ICONS_DIR,
  SCREENSHOTS_DIR,
  PUBLIC_ICONS_DIR,
  PUBLIC_SCREENSHOTS_DIR,
]) {
  fs.mkdirSync(dir, { recursive: true });
}

function mirrorUploadToPublic(sourcePath: string, subfolder: 'icons' | 'screenshots', filename: string): void {
  const destDir = subfolder === 'icons' ? PUBLIC_ICONS_DIR : PUBLIC_SCREENSHOTS_DIR;
  const destPath = path.join(destDir, path.basename(filename));
  fs.promises.copyFile(sourcePath, destPath).catch(() => {});
}

function scoreServerIconPath(entryPath: string, sizeBytes = 4096): number {
  const lower = entryPath.toLowerCase();
  if (
    lower.endsWith('.9.png') ||
    lower.includes('abc_') ||
    lower.includes('notification') ||
    lower.includes('ic_stat') ||
    lower.includes('ic_menu') ||
    lower.includes('btn_') ||
    lower.includes('common_google') ||
    lower.includes('design_') ||
    lower.includes('mtrl_') ||
    lower.includes('ic_launcher_background')
  ) {
    return -1;
  }
  let score = 0;
  if (lower.includes('ic_launcher.png') || lower.includes('ic_launcher.webp')) score += 150;
  else if (lower.includes('ic_launcher_round')) score += 125;
  else if (lower.includes('ic_launcher_foreground')) score += 118;
  else if (lower.includes('ic_launcher')) score += 105;
  else if (lower.includes('launcher_icon') || lower.includes('app_icon') || lower.includes('appicon')) score += 95;
  else if (/\/(icon|ic_app|logo|launcher)\.(png|webp|jpg|jpeg)$/.test(lower)) score += 85;
  else if (lower.includes('mipmap')) score += 50;
  else if (lower.includes('icon')) score += 30;
  else return -1;

  if (lower.includes('xxxhdpi')) score += 60;
  else if (lower.includes('xxhdpi')) score += 50;
  else if (lower.includes('xhdpi')) score += 40;
  else if (lower.includes('hdpi')) score += 30;
  else if (lower.includes('mdpi')) score += 20;

  if (lower.endsWith('.png')) score += 10;
  else if (lower.endsWith('.webp')) score += 8;

  return score + Math.min(sizeBytes / 1024, 40);
}

async function extractBestIconFromApkBuffer(apkBuffer: Buffer): Promise<string | null> {
  try {
    const zip = await JSZip.loadAsync(apkBuffer);
    const candidates = Object.values(zip.files).filter(
      (entry) =>
        !entry.dir &&
        /\.(png|webp|jpg|jpeg)$/i.test(entry.name) &&
        scoreServerIconPath(entry.name) >= 0
    );
    let bestEntry: JSZip.JSZipObject | null = null;
    let bestBuf: Buffer | null = null;
    let bestScore = -1;
    for (const entry of candidates) {
      const buf = await entry.async('nodebuffer');
      if (buf.byteLength <= 80) continue;
      const sc = scoreServerIconPath(entry.name, buf.byteLength);
      if (sc > bestScore) {
        bestScore = sc;
        bestEntry = entry;
        bestBuf = buf;
      }
    }
    if (bestEntry && bestBuf) {
      const ext = path.extname(bestEntry.name).toLowerCase() || '.png';
      const iconName = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`;
      const iconPath = path.join(ICONS_DIR, iconName);
      await fs.promises.writeFile(iconPath, bestBuf);
      mirrorUploadToPublic(iconPath, 'icons', iconName);
      return `./uploads/icons/${iconName}`;
    }
  } catch {
    // Ignore extraction failure
  }
  return null;
}

interface FirebaseAppletConfig {
  projectId?: string;
}

function getFirebaseProjectId(): string {
  const cfgPath = path.join(ROOT_DIR, 'firebase-applet-config.json');
  if (fs.existsSync(cfgPath)) {
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as FirebaseAppletConfig;
    if (raw.projectId && raw.projectId !== 'remixed-project-id') {
      return raw.projectId;
    }
  }
  return '';
}

const firebaseProjectId = getFirebaseProjectId();
const adminApp = firebaseProjectId
  ? getApps().length
    ? getApp()
    : initializeApp({ projectId: firebaseProjectId })
  : null;
const adminAuth = adminApp ? getAdminAuth(adminApp) : null;

const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

interface StoredUser {
  uid: string;
  displayName: string;
  email: string;
  salt: string;
  passwordHash: string;
  createdAt: string;
}

function loadUsers(): StoredUser[] {
  if (!fs.existsSync(USERS_FILE)) {
    fs.writeFileSync(USERS_FILE, '[]', 'utf8');
    return [];
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
    return Array.isArray(parsed) ? (parsed as StoredUser[]) : [];
  } catch {
    return [];
  }
}

let userWriteQueue = Promise.resolve();
function saveUsers(usersList: StoredUser[]): Promise<void> {
  userWriteQueue = userWriteQueue.then(async () => {
    const tmp = `${USERS_FILE}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(usersList, null, 2), 'utf8');
    await fs.promises.rename(tmp, USERS_FILE);
  });
  return userWriteQueue;
}

let usersDb = loadUsers();

const EFFECTIVE_ADMIN_EMAIL = (process.env.ADMIN_EMAIL || ADMIN_EMAIL).trim().toLowerCase();

function isServerAdminEmail(email?: string | null): boolean {
  return typeof email === 'string' && email.trim().toLowerCase() === EFFECTIVE_ADMIN_EMAIL;
}

function verifyEnvAdminPassword(password: string): boolean {
  const envPassword = process.env.ADMIN_PASSWORD;
  if (!envPassword || !password) return false;
  const expectedDigest = crypto.createHash('sha256').update(envPassword, 'utf8').digest();
  const providedDigest = crypto.createHash('sha256').update(password, 'utf8').digest();
  return crypto.timingSafeEqual(expectedDigest, providedDigest);
}

function hashPassword(password: string): { salt: string; hash: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

const SESSION_COOKIE_NAME = 'play55_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

interface CustomTokenPayload {
  uid: string;
  email: string;
  name: string;
  exp: number;
}

function signSessionToken(user: StoredUser): string {
  const payload: CustomTokenPayload = {
    uid: user.uid,
    email: user.email,
    name: user.displayName,
    exp: Date.now() + SESSION_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `dev1.${encoded}.${sig}`;
}

function verifySessionToken(token: string): VerifiedDeveloper | null {
  if (!token.startsWith('dev1.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as CustomTokenPayload;
    if (!payload.uid || !payload.email || typeof payload.exp !== 'number' || payload.exp < Date.now()) {
      return null;
    }
    return {
      uid: payload.uid,
      email: payload.email,
      name: payload.name || '',
      provider: 'manual',
    };
  } catch {
    return null;
  }
}

function parseCookies(req: express.Request): Record<string, string> {
  const raw = req.headers.cookie || '';
  const out: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function isHttpsRequest(req: express.Request): boolean {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return req.secure || forwardedProto === 'https';
}

function setSessionCookie(res: express.Response, req: express.Request, token: string): void {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${maxAgeSec}`,
    'HttpOnly',
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res: express.Response, req: express.Request): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function setGithubCookie(res: express.Response, req: express.Request, cookieValue: string): void {
  const maxAgeSec = 7 * 24 * 60 * 60;
  const parts = [
    `${GITHUB_COOKIE_NAME}=${encodeURIComponent(cookieValue)}`,
    'Path=/',
    `Max-Age=${maxAgeSec}`,
    'HttpOnly',
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.append('Set-Cookie', parts.join('; '));
}

function clearGithubCookie(res: express.Response, req: express.Request): void {
  const parts = [
    `${GITHUB_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.append('Set-Cookie', parts.join('; '));
}

function resolveRequestAppOrigin(req: express.Request): string {
  const envUrl = (process.env.APP_URL || '').trim();
  if (envUrl && /^https?:\/\//i.test(envUrl)) {
    try {
      return new URL(envUrl).origin;
    } catch {
      // Fall back to request host headers
    }
  }
  const proto = isHttpsRequest(req) ? 'https' : 'http';
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000')
    .split(',')[0]
    .trim();
  return `${proto}://${host}`;
}

function hasSafeCookieMutationOrigin(req: express.Request): boolean {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    return true;
  }
  const customHeader = String(req.headers['x-requested-with'] || '');
  if (customHeader === 'Play55' || customHeader === 'OmranPlayStore' || customHeader === 'XMLHttpRequest') {
    return true;
  }
  const origin = req.headers.origin;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (origin && host) {
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  return false;
}

interface VerifiedDeveloper {
  uid: string;
  email: string;
  name: string;
  provider: 'manual' | 'google';
}

async function verifyDeveloperRequest(req: express.Request): Promise<VerifiedDeveloper | null> {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) {
      if (token.startsWith('dev1.')) {
        return verifySessionToken(token);
      }
      if (adminAuth) {
        try {
          const decoded = await adminAuth.verifyIdToken(token);
          return {
            uid: decoded.uid,
            email: decoded.email || '',
            name: typeof decoded.name === 'string' ? decoded.name : '',
            provider: 'google',
          };
        } catch {
          // Fall through to cookie check
        }
      }
    }
  }

  const cookies = parseCookies(req);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (!cookieToken || !cookieToken.startsWith('dev1.')) {
    return null;
  }
  if (!hasSafeCookieMutationOrigin(req)) {
    return null;
  }
  return verifySessionToken(cookieToken);
}

interface ApkInspectionResult {
  valid: boolean;
  isBinaryManifest: boolean;
  isSignedApk: boolean;
  signatureScheme?: string;
  signerCertSha256?: string;
  sha256: string;
  error?: string;
}

async function inspectApkBuffer(buffer: Buffer): Promise<ApkInspectionResult> {
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  if (buffer.byteLength < 22) {
    return { valid: false, isBinaryManifest: false, isSignedApk: false, sha256, error: 'ملف APK تالف أو فارغ' };
  }
  const hasZipMagic =
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07);
  if (!hasZipMagic) {
    return {
      valid: false,
      isBinaryManifest: false,
      isSignedApk: false,
      sha256,
      error: 'الملف المرفوع ليس حزمة APK صالحة بصيغة أندرويد',
    };
  }
  try {
    const zip = await JSZip.loadAsync(buffer);
    const manifest = zip.file('AndroidManifest.xml');
    if (!manifest) {
      return {
        valid: false,
        isBinaryManifest: false,
        isSignedApk: false,
        sha256,
        error: 'حزمة APK غير مكتملة (ملف AndroidManifest.xml مفقود)',
      };
    }
    const manifestBuf = await manifest.async('nodebuffer');
    const isBinaryManifest = manifestBuf.byteLength >= 4 && manifestBuf.readUInt16LE(0) === 0x0003;
    const sigDetails = await inspectApkSignatureDetails(buffer, zip);
    return {
      valid: true,
      isBinaryManifest,
      isSignedApk: sigDetails.isSignedApk,
      signatureScheme: sigDetails.signatureScheme,
      signerCertSha256: sigDetails.signerCertSha256,
      sha256,
    };
  } catch {
    return {
      valid: false,
      isBinaryManifest: false,
      isSignedApk: false,
      sha256,
      error: 'تعذر فك ضغط ملف APK؛ تأكد من عدم تلف الملف',
    };
  }
}

interface StoreDatabase {
  apps: StoreApp[];
  reviews: ReviewItem[];
  shortLinks?: ShortLinkRecord[];
}

function generateShortCodeForAppId(appId: string): string {
  const clean = appId.trim() || 'app';
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = (Math.imul(h2 ^ ch, 0x85ebca6b) + i) >>> 0;
  }
  const part1 = h1.toString(36).padStart(3, '0').slice(0, 3);
  const part2 = h2.toString(36).padStart(2, '0').slice(0, 2);
  return `o${part1}${part2}`.slice(0, 6);
}

function upsertServerShortLink(database: StoreDatabase, storeApp: StoreApp, overrideIcon?: string): ShortLinkRecord {
  if (!Array.isArray(database.shortLinks)) {
    database.shortLinks = [];
  }
  const code = storeApp.shortCode || generateShortCodeForAppId(storeApp.id);
  storeApp.shortCode = code;
  const now = new Date().toISOString();
  const existing = database.shortLinks.find((s) => s.code === code || s.appId === storeApp.id);
  const iconUrl = (overrideIcon && overrideIcon.trim()) || storeApp.iconUrl || './media/store/brand_nabd.svg';
  const previewImageUrl = storeApp.screenshots?.[0] || existing?.previewImageUrl;
  if (existing) {
    existing.code = code;
    existing.appId = storeApp.id;
    existing.appName = storeApp.name;
    existing.developer = storeApp.developer;
    existing.shortDescription = storeApp.shortDescription;
    existing.versionName = storeApp.versionName;
    existing.iconUrl = iconUrl;
    if (previewImageUrl) existing.previewImageUrl = previewImageUrl;
    existing.ownerUid = storeApp.ownerUid;
    existing.updatedAt = now;
    return existing;
  }
  const rec: ShortLinkRecord = {
    code,
    appId: storeApp.id,
    appName: storeApp.name,
    developer: storeApp.developer,
    shortDescription: storeApp.shortDescription,
    versionName: storeApp.versionName,
    iconUrl,
    ...(previewImageUrl ? { previewImageUrl } : {}),
    ownerUid: storeApp.ownerUid,
    createdAt: storeApp.createdAt || now,
    updatedAt: now,
  };
  database.shortLinks.unshift(rec);
  return rec;
}

function computeRatingStats(reviews: ReviewItem[]) {
  const dist = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  if (reviews.length === 0) {
    return { averageRating: 0, reviewCount: 0, ratingDistribution: dist };
  }
  let sum = 0;
  for (const r of reviews) {
    const clamped = Math.min(5, Math.max(1, Math.round(r.rating))) as 1 | 2 | 3 | 4 | 5;
    dist[clamped] += 1;
    sum += r.rating;
  }
  return {
    averageRating: Number((sum / reviews.length).toFixed(1)),
    reviewCount: reviews.length,
    ratingDistribution: dist,
  };
}

function buildInitialSeed(): StoreDatabase {
  return { apps: [], reviews: [], shortLinks: [] };
}

function loadStore(): StoreDatabase {
  if (!fs.existsSync(STORE_FILE)) {
    const initial = buildInitialSeed();
    fs.writeFileSync(STORE_FILE, JSON.stringify(initial, null, 2), 'utf8');
    return initial;
  }
  try {
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as StoreDatabase;
    if (!Array.isArray(parsed.apps) || !Array.isArray(parsed.reviews)) {
      throw new Error('Invalid store format');
    }
    let dirty = false;

    const filteredApps = parsed.apps.filter((a) => !LEGACY_DEMO_APP_IDS.has(a.id));
    if (filteredApps.length !== parsed.apps.length) {
      parsed.apps = filteredApps;
      dirty = true;
    }

    const filteredReviews = parsed.reviews.filter((r) => !LEGACY_DEMO_APP_IDS.has(r.appId));
    if (filteredReviews.length !== parsed.reviews.length) {
      parsed.reviews = filteredReviews;
      dirty = true;
    }

    if (!Array.isArray(parsed.shortLinks)) {
      parsed.shortLinks = [];
      dirty = true;
    } else {
      const filteredLinks = parsed.shortLinks.filter((s) => !LEGACY_DEMO_APP_IDS.has(s.appId));
      if (filteredLinks.length !== parsed.shortLinks.length) {
        parsed.shortLinks = filteredLinks;
        dirty = true;
      }
    }

    for (const item of parsed.apps) {
      const expectedCode = generateShortCodeForAppId(item.id);
      if (!item.shortCode || item.shortCode !== expectedCode) {
        item.shortCode = expectedCode;
        dirty = true;
      }
      if (!parsed.shortLinks.some((s) => s.appId === item.id && s.code === item.shortCode)) {
        upsertServerShortLink(parsed, item);
        dirty = true;
      }
    }
    if (dirty) {
      fs.writeFileSync(STORE_FILE, JSON.stringify(parsed, null, 2), 'utf8');
    }
    return parsed;
  } catch {
    const initial = buildInitialSeed();
    fs.writeFileSync(STORE_FILE, JSON.stringify(initial, null, 2), 'utf8');
    return initial;
  }
}

let writeQueue = Promise.resolve();
function saveStore(db: StoreDatabase): Promise<void> {
  writeQueue = writeQueue.then(async () => {
    const tmp = `${STORE_FILE}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(db, null, 2), 'utf8');
    await fs.promises.rename(tmp, STORE_FILE);
  });
  return writeQueue;
}

let db = loadStore();

function safeSlug(input: string): string {
  const cleaned = input.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || 'app-package';
}

const storage = multer.diskStorage({
  destination: (_req, file, cb) => {
    if (file.fieldname === 'apk') cb(null, APKS_DIR);
    else if (file.fieldname === 'icon') cb(null, ICONS_DIR);
    else cb(null, SCREENSHOTS_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || (file.fieldname === 'apk' ? '.apk' : '.png');
    const id = crypto.randomBytes(8).toString('hex');
    cb(null, `${Date.now()}-${id}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: 250 * 1024 * 1024, // 250 MB max APK
    files: 12,
  },
});

async function buildDynamicApkBuffer(app: StoreApp): Promise<Buffer> {
  const zip = new JSZip();
  const manifestXml = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
  package="${app.packageName}"
  android:versionCode="${app.versionCode || '1'}"
  android:versionName="${app.versionName || '1.0.0'}">
  <uses-sdk android:minSdkVersion="26" android:targetSdkVersion="34" />
  <application android:label="${app.name}" android:icon="@mipmap/ic_launcher" />
</manifest>`;
  zip.file('AndroidManifest.xml', manifestXml);
  zip.file(
    'META-INF/MANIFEST.MF',
    `Manifest-Version: 1.0\r\nCreated-By: ${STORE_NAME}\r\nPackage: ${app.packageName}\r\nVersion: ${app.versionName}\r\n`
  );
  zip.file(
    'assets/app-info.json',
    JSON.stringify({
      name: app.name,
      packageName: app.packageName,
      versionName: app.versionName,
      developer: app.developer,
    })
  );
  const rawZip = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  try {
    const { signedBuffer } = await signUnsignedApkBuffer(rawZip);
    return signedBuffer;
  } catch {
    return rawZip;
  }
}

function renderBrandIconSvg(slug: string): string {
  const palettes: Record<string, { bg1: string; bg2: string; path: string }> = {
    nabd: {
      bg1: '#0F766E',
      bg2: '#0D9488',
      path: '<path d="M24 68h16l10-26 14 44 12-30 8 12h20" fill="none" stroke="#FFFFFF" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>',
    },
    bayan: {
      bg1: '#1D4ED8',
      bg2: '#2563EB',
      path: '<path d="M32 36c0-4.4 3.6-8 8-8h48c4.4 0 8 3.6 8 8v56c0 4.4-3.6 8-8 8H40c-4.4 0-8-3.6-8-8V36z" fill="none" stroke="#FFFFFF" stroke-width="7"/><path d="M48 48h32M48 64h24M48 80h18" stroke="#FFFFFF" stroke-width="7" stroke-linecap="round"/>',
    },
    lens: {
      bg1: '#18181B',
      bg2: '#3F3F46',
      path: '<circle cx="64" cy="64" r="28" fill="none" stroke="#FFFFFF" stroke-width="7"/><circle cx="64" cy="64" r="12" fill="#34D399"/><circle cx="88" cy="40" r="4.5" fill="#FFFFFF"/>',
    },
  };
  const cfg = palettes[slug] || palettes.nabd;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 128 128">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${cfg.bg1}"/>
        <stop offset="100%" stop-color="${cfg.bg2}"/>
      </linearGradient>
    </defs>
    <rect width="128" height="128" rx="28" fill="url(#g)"/>
    ${cfg.path}
  </svg>`;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));

  // Static uploaded media & persistent store assets
  app.use('/uploads', express.static(UPLOADS_DIR, { maxAge: '7d' }));
  app.use('/uploads', express.static(PUBLIC_UPLOADS_DIR, { maxAge: '7d' }));
  app.use('/media', express.static(path.join(ROOT_DIR, 'public/media'), { maxAge: '7d' }));

  // Health check for full-stack runtime detection
  app.get('/api/health', (req, res) => {
    res.json({ ok: true, mode: 'fullstack', origin: resolveRequestAppOrigin(req) });
  });

  // Manual Developer Auth: Register
  app.post('/api/auth/register', async (req, res) => {
    const body = req.body as { name?: unknown; email?: unknown; password?: unknown };
    const displayName = typeof body.name === 'string' ? body.name.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (displayName.length < 2 || displayName.length > 80) {
      res.status(400).json({ error: 'يرجى إدخال الاسم الكامل (حرفان على الأقل)' });
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 160) {
      res.status(400).json({ error: 'يرجى إدخال بريد إلكتروني صحيح' });
      return;
    }
    if (password.length < 8 || password.length > 128) {
      res.status(400).json({ error: 'يجب أن تتكون كلمة المرور من 8 أحرف على الأقل' });
      return;
    }

    if (isServerAdminEmail(email)) {
      res.status(403).json({ error: 'لا يمكن إنشاء هذا الحساب عبر التسجيل العام، يرجى استخدام تسجيل الدخول' });
      return;
    }

    if (usersDb.some((u) => u.email === email)) {
      res.status(409).json({ error: 'هذا البريد الإلكتروني مسجل مسبقاً، يرجى تسجيل الدخول' });
      return;
    }

    const { salt, hash } = hashPassword(password);
    const newUser: StoredUser = {
      uid: `local-${crypto.randomBytes(8).toString('hex')}`,
      displayName,
      email,
      salt,
      passwordHash: hash,
      createdAt: new Date().toISOString(),
    };

    usersDb.push(newUser);
    await saveUsers(usersDb);

    const token = signSessionToken(newUser);
    setSessionCookie(res, req, token);
    res.status(201).json({
      token,
      user: {
        uid: newUser.uid,
        displayName: newUser.displayName,
        email: newUser.email,
        photoURL: null,
        provider: 'manual',
        isAdmin: isServerAdminEmail(newUser.email),
      },
    });
  });

  // Manual Developer Auth: Login
  app.post('/api/auth/login', (req, res) => {
    const body = req.body as { email?: unknown; password?: unknown };
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!email || !password) {
      res.status(400).json({ error: 'يرجى إدخال البريد الإلكتروني وكلمة المرور' });
      return;
    }

    if (isServerAdminEmail(email) && process.env.ADMIN_PASSWORD) {
      if (!verifyEnvAdminPassword(password)) {
        res.status(401).json({ error: 'البريد الإلكتروني أو كلمة المرور غير صحيحة' });
        return;
      }
      const existingAdmin = usersDb.find((u) => u.email === email);
      const adminUser: StoredUser = existingAdmin || {
        uid: 'admin-store-owner',
        displayName: `إدارة ${STORE_NAME}`,
        email: EFFECTIVE_ADMIN_EMAIL,
        salt: '',
        passwordHash: '',
        createdAt: new Date().toISOString(),
      };
      const token = signSessionToken(adminUser);
      setSessionCookie(res, req, token);
      res.json({
        token,
        user: {
          uid: adminUser.uid,
          displayName: adminUser.displayName,
          email: adminUser.email,
          photoURL: null,
          provider: 'manual',
          isAdmin: true,
        },
      });
      return;
    }

    const found = usersDb.find((u) => u.email === email);
    if (!found || !verifyPassword(password, found.salt, found.passwordHash)) {
      res.status(401).json({ error: 'البريد الإلكتروني أو كلمة المرور غير صحيحة' });
      return;
    }

    const token = signSessionToken(found);
    setSessionCookie(res, req, token);
    res.json({
      token,
      user: {
        uid: found.uid,
        displayName: found.displayName,
        email: found.email,
        photoURL: null,
        provider: 'manual',
        isAdmin: isServerAdminEmail(found.email),
      },
    });
  });

  // Explicit logout clears persistent HttpOnly session cookie
  app.post('/api/auth/logout', (req, res) => {
    clearSessionCookie(res, req);
    res.json({ ok: true });
  });

  // Verify and restore current persistent session
  app.get('/api/auth/me', async (req, res) => {
    const verified = await verifyDeveloperRequest(req);
    if (!verified) {
      res.status(401).json({ error: 'الجلسة غير صالحة' });
      return;
    }
    const stored = verified.provider === 'manual'
      ? usersDb.find((u) => u.uid === verified.uid)
      : undefined;
    const effectiveEmail = stored?.email || verified.email;
    res.json({
      user: {
        uid: verified.uid,
        displayName: stored?.displayName || verified.name || verified.email,
        email: effectiveEmail,
        photoURL: null,
        provider: verified.provider,
        isAdmin: isServerAdminEmail(effectiveEmail),
      },
    });
  });

  // GitHub Integration Status (OAuth session or server-side GITHUB_TOKEN)
  app.get('/api/github/status', async (req, res) => {
    const oauthConfigured = Boolean(
      process.env.GITHUB_CLIENT_ID?.trim() && process.env.GITHUB_CLIENT_SECRET?.trim()
    );
    const patConfigured = Boolean(process.env.GITHUB_TOKEN?.trim());
    const defaultRepo = process.env.GITHUB_DEFAULT_REPO?.trim() || GITHUB_DEFAULT_REPO;
    const developerUser = await verifyDeveloperRequest(req);
    const cookies = parseCookies(req);

    if (developerUser) {
      const ghSession = getGithubServerSession(
        SESSION_SECRET,
        cookies[GITHUB_COOKIE_NAME],
        developerUser.uid
      );
      if (ghSession) {
        res.json({
          oauthConfigured,
          patConfigured,
          connected: true,
          mode: 'oauth',
          targetEmailHint: GITHUB_TARGET_EMAIL,
          defaultRepo,
          profile: ghSession.profile,
        });
        return;
      }

      if (patConfigured && isServerAdminEmail(developerUser.email)) {
        try {
          const patProfile = await fetchGithubProfileWithRepos(process.env.GITHUB_TOKEN!.trim());
          res.json({
            oauthConfigured,
            patConfigured,
            connected: true,
            mode: 'env-pat',
            targetEmailHint: GITHUB_TARGET_EMAIL,
            defaultRepo,
            profile: patProfile,
          });
          return;
        } catch {
          // Fall through to unconnected response
        }
      }
    }

    res.json({
      oauthConfigured,
      patConfigured,
      connected: false,
      mode: 'none',
      targetEmailHint: GITHUB_TARGET_EMAIL,
      defaultRepo,
      profile: null,
    });
  });

  // GitHub OAuth Popup Authorization URL
  app.get('/api/github/auth/url', async (req, res) => {
    const developerUser = await verifyDeveloperRequest(req);
    if (!developerUser) {
      res.status(401).json({ error: 'يجب تسجيل الدخول بحساب المطور أولاً لربط حساب GitHub' });
      return;
    }

    const clientId = (process.env.GITHUB_CLIENT_ID || '').trim();
    const clientSecret = (process.env.GITHUB_CLIENT_SECRET || '').trim();
    if (!clientId || !clientSecret) {
      res.status(503).json({
        error:
          'لم يتم ضبط مفاتيح GITHUB_CLIENT_ID و GITHUB_CLIENT_SECRET في إعدادات الخادم بعد. يمكنك استخدام خانة رابط الاستضافة الخارجية أدناه مباشرةً.',
      });
      return;
    }

    const appOrigin = resolveRequestAppOrigin(req);
    const requestedOrigin = isAllowedOAuthOrigin(req.query.origin) || appOrigin;
    const redirectUri = `${appOrigin}/api/github/callback`;
    const state = signGithubOAuthState(SESSION_SECRET, {
      developerUid: developerUser.uid,
      origin: requestedOrigin,
    });

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: 'repo read:user user:email',
      state,
      login: GITHUB_TARGET_EMAIL,
    });

    res.json({
      url: `https://github.com/login/oauth/authorize?${params.toString()}`,
      redirectUri,
    });
  });

  // GitHub OAuth Callback (Popup exchanges code securely server-side and notifies opener)
  app.get(['/api/github/callback', '/api/github/callback/'], async (req, res) => {
    const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
    const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';
    const oauthErr = typeof req.query.error_description === 'string'
      ? req.query.error_description
      : typeof req.query.error === 'string'
      ? req.query.error
      : '';

    const parsedState = state ? verifyGithubOAuthState(SESSION_SECRET, state) : null;
    const targetOrigin = (parsedState && isAllowedOAuthOrigin(parsedState.origin)) || resolveRequestAppOrigin(req);

    const renderPopupCloseHtml = (payload: Record<string, unknown>, message: string, ok: boolean) => {
      const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
      const safeOriginJson = JSON.stringify(targetOrigin).replace(/</g, '\\u003c');
      const escapedMsg = message.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c] || c));
      res
        .status(ok ? 200 : 400)
        .setHeader('Content-Type', 'text/html; charset=utf-8')
        .send(`<!doctype html>
<html lang="ar" dir="rtl">
<head><meta charset="utf-8"><title>ربط GitHub - ${STORE_NAME}</title></head>
<body style="font-family:system-ui,sans-serif;text-align:center;padding:3rem;color:#202124;">
  <p style="font-size:16px;font-weight:600;">${escapedMsg}</p>
  <script>
    (function(){
      try {
        if (window.opener) {
          window.opener.postMessage(${safeJson}, ${safeOriginJson});
        }
      } catch(e) {}
      setTimeout(function(){ window.close(); }, 350);
    })();
  </script>
</body>
</html>`);
    };

    if (oauthErr || !code || !parsedState) {
      renderPopupCloseHtml(
        { type: 'GITHUB_OAUTH_ERROR', error: oauthErr || 'فشل التحقق من جلسة ربط GitHub' },
        'تعذر إتمام ربط حساب GitHub؛ يمكنك إغلاق هذه النافذة والمحاولة مجدداً.',
        false
      );
      return;
    }

    const clientId = (process.env.GITHUB_CLIENT_ID || '').trim();
    const clientSecret = (process.env.GITHUB_CLIENT_SECRET || '').trim();
    if (!clientId || !clientSecret) {
      renderPopupCloseHtml(
        { type: 'GITHUB_OAUTH_ERROR', error: 'GitHub OAuth not configured' },
        'إعدادات ربط GitHub غير مكتملة على الخادم.',
        false
      );
      return;
    }

    try {
      const redirectUri = `${resolveRequestAppOrigin(req)}/api/github/callback`;
      const accessToken = await exchangeGithubOAuthCode({
        clientId,
        clientSecret,
        code,
        redirectUri,
      });
      const profile = await fetchGithubProfileWithRepos(accessToken);
      const { cookieValue } = createGithubServerSession(
        SESSION_SECRET,
        parsedState.developerUid,
        accessToken,
        profile
      );
      setGithubCookie(res, req, cookieValue);
      renderPopupCloseHtml(
        { type: 'GITHUB_OAUTH_SUCCESS', profile },
        `تم ربط حساب GitHub (${profile.login}) بنجاح! تغلق النافذة تلقائياً...`,
        true
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل الاتصال بـ GitHub';
      renderPopupCloseHtml(
        { type: 'GITHUB_OAUTH_ERROR', error: msg },
        msg,
        false
      );
    }
  });

  app.post('/api/github/logout', async (req, res) => {
    const developerUser = await verifyDeveloperRequest(req);
    if (!developerUser || !hasSafeCookieMutationOrigin(req)) {
      res.status(401).json({ error: 'طلب غير مصرح به' });
      return;
    }
    const cookies = parseCookies(req);
    deleteGithubServerSession(SESSION_SECRET, cookies[GITHUB_COOKIE_NAME]);
    clearGithubCookie(res, req);
    res.json({ ok: true });
  });

  // Upload APK binary directly to connected GitHub Releases (omranyehya210@gmail.com account/repo)
  app.post(
    '/api/github/upload-apk',
    async (req, res, next) => {
      if (!hasSafeCookieMutationOrigin(req)) {
        res.status(403).json({ error: 'مصدر الطلب غير مصرح به' });
        return;
      }
      const developerUser = await verifyDeveloperRequest(req);
      if (!developerUser) {
        res.status(401).json({ error: 'يجب تسجيل الدخول بحساب المطور أولاً' });
        return;
      }
      res.locals.developerUser = developerUser;
      next();
    },
    upload.single('apk'),
    async (req, res) => {
      const uploaded = req.file;
      try {
        if (!uploaded) {
          res.status(400).json({ error: 'يرجى إرفاق ملف APK لرفعه إلى GitHub Releases' });
          return;
        }
        const developerUser = res.locals.developerUser as VerifiedDeveloper;
        const cookies = parseCookies(req);
        const ghSession = getGithubServerSession(
          SESSION_SECRET,
          cookies[GITHUB_COOKIE_NAME],
          developerUser.uid
        );
        const envPat =
          isServerAdminEmail(developerUser.email) && process.env.GITHUB_TOKEN?.trim()
            ? process.env.GITHUB_TOKEN.trim()
            : '';
        const accessToken = ghSession?.accessToken || envPat;
        if (!accessToken) {
          res.status(401).json({
            error: 'يرجى ربط حساب GitHub أولاً من الزر المخصص قبل رفع الحزمة إلى GitHub Releases.',
          });
          return;
        }

        const body = req.body as Record<string, string>;
        const repoSlug = normalizeGithubRepoSlug(body.repo);
        let apkBuffer: Buffer = await fs.promises.readFile(uploaded.path);
        let inspection = await inspectApkBuffer(apkBuffer);
        if (!inspection.valid) {
          res.status(400).json({ error: inspection.error || 'ملف APK غير صالح' });
          return;
        }
        if (!inspection.isSignedApk && body.autoSignUnsigned === 'true') {
          try {
            const signed = await signUnsignedApkBuffer(apkBuffer);
            if (!signed.alreadySigned) {
              apkBuffer = signed.signedBuffer;
              inspection = await inspectApkBuffer(apkBuffer);
            }
          } catch {
            // Keep original buffer if signing fails
          }
        }

        const cleanPkg = safeSlug(body.packageName || body.appName || 'app');
        const cleanVer = safeSlug(body.versionName || '1.0.0');
        const tagName = (body.tagName || `${cleanPkg}-v${cleanVer}`).slice(0, 64);
        const assetFilename = `${cleanPkg}-v${cleanVer}.apk`;

        const releaseInfo = await uploadApkBufferToGithubRelease({
          accessToken,
          repo: repoSlug,
          tagName,
          releaseName: `${(body.appName || cleanPkg).trim()} v${cleanVer}`,
          notes: body.whatsNew || `تم النشر عبر ${STORE_NAME}`,
          assetFilename,
          apkBuffer,
        });

        res.json({
          ok: true,
          ...releaseInfo,
          sizeMB: Math.max(Number((apkBuffer.byteLength / (1024 * 1024)).toFixed(2)), 0.01),
          sha256: inspection.sha256,
          isSignedApk: inspection.isSignedApk,
          isBinaryManifest: inspection.isBinaryManifest,
          signatureScheme: inspection.signatureScheme || null,
          signerCertSha256: inspection.signerCertSha256 || null,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'فشل رفع حزمة APK إلى GitHub Releases';
        res.status(400).json({ error: message });
      } finally {
        if (uploaded?.path) {
          fs.promises.unlink(uploaded.path).catch(() => {});
        }
      }
    }
  );

  // Generated SVG icons for secondary seeded apps
  app.get('/api/brand-icon/:slug', (req, res) => {
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(renderBrandIconSvg(req.params.slug));
  });

  // Sample valid APK archive for testing icon + manifest extraction in Upload Studio
  app.get('/api/sample-apk', async (_req, res) => {
    const zip = new JSZip();
    const xml = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
  package="com.noor.smartnotes.apk"
  android:versionCode="24"
  android:versionName="2.4.0">
  <uses-sdk android:minSdkVersion="26" />
  <uses-permission android:name="android.permission.INTERNET" />
  <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
  <application android:label="مفكرة نور الذكية" android:icon="@mipmap/ic_launcher" />
</manifest>`;
    zip.file('AndroidManifest.xml', xml);
    const atlasIconPath = path.join(ROOT_DIR, 'src/assets/images/app_icon_atlas_1795812501468.jpg');
    if (fs.existsSync(atlasIconPath)) {
      zip.file('res/mipmap-xxxhdpi-v4/ic_launcher.png', fs.readFileSync(atlasIconPath));
    }
    const rawBuf = await zip.generateAsync({ type: 'nodebuffer' });
    let buf = rawBuf;
    try {
      const signed = await signUnsignedApkBuffer(rawBuf);
      buf = signed.signedBuffer;
    } catch {
      buf = rawBuf;
    }
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', 'attachment; filename="noor-smartnotes-v2.4.0.apk"');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(buf);
  });

  // List apps with search, category, and sorting
  app.get('/api/apps', (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const category = String(req.query.category || '').trim();
    const sort = String(req.query.sort || 'popular').trim();

    let list = [...db.apps];
    if (category && category !== 'الكل') {
      list = list.filter((a) => a.category === category);
    }
    if (q) {
      list = list.filter(
        (a) =>
          a.name.toLowerCase().includes(q) ||
          a.developer.toLowerCase().includes(q) ||
          a.packageName.toLowerCase().includes(q) ||
          a.shortDescription.toLowerCase().includes(q) ||
          a.category.toLowerCase().includes(q)
      );
    }

    if (sort === 'rating') {
      list.sort((a, b) => b.averageRating - a.averageRating || b.reviewCount - a.reviewCount);
    } else if (sort === 'newest') {
      list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    } else {
      list.sort((a, b) => b.downloads - a.downloads);
    }

    res.json({ apps: list });
  });

  // Get single app + its reviews
  app.get('/api/apps/:id', (req, res) => {
    const found = db.apps.find((a) => a.id === req.params.id);
    if (!found) {
      res.status(404).json({ error: 'التطبيق غير موجود' });
      return;
    }
    const appReviews = db.reviews
      .filter((r) => r.appId === found.id)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    res.json({ app: found, reviews: appReviews });
  });

  // Publish new app with APK, extracted/custom icon, and promotional screenshots (requires Google Sign-In)
  app.post(
    '/api/apps',
    async (req, res, next) => {
      const developerUser = await verifyDeveloperRequest(req);
      if (!developerUser) {
        res.status(401).json({ error: 'يجب تسجيل الدخول بحساب المطور أولاً قبل رفع التطبيق' });
        return;
      }
      res.locals.developerUser = developerUser;
      next();
    },
    upload.fields([
      { name: 'apk', maxCount: 1 },
      { name: 'icon', maxCount: 1 },
      { name: 'screenshots', maxCount: 8 },
    ]),
    async (req, res) => {
      try {
        const developerUser = res.locals.developerUser as VerifiedDeveloper;
        const files = req.files as Record<string, Express.Multer.File[]> | undefined;
        const apkFile = files?.apk?.[0];

        const ALLOWED_CATEGORIES: AppCategory[] = [
          'الإنتاجية',
          'الأدوات',
          'الصوتيات',
          'التعليم',
          'الأعمال',
          'التصوير',
          'الألعاب',
        ];
        const body = req.body as Record<string, string>;
        const rawExternalUrl = (body.externalApkUrl || '').trim();
        let safeExternalApkUrl: string | undefined;
        if (rawExternalUrl) {
          try {
            safeExternalApkUrl = await assertPublicHttpsUrlSafe(rawExternalUrl);
          } catch (urlErr) {
            if (apkFile?.path) fs.promises.unlink(apkFile.path).catch(() => {});
            res.status(400).json({
              error:
                urlErr instanceof Error
                  ? urlErr.message
                  : 'رابط الاستضافة الخارجية غير صالح؛ يجب استخدام رابط HTTPS عام ومباشر.',
            });
            return;
          }
        }

        if (!apkFile && !safeExternalApkUrl) {
          res.status(400).json({
            error: 'يرجى إرفاق ملف APK الخاص بالتطبيق أو إدخال رابط استضافة خارجية صالح (HTTPS)',
          });
          return;
        }

        const name = (body.name || '').trim();
        const developer = (body.developer || '').trim() || developerUser.name || 'مطور مستقل';
        const rawCategory = (body.category || '').trim() as AppCategory;
        const category: AppCategory = ALLOWED_CATEGORIES.includes(rawCategory)
          ? rawCategory
          : 'الإنتاجية';
        const shortDescription = (body.shortDescription || '').trim();
        const fullDescription = (body.fullDescription || '').trim() || shortDescription;

        if (!name || !shortDescription) {
          if (apkFile?.path) fs.promises.unlink(apkFile.path).catch(() => {});
          res.status(400).json({ error: 'يرجى إدخال اسم التطبيق والوصف المختصر' });
          return;
        }

        let apkBuffer: Buffer | null = null;
        let inspection: ApkInspectionResult = {
          valid: true,
          isBinaryManifest: false,
          isSignedApk: false,
          sha256: typeof body.apkSha256 === 'string' && body.apkSha256 ? body.apkSha256.slice(0, 128) : '',
        };
        let finalSizeBytes = Math.round((Number(body.sizeMB) || 1) * 1024 * 1024);

        if (apkFile) {
          const apkStat = await fs.promises.stat(apkFile.path).catch(() => null);
          if (!apkStat || apkStat.size <= 0) {
            fs.promises.unlink(apkFile.path).catch(() => {});
            res.status(400).json({ error: 'ملف APK المرفوع فارغ أو لم يُحفظ على مساحة التخزين' });
            return;
          }

          apkBuffer = await fs.promises.readFile(apkFile.path);
          inspection = await inspectApkBuffer(apkBuffer);
          if (!inspection.valid) {
            fs.promises.unlink(apkFile.path).catch(() => {});
            res.status(400).json({ error: inspection.error || 'ملف APK غير صالح' });
            return;
          }

          finalSizeBytes = apkStat.size;
          if (!inspection.isSignedApk && body.autoSignUnsigned === 'true') {
            try {
              const signed = await signUnsignedApkBuffer(apkBuffer);
              if (!signed.alreadySigned) {
                await fs.promises.writeFile(apkFile.path, signed.signedBuffer);
                apkBuffer = signed.signedBuffer;
                finalSizeBytes = signed.signedBuffer.byteLength;
                inspection = await inspectApkBuffer(apkBuffer);
              }
            } catch (signErr) {
              console.warn('Auto-sign skipped:', signErr);
            }
          }
        }

        const parsePortableImageRef = (raw: unknown): string | null => {
          if (typeof raw !== 'string') return null;
          const trimmed = raw.trim();
          if (!trimmed || trimmed.length > 140_000) return null;
          if (/^data:image\/(?:png|jpeg|jpg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
            return trimmed;
          }
          if (/^(?:\.?\/(?:uploads|media)\/[a-zA-Z0-9._/-]+|https:\/\/[^\s@]{1,480})$/.test(trimmed)) {
            return trimmed;
          }
          return null;
        };

        const iconFile = files?.icon?.[0];
        let iconUrl = parsePortableImageRef(body.portableIconUrl) || './media/store/brand_nabd.svg';

        if (iconFile) {
          mirrorUploadToPublic(iconFile.path, 'icons', iconFile.filename);
          if (!parsePortableImageRef(body.portableIconUrl)) {
            iconUrl = `./uploads/icons/${iconFile.filename}`;
          }
        } else if (!parsePortableImageRef(body.portableIconUrl) && apkBuffer) {
          const extractedIcon = await extractBestIconFromApkBuffer(apkBuffer);
          if (extractedIcon) {
            iconUrl = extractedIcon;
          }
        }

        const screenshotFiles = files?.screenshots || [];
        for (const f of screenshotFiles) {
          mirrorUploadToPublic(f.path, 'screenshots', f.filename);
        }
        let portableShots: string[] = [];
        if (typeof body.portableScreenshots === 'string' && body.portableScreenshots.trim()) {
          try {
            const parsedShots = JSON.parse(body.portableScreenshots);
            if (Array.isArray(parsedShots)) {
              portableShots = parsedShots
                .map((s) => parsePortableImageRef(s))
                .filter((s): s is string => Boolean(s))
                .slice(0, 8);
            }
          } catch {
            portableShots = [];
          }
        }
        const screenshots =
          portableShots.length > 0
            ? portableShots
            : screenshotFiles.map((f) => `./uploads/screenshots/${f.filename}`);

        const sizeMB = Number(body.sizeMB) || Number((finalSizeBytes / (1024 * 1024)).toFixed(2)) || 0.1;
        const normalizedSizeMB = Math.max(sizeMB, 0.01);
        const now = new Date().toISOString();
        const versionName = (body.versionName || '').trim() || '1.0.0';
        const versionCode = (body.versionCode || '').trim() || '1';
        const whatsNew = (body.whatsNew || '').trim() || `الإصدار الأولي على منصة ${STORE_NAME}.`;
        const resolvedPkgName = (body.packageName || '').trim() || `com.app.${safeSlug(name).toLowerCase()}`;
        const resolvedApkFilename =
          apkFile?.filename || `${safeSlug(resolvedPkgName)}-v${safeSlug(versionName)}.apk`;
        const initialVersionRecord: AppVersionRecord = {
          id: `ver-${crypto.randomBytes(4).toString('hex')}`,
          versionName,
          versionCode,
          sizeMB: normalizedSizeMB,
          apkFilename: resolvedApkFilename,
          ...(inspection.sha256 ? { apkSha256: inspection.sha256 } : {}),
          whatsNew,
          releasedAt: now,
        };

        const newApp: StoreApp = {
          id: `app-${crypto.randomBytes(5).toString('hex')}`,
          name,
          developer,
          category,
          shortDescription,
          fullDescription,
          whatsNew,
          packageName: resolvedPkgName,
          versionName,
          versionCode,
          minAndroid: (body.minAndroid || '').trim() || 'Android 8.0+',
          ageRating: (body.ageRating || '').trim() || '+3',
          sizeMB: normalizedSizeMB,
          iconUrl,
          screenshots,
          apkFilename: resolvedApkFilename,
          hasCustomApk: Boolean(apkFile),
          hostedOnStore: Boolean(apkFile),
          ...(safeExternalApkUrl ? { externalApkUrl: safeExternalApkUrl } : {}),
          versionHistory: [initialVersionRecord],
          isBinaryManifest: inspection.isBinaryManifest,
          isSignedApk: inspection.isSignedApk,
          signatureScheme: inspection.signatureScheme,
          signerCertSha256: inspection.signerCertSha256,
          ...(inspection.sha256 ? { apkSha256: inspection.sha256 } : {}),
          permissionsCount: Number(body.permissionsCount) || 0,
          downloads: 1,
          averageRating: 0,
          reviewCount: 0,
          ratingDistribution: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 },
          featured: false,
          serverSynced: true,
          ownerUid: (res.locals.developerUser as VerifiedDeveloper).uid,
          ownerEmail: (res.locals.developerUser as VerifiedDeveloper).email,
          createdAt: now,
          updatedAt: now,
        };
        newApp.shortCode = generateShortCodeForAppId(newApp.id);

        db.apps.unshift(newApp);
        upsertServerShortLink(db, newApp);
        await saveStore(db);

        res.status(201).json({ app: newApp });
      } catch (err) {
        console.error('Upload error:', err);
        res.status(500).json({ error: 'حدث خطأ أثناء رفع التطبيق ومعالجة ملف APK' });
      }
    }
  );

  // Update existing app preserving the same permanent APP_ID and link
  app.put(
    '/api/apps/:id',
    async (req, res, next) => {
      const developerUser = await verifyDeveloperRequest(req);
      if (!developerUser) {
        res.status(401).json({ error: 'يجب تسجيل الدخول بحساب المطور لتحديث التطبيق' });
        return;
      }
      const target = db.apps.find((a) => a.id === req.params.id);
      if (!target) {
        res.status(404).json({ error: 'التطبيق غير موجود' });
        return;
      }
      if ((!target.ownerUid || target.ownerUid !== developerUser.uid) && !isServerAdminEmail(developerUser.email)) {
        res.status(403).json({ error: 'لا تملك صلاحية تحديث هذا التطبيق' });
        return;
      }
      res.locals.developerUser = developerUser;
      res.locals.targetApp = target;
      next();
    },
    upload.fields([
      { name: 'apk', maxCount: 1 },
      { name: 'icon', maxCount: 1 },
      { name: 'screenshots', maxCount: 8 },
    ]),
    async (req, res) => {
      try {
        const target = res.locals.targetApp as StoreApp;
        const files = req.files as Record<string, Express.Multer.File[]> | undefined;
        const apkFile = files?.apk?.[0];
        const body = req.body as Record<string, string>;

        const ALLOWED_CATEGORIES: AppCategory[] = [
          'الإنتاجية',
          'الأدوات',
          'الصوتيات',
          'التعليم',
          'الأعمال',
          'التصوير',
          'الألعاب',
        ];

        const name = (body.name || '').trim() || target.name;
        const developer = (body.developer || '').trim() || target.developer;
        const rawCategory = (body.category || '').trim() as AppCategory;
        const category: AppCategory = ALLOWED_CATEGORIES.includes(rawCategory)
          ? rawCategory
          : target.category;
        const shortDescription = (body.shortDescription || '').trim() || target.shortDescription;
        const fullDescription = (body.fullDescription || '').trim() || target.fullDescription;

        let nextApkFilename = target.apkFilename;
        let nextSizeMB = target.sizeMB;
        let nextBinaryManifest = target.isBinaryManifest;
        let nextSignedApk = target.isSignedApk;
        let nextSignatureScheme = target.signatureScheme;
        let nextSignerCertSha256 = target.signerCertSha256;
        let nextSha256 = target.apkSha256;
        let nextPermissionsCount = target.permissionsCount;

        if (apkFile) {
          let apkBuffer: Buffer = await fs.promises.readFile(apkFile.path);
          let inspection = await inspectApkBuffer(apkBuffer);
          if (!inspection.valid) {
            fs.promises.unlink(apkFile.path).catch(() => {});
            res.status(400).json({ error: inspection.error || 'ملف APK المحدث غير صالح' });
            return;
          }
          let finalSizeBytes = apkFile.size;
          if (!inspection.isSignedApk && body.autoSignUnsigned === 'true') {
            try {
              const signed = await signUnsignedApkBuffer(apkBuffer);
              if (!signed.alreadySigned) {
                await fs.promises.writeFile(apkFile.path, signed.signedBuffer);
                apkBuffer = signed.signedBuffer;
                finalSizeBytes = signed.signedBuffer.byteLength;
                inspection = await inspectApkBuffer(apkBuffer);
              }
            } catch (signErr) {
              console.warn('Auto-sign update skipped:', signErr);
            }
          }
          const oldFilename = target.apkFilename;
          nextApkFilename = apkFile.filename;
          nextSizeMB = Number(body.sizeMB) || Number((finalSizeBytes / (1024 * 1024)).toFixed(2)) || target.sizeMB;
          nextBinaryManifest = inspection.isBinaryManifest;
          nextSignedApk = inspection.isSignedApk;
          nextSignatureScheme = inspection.signatureScheme;
          nextSignerCertSha256 = inspection.signerCertSha256;
          nextSha256 = inspection.sha256;
          nextPermissionsCount = Number(body.permissionsCount) || target.permissionsCount;

          if (oldFilename && oldFilename !== nextApkFilename) {
            const oldResolved = path.resolve(APKS_DIR, path.basename(oldFilename));
            const baseResolved = path.resolve(APKS_DIR) + path.sep;
            if (oldResolved.startsWith(baseResolved) && fs.existsSync(oldResolved)) {
              fs.promises.unlink(oldResolved).catch(() => {});
            }
          }
        }

        const parsePortableUpdateImage = (raw: unknown): string | null => {
          if (typeof raw !== 'string') return null;
          const trimmed = raw.trim();
          if (!trimmed || trimmed.length > 140_000) return null;
          if (/^data:image\/(?:png|jpeg|jpg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
            return trimmed;
          }
          if (/^(?:\.?\/(?:uploads|media)\/[a-zA-Z0-9._/-]+|https:\/\/[^\s@]{1,480})$/.test(trimmed)) {
            return trimmed;
          }
          return null;
        };

        const iconFile = files?.icon?.[0];
        const portableIcon = parsePortableUpdateImage(body.portableIconUrl);
        let nextIconUrl = target.iconUrl;
        if (portableIcon) {
          if (iconFile) mirrorUploadToPublic(iconFile.path, 'icons', iconFile.filename);
          nextIconUrl = portableIcon;
        } else if (iconFile) {
          mirrorUploadToPublic(iconFile.path, 'icons', iconFile.filename);
          nextIconUrl = `./uploads/icons/${iconFile.filename}`;
        } else if (apkFile) {
          const apkBuf = await fs.promises.readFile(apkFile.path).catch(() => null);
          if (apkBuf) {
            const extractedIcon = await extractBestIconFromApkBuffer(apkBuf);
            if (extractedIcon) {
              nextIconUrl = extractedIcon;
            }
          }
        }

        const screenshotFiles = files?.screenshots || [];
        for (const f of screenshotFiles) {
          mirrorUploadToPublic(f.path, 'screenshots', f.filename);
        }
        let nextScreenshots = target.screenshots;
        if (typeof body.portableScreenshots === 'string' && body.portableScreenshots.trim()) {
          try {
            const parsedShots = JSON.parse(body.portableScreenshots);
            if (Array.isArray(parsedShots)) {
              nextScreenshots = parsedShots
                .map((s) => parsePortableUpdateImage(s))
                .filter((s): s is string => Boolean(s))
                .slice(0, 8);
            }
          } catch {
            // Fall through to uploaded screenshot files
          }
        } else if (screenshotFiles.length > 0) {
          nextScreenshots = screenshotFiles.map((f) => `./uploads/screenshots/${f.filename}`);
        }

        const nextVersionName = (body.versionName || '').trim() || target.versionName;
        const nextVersionCode = (body.versionCode || '').trim() || target.versionCode;
        const nextWhatsNew = (body.whatsNew || '').trim() || target.whatsNew;
        const now = new Date().toISOString();
        const versionChanged =
          Boolean(apkFile) ||
          nextVersionName !== target.versionName ||
          nextVersionCode !== target.versionCode;

        const existingHistory: AppVersionRecord[] = Array.isArray(target.versionHistory)
          ? [...target.versionHistory]
          : target.apkFilename
          ? [
              {
                id: `ver-${crypto.randomBytes(4).toString('hex')}`,
                versionName: target.versionName,
                versionCode: target.versionCode,
                sizeMB: target.sizeMB,
                apkFilename: target.apkFilename,
                apkSha256: target.apkSha256,
                whatsNew: target.whatsNew,
                releasedAt: target.updatedAt || target.createdAt,
              },
            ]
          : [];

        if (versionChanged) {
          existingHistory.unshift({
            id: `ver-${crypto.randomBytes(4).toString('hex')}`,
            versionName: nextVersionName,
            versionCode: nextVersionCode,
            sizeMB: Math.max(nextSizeMB, 0.01),
            apkFilename: nextApkFilename,
            apkSha256: nextSha256,
            whatsNew: nextWhatsNew,
            releasedAt: now,
          });
        }

        const rawExternalUrl = (body.externalApkUrl || '').trim();
        let nextExternalApkUrl = target.externalApkUrl;
        if (body.clearExternalApkUrl === 'true') {
          nextExternalApkUrl = undefined;
        } else if (rawExternalUrl) {
          try {
            nextExternalApkUrl = await assertPublicHttpsUrlSafe(rawExternalUrl);
          } catch (urlErr) {
            if (apkFile?.path) fs.promises.unlink(apkFile.path).catch(() => {});
            res.status(400).json({
              error:
                urlErr instanceof Error
                  ? urlErr.message
                  : 'رابط الاستضافة الخارجية غير صالح؛ يجب استخدام رابط HTTPS عام ومباشر.',
            });
            return;
          }
        } else if (apkFile) {
          nextExternalApkUrl = undefined;
        }

        target.name = name;
        target.developer = developer;
        target.category = category;
        target.shortDescription = shortDescription;
        target.fullDescription = fullDescription;
        target.whatsNew = nextWhatsNew;
        target.packageName = (body.packageName || '').trim() || target.packageName;
        target.versionName = nextVersionName;
        target.versionCode = nextVersionCode;
        target.minAndroid = (body.minAndroid || '').trim() || target.minAndroid;
        target.ageRating = (body.ageRating || '').trim() || target.ageRating;
        target.sizeMB = Math.max(nextSizeMB, 0.01);
        target.iconUrl = nextIconUrl;
        target.screenshots = nextScreenshots;
        target.apkFilename = nextApkFilename;
        target.hasCustomApk = target.hasCustomApk || Boolean(apkFile);
        target.hostedOnStore = Boolean(target.hasCustomApk);
        target.versionHistory = existingHistory.slice(0, 25);
        target.isBinaryManifest = nextBinaryManifest;
        target.isSignedApk = nextSignedApk;
        target.signatureScheme = nextSignatureScheme;
        target.signerCertSha256 = nextSignerCertSha256;
        target.apkSha256 = nextSha256;
        if (nextExternalApkUrl) {
          target.externalApkUrl = nextExternalApkUrl;
        } else {
          delete target.externalApkUrl;
        }
        target.permissionsCount = nextPermissionsCount;
        target.serverSynced = true;
        target.shortCode = target.shortCode || generateShortCodeForAppId(target.id);
        target.updatedAt = now;

        upsertServerShortLink(db, target);
        await saveStore(db);
        res.json({ app: target });
      } catch (err) {
        console.error('Update error:', err);
        res.status(500).json({ error: 'حدث خطأ أثناء تحديث بيانات التطبيق أو حزمة APK' });
      }
    }
  );

  // Increment install counter
  app.post('/api/apps/:id/install', async (req, res) => {
    const found = db.apps.find((a) => a.id === req.params.id);
    if (!found) {
      res.status(404).json({ error: 'التطبيق غير موجود' });
      return;
    }
    found.downloads += 1;
    await saveStore(db);
    res.json({ downloads: found.downloads });
  });

  // Pre-install integrity verification endpoint
  app.get('/api/apps/:id/verify-apk', async (req, res) => {
    const found = db.apps.find((a) => a.id === req.params.id);
    if (!found) {
      res.status(404).json({ error: 'التطبيق غير موجود' });
      return;
    }
    const storeDownloadUrl = `/apps/${encodeURIComponent(found.id)}/download.apk`;
    const safeExternalUrl = sanitizePublicHttpsApkUrl(found.externalApkUrl);

    if (found.hasCustomApk) {
      const resolvedApk = found.apkFilename
        ? path.resolve(APKS_DIR, path.basename(found.apkFilename))
        : '';
      const baseResolved = path.resolve(APKS_DIR) + path.sep;
      const diskExists = Boolean(resolvedApk && resolvedApk.startsWith(baseResolved) && fs.existsSync(resolvedApk));

      if (diskExists) {
        const buf = await fs.promises.readFile(resolvedApk);
        const inspection = await inspectApkBuffer(buf);
        res.json({
          valid: inspection.valid,
          isBinaryManifest: inspection.isBinaryManifest,
          isSignedApk: inspection.isSignedApk,
          signatureScheme: inspection.signatureScheme || null,
          signerCertSha256: inspection.signerCertSha256 || null,
          sha256: inspection.sha256,
          sizeBytes: buf.byteLength,
          packageName: found.packageName,
          versionName: found.versionName,
          hasCustomApk: true,
          hostedOnStore: true,
          hostedOnExternal: Boolean(safeExternalUrl),
          externalApkUrl: safeExternalUrl || null,
          hostedFilePresent: true,
          downloadUrl: storeDownloadUrl,
        });
        return;
      }

      if (!safeExternalUrl) {
        res.status(404).json({
          valid: false,
          hostedOnStore: false,
          hostedFilePresent: false,
          error: 'تعذر العثور على حزمة APK على مساحة تخزين المتجر.',
        });
        return;
      }
    }

    if (safeExternalUrl) {
      res.json({
        valid: true,
        isBinaryManifest: Boolean(found.isBinaryManifest),
        isSignedApk: Boolean(found.isSignedApk),
        signatureScheme: found.signatureScheme || null,
        signerCertSha256: found.signerCertSha256 || null,
        sha256: found.apkSha256 || null,
        sizeBytes: Math.round(found.sizeMB * 1024 * 1024),
        packageName: found.packageName,
        versionName: found.versionName,
        hasCustomApk: Boolean(found.hasCustomApk),
        hostedOnStore: false,
        hostedOnExternal: true,
        externalApkUrl: safeExternalUrl,
        hostedFilePresent: false,
        downloadUrl: safeExternalUrl,
      });
      return;
    }

    res.json({
      valid: true,
      isBinaryManifest: Boolean(found.isBinaryManifest),
      isSignedApk: Boolean(found.isSignedApk),
      signatureScheme: found.signatureScheme || null,
      signerCertSha256: found.signerCertSha256 || null,
      sha256: found.apkSha256 || null,
      sizeBytes: Math.round(found.sizeMB * 1024 * 1024),
      packageName: found.packageName,
      versionName: found.versionName,
      hasCustomApk: false,
      hostedOnStore: true,
      hostedOnExternal: false,
      hostedFilePresent: false,
      downloadUrl: storeDownloadUrl,
    });
  });

  async function streamStoreApk(
    req: express.Request,
    res: express.Response,
    found: StoreApp
  ): Promise<void> {
    const downloadFilename = `${safeSlug(found.packageName)}-v${safeSlug(found.versionName)}.apk`;
    const dispositionMode = req.query.mode === 'open' ? 'inline' : 'attachment';
    const safeExternalUrl = sanitizePublicHttpsApkUrl(found.externalApkUrl);

    if (found.hasCustomApk) {
      const resolvedApk = found.apkFilename
        ? path.resolve(APKS_DIR, path.basename(found.apkFilename))
        : '';
      const baseResolved = path.resolve(APKS_DIR) + path.sep;
      const diskExists = Boolean(resolvedApk && resolvedApk.startsWith(baseResolved) && fs.existsSync(resolvedApk));
      if (diskExists) {
        res.setHeader('Content-Type', 'application/vnd.android.package-archive');
        res.setHeader('Content-Disposition', `${dispositionMode}; filename="${downloadFilename}"`);
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        if (found.apkSha256) {
          res.setHeader('ETag', `"${found.apkSha256}"`);
        }
        const stat = await fs.promises.stat(resolvedApk);
        const totalSize = stat.size;
        const rangeHeader = req.headers.range;
        if (rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader)) {
          const [startStr, endStr] = rangeHeader.replace('bytes=', '').split('-');
          const start = startStr ? Number(startStr) : 0;
          const end = endStr ? Math.min(Number(endStr), totalSize - 1) : totalSize - 1;
          if (start >= 0 && start <= end && end < totalSize) {
            res.status(206);
            res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
            res.setHeader('Content-Length', String(end - start + 1));
            fs.createReadStream(resolvedApk, { start, end }).pipe(res);
            return;
          }
        }
        res.setHeader('Content-Length', String(totalSize));
        fs.createReadStream(resolvedApk).pipe(res);
        return;
      }

      if (!safeExternalUrl) {
        res.status(404).json({ error: 'تعذر العثور على ملف APK المستضاف على خوادم المتجر' });
        return;
      }
    }

    if (safeExternalUrl) {
      const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
        .split(',')[0]
        .trim()
        .toLowerCase();
      let pointsToSelf = false;
      try {
        const parsedExt = new URL(safeExternalUrl);
        pointsToSelf =
          parsedExt.host.toLowerCase() === reqHost &&
          parsedExt.pathname.includes(`/apps/${encodeURIComponent(found.id)}/download.apk`);
      } catch {
        pointsToSelf = false;
      }

      if (!pointsToSelf) {
        try {
          const streamed = await streamExternalApkSafely(
            safeExternalUrl,
            req,
            res,
            downloadFilename,
            dispositionMode
          );
          if (streamed) return;
        } catch (err) {
          console.warn('External APK stream fallback error:', err);
        }
        res.status(502).json({ error: 'تعذر جلب ملف APK من رابط الاستضافة الخارجية حالياً' });
        return;
      }
    }

    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', `${dispositionMode}; filename="${downloadFilename}"`);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    const buf = await buildDynamicApkBuffer(found);
    res.setHeader('Content-Length', String(buf.length));
    res.send(buf);
  }

  // Direct store-hosted APK download endpoints (HTTP Byte-Range supported, no external redirect)
  app.get(['/api/apps/:id/install-apk', '/apps/:id/download.apk'], async (req, res) => {
    const found = db.apps.find((a) => a.id === req.params.id);
    if (!found) {
      res.status(404).json({ error: 'التطبيق غير موجود' });
      return;
    }
    await streamStoreApk(req, res, found);
  });

  app.get('/s/:code/download.apk', async (req, res) => {
    const code = String(req.params.code || '').trim();
    if (!/^[a-zA-Z0-9_-]{4,32}$/.test(code)) {
      res.status(400).json({ error: 'الرابط القصير غير صالح' });
      return;
    }
    const { app: found } = resolveShortLinkEntry(code);
    if (!found) {
      res.status(404).json({ error: 'التطبيق غير موجود' });
      return;
    }
    await streamStoreApk(req, res, found);
  });

  // Submit a rating and review
  app.post('/api/apps/:id/reviews', async (req, res) => {
    const found = db.apps.find((a) => a.id === req.params.id);
    if (!found) {
      res.status(404).json({ error: 'التطبيق غير موجود' });
      return;
    }

    const body = req.body as { authorName?: string; rating?: number; comment?: string };
    const rating = Number(body.rating);

    if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
      res.status(400).json({ error: 'يرجى اختيار تقييم من 1 إلى 5 نجوم' });
      return;
    }

    const roundedRating = Math.min(5, Math.max(1, Math.round(rating)));
    const authorName = String(body.authorName || '').trim() || 'مستخدم المتجر';
    const comment = String(body.comment || '').trim() || `تقييم ${roundedRating} من 5 نجوم`;

    const newReview: ReviewItem = {
      id: `rev-${crypto.randomBytes(5).toString('hex')}`,
      appId: found.id,
      authorName: authorName.slice(0, 60),
      rating: roundedRating,
      comment: comment.slice(0, 1200),
      createdAt: new Date().toISOString(),
      helpfulCount: 0,
    };

    db.reviews.unshift(newReview);
    const appReviews = db.reviews.filter((r) => r.appId === found.id);
    const stats = computeRatingStats(appReviews);
    found.averageRating = stats.averageRating;
    found.reviewCount = stats.reviewCount;
    found.ratingDistribution = stats.ratingDistribution;
    found.updatedAt = new Date().toISOString();

    await saveStore(db);
    res.status(201).json({ review: newReview, app: found });
  });

  // Helpful vote on a review
  app.post('/api/apps/:id/reviews/:reviewId/helpful', async (req, res) => {
    const review = db.reviews.find((r) => r.id === req.params.reviewId && r.appId === req.params.id);
    if (!review) {
      res.status(404).json({ error: 'المراجعة غير موجودة' });
      return;
    }
    review.helpfulCount += 1;
    await saveStore(db);
    res.json({ helpfulCount: review.helpfulCount });
  });

  // Delete an uploaded app (owner or store admin)
  app.delete('/api/apps/:id', async (req, res) => {
    const developerUser = await verifyDeveloperRequest(req);
    if (!developerUser) {
      res.status(401).json({ error: 'يجب تسجيل الدخول بحساب المطور لحذف التطبيق' });
      return;
    }

    const idx = db.apps.findIndex((a) => a.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'التطبيق غير موجود' });
      return;
    }

    const target = db.apps[idx];
    if ((!target.ownerUid || target.ownerUid !== developerUser.uid) && !isServerAdminEmail(developerUser.email)) {
      res.status(403).json({ error: 'لا تملك صلاحية حذف هذا التطبيق' });
      return;
    }

    const [removed] = db.apps.splice(idx, 1);
    db.reviews = db.reviews.filter((r) => r.appId !== removed.id);
    if (Array.isArray(db.shortLinks)) {
      db.shortLinks = db.shortLinks.filter((s) => s.appId !== removed.id);
    }

    if (removed.hasCustomApk && removed.apkFilename) {
      const resolvedApk = path.resolve(APKS_DIR, path.basename(removed.apkFilename));
      const baseResolved = path.resolve(APKS_DIR) + path.sep;
      if (resolvedApk.startsWith(baseResolved) && fs.existsSync(resolvedApk)) {
        fs.promises.unlink(resolvedApk).catch(() => {});
      }
    }
    await saveStore(db);
    res.json({ deleted: true });
  });

  // Short link registration & lookup (for manual-auth & server apps alike)
  app.post('/api/short-links', async (req, res) => {
    const body = req.body as {
      appId?: unknown;
      appName?: unknown;
      developer?: unknown;
      shortDescription?: unknown;
      versionName?: unknown;
      iconUrl?: unknown;
      previewImageUrl?: unknown;
    };
    const appId = typeof body.appId === 'string' ? body.appId.trim() : '';
    if (!appId || !/^[a-zA-Z0-9_-]{1,128}$/.test(appId)) {
      res.status(400).json({ error: 'معرّف التطبيق غير صالح' });
      return;
    }

    const developerUser = await verifyDeveloperRequest(req);
    const existingApp = db.apps.find((a) => a.id === appId);
    if (!existingApp && !developerUser) {
      res.status(401).json({ error: 'يرجى تسجيل الدخول لإنشاء رابط قصير جديد' });
      return;
    }

    const now = new Date().toISOString();
    const code = existingApp?.shortCode || generateShortCodeForAppId(appId);
    const safeIcon =
      typeof body.iconUrl === 'string' && body.iconUrl.trim().length <= 140_000
        ? body.iconUrl.trim()
        : existingApp?.iconUrl || './media/store/brand_nabd.svg';
    const safePreview =
      typeof body.previewImageUrl === 'string' && body.previewImageUrl.trim().length <= 140_000
        ? body.previewImageUrl.trim()
        : existingApp?.screenshots?.[0];

    if (!Array.isArray(db.shortLinks)) db.shortLinks = [];
    const existingLink = db.shortLinks.find((s) => s.code === code || s.appId === appId);
    const nextRecord: ShortLinkRecord = {
      code,
      appId,
      appName:
        (typeof body.appName === 'string' && body.appName.trim().slice(0, 120)) ||
        existingApp?.name ||
        'تطبيق',
      developer:
        (typeof body.developer === 'string' && body.developer.trim().slice(0, 120)) ||
        existingApp?.developer ||
        developerUser?.name ||
        'مطور مستقل',
      shortDescription:
        (typeof body.shortDescription === 'string' && body.shortDescription.trim().slice(0, 240)) ||
        existingApp?.shortDescription ||
        '',
      versionName:
        (typeof body.versionName === 'string' && body.versionName.trim().slice(0, 64)) ||
        existingApp?.versionName ||
        '1.0.0',
      iconUrl: safeIcon,
      ...(safePreview ? { previewImageUrl: safePreview } : {}),
      ownerUid: existingApp?.ownerUid || developerUser?.uid,
      createdAt: existingLink?.createdAt || existingApp?.createdAt || now,
      updatedAt: now,
    };

    if (existingLink) {
      Object.assign(existingLink, nextRecord);
    } else {
      db.shortLinks.unshift(nextRecord);
    }
    if (existingApp) {
      existingApp.shortCode = code;
      if (safeIcon.startsWith('data:image/') && (!existingApp.iconUrl || existingApp.iconUrl.startsWith('./uploads/'))) {
        existingApp.iconUrl = safeIcon;
      }
    }
    await saveStore(db);
    res.json({ code, shortLink: nextRecord });
  });

  function resolveShortLinkEntry(code: string): { shortLink: ShortLinkRecord | null; app: StoreApp | null } {
    const normalized = code.trim();
    const shortList = db.shortLinks || [];
    const foundLink = shortList.find((s) => s.code === normalized) || null;
    let foundApp = foundLink ? db.apps.find((a) => a.id === foundLink.appId) || null : null;
    if (!foundApp) {
      foundApp =
        db.apps.find(
          (a) => a.shortCode === normalized || generateShortCodeForAppId(a.id) === normalized
        ) || null;
    }
    if (!foundLink && foundApp) {
      return { shortLink: upsertServerShortLink(db, foundApp), app: foundApp };
    }
    return { shortLink: foundLink, app: foundApp };
  }

  app.get('/api/short-links/:code', (req, res) => {
    const code = String(req.params.code || '').trim();
    if (!/^[a-zA-Z0-9_-]{4,32}$/.test(code)) {
      res.status(400).json({ error: 'الرابط القصير غير صالح' });
      return;
    }
    const { shortLink, app: foundApp } = resolveShortLinkEntry(code);
    if (!shortLink && !foundApp) {
      res.status(404).json({ error: 'الرابط القصير غير موجود' });
      return;
    }
    const appReviews = foundApp
      ? db.reviews
          .filter((r) => r.appId === foundApp.id)
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      : [];
    res.json({ shortLink, app: foundApp, reviews: appReviews });
  });

  // Public HTTPS URL shortener proxy (SSRF-safe, preserves #p55z hash fragments)
  app.post('/api/shorten', async (req, res) => {
    const body = req.body as { url?: unknown };
    const rawUrl = typeof body?.url === 'string' ? body.url.trim() : '';
    if (!rawUrl || rawUrl.length > 2048) {
      res.status(400).json({ error: 'يرجى إرسال رابط HTTPS صالح للتقصير' });
      return;
    }
    try {
      const safeTarget = await assertPublicHttpsUrlSafe(rawUrl);
      if (safeTarget.length <= 78 && !safeTarget.includes('#p55')) {
        res.json({ shortUrl: safeTarget, provider: 'already-short' });
        return;
      }
      try {
        const isgdRes = await fetch(
          `https://is.gd/create.php?format=json&url=${encodeURIComponent(safeTarget)}`,
          { signal: AbortSignal.timeout(5500) }
        );
        if (isgdRes.ok) {
          const data = (await isgdRes.json()) as { shorturl?: string };
          if (typeof data.shorturl === 'string' && data.shorturl.startsWith('https://is.gd/')) {
            res.json({ shortUrl: data.shorturl.trim(), provider: 'is.gd' });
            return;
          }
        }
      } catch {
        // Fallback to da.gd
      }
      const dagdRes = await fetch(
        `https://da.gd/s?url=${encodeURIComponent(safeTarget)}`,
        { signal: AbortSignal.timeout(5500) }
      );
      if (dagdRes.ok) {
        const shortText = (await dagdRes.text()).trim();
        if (shortText.startsWith('https://da.gd/')) {
          res.json({ shortUrl: shortText, provider: 'da.gd' });
          return;
        }
      }
      res.status(502).json({ error: 'خدمة تقصير الروابط غير متاحة مؤقتاً' });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'الرابط غير صالح للتقصير',
      });
    }
  });

  async function sendShareImageForRef(
    res: express.Response,
    primaryRef?: string,
    secondaryRef?: string
  ): Promise<void> {
    const candidates = [primaryRef, secondaryRef].filter(
      (v): v is string => typeof v === 'string' && v.trim().length > 0
    );

    for (const raw of candidates) {
      const ref = raw.trim().replace(/^\/(?:Play55|Omran-?play-?store)(?=\/)/i, '');
      const dataMatch = /^data:(image\/(?:png|jpeg|jpg|webp|svg\+xml));base64,([A-Za-z0-9+/=]+)$/i.exec(ref);
      if (dataMatch) {
        const mime = dataMatch[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : dataMatch[1].toLowerCase();
        const buf = Buffer.from(dataMatch[2], 'base64');
        res.setHeader('Content-Type', mime);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.send(buf);
        return;
      }

      const cleanRel = ref.replace(/^\.\//, '/');
      if (cleanRel.startsWith('/uploads/')) {
        const relSub = cleanRel.slice('/uploads/'.length);
        const target = path.resolve(UPLOADS_DIR, relSub);
        const pubTarget = path.resolve(PUBLIC_UPLOADS_DIR, relSub);
        const fileToSend = fs.existsSync(target) ? target : fs.existsSync(pubTarget) ? pubTarget : null;
        if (fileToSend && (fileToSend.startsWith(UPLOADS_DIR + path.sep) || fileToSend.startsWith(PUBLIC_UPLOADS_DIR + path.sep))) {
          res.setHeader('Cache-Control', 'public, max-age=86400');
          res.sendFile(fileToSend);
          return;
        }
      }

      if (cleanRel.startsWith('/media/')) {
        const relSub = cleanRel.slice('/media/'.length);
        const mediaBase = path.join(ROOT_DIR, 'public/media');
        const target = path.resolve(mediaBase, relSub);
        if (target.startsWith(mediaBase + path.sep) && fs.existsSync(target)) {
          res.setHeader('Cache-Control', 'public, max-age=86400');
          res.sendFile(target);
          return;
        }
      }

      const brandMatch = /^\/api\/brand-icon\/([a-z0-9_-]+)$/i.exec(cleanRel);
      if (brandMatch?.[1]) {
        res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.send(renderBrandIconSvg(brandMatch[1]));
        return;
      }
    }

    const fallbackImg = path.join(ROOT_DIR, 'public/media/store/app_icon_atlas_1795812501468.jpg');
    if (fs.existsSync(fallbackImg)) {
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.sendFile(fallbackImg);
      return;
    }
    res.status(404).end();
  }

  app.get('/api/apps/:id/share-image', async (req, res) => {
    const found = db.apps.find((a) => a.id === req.params.id);
    if (!found) {
      await sendShareImageForRef(res);
      return;
    }
    await sendShareImageForRef(res, found.iconUrl, found.screenshots?.[0]);
  });

  app.get('/s/:code/image', async (req, res) => {
    const code = String(req.params.code || '').trim();
    const { shortLink, app: foundApp } = resolveShortLinkEntry(code);
    await sendShareImageForRef(
      res,
      shortLink?.iconUrl || foundApp?.iconUrl,
      shortLink?.previewImageUrl || foundApp?.screenshots?.[0]
    );
  });

  // Return proper 404 for missing static media or API paths rather than falling through to index.html
  app.use(['/uploads', '/media', '/api'], (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  function escapeHtmlAttr(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function injectShareMetaIntoHtml(
    html: string,
    req: express.Request,
    meta: {
      title: string;
      description: string;
      imagePath: string;
      pageUrl: string;
      injectBaseHref?: boolean;
    }
  ): string {
    const proto = String(req.headers['x-forwarded-proto'] || (req.secure ? 'https' : 'http')).split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000').split(',')[0].trim();
    const origin = `${proto}://${host}`;
    const absImg = meta.imagePath.startsWith('http') ? meta.imagePath : `${origin}${meta.imagePath}`;
    const absUrl = meta.pageUrl.startsWith('http') ? meta.pageUrl : `${origin}${meta.pageUrl}`;
    const safeTitle = escapeHtmlAttr(meta.title);
    const safeDesc = escapeHtmlAttr(meta.description);
    const safeImg = escapeHtmlAttr(absImg);
    const safeUrl = escapeHtmlAttr(absUrl);

    let out = html
      .replace(/<head>/i, `<head>\n    ${meta.injectBaseHref ? '<meta name="omran-ssr" content="1" />' : ''}`)
      .replace(/<title>[\s\S]*?<\/title>/i, `<title>${safeTitle}</title>`)
      .replace(/<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i, `<meta name="description" content="${safeDesc}" />`)
      .replace(/<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i, `<meta property="og:title" content="${safeTitle}" />`)
      .replace(/<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i, `<meta property="og:description" content="${safeDesc}" />`)
      .replace(/<meta\s+property="og:image"\s+content="[^"]*"\s*\/?>/i, `<meta property="og:image" content="${safeImg}" />`)
      .replace(
        '</head>',
        `  <meta property="og:url" content="${safeUrl}" />\n    <meta name="twitter:title" content="${safeTitle}" />\n    <meta name="twitter:description" content="${safeDesc}" />\n    <meta name="twitter:image" content="${safeImg}" />\n    <link rel="icon" href="${safeImg}" />\n${meta.injectBaseHref ? '    <base href="/" />\n' : ''}  </head>`
      );
    return out;
  }

  function resolveMetaForRequest(req: express.Request): {
    title: string;
    description: string;
    imagePath: string;
    pageUrl: string;
    injectBaseHref?: boolean;
  } | null {
    const codeParam =
      typeof req.params?.code === 'string'
        ? req.params.code
        : typeof req.query.s === 'string'
        ? req.query.s
        : '';
    const appParam =
      typeof req.params?.id === 'string'
        ? req.params.id
        : typeof req.query.app === 'string'
        ? req.query.app
        : '';

    if (codeParam && /^[a-zA-Z0-9_-]{4,32}$/.test(codeParam)) {
      const { shortLink, app: foundApp } = resolveShortLinkEntry(codeParam);
      if (shortLink || foundApp) {
        const appName = shortLink?.appName || foundApp?.name || `تطبيق ${STORE_NAME}`;
        const ver = shortLink?.versionName || foundApp?.versionName || '1.0.0';
        const dev = shortLink?.developer || foundApp?.developer || STORE_NAME;
        const desc =
          shortLink?.shortDescription ||
          foundApp?.shortDescription ||
          `تثبيت تطبيق ${appName} مباشرة بصيغة APK عبر متجر ${STORE_NAME}.`;
        return {
          title: `${appName} (v${ver}) — ${STORE_NAME}`,
          description: `${desc} · المطور: ${dev}`,
          imagePath: `/s/${encodeURIComponent(codeParam)}/image`,
          pageUrl: req.originalUrl || `/s/${encodeURIComponent(codeParam)}`,
          injectBaseHref: Boolean(req.params?.code),
        };
      }
      if (req.params?.code) {
        return {
          title: STORE_NAME,
          description: `تثبيت تطبيق أندرويد مباشرة عبر الرابط القصير في ${STORE_NAME}.`,
          imagePath: '/media/store/app_icon_atlas_1795812501468.jpg',
          pageUrl: req.originalUrl || `/s/${encodeURIComponent(codeParam)}`,
          injectBaseHref: true,
        };
      }
    }

    if (appParam && /^[a-zA-Z0-9_-]{1,128}$/.test(appParam)) {
      const foundApp = db.apps.find((a) => a.id === appParam);
      if (foundApp) {
        return {
          title: `${foundApp.name} (v${foundApp.versionName}) — ${STORE_NAME}`,
          description: `${foundApp.shortDescription} · المطور: ${foundApp.developer} · ${foundApp.sizeMB.toFixed(1)} MB`,
          imagePath: `/api/apps/${encodeURIComponent(foundApp.id)}/share-image`,
          pageUrl: req.originalUrl || `/apps/${encodeURIComponent(foundApp.id)}`,
          injectBaseHref: Boolean(req.params?.id),
        };
      }
      if (req.params?.id) {
        return {
          title: STORE_NAME,
          description: `صفحة التطبيق المباشرة على منصة ${STORE_NAME}.`,
          imagePath: '/media/store/app_icon_atlas_1795812501468.jpg',
          pageUrl: req.originalUrl || `/apps/${encodeURIComponent(appParam)}`,
          injectBaseHref: true,
        };
      }
    }

    return null;
  }

  // Mount Vite dev middleware or production dist with dynamic OG meta & <base href="/" /> injection
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });

    app.get(['/apps/:id', '/app/:id', '/s/:code', '/'], async (req, res, next) => {
      const meta = resolveMetaForRequest(req);
      if (!meta) {
        next();
        return;
      }
      try {
        const rawHtml = await fs.promises.readFile(path.join(ROOT_DIR, 'index.html'), 'utf8');
        const transformed = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        const injected = injectShareMetaIntoHtml(transformed, req, meta);
        res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').send(injected);
      } catch (err) {
        next(err);
      }
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.join(ROOT_DIR, 'dist');
    app.use(express.static(distDir));
    app.get(['/apps/:id', '/app/:id', '/s/:code', '*'], async (req, res) => {
      const distIndex = path.join(distDir, 'index.html');
      const meta = resolveMetaForRequest(req);
      if (!meta) {
        res.sendFile(distIndex);
        return;
      }
      try {
        const rawHtml = await fs.promises.readFile(distIndex, 'utf8');
        const injected = injectShareMetaIntoHtml(rawHtml, req, meta);
        res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').send(injected);
      } catch {
        res.sendFile(distIndex);
      }
    });
  }

  // Always return JSON for upload/multer or unexpected route errors so the client never receives HTML 500
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      if (err instanceof multer.MulterError) {
        const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
        const message =
          err.code === 'LIMIT_FILE_SIZE'
            ? 'حجم الملف يتجاوز الحد الأقصى المسموح به (250 MB)'
            : 'خطأ في معالجة الملفات المرفوعة، يرجى المحاولة مجدداً';
        res.status(status).json({ error: message });
        return;
      }
      console.error('Unhandled server error:', err);
      res.status(500).json({ error: 'حدث خطأ غير متوقع في الخادم' });
    }
  );

  const PORT = Number(process.env.PORT) || 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`${STORE_NAME} server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
