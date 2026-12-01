import type { StoreApp } from '../types.ts';
import { cloudGetAppDetail } from '../firebase.ts';
import {
  localBuildOrFetchApkBlob,
  localHasStoredApkBlob,
  localIncrementInstall,
  localVerifyApkBlob,
} from './localStoreEngine.ts';
import { recordAppDownload } from './installHistory.ts';
import { resolveStorePath } from './shareLink.ts';
import { isGitHubReleaseApkUrl, sanitizePublicHttpsApkUrl } from './urlValidation.ts';

export type InstallStage =
  | 'idle'
  | 'preparing'
  | 'awaiting_permission'
  | 'installing'
  | 'launched'
  | 'error';

export interface InstallProgressState {
  stage: InstallStage;
  statusLabel: string;
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  error?: string;
  errorCode?: 'missing_remote_apk' | 'corrupted_apk' | 'network_error';
}

export interface ApkVerificationInfo {
  isBinaryManifest: boolean;
  isSignedApk: boolean;
  signatureScheme?: string | null;
  signerCertSha256?: string | null;
  sha256?: string | null;
  hostedOnStore?: boolean;
  hostedOnExternal?: boolean;
  externalApkUrl?: string | null;
  viaBlob?: boolean;
}

export interface CompletedInstallArtifact {
  appId: string;
  appName: string;
  packageName: string;
  versionName: string;
  filename: string;
  backendOnline: boolean;
  apkBlob: Blob | null;
  apkFile: File | null;
  blobUrl: string | null;
  intentUrl: string | null;
  directHttpsUrl: string | null;
  canShareFile: boolean;
  apkCheckInfo: ApkVerificationInfo;
}

export type InstallLaunchMethod =
  | 'bridge'
  | 'intent'
  | 'inline'
  | 'shared'
  | 'blob'
  | 'desktop-qr';

const APK_MIME = 'application/vnd.android.package-archive';
const INSTALL_PERMISSION_KEY = 'omran_direct_install_permission_v1';

interface AndroidInstallerBridge {
  installApk?: (apkUrl: string, packageName?: string) => void;
  installApkUrl?: (apkUrl: string, packageName?: string) => void;
  installPackage?: (apkUrl: string, packageName?: string) => void;
}

export function isAndroidDevice(): boolean {
  return typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);
}

export function getStoredInstallPermission(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(INSTALL_PERMISSION_KEY) === 'granted';
  } catch {
    return false;
  }
}

export function setStoredInstallPermission(granted: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (granted) {
      window.localStorage.setItem(INSTALL_PERMISSION_KEY, 'granted');
    } else {
      window.localStorage.removeItem(INSTALL_PERMISSION_KEY);
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function buildAndroidInstallerIntentUrl(apkUrl: string): string | null {
  try {
    const parsed = new URL(apkUrl, window.location.origin);
    const isSameOrigin = parsed.origin === window.location.origin;
    if (parsed.protocol !== 'https:' && !(isSameOrigin && parsed.protocol === 'http:')) {
      return null;
    }
    const scheme = parsed.protocol.replace(':', '');
    const urlWithoutScheme = `${parsed.host}${parsed.pathname}${parsed.search}`;
    return `intent://${urlWithoutScheme}#Intent;scheme=${scheme};action=android.intent.action.VIEW;type=${APK_MIME};S.browser_fallback_url=${encodeURIComponent(
      parsed.toString()
    )};end`;
  } catch {
    return null;
  }
}

function getNativeAndroidBridge(): AndroidInstallerBridge | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    AndroidInstaller?: AndroidInstallerBridge;
    OmranAndroidBridge?: AndroidInstallerBridge;
    Android?: AndroidInstallerBridge;
  };
  return win.AndroidInstaller || win.OmranAndroidBridge || win.Android || null;
}

export function launchAndroidPackageInstaller(
  artifact: CompletedInstallArtifact
): InstallLaunchMethod {
  const bridge = getNativeAndroidBridge();
  const targetUrl = artifact.directHttpsUrl || artifact.blobUrl || '';
  if (bridge && targetUrl) {
    const fn = bridge.installApkUrl || bridge.installApk || bridge.installPackage;
    if (typeof fn === 'function') {
      try {
        fn.call(bridge, targetUrl, artifact.packageName);
        return 'bridge';
      } catch {
        // Fall back to standard Android intent handoff
      }
    }
  }

  if (isAndroidDevice()) {
    if (artifact.directHttpsUrl) {
      try {
        const link = document.createElement('a');
        link.href = artifact.directHttpsUrl;
        link.setAttribute('download', artifact.filename);
        link.rel = 'noopener noreferrer';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      } catch {
        window.location.assign(artifact.directHttpsUrl);
      }
      return 'inline';
    }
    if (artifact.blobUrl) {
      const link = document.createElement('a');
      link.href = artifact.blobUrl;
      link.setAttribute('download', artifact.filename);
      link.rel = 'noopener';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      return 'blob';
    }
    if (artifact.intentUrl) {
      window.location.href = artifact.intentUrl;
      return 'intent';
    }
  }

  return 'desktop-qr';
}

export async function shareApkFileDirectly(
  artifact: CompletedInstallArtifact
): Promise<boolean> {
  if (
    artifact.apkFile &&
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function'
  ) {
    try {
      if (navigator.canShare({ files: [artifact.apkFile] })) {
        await navigator.share({
          files: [artifact.apkFile],
          title: artifact.appName,
        });
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

export function saveApkCopyForDesktop(artifact: CompletedInstallArtifact): void {
  const href = artifact.blobUrl || artifact.directHttpsUrl;
  if (!href) return;
  const link = document.createElement('a');
  link.href = href;
  link.setAttribute('download', artifact.filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

async function streamDownloadApkBlob(
  url: string,
  expectedBytes: number,
  onChunk: (downloaded: number, total: number) => void,
  signal?: AbortSignal
): Promise<Blob> {
  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) {
    throw new Error('Unexpected HTML response');
  }

  const headerLen = Number(res.headers.get('content-length') || '0') || expectedBytes;
  if (!res.body) {
    const ab = await res.arrayBuffer();
    onChunk(ab.byteLength, Math.max(headerLen, ab.byteLength));
    return new Blob([ab], { type: APK_MIME });
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    if (signal?.aborted) {
      await reader.cancel().catch(() => {});
      throw new DOMException('Aborted', 'AbortError');
    }
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      onChunk(loaded, Math.max(headerLen, loaded));
    }
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new Blob([merged], { type: APK_MIME });
}

export async function prepareApkForInstall(
  app: StoreApp,
  onProgress: (state: InstallProgressState) => void,
  signal?: AbortSignal
): Promise<CompletedInstallArtifact | null> {
  const filename = `${app.packageName}-v${app.versionName}.apk`;
  onProgress({
    stage: 'preparing',
    statusLabel: 'جارٍ تجهيز التطبيق...',
    percent: 10,
    downloadedBytes: 0,
    totalBytes: Math.round((app.sizeMB || 1) * 1024 * 1024),
  });

  let backendOnline = false;
  let verified = false;
  let resolvedSha256: string | null = app.apkSha256 || null;
  let expectedSizeBytes = Math.round((app.sizeMB || 1) * 1024 * 1024);
  let apkCheckInfo: ApkVerificationInfo = {
    isBinaryManifest: Boolean(app.isBinaryManifest),
    isSignedApk: Boolean(app.isSignedApk),
    signatureScheme: app.signatureScheme || null,
    signerCertSha256: app.signerCertSha256 || null,
    sha256: resolvedSha256,
    hostedOnStore: true,
    viaBlob: false,
  };

  const safeExternalUrl = sanitizePublicHttpsApkUrl(app.externalApkUrl);

  try {
    const verifyRes = await fetch(
      resolveStorePath(`api/apps/${encodeURIComponent(app.id)}/verify-apk`),
      { signal }
    );
    const ct = verifyRes.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      backendOnline = true;
      if (!verifyRes.ok) {
        if (safeExternalUrl) {
          verified = true;
          apkCheckInfo = {
            ...apkCheckInfo,
            hostedOnStore: false,
            hostedOnExternal: true,
            externalApkUrl: safeExternalUrl,
          };
        } else {
          onProgress({
            stage: 'error',
            statusLabel: 'تعذر تجهيز الحزمة',
            percent: 0,
            downloadedBytes: 0,
            totalBytes: 0,
            error: 'تعذر العثور على حزمة APK المستضافة على خادم المتجر لهذا التطبيق.',
          });
          return null;
        }
      } else {
        const vData = (await verifyRes.json()) as {
          valid: boolean;
          isBinaryManifest: boolean;
          isSignedApk: boolean;
          signatureScheme?: string | null;
          signerCertSha256?: string | null;
          sha256?: string | null;
          hostedOnStore?: boolean;
          hostedOnExternal?: boolean;
          externalApkUrl?: string | null;
          sizeBytes?: number;
        };
        if (!vData.valid) {
          onProgress({
            stage: 'error',
            statusLabel: 'تعذر تجهيز الحزمة',
            percent: 0,
            downloadedBytes: 0,
            totalBytes: 0,
            error: 'ملف APK تالف أو غير مكتمل، تم إيقاف التثبيت لحماية جهازك.',
          });
          return null;
        }
        if (vData.sizeBytes && vData.sizeBytes > 0) {
          expectedSizeBytes = vData.sizeBytes;
        }
        resolvedSha256 = vData.sha256 || resolvedSha256;
        apkCheckInfo = {
          isBinaryManifest: Boolean(vData.isBinaryManifest),
          isSignedApk: Boolean(vData.isSignedApk),
          signatureScheme: vData.signatureScheme || app.signatureScheme || null,
          signerCertSha256: vData.signerCertSha256 || app.signerCertSha256 || null,
          sha256: resolvedSha256,
          hostedOnStore: Boolean(vData.hostedOnStore ?? true),
          hostedOnExternal: Boolean(vData.hostedOnExternal),
          externalApkUrl: sanitizePublicHttpsApkUrl(vData.externalApkUrl) || safeExternalUrl,
          viaBlob: false,
        };
        verified = true;
      }
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return null;
    backendOnline = false;
  }

  let resolvedExternalUrl = safeExternalUrl;

  if (!backendOnline) {
    const hasLocalBlob = await localHasStoredApkBlob(app.id);
    if (!hasLocalBlob && !resolvedExternalUrl) {
      try {
        const cloudLookup = await Promise.race([
          cloudGetAppDetail(app.id).catch(() => null),
          new Promise<null>((resolve) => globalThis.setTimeout(() => resolve(null), 4500)),
        ]);
        const freshExt = sanitizePublicHttpsApkUrl(cloudLookup?.app?.externalApkUrl);
        if (freshExt) {
          resolvedExternalUrl = freshExt;
        }
      } catch {
        // Ignore cloud lookup fallback failure
      }
    }

    if (!hasLocalBlob && resolvedExternalUrl) {
      apkCheckInfo = {
        isBinaryManifest: Boolean(app.isBinaryManifest),
        isSignedApk: Boolean(app.isSignedApk),
        signatureScheme: app.signatureScheme || null,
        signerCertSha256: app.signerCertSha256 || null,
        sha256: resolvedSha256,
        hostedOnStore: false,
        hostedOnExternal: true,
        externalApkUrl: resolvedExternalUrl,
        viaBlob: false,
      };
      verified = true;
    } else if (app.hasCustomApk && !hasLocalBlob) {
      onProgress({
        stage: 'error',
        statusLabel: 'تعذر تجهيز الحزمة',
        percent: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        errorCode: 'missing_remote_apk',
        error:
          'حزمة APK لهذا التطبيق مخزنة محلياً على جهاز المطور فقط ولم تُربط بعد برابط استضافة عام (مثل GitHub Releases). اطلب من المطور ربط ملف APK من لوحة التحكم ثم أعد المحاولة.',
      });
      return null;
    } else {
      const localCheck = await localVerifyApkBlob(app);
      if (!localCheck.valid) {
        onProgress({
          stage: 'error',
          statusLabel: 'تعذر تجهيز الحزمة',
          percent: 0,
          downloadedBytes: 0,
          totalBytes: 0,
          errorCode: 'corrupted_apk',
          error: 'ملف APK تالف أو غير مكتمل، يرجى من المطور إعادة رفع حزمة صالحة.',
        });
        return null;
      }
      resolvedSha256 = localCheck.sha256 || resolvedSha256;
      apkCheckInfo = {
        isBinaryManifest: localCheck.isBinaryManifest,
        isSignedApk: localCheck.isSignedApk,
        signatureScheme: localCheck.signatureScheme || app.signatureScheme || null,
        signerCertSha256: app.signerCertSha256 || null,
        sha256: resolvedSha256,
        hostedOnStore: false,
        externalApkUrl: resolvedExternalUrl,
        viaBlob: true,
      };
      verified = true;
    }
  }

  if (!verified || signal?.aborted) {
    if (!signal?.aborted) {
      onProgress({
        stage: 'error',
        statusLabel: 'تعذر تجهيز الحزمة',
        percent: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        error: 'تعذر التحقق من سلامة ملف APK.',
      });
    }
    return null;
  }

  onProgress({
    stage: 'preparing',
    statusLabel: 'جارٍ تجهيز التطبيق...',
    percent: 22,
    downloadedBytes: 0,
    totalBytes: expectedSizeBytes,
  });

  let apkBlob: Blob | null = null;
  let directHttpsUrl: string | null = null;

  if (backendOnline && !apkCheckInfo.hostedOnExternal) {
    const versionTag = `${app.versionCode || '1'}-${app.updatedAt || ''}`;
    const installEndpoint = resolveStorePath(
      `api/apps/${encodeURIComponent(app.id)}/install-apk?v=${encodeURIComponent(versionTag)}`
    );
    directHttpsUrl =
      typeof window !== 'undefined'
        ? new URL(
            resolveStorePath(
              `apps/${encodeURIComponent(app.id)}/download.apk?mode=open&v=${encodeURIComponent(versionTag)}`
            ),
            window.location.origin
          ).toString()
        : null;
    try {
      apkBlob = await streamDownloadApkBlob(
        installEndpoint,
        expectedSizeBytes,
        (downloaded, total) => {
          const pct = total > 0 ? Math.min(96, Math.round(22 + (downloaded / total) * 74)) : 65;
          onProgress({
            stage: 'preparing',
            statusLabel: 'جارٍ تجهيز التطبيق...',
            percent: pct,
            downloadedBytes: downloaded,
            totalBytes: total,
          });
        },
        signal
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return null;
      if (safeExternalUrl) {
        directHttpsUrl = safeExternalUrl;
      } else {
        onProgress({
          stage: 'error',
          statusLabel: 'تعذر جلب الحزمة',
          percent: 0,
          downloadedBytes: 0,
          totalBytes: expectedSizeBytes,
          error: 'تعذر جلب حزمة APK من خوادم المتجر، يرجى المحاولة مرة أخرى.',
        });
        return null;
      }
    }
  } else if (apkCheckInfo.hostedOnExternal && (apkCheckInfo.externalApkUrl || resolvedExternalUrl)) {
    const extUrl = apkCheckInfo.externalApkUrl || resolvedExternalUrl!;
    directHttpsUrl =
      backendOnline && !isGitHubReleaseApkUrl(extUrl)
        ? typeof window !== 'undefined'
          ? new URL(
              resolveStorePath(
                `apps/${encodeURIComponent(app.id)}/download.apk?mode=open`
              ),
              window.location.origin
            ).toString()
          : extUrl
        : extUrl;

    if (backendOnline) {
      const installEndpoint = resolveStorePath(
        `api/apps/${encodeURIComponent(app.id)}/install-apk`
      );
      try {
        apkBlob = await streamDownloadApkBlob(
          installEndpoint,
          expectedSizeBytes,
          (downloaded, total) => {
            const pct = total > 0 ? Math.min(96, Math.round(22 + (downloaded / total) * 74)) : 65;
            onProgress({
              stage: 'preparing',
              statusLabel: 'جارٍ تجهيز التطبيق...',
              percent: pct,
              downloadedBytes: downloaded,
              totalBytes: total,
            });
          },
          signal
        );
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return null;
        // Fallback smoothly to direct HTTPS / Android intent link
        apkBlob = null;
        directHttpsUrl = extUrl;
      }
    } else {
      onProgress({
        stage: 'preparing',
        statusLabel: isGitHubReleaseApkUrl(extUrl)
          ? 'جارٍ ربط الحزمة من GitHub Releases...'
          : 'جارٍ تجهيز رابط الحزمة الخارجي...',
        percent: 96,
        downloadedBytes: expectedSizeBytes,
        totalBytes: expectedSizeBytes,
      });
    }
  } else {
    const rawBlob = await localBuildOrFetchApkBlob(app);
    apkBlob = new Blob([rawBlob], { type: APK_MIME });
    onProgress({
      stage: 'preparing',
      statusLabel: 'جارٍ تجهيز التطبيق...',
      percent: 96,
      downloadedBytes: apkBlob.size,
      totalBytes: apkBlob.size,
    });
  }

  if (signal?.aborted) return null;

  const apkFile = apkBlob ? new File([apkBlob], filename, { type: APK_MIME }) : null;
  const blobUrl = apkBlob ? URL.createObjectURL(apkBlob) : null;
  const intentUrl = directHttpsUrl ? buildAndroidInstallerIntentUrl(directHttpsUrl) : null;

  let canShareFile = false;
  if (
    apkFile &&
    typeof navigator !== 'undefined' &&
    typeof navigator.canShare === 'function'
  ) {
    try {
      canShareFile = navigator.canShare({ files: [apkFile] });
    } catch {
      canShareFile = false;
    }
  }

  return {
    appId: app.id,
    appName: app.name,
    packageName: app.packageName,
    versionName: app.versionName,
    filename,
    backendOnline,
    apkBlob,
    apkFile,
    blobUrl,
    intentUrl,
    directHttpsUrl,
    canShareFile,
    apkCheckInfo,
  };
}

export async function recordInstallLaunch(
  app: StoreApp,
  artifact: CompletedInstallArtifact,
  onDownloadsChanged?: (nextDownloads: number) => void
): Promise<number> {
  recordAppDownload(app, artifact.apkCheckInfo.sha256);

  if (artifact.backendOnline) {
    try {
      const res = await fetch(
        resolveStorePath(`api/apps/${encodeURIComponent(app.id)}/install`),
        { method: 'POST' }
      );
      const ct = res.headers.get('content-type') || '';
      if (res.ok && ct.includes('application/json')) {
        const data = (await res.json()) as { downloads: number };
        onDownloadsChanged?.(data.downloads);
        return data.downloads;
      }
    } catch {
      // Non-blocking counter update
    }
    return app.downloads;
  }

  const next = await localIncrementInstall(app).catch(() => app.downloads + 1);
  onDownloadsChanged?.(next);
  return next;
}
