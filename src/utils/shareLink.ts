import type { AppCategory, StoreApp } from '../types.ts';

const VALID_APP_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const VALID_SHORT_CODE_RE = /^[a-zA-Z0-9_-]{4,32}$/;

const VALID_CATEGORIES = new Set<AppCategory>([
  'الإنتاجية',
  'الأدوات',
  'الصوتيات',
  'التعليم',
  'الأعمال',
  'التصوير',
  'الألعاب',
]);

export const FALLBACK_APP_IDS = new Set<string>();

export function isValidAppId(id: string): boolean {
  return VALID_APP_ID_RE.test(id);
}

export function isValidShortCode(code: string): boolean {
  return VALID_SHORT_CODE_RE.test(code);
}

/**
 * Deterministic compact 6-char short code derived from app.id so updates preserve the exact same short URL.
 */
export function generateShortCodeForAppId(appId: string): string {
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

function cleanExtractedAppId(raw: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/\/+$/, '');
  return isValidAppId(cleaned) ? cleaned : null;
}

function cleanExtractedShortCode(raw: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/\/+$/, '');
  return isValidShortCode(cleaned) ? cleaned : null;
}

export function extractAppIdFromLocation(href?: string): string | null {
  try {
    const rawHref = href ?? (typeof window !== 'undefined' ? window.location.href : '');
    if (!rawHref) return null;
    const url = new URL(rawHref, 'https://omran-play-store.local');

    const queryId = cleanExtractedAppId(url.searchParams.get('app'));
    if (queryId) return queryId;

    const pathMatch =
      /(?:^|\/)(?:apps|app)\/([a-zA-Z0-9_-]{1,128})(?:\/(?:install|download(?:\.apk)?))?\/?$/i.exec(
        url.pathname
      );
    if (pathMatch?.[1] && isValidAppId(pathMatch[1])) {
      return pathMatch[1];
    }

    const hash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;
    if (!hash) return null;

    if (hash.startsWith('/?')) {
      const hashParams = new URLSearchParams(hash.slice(2));
      const fromHashPath = cleanExtractedAppId(hashParams.get('app'));
      if (fromHashPath) return fromHashPath;
    }

    const hashPathMatch =
      /^\/?(?:apps|app)\/([a-zA-Z0-9_-]{1,128})(?:\/(?:install|download(?:\.apk)?))?\/?$/i.exec(
        hash
      );
    if (hashPathMatch?.[1] && isValidAppId(hashPathMatch[1])) {
      return hashPathMatch[1];
    }

    if (hash.includes('app=') && !hash.startsWith('p55=') && !hash.startsWith('p55z=')) {
      const hashParams = new URLSearchParams(hash.replace(/^\//, ''));
      const fromHash = cleanExtractedAppId(hashParams.get('app'));
      if (fromHash) return fromHash;
    }

    return null;
  } catch {
    return null;
  }
}

export function extractShortCodeFromLocation(href?: string): string | null {
  try {
    const rawHref = href ?? (typeof window !== 'undefined' ? window.location.href : '');
    if (!rawHref) return null;
    const url = new URL(rawHref, 'https://omran-play-store.local');

    const queryShort = cleanExtractedShortCode(url.searchParams.get('s'));
    if (queryShort) return queryShort;

    const pathMatch =
      /(?:^|\/)s\/([a-zA-Z0-9_-]{4,32})(?:\/(?:install|download(?:\.apk)?))?\/?$/i.exec(
        url.pathname
      );
    if (pathMatch?.[1] && isValidShortCode(pathMatch[1])) {
      return pathMatch[1];
    }

    const hash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;
    if (hash && !hash.startsWith('p55=') && !hash.startsWith('p55z=')) {
      if (hash.startsWith('/?')) {
        const hp = new URLSearchParams(hash.slice(2));
        const fromHp = cleanExtractedShortCode(hp.get('s'));
        if (fromHp) return fromHp;
      }
      const hashPathMatch =
        /^\/?s\/([a-zA-Z0-9_-]{4,32})(?:\/(?:install|download(?:\.apk)?))?\/?$/i.exec(hash);
      if (hashPathMatch?.[1]) return hashPathMatch[1];
    }

    return null;
  } catch {
    return null;
  }
}

export function extractTabFromLocation(href?: string): 'upload' | null {
  try {
    const rawHref = href ?? (typeof window !== 'undefined' ? window.location.href : '');
    if (!rawHref) return null;
    const url = new URL(rawHref, 'https://omran-play-store.local');
    const tabParam = (url.searchParams.get('tab') || '').trim().toLowerCase();
    if (tabParam === 'upload' || tabParam === 'studio' || tabParam === 'dashboard') {
      return 'upload';
    }
    if (/(?:^|\/)(?:upload|studio|dashboard)\/?$/i.test(url.pathname)) {
      return 'upload';
    }
    const hash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;
    if (/^\/?(?:upload|studio|dashboard)\/?$/i.test(hash)) {
      return 'upload';
    }
    return null;
  } catch {
    return null;
  }
}

export function hasInstallIntentInLocation(href?: string): boolean {
  try {
    const rawHref = href ?? (typeof window !== 'undefined' ? window.location.href : '');
    if (!rawHref) return false;
    const url = new URL(rawHref, 'https://omran-play-store.local');
    if (url.searchParams.get('install') === '1' || url.searchParams.get('install') === 'true') {
      return true;
    }
    return /\/(?:install|download(?:\.apk)?)\/?$/i.test(url.pathname);
  } catch {
    return false;
  }
}

export function hasEmbeddedSnapshotInHash(href?: string): boolean {
  try {
    const rawHref = href ?? (typeof window !== 'undefined' ? window.location.href : '');
    if (!rawHref) return false;
    const url = new URL(rawHref, 'https://omran-play-store.local');
    const hash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;
    return /(?:^|[&/?])(?:p55|p55z)=[A-Za-z0-9_-]+/.test(hash);
  } catch {
    return false;
  }
}

export function getAppBasePathname(pathname?: string): string {
  const raw = pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/');
  const stripped = raw
    .replace(/\/index\.html$/i, '/')
    .replace(/\/(?:s|apps|app)\/[^/]+(?:\/(?:install|download(?:\.apk)?))?\/?$/i, '/')
    .replace(/\/(?:upload|studio|dashboard)\/?$/i, '/');
  if (!stripped) return '/';
  return stripped.endsWith('/') ? stripped : `${stripped}/`;
}

export function resolveStorePath(relativePath: string): string {
  const cleanRel = relativePath.replace(/^\.\//, '').replace(/^\/+/, '');
  const basePath = typeof window !== 'undefined' ? getAppBasePathname(window.location.pathname) : '/';
  return `${basePath}${cleanRel}`;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(encoded: string): Uint8Array {
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((encoded.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function encodeBase64UrlUtf8(input: string): string {
  return bytesToBase64Url(new TextEncoder().encode(input));
}

function decodeBase64UrlUtf8(encoded: string): string {
  return new TextDecoder().decode(base64UrlToBytes(encoded));
}

async function deflateStringToBase64Url(input: string): Promise<string | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const stream = new Blob([new TextEncoder().encode(input)])
      .stream()
      .pipeThrough(new CompressionStream('deflate-raw'));
    const ab = await new Response(stream).arrayBuffer();
    return bytesToBase64Url(new Uint8Array(ab));
  } catch {
    return null;
  }
}

async function inflateBase64UrlToString(encoded: string): Promise<string | null> {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const bytes = base64UrlToBytes(encoded);
    const stream = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer])
      .stream()
      .pipeThrough(new DecompressionStream('deflate-raw'));
    return await new Response(stream).text();
  } catch {
    return null;
  }
}

function sanitizeHttpsUrl(raw?: string): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return undefined;
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function sanitizeImageRefForHash(url: string, maxDataLen: number): string {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim().replace(/^\/(?:Play55|Omran-?play-?store)(?=\/)/i, '');
  if (trimmed.startsWith('data:')) {
    return trimmed.length <= maxDataLen ? trimmed : '';
  }
  const storeMatch =
    /^\.?\/?(?:src\/assets\/images|media\/store)\/([a-zA-Z0-9._-]+\.(?:jpg|jpeg|png|webp|svg))$/i.exec(
      trimmed
    );
  if (storeMatch?.[1]) {
    return `./media/store/${storeMatch[1]}`;
  }
  const brandMatch = /^\.?\/?api\/brand-icon\/([a-z0-9_-]+)$/i.exec(trimmed);
  if (brandMatch?.[1]) {
    return `./api/brand-icon/${brandMatch[1].toLowerCase()}`;
  }
  if (trimmed.startsWith('https://')) {
    return trimmed.length <= 1000 && !/\s/.test(trimmed) ? trimmed : '';
  }
  return '';
}

function compactImageViaCanvas(
  src: string,
  maxChars: number,
  maxDim: number
): Promise<string> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return Promise.resolve('');
  }
  return new Promise<string>((resolve) => {
    const img = new Image();
    if (/^https?:\/\//i.test(src)) {
      try {
        if (typeof window !== 'undefined' && new URL(src).origin !== window.location.origin) {
          img.crossOrigin = 'anonymous';
        }
      } catch {
        // Ignore URL parsing issues
      }
    }
    img.onload = () => {
      try {
        const naturalW = img.naturalWidth || img.width || maxDim;
        const naturalH = img.naturalHeight || img.height || maxDim;
        const factors = [1, 0.72, 0.5, 0.34];
        const attempts: Array<[string, number]> = [
          ['image/webp', 0.78],
          ['image/webp', 0.58],
          ['image/jpeg', 0.68],
          ['image/jpeg', 0.45],
        ];
        for (const factor of factors) {
          const targetDim = Math.max(48, Math.round(maxDim * factor));
          const ratio = Math.min(1, targetDim / Math.max(naturalW, naturalH, 1));
          const width = Math.max(1, Math.round(naturalW * ratio));
          const height = Math.max(1, Math.round(naturalH * ratio));
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve('');
            return;
          }
          ctx.clearRect(0, 0, width, height);
          ctx.drawImage(img, 0, 0, width, height);
          for (const [mime, quality] of attempts) {
            const out = canvas.toDataURL(mime, quality);
            if (out.startsWith(`data:${mime}`) && out.length <= maxChars) {
              resolve(out);
              return;
            }
          }
        }
        resolve('');
      } catch {
        resolve('');
      }
    };
    img.onerror = () => resolve('');
    img.src = src;
  });
}

async function prepareImageForHashSnapshot(
  rawUrl: string,
  maxChars: number,
  maxDim: number
): Promise<string> {
  const direct = sanitizeImageRefForHash(rawUrl, maxChars);
  if (direct) return direct;
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';

  if (trimmed.startsWith('data:image/')) {
    return await compactImageViaCanvas(trimmed, maxChars, maxDim);
  }

  const normalizedRel = trimmed.replace(/^\/(?:Play55|Omran-?play-?store)(?=\/)/i, '');
  const fetchTarget = normalizedRel.startsWith('/uploads/')
    ? resolveStorePath(normalizedRel.slice(1))
    : normalizedRel.startsWith('uploads/')
    ? resolveStorePath(normalizedRel)
    : normalizedRel.startsWith('blob:')
    ? normalizedRel
    : '';

  if (!fetchTarget || typeof fetch !== 'function' || typeof URL === 'undefined') {
    return '';
  }

  try {
    const res = await fetch(fetchTarget);
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.startsWith('image/')) return '';
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    try {
      return await compactImageViaCanvas(objUrl, maxChars, maxDim);
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  } catch {
    return '';
  }
}

const MAX_WHATSAPP_SAFE_URL_CHARS = 1550;
const MAX_QR_SAFE_URL_CHARS = 1350;

export async function compactAppImagesForSnapshot(app: StoreApp): Promise<StoreApp> {
  const iconCandidate = await prepareImageForHashSnapshot(app.iconUrl, 850, 64);
  return {
    ...app,
    iconUrl: iconCandidate || app.iconUrl,
    // Full screenshots belong in Firestore/server storage, never inside URL hashes
    screenshots: [],
  };
}

interface CompactShareSnapshot {
  v: 1;
  id: string;
  n: string;
  dev: string;
  cat: AppCategory;
  sd: string;
  fd: string;
  wn: string;
  pkg: string;
  vn: string;
  vc: string;
  ma: string;
  ar: string;
  sz: number;
  ic?: string;
  sc?: string[];
  fn?: string;
  hc?: boolean;
  bm?: boolean;
  sg?: boolean;
  ss?: string;
  cs?: string;
  as?: string;
  ex?: string;
  pc?: number;
  dl?: number;
  ou?: string;
  ca: string;
  ua: string;
}

export interface ShortLinkBuildOptions {
  originOverride?: string;
  pathnameOverride?: string;
  preferPathShortLink?: boolean;
  serverOnline?: boolean;
  /** Omit screenshots and non-tiny icons so the URL stays small enough for QR codes. */
  qrCompact?: boolean;
}

export function isGloballyHostedShareTarget(
  app: Pick<StoreApp, 'id' | 'syncedToCloud' | 'serverSynced'>,
  opts?: Pick<ShortLinkBuildOptions, 'serverOnline'>
): boolean {
  if (app.syncedToCloud || FALLBACK_APP_IDS.has(app.id)) {
    return true;
  }
  // Full-stack server routes (/apps/:id, /s/:code) only resolve when on an active Express server
  if (app.serverSynced && opts?.serverOnline) {
    return true;
  }
  return false;
}

function buildCompactSnapshotPayload(app: StoreApp, qrCompact = false): CompactShareSnapshot {
  return {
    v: 1,
    id: app.id,
    n: app.name.slice(0, 80),
    dev: app.developer.slice(0, 60),
    cat: app.category,
    sd: app.shortDescription.slice(0, 140),
    fd: app.fullDescription.slice(0, qrCompact ? 180 : 280),
    wn: (app.whatsNew || '').slice(0, qrCompact ? 0 : 120),
    pkg: app.packageName.slice(0, 100),
    vn: app.versionName.slice(0, 32),
    vc: app.versionCode.slice(0, 16),
    ma: app.minAndroid.slice(0, 24),
    ar: app.ageRating.slice(0, 12),
    sz: Number((Number(app.sizeMB) || 1).toFixed(2)),
    ic: qrCompact
      ? sanitizeImageRefForHash(app.iconUrl, 450) || undefined
      : sanitizeImageRefForHash(app.iconUrl, 900) || undefined,
    sc: [],
    fn: (app.apkFilename || '').slice(0, 100) || undefined,
    hc: app.hasCustomApk,
    bm: app.isBinaryManifest,
    sg: app.isSignedApk,
    ss: app.signatureScheme?.slice(0, 24),
    cs: app.signerCertSha256?.slice(0, 64),
    as: app.apkSha256?.slice(0, 64),
    ex: sanitizeHttpsUrl(app.externalApkUrl),
    pc: app.permissionsCount,
    dl: app.downloads,
    ou: app.ownerUid && isValidAppId(app.ownerUid) ? app.ownerUid : undefined,
    ca: app.createdAt,
    ua: app.updatedAt,
  };
}

function hydrateSnapshotPayload(
  parsed: Partial<CompactShareSnapshot>,
  expectedAppId?: string
): StoreApp | null {
  if (!parsed || parsed.v !== 1 || !parsed.id || !isValidAppId(parsed.id)) {
    return null;
  }
  if (expectedAppId && parsed.id !== expectedAppId) {
    return null;
  }
  if (typeof parsed.n !== 'string' || !parsed.n.trim() || typeof parsed.pkg !== 'string') {
    return null;
  }

  const category: AppCategory =
    parsed.cat && VALID_CATEGORIES.has(parsed.cat) ? parsed.cat : 'الأدوات';

  return {
    id: parsed.id,
    shortCode: generateShortCodeForAppId(parsed.id),
    name: parsed.n.slice(0, 120),
    developer: (typeof parsed.dev === 'string' && parsed.dev.trim() ? parsed.dev : 'مطور مستقل').slice(0, 120),
    category,
    shortDescription: (typeof parsed.sd === 'string' && parsed.sd.trim() ? parsed.sd : parsed.n).slice(0, 240),
    fullDescription: (typeof parsed.fd === 'string' && parsed.fd.trim() ? parsed.fd : parsed.sd || parsed.n).slice(0, 5000),
    whatsNew: (typeof parsed.wn === 'string' ? parsed.wn : '').slice(0, 1000),
    packageName: parsed.pkg.slice(0, 160),
    versionName: (typeof parsed.vn === 'string' && parsed.vn.trim() ? parsed.vn : '1.0.0').slice(0, 64),
    versionCode: (typeof parsed.vc === 'string' && parsed.vc.trim() ? parsed.vc : '1').slice(0, 32),
    minAndroid: (typeof parsed.ma === 'string' && parsed.ma.trim() ? parsed.ma : 'Android 8.0+').slice(0, 40),
    ageRating: (typeof parsed.ar === 'string' && parsed.ar.trim() ? parsed.ar : '+3').slice(0, 16),
    sizeMB: typeof parsed.sz === 'number' && parsed.sz > 0 ? parsed.sz : 1,
    iconUrl: typeof parsed.ic === 'string' ? sanitizeImageRefForHash(parsed.ic, 120_000) : '',
    screenshots: Array.isArray(parsed.sc)
      ? parsed.sc
          .filter((s): s is string => typeof s === 'string')
          .map((s) => sanitizeImageRefForHash(s, 120_000))
          .filter(Boolean)
          .slice(0, 8)
      : [],
    apkFilename: typeof parsed.fn === 'string' ? parsed.fn.slice(0, 200) : '',
    hasCustomApk: Boolean(parsed.hc),
    isBinaryManifest: typeof parsed.bm === 'boolean' ? parsed.bm : undefined,
    isSignedApk: typeof parsed.sg === 'boolean' ? parsed.sg : undefined,
    signatureScheme: typeof parsed.ss === 'string' ? parsed.ss.slice(0, 32) : undefined,
    signerCertSha256: typeof parsed.cs === 'string' ? parsed.cs.slice(0, 128) : undefined,
    apkSha256: typeof parsed.as === 'string' ? parsed.as.slice(0, 128) : undefined,
    externalApkUrl: sanitizeHttpsUrl(parsed.ex),
    permissionsCount: typeof parsed.pc === 'number' && parsed.pc >= 0 ? Math.floor(parsed.pc) : 0,
    downloads: typeof parsed.dl === 'number' && parsed.dl >= 0 ? Math.floor(parsed.dl) : 1,
    averageRating: 0,
    reviewCount: 0,
    ratingDistribution: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 },
    featured: false,
    syncedToCloud: false,
    ownerUid: typeof parsed.ou === 'string' && isValidAppId(parsed.ou) ? parsed.ou : undefined,
    createdAt: typeof parsed.ca === 'string' && parsed.ca ? parsed.ca : new Date().toISOString(),
    updatedAt: typeof parsed.ua === 'string' && parsed.ua ? parsed.ua : new Date().toISOString(),
  };
}

function appendSyncSnapshotHash(baseUrl: string, app: StoreApp, qrCompact = false): string {
  const basePart = baseUrl.split('#')[0];
  const compact = buildCompactSnapshotPayload(app, qrCompact);
  const maxTotalChars = qrCompact ? MAX_QR_SAFE_URL_CHARS : MAX_WHATSAPP_SAFE_URL_CHARS;
  const maxEncoded = Math.max(240, maxTotalChars - basePart.length - '#p55='.length);
  try {
    let encoded = encodeBase64UrlUtf8(JSON.stringify(compact));
    if (encoded.length > maxEncoded) {
      compact.wn = '';
      compact.fd = compact.sd.slice(0, 140);
      delete compact.cs;
      delete compact.as;
      encoded = encodeBase64UrlUtf8(JSON.stringify(compact));
    }
    if (encoded.length > maxEncoded) {
      delete compact.ic;
      compact.sc = [];
      encoded = encodeBase64UrlUtf8(JSON.stringify(compact));
    }
    if (encoded.length > maxEncoded) {
      compact.fd = '';
      compact.sd = compact.sd.slice(0, 80);
      encoded = encodeBase64UrlUtf8(JSON.stringify(compact));
    }
    return `${basePart}#p55=${encoded}`;
  } catch {
    return basePart;
  }
}

async function appendCompressedSnapshotHash(
  syncUrlWithHash: string,
  app: StoreApp,
  qrCompact = false
): Promise<string> {
  const basePart = syncUrlWithHash.split('#')[0];
  const maxTotalChars = qrCompact ? MAX_QR_SAFE_URL_CHARS : MAX_WHATSAPP_SAFE_URL_CHARS;
  const preparedApp = qrCompact ? { ...app, screenshots: [] } : await compactAppImagesForSnapshot(app);
  const compact = buildCompactSnapshotPayload(preparedApp, qrCompact);

  const tryEncode = async (payload: CompactShareSnapshot): Promise<string | null> => {
    const compressed = await deflateStringToBase64Url(JSON.stringify(payload));
    return compressed ? `${basePart}#p55z=${compressed}` : null;
  };

  let candidate = await tryEncode(compact);
  if (!candidate) {
    return appendSyncSnapshotHash(basePart, preparedApp, qrCompact);
  }
  if (candidate.length <= maxTotalChars) {
    return candidate;
  }

  // Step 1: Trim verbose fields & shrink icon to 48x48 WebP so WhatsApp never truncates
  const smallerIcon = app.iconUrl
    ? await prepareImageForHashSnapshot(app.iconUrl, 520, 48)
    : '';
  const step1: CompactShareSnapshot = {
    ...compact,
    wn: '',
    fd: compact.sd.slice(0, 140),
    ic: smallerIcon || undefined,
  };
  delete step1.cs;
  delete step1.as;
  candidate = await tryEncode(step1);
  if (candidate && candidate.length <= maxTotalChars) {
    return candidate;
  }

  // Step 2: Tiny 32x32 icon thumbnail
  const tinyIcon = app.iconUrl
    ? await prepareImageForHashSnapshot(app.iconUrl, 340, 32)
    : '';
  const step2: CompactShareSnapshot = {
    ...step1,
    ic: tinyIcon || undefined,
    fd: '',
    sd: compact.sd.slice(0, 90),
  };
  candidate = await tryEncode(step2);
  if (candidate && candidate.length <= maxTotalChars) {
    return candidate;
  }

  // Step 3: Metadata-only compressed payload (guaranteed tiny & 100% WhatsApp-clickable)
  const step3: CompactShareSnapshot = { ...step2 };
  delete step3.ic;
  candidate = await tryEncode(step3);
  if (candidate && candidate.length <= maxTotalChars) {
    return candidate;
  }

  const minimalOnly: CompactShareSnapshot = {
    v: 1,
    id: compact.id,
    n: compact.n.slice(0, 60),
    dev: compact.dev.slice(0, 40),
    cat: compact.cat,
    sd: compact.sd.slice(0, 60),
    fd: '',
    wn: '',
    pkg: compact.pkg,
    vn: compact.vn,
    vc: compact.vc,
    ma: compact.ma,
    ar: compact.ar,
    sz: compact.sz,
    hc: compact.hc,
    ex: compact.ex,
    ca: compact.ca,
    ua: compact.ua,
  };
  const minimalCandidate = await tryEncode(minimalOnly);
  return minimalCandidate || appendSyncSnapshotHash(basePart, preparedApp, true);
}

/**
 * Builds the canonical permanent internal app page URL on our store's own domain:
 * - Full-stack server: https://host/apps/APP_ID
 * - Cloud-synced (Firestore): https://host/path/?app=APP_ID
 * - Offline/local-only fallback: embeds compact <=1550 char #p55= snapshot so WhatsApp never truncates it
 */
export function buildCanonicalAppPageUrl(
  app: StoreApp,
  opts?: ShortLinkBuildOptions
): string {
  const origin =
    opts?.originOverride ??
    (typeof window !== 'undefined' ? window.location.origin : 'https://omran-play-store.local');
  const rawPath =
    opts?.pathnameOverride ??
    (typeof window !== 'undefined' ? getAppBasePathname(window.location.pathname) : '/');
  const pathname = rawPath.endsWith('/') ? rawPath : `${rawPath}/`;

  if (opts?.serverOnline && (app.serverSynced || app.syncedToCloud || opts?.preferPathShortLink)) {
    const cleanBase = pathname === '/' ? '' : pathname.replace(/\/$/, '');
    const pathUrl = `${origin}${cleanBase}/apps/${encodeURIComponent(app.id)}`;
    return isGloballyHostedShareTarget(app, opts)
      ? pathUrl
      : appendSyncSnapshotHash(pathUrl, app, opts?.qrCompact);
  }

  const queryUrl = `${origin}${pathname}?app=${encodeURIComponent(app.id)}`;
  if (isGloballyHostedShareTarget(app, opts)) {
    return queryUrl;
  }
  return appendSyncSnapshotHash(queryUrl, app, opts?.qrCompact);
}

export async function buildCompressedCanonicalAppUrl(
  app: StoreApp,
  opts?: ShortLinkBuildOptions
): Promise<string> {
  const syncUrl = buildCanonicalAppPageUrl(app, opts);
  if (isGloballyHostedShareTarget(app, opts)) {
    return syncUrl;
  }
  return await appendCompressedSnapshotHash(syncUrl, app, opts?.qrCompact);
}

/**
 * Builds the shortest possible direct share URL for an app:
 * - Full-stack server: https://host/s/CODE (embeds OpenGraph app image on the server)
 * - Cloud-synced (Firestore): https://host/path/?s=CODE (resolves /shortLinks/CODE with app image)
 * - Offline-only fallback: compact <=1550 char #p55z= snapshot safe for WhatsApp/SMS
 */
export function buildPermanentAppShareUrl(
  app: StoreApp,
  originOverrideOrOpts?: string | ShortLinkBuildOptions,
  pathnameOverride?: string
): string {
  const opts: ShortLinkBuildOptions =
    typeof originOverrideOrOpts === 'object' && originOverrideOrOpts !== null
      ? originOverrideOrOpts
      : { originOverride: originOverrideOrOpts, pathnameOverride };

  const origin =
    opts.originOverride ??
    (typeof window !== 'undefined' ? window.location.origin : 'https://omran-play-store.local');
  const rawPath =
    opts.pathnameOverride ??
    (typeof window !== 'undefined' ? getAppBasePathname(window.location.pathname) : '/');
  const pathname = rawPath.endsWith('/') ? rawPath : `${rawPath}/`;
  const code = app.shortCode && isValidShortCode(app.shortCode)
    ? app.shortCode
    : generateShortCodeForAppId(app.id);

  if (isGloballyHostedShareTarget(app, opts)) {
    if (opts.serverOnline && opts.preferPathShortLink) {
      const cleanBase = pathname === '/' ? '' : pathname.replace(/\/$/, '');
      return `${origin}${cleanBase}/s/${code}`;
    }
    return `${origin}${pathname}?s=${code}`;
  }

  const baseUrl = `${origin}${pathname}?s=${code}`;
  return appendSyncSnapshotHash(baseUrl, app, opts.qrCompact);
}

export async function buildCompressedShortShareUrl(
  app: StoreApp,
  opts?: ShortLinkBuildOptions
): Promise<string> {
  const syncUrl = buildPermanentAppShareUrl(app, opts);
  if (isGloballyHostedShareTarget(app, opts)) {
    return syncUrl;
  }
  return await appendCompressedSnapshotHash(syncUrl, app, opts?.qrCompact);
}

export function decodeSharedAppSnapshot(
  expectedAppId?: string,
  href?: string
): StoreApp | null {
  try {
    const rawHref = href ?? (typeof window !== 'undefined' ? window.location.href : '');
    if (!rawHref) return null;
    const url = new URL(rawHref, 'https://play55.local');
    const hash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;
    if (!hash) return null;

    const match = /(?:^|[&/?])p55=([A-Za-z0-9_-]+)/.exec(hash);
    if (!match?.[1]) return null;

    const parsed = JSON.parse(decodeBase64UrlUtf8(match[1])) as Partial<CompactShareSnapshot>;
    return hydrateSnapshotPayload(parsed, expectedAppId);
  } catch {
    return null;
  }
}

export async function decodeSharedAppSnapshotAsync(
  expectedAppId?: string,
  href?: string
): Promise<StoreApp | null> {
  const syncResult = decodeSharedAppSnapshot(expectedAppId, href);
  if (syncResult) return syncResult;
  try {
    const rawHref = href ?? (typeof window !== 'undefined' ? window.location.href : '');
    if (!rawHref) return null;
    const url = new URL(rawHref, 'https://play55.local');
    const hash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;
    if (!hash) return null;

    const match = /(?:^|[&/?])p55z=([A-Za-z0-9_-]+)/.exec(hash);
    if (!match?.[1]) return null;

    const jsonText = await inflateBase64UrlToString(match[1]);
    if (!jsonText) return null;
    const parsed = JSON.parse(jsonText) as Partial<CompactShareSnapshot>;
    return hydrateSnapshotPayload(parsed, expectedAppId);
  } catch {
    return null;
  }
}
