import { GITHUB_LINKED_EMAIL } from '../config/storeConfig.ts';

export interface ClientGithubRepoSummary {
  fullName: string;
  private: boolean;
  defaultBranch: string;
}

export interface ClientGithubProfileSummary {
  login: string;
  name: string;
  email: string;
  avatarUrl: string;
  matchesTargetEmail: boolean;
  repos: ClientGithubRepoSummary[];
}

const GITHUB_PAT_STORAGE_KEY = 'omran_github_pat_v1';

export function getSavedGithubToken(): string {
  if (typeof window === 'undefined') return '';
  try {
    return (window.localStorage.getItem(GITHUB_PAT_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function saveGithubToken(token: string): void {
  if (typeof window === 'undefined') return;
  try {
    const clean = token.trim();
    if (clean) {
      window.localStorage.setItem(GITHUB_PAT_STORAGE_KEY, clean);
    } else {
      window.localStorage.removeItem(GITHUB_PAT_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function clearSavedGithubToken(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(GITHUB_PAT_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function normalizeGithubRepoSlugClient(raw: string, fallback = 'albakal/Play55'): string {
  const clean = (raw || fallback)
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');
  if (!/^[a-zA-Z0-9._-]{1,100}\/[a-zA-Z0-9._-]{1,100}$/.test(clean)) {
    throw new Error('اسم مستودع GitHub غير صالح؛ استخدم الصيغة owner/repo مثل albakal/Play55');
  }
  return clean;
}

export async function verifyGithubTokenClient(token: string): Promise<ClientGithubProfileSummary> {
  const cleanToken = token.trim();
  if (!cleanToken || cleanToken.length < 10) {
    throw new Error('يرجى إدخال رمز GitHub (Personal Access Token) صالح.');
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${cleanToken}`,
    Accept: 'application/vnd.github+json',
  };

  const userRes = await fetch('https://api.github.com/user', { headers });
  if (!userRes.ok) {
    if (userRes.status === 401 || userRes.status === 403) {
      throw new Error('رمز GitHub غير صالح أو منتهي الصلاحية أو لا يملك صلاحية repo.');
    }
    throw new Error(`تعذر التحقق من حساب GitHub (HTTP ${userRes.status})`);
  }

  const userJson = (await userRes.json()) as {
    login?: string;
    name?: string | null;
    email?: string | null;
    avatar_url?: string;
  };

  let resolvedEmail = (userJson.email || '').trim().toLowerCase();
  let matchesTargetEmail = resolvedEmail === GITHUB_LINKED_EMAIL;

  try {
    const emailsRes = await fetch('https://api.github.com/user/emails', { headers });
    if (emailsRes.ok) {
      const list = (await emailsRes.json()) as Array<{ email?: string; primary?: boolean }>;
      if (Array.isArray(list)) {
        const hit = list.find((e) => e.email?.trim().toLowerCase() === GITHUB_LINKED_EMAIL);
        if (hit) {
          matchesTargetEmail = true;
          resolvedEmail = GITHUB_LINKED_EMAIL;
        } else if (!resolvedEmail && list[0]?.email) {
          resolvedEmail = list[0].email.trim().toLowerCase();
        }
      }
    }
  } catch {
    // Token may omit user:email scope; login and repo access still succeed
  }

  let repos: ClientGithubRepoSummary[] = [];
  try {
    const reposRes = await fetch(
      'https://api.github.com/user/repos?per_page=30&sort=updated&affiliation=owner,collaborator',
      { headers }
    );
    if (reposRes.ok) {
      const list = (await reposRes.json()) as Array<{
        full_name?: string;
        private?: boolean;
        default_branch?: string;
      }>;
      if (Array.isArray(list)) {
        repos = list
          .filter((r) => Boolean(r.full_name))
          .map((r) => ({
            fullName: r.full_name!,
            private: Boolean(r.private),
            defaultBranch: r.default_branch || 'main',
          }));
      }
    }
  } catch {
    repos = [];
  }

  return {
    login: userJson.login || 'github-user',
    name: userJson.name || userJson.login || 'GitHub User',
    email: resolvedEmail || `${userJson.login || 'user'}@users.noreply.github.com`,
    avatarUrl: userJson.avatar_url || '',
    matchesTargetEmail,
    repos,
  };
}

export async function uploadApkFileToGithubReleaseClient(params: {
  token: string;
  repo: string;
  tagName: string;
  releaseName: string;
  notes: string;
  assetFilename: string;
  apkFile: File;
  onProgress?: (percent: number) => void;
}): Promise<{ assetDownloadUrl: string; releaseUrl: string; sizeMB: number }> {
  const repoSlug = normalizeGithubRepoSlugClient(params.repo);
  const cleanTag = params.tagName.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 64) || `v-${Date.now()}`;
  const cleanAsset = params.assetFilename.replace(/[^a-zA-Z0-9._-]+/g, '-') || 'app.apk';

  const headers: Record<string, string> = {
    Authorization: `Bearer ${params.token.trim()}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
  };

  params.onProgress?.(8);

  interface GithubReleasePayload {
    id: number;
    html_url: string;
    upload_url: string;
    assets?: Array<{ id: number; name: string }>;
  }

  let release: GithubReleasePayload | null = null;

  const tagRes = await fetch(
    `https://api.github.com/repos/${repoSlug}/releases/tags/${encodeURIComponent(cleanTag)}`,
    { headers }
  );

  if (tagRes.ok) {
    release = (await tagRes.json()) as GithubReleasePayload;
  } else {
    const createRes = await fetch(`https://api.github.com/repos/${repoSlug}/releases`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        tag_name: cleanTag,
        name: params.releaseName,
        body: params.notes,
        draft: false,
        prerelease: false,
      }),
    });
    if (!createRes.ok) {
      const errBody = await createRes.text().catch(() => '');
      throw new Error(
        createRes.status === 403 || createRes.status === 404
          ? `تعذر إنشاء إصدار في مستودع ${repoSlug}؛ تأكد من أن الرمز يملك صلاحية repo أو أن المستودع عام/تابع لك.`
          : `فشل إنشاء GitHub Release (HTTP ${createRes.status}): ${errBody.slice(0, 140)}`
      );
    }
    release = (await createRes.json()) as GithubReleasePayload;
  }

  if (!release || !release.upload_url) {
    throw new Error('لم يرجع GitHub رابط رفع صالح للإصدار.');
  }

  if (Array.isArray(release.assets)) {
    const duplicate = release.assets.find((a) => a.name === cleanAsset);
    if (duplicate) {
      await fetch(`https://api.github.com/repos/${repoSlug}/releases/assets/${duplicate.id}`, {
        method: 'DELETE',
        headers,
      }).catch(() => {});
    }
  }

  const uploadBase = release.upload_url.replace(/\{[^}]*\}/g, '');
  const uploadTarget = `${uploadBase}?name=${encodeURIComponent(cleanAsset)}`;

  const uploadedAsset = await new Promise<{ browser_download_url?: string }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', uploadTarget);
    xhr.setRequestHeader('Authorization', `Bearer ${params.token.trim()}`);
    xhr.setRequestHeader('Accept', 'application/vnd.github+json');
    xhr.setRequestHeader('Content-Type', 'application/vnd.android.package-archive');

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        const pct = Math.min(98, Math.max(10, Math.round((ev.loaded / ev.total) * 90) + 8));
        params.onProgress?.(pct);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as { browser_download_url?: string });
        } catch {
          reject(new Error('تعذر قراءة استجابة رفع ملف APK من GitHub.'));
        }
      } else {
        reject(new Error(`فشل رفع ملف APK إلى GitHub Releases (HTTP ${xhr.status}).`));
      }
    };

    xhr.onerror = () => {
      reject(new Error('انقطع الاتصال أثناء رفع ملف APK إلى GitHub Releases.'));
    };

    xhr.send(params.apkFile);
  });

  if (!uploadedAsset.browser_download_url) {
    throw new Error('لم يرجع GitHub رابط تنزيل مباشر لحزمة APK.');
  }

  params.onProgress?.(100);
  return {
    assetDownloadUrl: uploadedAsset.browser_download_url,
    releaseUrl: release.html_url,
    sizeMB: Math.max(Number((params.apkFile.size / (1024 * 1024)).toFixed(2)), 0.01),
  };
}
