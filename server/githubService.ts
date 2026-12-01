import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { Readable } from 'node:stream';
import type express from 'express';
import { sanitizePublicHttpsApkUrl } from '../src/utils/urlValidation.ts';

export const GITHUB_TARGET_EMAIL = 'omranyehya210@gmail.com';
export const GITHUB_DEFAULT_REPO = 'albakal/Play55';
export const GITHUB_COOKIE_NAME = 'omran_gh_session';

const GITHUB_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const GITHUB_STATE_TTL_MS = 10 * 60 * 1000;

export interface GithubRepoSummary {
  fullName: string;
  private: boolean;
  defaultBranch: string;
}

export interface GithubProfileSummary {
  login: string;
  name: string;
  email: string;
  avatarUrl: string;
  matchesTargetEmail: boolean;
  repos: GithubRepoSummary[];
}

interface StoredGithubSession {
  sid: string;
  developerUid: string;
  accessToken: string;
  profile: GithubProfileSummary;
  expiresAt: number;
}

const githubSessions = new Map<string, StoredGithubSession>();

function isPrivateIpAddress(ip: string): boolean {
  const clean = ip.trim().toLowerCase().replace(/^::ffff:/, '');
  const version = net.isIP(clean);
  if (version === 4) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (version === 6) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('fe80') || clean.startsWith('ff')) {
      return true;
    }
    return false;
  }
  return true;
}

export async function assertPublicHttpsUrlSafe(rawUrl: string): Promise<string> {
  const safeUrl = sanitizePublicHttpsApkUrl(rawUrl);
  if (!safeUrl) {
    throw new Error('الرابط الخارجي يجب أن يبدأ بـ https:// ويشير إلى نطاق عام موثوق');
  }
  const parsed = new URL(safeUrl);
  if (net.isIP(parsed.hostname)) {
    if (isPrivateIpAddress(parsed.hostname)) {
      throw new Error('لا يُسمح باستخدام عناوين الشبكة الداخلية أو المحلية');
    }
    return safeUrl;
  }
  const resolved = await dns.lookup(parsed.hostname, { all: true });
  if (!Array.isArray(resolved) || resolved.length === 0) {
    throw new Error('تعذر التحقق من نطاق الرابط الخارجي');
  }
  for (const entry of resolved) {
    if (isPrivateIpAddress(entry.address)) {
      throw new Error('النطاق يشير إلى عنوان داخلي غير مسموح به');
    }
  }
  return safeUrl;
}

export async function streamExternalApkSafely(
  rawUrl: string,
  req: express.Request,
  res: express.Response,
  downloadFilename: string,
  dispositionMode: 'inline' | 'attachment'
): Promise<boolean> {
  let currentUrl = await assertPublicHttpsUrlSafe(rawUrl);
  let upstreamRes: Response | null = null;

  for (let hop = 0; hop < 5; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const headers: Record<string, string> = {
        'User-Agent': 'OmranPlayStore/1.0',
        Accept: 'application/vnd.android.package-archive,application/octet-stream,*/*',
      };
      if (typeof req.headers.range === 'string' && /^bytes=\d*-\d*$/.test(req.headers.range)) {
        headers.Range = req.headers.range;
      }

      const candidate = await fetch(currentUrl, {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });

      if (candidate.status >= 300 && candidate.status < 400) {
        const location = candidate.headers.get('location');
        await candidate.body?.cancel().catch(() => {});
        if (!location) {
          throw new Error('إعادة توجيه غير صالحة من الاستضافة الخارجية');
        }
        const resolvedNext = new URL(location, currentUrl).toString();
        currentUrl = await assertPublicHttpsUrlSafe(resolvedNext);
        continue;
      }

      upstreamRes = candidate;
      break;
    } finally {
      clearTimeout(timer);
    }
  }

  if (!upstreamRes || (!upstreamRes.ok && upstreamRes.status !== 206)) {
    return false;
  }

  const ct = (upstreamRes.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/html')) {
    await upstreamRes.body?.cancel().catch(() => {});
    return false;
  }

  res.status(upstreamRes.status);
  res.setHeader('Content-Type', 'application/vnd.android.package-archive');
  res.setHeader('Content-Disposition', `${dispositionMode}; filename="${downloadFilename}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');

  const contentLength = upstreamRes.headers.get('content-length');
  if (contentLength && /^\d+$/.test(contentLength)) {
    res.setHeader('Content-Length', contentLength);
  }
  const contentRange = upstreamRes.headers.get('content-range');
  if (contentRange) {
    res.setHeader('Content-Range', contentRange);
  }

  if (!upstreamRes.body) {
    res.end();
    return true;
  }

  const nodeStream = Readable.fromWeb(upstreamRes.body as unknown as import('node:stream/web').ReadableStream);
  nodeStream.on('error', () => {
    if (!res.headersSent) {
      res.status(502).end();
    } else {
      res.end();
    }
  });
  nodeStream.pipe(res);
  return true;
}

export function normalizeGithubRepoSlug(raw: unknown): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  const candidate = trimmed || (process.env.GITHUB_DEFAULT_REPO || GITHUB_DEFAULT_REPO).trim();
  const clean = candidate
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');
  if (!/^[a-zA-Z0-9._-]{1,100}\/[a-zA-Z0-9._-]{1,100}$/.test(clean)) {
    throw new Error('اسم مستودع GitHub غير صالح؛ استخدم الصيغة owner/repo مثل albakal/Play55');
  }
  return clean;
}

export function isAllowedOAuthOrigin(rawOrigin: unknown): string | null {
  if (typeof rawOrigin !== 'string') return null;
  try {
    const parsed = new URL(rawOrigin);
    if (
      (parsed.protocol === 'https:' &&
        (parsed.hostname.endsWith('.run.app') || parsed.hostname.endsWith('.github.io'))) ||
      (parsed.protocol === 'http:' &&
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'))
    ) {
      return parsed.origin;
    }
  } catch {
    return null;
  }
  return null;
}

export function signGithubOAuthState(
  secret: string,
  payload: { developerUid: string; origin: string }
): string {
  const body = {
    nonce: crypto.randomBytes(12).toString('hex'),
    developerUid: payload.developerUid,
    origin: payload.origin,
    exp: Date.now() + GITHUB_STATE_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`ghstate.${encoded}`).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyGithubOAuthState(
  secret: string,
  state: string
): { developerUid: string; origin: string } | null {
  const parts = state.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expected = crypto.createHmac('sha256', secret).update(`ghstate.${encoded}`).digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      developerUid?: string;
      origin?: string;
      exp?: number;
    };
    if (!parsed.developerUid || !parsed.origin || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) {
      return null;
    }
    return { developerUid: parsed.developerUid, origin: parsed.origin };
  } catch {
    return null;
  }
}

export function signGithubSessionCookieValue(secret: string, sid: string): string {
  const sig = crypto.createHmac('sha256', secret).update(`ghsid.${sid}`).digest('base64url');
  return `gh1.${sid}.${sig}`;
}

export function verifyGithubSessionCookieValue(secret: string, rawCookie: string | undefined): string | null {
  if (!rawCookie || !rawCookie.startsWith('gh1.')) return null;
  const parts = rawCookie.split('.');
  if (parts.length !== 3) return null;
  const [, sid, sig] = parts;
  if (!/^[a-f0-9]{32,64}$/.test(sid)) return null;
  const expected = crypto.createHmac('sha256', secret).update(`ghsid.${sid}`).digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return sid;
}

export function createGithubServerSession(
  secret: string,
  developerUid: string,
  accessToken: string,
  profile: GithubProfileSummary
): { sid: string; cookieValue: string } {
  const sid = crypto.randomBytes(24).toString('hex');
  githubSessions.set(sid, {
    sid,
    developerUid,
    accessToken,
    profile,
    expiresAt: Date.now() + GITHUB_SESSION_TTL_MS,
  });
  return {
    sid,
    cookieValue: signGithubSessionCookieValue(secret, sid),
  };
}

export function getGithubServerSession(
  secret: string,
  rawCookie: string | undefined,
  developerUid?: string
): StoredGithubSession | null {
  const sid = verifyGithubSessionCookieValue(secret, rawCookie);
  if (!sid) return null;
  const found = githubSessions.get(sid);
  if (!found || found.expiresAt < Date.now()) {
    githubSessions.delete(sid);
    return null;
  }
  if (developerUid && found.developerUid !== developerUid) {
    return null;
  }
  return found;
}

export function deleteGithubServerSession(secret: string, rawCookie: string | undefined): void {
  const sid = verifyGithubSessionCookieValue(secret, rawCookie);
  if (sid) {
    githubSessions.delete(sid);
  }
}

export async function exchangeGithubOAuthCode(params: {
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
}): Promise<string> {
  const res = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      client_id: params.clientId,
      client_secret: params.clientSecret,
      code: params.code,
      redirect_uri: params.redirectUri,
    }),
  });
  if (!res.ok) {
    throw new Error(`فشل تبديل رمز GitHub (HTTP ${res.status})`);
  }
  const data = (await res.json()) as { access_token?: string; error_description?: string; error?: string };
  if (!data.access_token) {
    throw new Error(data.error_description || data.error || 'لم يرجع GitHub رمز دخول صالح');
  }
  return data.access_token;
}

export async function fetchGithubProfileWithRepos(accessToken: string): Promise<GithubProfileSummary> {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'OmranPlayStore/1.0',
  };

  const userRes = await fetch('https://api.github.com/user', { headers });
  if (!userRes.ok) {
    throw new Error(`تعذر قراءة حساب GitHub (HTTP ${userRes.status})`);
  }
  const userJson = (await userRes.json()) as {
    login?: string;
    name?: string | null;
    email?: string | null;
    avatar_url?: string;
  };

  let resolvedEmail = (userJson.email || '').trim().toLowerCase();
  let matchesTarget = resolvedEmail === GITHUB_TARGET_EMAIL;

  try {
    const emailsRes = await fetch('https://api.github.com/user/emails', { headers });
    if (emailsRes.ok) {
      const emailsList = (await emailsRes.json()) as Array<{
        email?: string;
        primary?: boolean;
        verified?: boolean;
      }>;
      if (Array.isArray(emailsList)) {
        const targetFound = emailsList.find(
          (e) => e.email?.trim().toLowerCase() === GITHUB_TARGET_EMAIL
        );
        if (targetFound) {
          matchesTarget = true;
          resolvedEmail = GITHUB_TARGET_EMAIL;
        } else {
          const primary = emailsList.find((e) => e.primary) || emailsList[0];
          if (primary?.email && !resolvedEmail) {
            resolvedEmail = primary.email.trim().toLowerCase();
          }
        }
      }
    }
  } catch {
    // Email scope may be absent for restricted tokens
  }

  let repos: GithubRepoSummary[] = [];
  try {
    const reposRes = await fetch('https://api.github.com/user/repos?sort=updated&per_page=30', {
      headers,
    });
    if (reposRes.ok) {
      const reposJson = (await reposRes.json()) as Array<{
        full_name?: string;
        private?: boolean;
        default_branch?: string;
      }>;
      if (Array.isArray(reposJson)) {
        repos = reposJson
          .filter((r) => Boolean(r.full_name))
          .map((r) => ({
            fullName: String(r.full_name),
            private: Boolean(r.private),
            defaultBranch: String(r.default_branch || 'main'),
          }));
      }
    }
  } catch {
    repos = [];
  }

  return {
    login: String(userJson.login || ''),
    name: String(userJson.name || userJson.login || 'GitHub User'),
    email: resolvedEmail || GITHUB_TARGET_EMAIL,
    avatarUrl: String(userJson.avatar_url || ''),
    matchesTargetEmail: matchesTarget,
    repos,
  };
}

export async function uploadApkBufferToGithubRelease(params: {
  accessToken: string;
  repo: string;
  tagName: string;
  releaseName: string;
  notes?: string;
  assetFilename: string;
  apkBuffer: Buffer;
}): Promise<{
  repo: string;
  tagName: string;
  releaseUrl: string;
  assetDownloadUrl: string;
  assetName: string;
}> {
  const safeRepo = normalizeGithubRepoSlug(params.repo);
  const cleanTag = params.tagName.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 64) || 'v1.0.0';
  const cleanAssetName =
    params.assetFilename.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+/, '') || 'app-release.apk';

  const apiHeaders = {
    Authorization: `Bearer ${params.accessToken}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'OmranPlayStore/1.0',
    'Content-Type': 'application/json',
  };

  interface ReleaseResponse {
    id: number;
    html_url: string;
    upload_url: string;
    assets?: Array<{ id: number; name: string; browser_download_url: string }>;
  }

  let release: ReleaseResponse | null = null;
  const existingRes = await fetch(
    `https://api.github.com/repos/${safeRepo}/releases/tags/${encodeURIComponent(cleanTag)}`,
    { headers: apiHeaders }
  );
  if (existingRes.ok) {
    release = (await existingRes.json()) as ReleaseResponse;
  } else {
    const createRes = await fetch(`https://api.github.com/repos/${safeRepo}/releases`, {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify({
        tag_name: cleanTag,
        name: params.releaseName.slice(0, 120) || cleanTag,
        body: (params.notes || 'تم النشر عبر Omran Play Store').slice(0, 2000),
        draft: false,
        prerelease: false,
      }),
    });
    if (!createRes.ok) {
      const errText = await createRes.text().catch(() => '');
      throw new Error(`تعذر إنشاء إصدار على GitHub (${safeRepo}): ${createRes.status} ${errText.slice(0, 160)}`);
    }
    release = (await createRes.json()) as ReleaseResponse;
  }

  const duplicateAsset = (release.assets || []).find((a) => a.name === cleanAssetName);
  if (duplicateAsset) {
    await fetch(`https://api.github.com/repos/${safeRepo}/releases/assets/${duplicateAsset.id}`, {
      method: 'DELETE',
      headers: apiHeaders,
    }).catch(() => {});
  }

  const rawUploadBase = release.upload_url.replace(/\{[^}]*\}/g, '');
  const parsedUpload = new URL(rawUploadBase);
  if (parsedUpload.protocol !== 'https:' || parsedUpload.hostname !== 'uploads.github.com') {
    throw new Error('رابط رفع الأصول من GitHub غير متوقع');
  }
  parsedUpload.searchParams.set('name', cleanAssetName);

  const uploadRes = await fetch(parsedUpload.toString(), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'OmranPlayStore/1.0',
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Length': String(params.apkBuffer.byteLength),
    },
    body: new Uint8Array(params.apkBuffer),
  });

  if (!uploadRes.ok) {
    const errText = await uploadRes.text().catch(() => '');
    throw new Error(`فشل رفع ملف APK إلى GitHub Releases (${uploadRes.status}): ${errText.slice(0, 160)}`);
  }

  const uploadedAsset = (await uploadRes.json()) as {
    name?: string;
    browser_download_url?: string;
  };
  const assetDownloadUrl = sanitizePublicHttpsApkUrl(uploadedAsset.browser_download_url);
  if (!assetDownloadUrl) {
    throw new Error('لم يرجع GitHub رابط تنزيل مباشر صالح بصيغة HTTPS');
  }

  return {
    repo: safeRepo,
    tagName: cleanTag,
    releaseUrl: release.html_url,
    assetDownloadUrl,
    assetName: uploadedAsset.name || cleanAssetName,
  };
}
