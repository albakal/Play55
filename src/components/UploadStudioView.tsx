import { useEffect, useRef, useState } from 'react';
import type { DragEvent, FormEvent, KeyboardEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Edit3,
  ExternalLink,
  FileArchive,
  GitBranch,
  Globe,
  HardDrive,
  History,
  ImagePlus,
  Link2,
  Lock,
  LogOut,
  Mail,
  Plus,
  Share2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  User as UserIcon,
  X,
} from 'lucide-react';
import type {
  AppCategory,
  AppVersionRecord,
  DeveloperSessionUser,
  ExtractedApkInfo,
  StoreApp,
} from '../types.ts';
import { resolveAssetUrl } from '../catalog/fallbackStore.ts';
import { STORE_NAME, isAdminUser } from '../config/storeConfig.ts';
import {
  auth,
  cloudDeleteApp,
  cloudPublishOrUpdateApp,
  compressImageDataUrlForCloud,
} from '../firebase.ts';
import { parseApkFile } from '../utils/apkParser.ts';
import {
  buildSampleApkFileClient,
  localDeleteApp,
  localMarkAppSynced,
  localPublishApp,
  localUpdateApp,
  localUpsertAppCache,
} from '../utils/localStoreEngine.ts';
import {
  buildCanonicalAppPageUrl,
  buildCompressedCanonicalAppUrl,
  buildCompressedShortShareUrl,
  buildPermanentAppShareUrl,
  resolveStorePath,
} from '../utils/shareLink.ts';
import { isAlreadyShortUrl, shortenShareUrl } from '../utils/urlShortener.ts';
import {
  clearSavedGithubToken,
  getSavedGithubToken,
  saveGithubToken,
  uploadApkFileToGithubReleaseClient,
  verifyGithubTokenClient,
} from '../utils/githubClient.ts';
import { shareShortLinkWithAppImage } from '../utils/shareWithImage.ts';
import {
  isGitHubReleaseApkUrl,
  sanitizePublicHttpsApkUrl,
  sanitizePublicHttpsImageUrl,
} from '../utils/urlValidation.ts';
import { AppIcon } from './AppIcon.tsx';

interface GithubRepoOption {
  fullName: string;
  private: boolean;
  defaultBranch: string;
}

interface GithubStatusPayload {
  oauthConfigured: boolean;
  patConfigured: boolean;
  connected: boolean;
  mode: 'oauth' | 'env-pat' | 'client-pat' | 'none';
  targetEmailHint: string;
  defaultRepo: string;
  profile: {
    login: string;
    name: string;
    email: string;
    avatarUrl: string;
    matchesTargetEmail: boolean;
    repos: GithubRepoOption[];
  } | null;
}

interface UploadStudioViewProps {
  user: DeveloperSessionUser | null;
  apps: StoreApp[];
  editingApp: StoreApp | null;
  serverOnline?: boolean;
  authLoading: boolean;
  authError: string | null;
  onManualAuth: (params: {
    mode: 'login' | 'register';
    name?: string;
    email: string;
    password: string;
  }) => Promise<void>;
  onGoogleSignIn: (loginHint?: string) => Promise<void>;
  onSignOut: () => Promise<void>;
  getAuthToken: () => Promise<string | null>;
  onBack: () => void;
  onOpenApp: (appId: string) => void;
  onStartEdit: (app: StoreApp) => void;
  onCancelEdit: () => void;
  onAppSaved: (savedApp: StoreApp, isUpdate: boolean) => void;
  onAppDeleted?: (appId: string) => void;
}

const CATEGORIES: AppCategory[] = [
  'الإنتاجية',
  'الأدوات',
  'الصوتيات',
  'التعليم',
  'الأعمال',
  'التصوير',
  'الألعاب',
];

export function UploadStudioView({
  user,
  apps,
  editingApp,
  serverOnline = false,
  authLoading,
  authError,
  onManualAuth,
  onGoogleSignIn,
  onSignOut,
  getAuthToken,
  onBack,
  onOpenApp,
  onStartEdit,
  onCancelEdit,
  onAppSaved,
  onAppDeleted,
}: UploadStudioViewProps) {
  const apkInputRef = useRef<HTMLInputElement>(null);

  // Manual Auth form state
  const [authMode, setAuthMode] = useState<'register' | 'login'>('login');
  const [authName, setAuthName] = useState('');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const [apkFile, setApkFile] = useState<File | null>(null);
  const [parsingApk, setParsingApk] = useState(false);
  const [apkDragging, setApkDragging] = useState(false);
  const [extracted, setExtracted] = useState<ExtractedApkInfo | null>(null);

  const [iconUrlInput, setIconUrlInput] = useState('');
  const [clearIconUrl, setClearIconUrl] = useState(false);
  const [iconLoadError, setIconLoadError] = useState(false);

  const [promoImageUrls, setPromoImageUrls] = useState<string[]>([]);
  const [promoUrlDraft, setPromoUrlDraft] = useState('');
  const [promoUrlError, setPromoUrlError] = useState<string | null>(null);
  const [brokenPromoUrls, setBrokenPromoUrls] = useState<Record<string, boolean>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Form fields
  const [name, setName] = useState('');
  const [developer, setDeveloper] = useState(user?.displayName || '');
  const [category, setCategory] = useState<AppCategory>('الإنتاجية');
  const [shortDescription, setShortDescription] = useState('');
  const [fullDescription, setFullDescription] = useState('');
  const [whatsNew, setWhatsNew] = useState('');
  const [packageName, setPackageName] = useState('');
  const [versionName, setVersionName] = useState('');
  const [versionCode, setVersionCode] = useState('');
  const [minAndroid, setMinAndroid] = useState('Android 8.0+');
  const [ageRating, setAgeRating] = useState('+3');
  const [externalApkUrl, setExternalApkUrl] = useState('');
  const [externalSizeMB, setExternalSizeMB] = useState('');
  const [clearExternalApkUrl, setClearExternalApkUrl] = useState(false);
  const [autoSignUnsigned, setAutoSignUnsigned] = useState(true);

  // GitHub Integration state
  const [githubStatus, setGithubStatus] = useState<GithubStatusPayload | null>(null);
  const [githubRepo, setGithubRepo] = useState('albakal/Play55');
  const [autoUploadToGithub, setAutoUploadToGithub] = useState(true);
  const [githubLoading, setGithubLoading] = useState(false);
  const [githubUploadingApk, setGithubUploadingApk] = useState(false);
  const [githubUploadProgress, setGithubUploadProgress] = useState(0);
  const [githubMessage, setGithubMessage] = useState<string | null>(null);
  const [githubError, setGithubError] = useState<string | null>(null);
  const [showGithubPatForm, setShowGithubPatForm] = useState(false);
  const [githubPatInput, setGithubPatInput] = useState('');
  const [allowLocalOnlySave, setAllowLocalOnlySave] = useState(false);

  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [lastSavedBanner, setLastSavedBanner] = useState<{
    app: StoreApp;
    canonicalUrl: string;
    shareUrl: string;
    isUpdate: boolean;
    cloudSyncWarning?: string;
  } | null>(null);
  const [shorteningBanner, setShorteningBanner] = useState(false);
  const [shorteningDashboardId, setShorteningDashboardId] = useState<string | null>(null);
  const [shortenedUrlsByApp, setShortenedUrlsByApp] = useState<Record<string, string>>({});
  const [copiedAppId, setCopiedAppId] = useState<string | null>(null);
  const [copiedCanonicalId, setCopiedCanonicalId] = useState<string | null>(null);
  const [expandedVersionsId, setExpandedVersionsId] = useState<string | null>(null);
  const [sharedStatus, setSharedStatus] = useState<{ id: string; text: string } | null>(null);

  const loadGithubStatus = async () => {
    if (!user) return;
    if (serverOnline) {
      try {
        const token = await getAuthToken();
        const headers: Record<string, string> = {};
        if (token) headers.Authorization = `Bearer ${token}`;
        const res = await fetch(resolveStorePath('api/github/status'), {
          credentials: 'include',
          headers,
        });
        const ct = res.headers.get('content-type') || '';
        if (res.ok && ct.includes('application/json')) {
          const data = (await res.json()) as GithubStatusPayload;
          if (data.connected) {
            setGithubStatus(data);
            if (data.defaultRepo) {
              setGithubRepo((prev) => prev || data.defaultRepo);
            }
            return;
          }
          setGithubStatus(data);
          if (data.defaultRepo) {
            setGithubRepo((prev) => prev || data.defaultRepo);
          }
        }
      } catch {
        // Static mode or offline server
      }
    }

    const savedPat = getSavedGithubToken();
    if (savedPat) {
      try {
        const profile = await verifyGithubTokenClient(savedPat);
        setGithubStatus({
          oauthConfigured: false,
          patConfigured: true,
          connected: true,
          mode: 'client-pat',
          targetEmailHint: 'omranyehya210@gmail.com',
          defaultRepo: 'albakal/Play55',
          profile,
        });
        return;
      } catch {
        clearSavedGithubToken();
      }
    }

    if (!serverOnline) {
      setGithubStatus({
        oauthConfigured: false,
        patConfigured: false,
        connected: false,
        mode: 'none',
        targetEmailHint: 'omranyehya210@gmail.com',
        defaultRepo: 'albakal/Play55',
        profile: null,
      });
    }
  };

  useEffect(() => {
    if (user) {
      void loadGithubStatus();
    }
  }, [user?.uid, serverOnline]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (typeof event.data !== 'object' || !event.data) return;
      const origin = event.origin || '';
      const isTrustedOrigin =
        origin === window.location.origin ||
        /^https:\/\/[a-z0-9.-]+\.(?:run\.app|github\.io)$/i.test(origin) ||
        /^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/i.test(origin);
      if (!isTrustedOrigin) return;

      const msg = event.data as {
        type?: string;
        profile?: GithubStatusPayload['profile'];
        error?: string;
      };
      if (msg.type === 'GITHUB_OAUTH_SUCCESS') {
        setGithubError(null);
        setGithubMessage(
          msg.profile?.login
            ? `تم ربط حساب GitHub (@${msg.profile.login}) بالمتجر بنجاح.`
            : 'تم ربط حساب GitHub بالمتجر بنجاح.'
        );
        void loadGithubStatus();
      } else if (msg.type === 'GITHUB_OAUTH_ERROR') {
        setGithubError(msg.error || 'تعذر إتمام ربط حساب GitHub.');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [user?.uid, serverOnline]);

  useEffect(() => {
    if (user?.displayName && !developer.trim() && !editingApp) {
      setDeveloper(user.displayName);
    }
  }, [user, developer, editingApp]);

  useEffect(() => {
    if (editingApp) {
      setError(null);
      setApkFile(null);
      setExtracted(null);
      setIconUrlInput(editingApp.iconUrl?.startsWith('https://') ? editingApp.iconUrl : '');
      setClearIconUrl(false);
      setIconLoadError(false);
      setPromoImageUrls((editingApp.screenshots || []).slice(0, 8));
      setPromoUrlDraft('');
      setPromoUrlError(null);
      setBrokenPromoUrls({});
      setName(editingApp.name);
      setDeveloper(editingApp.developer);
      setCategory(editingApp.category);
      setShortDescription(editingApp.shortDescription);
      setFullDescription(editingApp.fullDescription);
      setWhatsNew(editingApp.whatsNew);
      setPackageName(editingApp.packageName);
      setVersionName(editingApp.versionName);
      setVersionCode(editingApp.versionCode);
      setMinAndroid(editingApp.minAndroid);
      setAgeRating(editingApp.ageRating);
      setExternalApkUrl(editingApp.externalApkUrl || '');
      setExternalSizeMB(editingApp.sizeMB ? String(editingApp.sizeMB) : '');
      setClearExternalApkUrl(false);
    }
  }, [editingApp]);

  const resolveCanonicalUrlForApp = async (targetApp: StoreApp): Promise<string> => {
    const isPathHost = Boolean(serverOnline && (targetApp.serverSynced || targetApp.syncedToCloud));
    return buildCompressedCanonicalAppUrl(targetApp, {
      preferPathShortLink: isPathHost,
      serverOnline,
    });
  };

  const resolveShortUrlForApp = async (targetApp: StoreApp, autoShorten = true): Promise<string> => {
    const cachedShort = shortenedUrlsByApp[targetApp.id];
    if (cachedShort && isAlreadyShortUrl(cachedShort)) {
      return cachedShort;
    }
    const isPathHost = Boolean(serverOnline && (targetApp.serverSynced || targetApp.syncedToCloud));
    const baseShort = await buildCompressedShortShareUrl(targetApp, {
      preferPathShortLink: isPathHost,
      serverOnline,
    });
    if (!autoShorten || isAlreadyShortUrl(baseShort)) {
      return baseShort;
    }
    const shortened = await shortenShareUrl(baseShort, { serverOnline });
    if (shortened.shortened) {
      setShortenedUrlsByApp((prev) => ({ ...prev, [targetApp.id]: shortened.shortUrl }));
    }
    return shortened.shortUrl;
  };

  const handleCopyCanonicalLink = async (targetApp: StoreApp, explicitCanonical?: string) => {
    try {
      const canonical = explicitCanonical || (await resolveCanonicalUrlForApp(targetApp));
      await navigator.clipboard.writeText(canonical);
      setCopiedCanonicalId(targetApp.id);
      window.setTimeout(() => {
        setCopiedCanonicalId((prev) => (prev === targetApp.id ? null : prev));
      }, 2500);
    } catch {
      setCopiedCanonicalId(null);
    }
  };

  const handleCopyAppLink = async (targetApp: StoreApp) => {
    try {
      const shortUrl = await resolveShortUrlForApp(targetApp, true);
      await navigator.clipboard.writeText(shortUrl);
      setCopiedAppId(targetApp.id);
      window.setTimeout(() => {
        setCopiedAppId((prev) => (prev === targetApp.id ? null : prev));
      }, 2500);
    } catch {
      setCopiedAppId(null);
    }
  };

  const handleShortenDashboardLink = async (targetApp: StoreApp) => {
    setShorteningDashboardId(targetApp.id);
    try {
      const baseShort = await resolveShortUrlForApp(targetApp, false);
      const res = await shortenShareUrl(baseShort, { serverOnline, forceRefresh: true });
      setShortenedUrlsByApp((prev) => ({ ...prev, [targetApp.id]: res.shortUrl }));
      await navigator.clipboard.writeText(res.shortUrl).catch(() => {});
      setCopiedAppId(targetApp.id);
      window.setTimeout(() => {
        setCopiedAppId((prev) => (prev === targetApp.id ? null : prev));
      }, 2500);
    } finally {
      setShorteningDashboardId((prev) => (prev === targetApp.id ? null : prev));
    }
  };

  const handleShortenBannerUrl = async () => {
    if (!lastSavedBanner) return;
    setShorteningBanner(true);
    try {
      const targetUrl = isAlreadyShortUrl(lastSavedBanner.shareUrl)
        ? lastSavedBanner.shareUrl
        : (
            await shortenShareUrl(lastSavedBanner.shareUrl, {
              serverOnline,
              forceRefresh: true,
            })
          ).shortUrl;
      setLastSavedBanner((prev) => (prev ? { ...prev, shareUrl: targetUrl } : prev));
      setShortenedUrlsByApp((prev) => ({ ...prev, [lastSavedBanner.app.id]: targetUrl }));
      await navigator.clipboard.writeText(targetUrl).catch(() => {});
      setCopiedAppId(lastSavedBanner.app.id);
      window.setTimeout(() => {
        setCopiedAppId((prev) => (prev === lastSavedBanner.app.id ? null : prev));
      }, 2500);
    } finally {
      setShorteningBanner(false);
    }
  };

  const handleShareAppWithImage = async (targetApp: StoreApp, explicitUrl?: string) => {
    try {
      const urlToShare = explicitUrl || (await resolveShortUrlForApp(targetApp, true));
      const outcome = await shareShortLinkWithAppImage(targetApp, urlToShare);
      const message =
        outcome === 'shared-with-image'
          ? 'تمت مشاركة الرابط القصير مع الصورة'
          : outcome === 'shared-link'
          ? 'تمت مشاركة الرابط القصير'
          : 'تم نسخ الرابط القصير';
      setSharedStatus({ id: targetApp.id, text: message });
      window.setTimeout(() => {
        setSharedStatus((prev) => (prev?.id === targetApp.id ? null : prev));
      }, 2500);
    } catch {
      // User cancelled share sheet
    }
  };

  const resetFormFields = () => {
    setApkFile(null);
    setExtracted(null);
    setIconUrlInput('');
    setClearIconUrl(false);
    setIconLoadError(false);
    setPromoImageUrls([]);
    setPromoUrlDraft('');
    setPromoUrlError(null);
    setBrokenPromoUrls({});
    setName('');
    setDeveloper(user?.displayName || '');
    setCategory('الإنتاجية');
    setShortDescription('');
    setFullDescription('');
    setWhatsNew('');
    setPackageName('');
    setVersionName('');
    setVersionCode('');
    setMinAndroid('Android 8.0+');
    setAgeRating('+3');
    setExternalApkUrl('');
    setExternalSizeMB('');
    setClearExternalApkUrl(false);
  };

  const handleConnectGithub = async () => {
    setGithubError(null);
    setGithubMessage(null);
    if (!serverOnline || !githubStatus?.oauthConfigured) {
      setShowGithubPatForm((prev) => !prev);
      return;
    }
    setGithubLoading(true);
    try {
      const token = await getAuthToken();
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(
        resolveStorePath(`api/github/auth/url?origin=${encodeURIComponent(window.location.origin)}`),
        { credentials: 'include', headers }
      );
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        setShowGithubPatForm(true);
        setGithubError(
          data.error || 'تعذر بدء ربط GitHub عبر OAuth؛ يمكنك ربط الحساب مباشرة باستخدام رمز GitHub Token أدناه.'
        );
        return;
      }
      const popup = window.open(data.url, 'omran_github_oauth', 'width=620,height=720');
      if (!popup) {
        setShowGithubPatForm(true);
        setGithubError('يرجى السماح بفتح النوافذ المنبثقة أو استخدام الربط السريع برمز GitHub Token.');
      }
    } catch {
      setShowGithubPatForm(true);
      setGithubError('تعذر الاتصال بخادم OAuth؛ يمكنك الربط مباشرة عبر رمز GitHub Token.');
    } finally {
      setGithubLoading(false);
    }
  };

  const handleConnectGithubWithPat = async () => {
    const clean = githubPatInput.trim();
    if (!clean) {
      setGithubError('يرجى لصق رمز GitHub Token (PAT) ثم الضغط على تأكيد الربط.');
      return;
    }
    setGithubError(null);
    setGithubMessage(null);
    setGithubLoading(true);
    try {
      const profile = await verifyGithubTokenClient(clean);
      saveGithubToken(clean);
      setGithubStatus({
        oauthConfigured: Boolean(githubStatus?.oauthConfigured),
        patConfigured: true,
        connected: true,
        mode: 'client-pat',
        targetEmailHint: 'omranyehya210@gmail.com',
        defaultRepo: 'albakal/Play55',
        profile,
      });
      setGithubPatInput('');
      setShowGithubPatForm(false);
      setGithubMessage(
        `تم ربط حساب GitHub (@${profile.login}) بنجاح — سيتم رفع ملفات APK مباشرة إلى GitHub Releases من أي متصفح.`
      );
    } catch (err) {
      setGithubError(err instanceof Error ? err.message : 'تعذر التحقق من رمز GitHub.');
    } finally {
      setGithubLoading(false);
    }
  };

  const handleDisconnectGithub = async () => {
    setGithubLoading(true);
    clearSavedGithubToken();
    try {
      if (serverOnline) {
        const token = await getAuthToken();
        const headers: Record<string, string> = { 'X-Requested-With': 'OmranPlayStore' };
        if (token) headers.Authorization = `Bearer ${token}`;
        await fetch(resolveStorePath('api/github/logout'), {
          method: 'POST',
          credentials: 'include',
          headers,
        });
      }
      setGithubMessage('تم فصل ربط حساب GitHub.');
      await loadGithubStatus();
    } catch {
      // Ignore network errors
    } finally {
      setGithubLoading(false);
    }
  };

  const uploadApkToGithubNow = async (
    fileToUpload: File,
    idToken: string | null
  ): Promise<{ assetDownloadUrl: string; releaseUrl: string; sizeMB: number; sha256: string } | null> => {
    setGithubError(null);
    setGithubUploadingApk(true);
    setGithubUploadProgress(5);
    try {
      const clientPat = getSavedGithubToken();
      if (clientPat && (githubStatus?.mode === 'client-pat' || !serverOnline)) {
        const cleanPkg = (
          packageName.trim() ||
          extracted?.packageName ||
          editingApp?.packageName ||
          'com.app.android'
        ).replace(/[^a-zA-Z0-9._-]+/g, '-');
        const cleanVer = (
          versionName.trim() ||
          extracted?.versionName ||
          editingApp?.versionName ||
          '1.0.0'
        ).replace(/[^a-zA-Z0-9._-]+/g, '-');
        const res = await uploadApkFileToGithubReleaseClient({
          token: clientPat,
          repo: githubRepo.trim() || 'albakal/Play55',
          tagName: `${cleanPkg}-v${cleanVer}`,
          releaseName: `${(name.trim() || extracted?.appLabel || cleanPkg).trim()} v${cleanVer}`,
          notes: whatsNew.trim() || `تم النشر عبر ${STORE_NAME}`,
          assetFilename: `${cleanPkg}-v${cleanVer}.apk`,
          apkFile: fileToUpload,
          onProgress: (pct) => setGithubUploadProgress(pct),
        });
        setExternalApkUrl(res.assetDownloadUrl);
        setClearExternalApkUrl(false);
        setGithubMessage('تم رفع حزمة APK إلى GitHub Releases بنجاح وتعبئة الرابط المباشر.');
        return {
          assetDownloadUrl: res.assetDownloadUrl,
          releaseUrl: res.releaseUrl,
          sizeMB: res.sizeMB,
          sha256: extracted?.apkSha256 || '',
        };
      }

      const ghForm = new FormData();
      ghForm.append('apk', fileToUpload);
      ghForm.append('repo', githubRepo.trim() || githubStatus?.defaultRepo || 'albakal/Play55');
      ghForm.append(
        'packageName',
        packageName.trim() || extracted?.packageName || editingApp?.packageName || 'com.app.android'
      );
      ghForm.append(
        'versionName',
        versionName.trim() || extracted?.versionName || editingApp?.versionName || '1.0.0'
      );
      ghForm.append('appName', name.trim() || extracted?.appLabel || 'App');
      ghForm.append('whatsNew', whatsNew.trim());
      ghForm.append('autoSignUnsigned', autoSignUnsigned ? 'true' : 'false');

      const headers: Record<string, string> = {
        'X-Requested-With': 'OmranPlayStore',
      };
      if (idToken) headers.Authorization = `Bearer ${idToken}`;

      const res = await fetch(resolveStorePath('api/github/upload-apk'), {
        method: 'POST',
        credentials: 'include',
        headers,
        body: ghForm,
      });
      const payload = (await res.json()) as {
        ok?: boolean;
        assetDownloadUrl?: string;
        releaseUrl?: string;
        sizeMB?: number;
        sha256?: string;
        error?: string;
      };
      if (!res.ok || !payload.assetDownloadUrl) {
        setGithubError(payload.error || 'تعذر رفع ملف APK إلى GitHub Releases.');
        return null;
      }
      setExternalApkUrl(payload.assetDownloadUrl);
      setClearExternalApkUrl(false);
      setGithubMessage('تم رفع الحزمة على GitHub Releases بنجاح وتعبئة الرابط المباشر.');
      return {
        assetDownloadUrl: payload.assetDownloadUrl,
        releaseUrl: payload.releaseUrl || '',
        sizeMB: payload.sizeMB || 1,
        sha256: payload.sha256 || '',
      };
    } catch (err) {
      setGithubError(
        err instanceof Error
          ? err.message
          : 'تعذر الاتصال أثناء رفع الملف إلى GitHub Releases.'
      );
      return null;
    } finally {
      setGithubUploadingApk(false);
      setGithubUploadProgress(0);
    }
  };

  const processApkFile = async (file: File) => {
    setError(null);
    setParsingApk(true);

    try {
      const info = await parseApkFile(file);
      if (!info.isValidZipApk) {
        setApkFile(null);
        setExtracted(null);
        setError(
          info.validationError ||
            'الملف المحدد ليس حزمة APK صالحة، يرجى اختيار ملف Android APK سليم.'
        );
        return;
      }
      setApkFile(file);
      setExtracted(info);
      setPackageName(info.packageName);
      setVersionName(info.versionName);
      setVersionCode(info.versionCode);
      setMinAndroid(info.minAndroid);
      if (!name.trim() && info.appLabel) {
        setName(info.appLabel);
      }
    } catch {
      setApkFile(null);
      setExtracted(null);
      setError('تعذر قراءة ملف APK. تأكد من أن الملف صالح بصيغة أندرويد.');
    } finally {
      setParsingApk(false);
    }
  };

  const handleLoadSampleApk = async () => {
    setError(null);
    setParsingApk(true);
    try {
      let sampleFile: File | null = null;
      try {
        const res = await fetch(resolveStorePath('api/sample-apk'));
        const contentType = res.headers.get('content-type') || '';
        if (res.ok && !contentType.includes('text/html')) {
          const blob = await res.blob();
          sampleFile = new File([blob], 'noor-smartnotes-v2.4.0.apk', {
            type: 'application/vnd.android.package-archive',
          });
        }
      } catch {
        sampleFile = null;
      }

      if (!sampleFile) {
        sampleFile = await buildSampleApkFileClient();
      }

      await processApkFile(sampleFile);
      if (!developer.trim()) setDeveloper('مختبرات نور الرقمية');
      if (!shortDescription.trim()) {
        setShortDescription('مفكرة ذكية لتدوين الملاحظات الصوتية والنصية وتنظيم الأفكار بسرعة فائقة.');
      }
      if (!fullDescription.trim()) {
        setFullDescription(
          'تطبيق مفكرة نور الذكية يجمع بين بساطة التدوين السريع وقوة التنظيم عبر الوسوم والمجلدات المشفرة.\n\n• حفظ تلقائي فوري دون اتصال بالإنترنت.\n• بحث شامل داخل جميع الملاحظات باللغة العربية.\n• تصدير أنيق بصيغة PDF ومشاركة مباشرة.'
        );
      }
    } catch {
      setError('تعذر تجهيز ملف APK النموذجي، يمكنك اختيار ملف APK من جهازك مباشرة.');
      setParsingApk(false);
    }
  };

  const handleApkDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setApkDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void processApkFile(file);
    }
  };

  const parsePromoUrlCandidates = (rawInput: string) => {
    const tokens = rawInput
      .split(/[\s,]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    const validUrls: string[] = [];
    const invalidTokens: string[] = [];
    for (const token of tokens) {
      const safe = sanitizePublicHttpsImageUrl(token);
      if (safe) {
        validUrls.push(safe);
      } else {
        invalidTokens.push(token);
      }
    }
    return { validUrls, invalidTokens };
  };

  const handleAddPromoUrls = () => {
    const raw = promoUrlDraft.trim();
    if (!raw) {
      setPromoUrlError('يرجى لصق رابط صورة مباشر يبدأ بـ https:// أولاً.');
      return;
    }
    const { validUrls, invalidTokens } = parsePromoUrlCandidates(raw);
    if (invalidTokens.length > 0) {
      setPromoUrlError(
        'أحد الروابط غير صالح؛ يجب أن يبدأ كل رابط بـ https:// ويكون عنوان صورة عام مباشر دون مسافات.'
      );
      return;
    }
    if (validUrls.length === 0) return;

    setPromoImageUrls((prev) => {
      const merged = [...prev];
      for (const url of validUrls) {
        if (merged.length >= 8) break;
        if (!merged.includes(url)) {
          merged.push(url);
        }
      }
      return merged;
    });
    setPromoUrlDraft('');
    setPromoUrlError(null);
  };

  const handlePromoDraftKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleAddPromoUrls();
    }
  };

  const handleRemovePromoUrl = (index: number) => {
    setPromoImageUrls((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!user) {
      setError('يجب تسجيل الدخول بحساب المطور قبل رفع التطبيق.');
      return;
    }

    const isUpdate = Boolean(editingApp);
    const trimmedExternalUrl = externalApkUrl.trim();
    const safeExternalUrl = trimmedExternalUrl ? sanitizePublicHttpsApkUrl(trimmedExternalUrl) : null;

    if (trimmedExternalUrl && !safeExternalUrl) {
      setError('رابط الاستضافة الخارجية غير صالح؛ يجب أن يبدأ بـ https:// ويكون نطاقاً عاماً مباشراً.');
      return;
    }

    const trimmedIconUrl = iconUrlInput.trim();
    const safeIconInputUrl = trimmedIconUrl ? sanitizePublicHttpsImageUrl(trimmedIconUrl) : null;
    if (trimmedIconUrl && !safeIconInputUrl) {
      setError('رابط صورة أيقونة التطبيق غير صالح؛ يجب أن يبدأ بـ https:// ولا يحتوي على مسافات أو عناوين محلية.');
      return;
    }

    const finalPromoUrls = [...promoImageUrls].slice(0, 8);
    const pendingDraft = promoUrlDraft.trim();
    if (pendingDraft) {
      const { validUrls, invalidTokens } = parsePromoUrlCandidates(pendingDraft);
      if (invalidTokens.length > 0) {
        setPromoUrlError('رابط الصورة الترويجية غير صالح؛ يجب أن يبدأ بـ https:// ويكون مباشراً.');
        setError('أحد روابط الصور الترويجية غير صالح؛ يرجى تصحيحه أو مسحه قبل الحفظ.');
        return;
      }
      for (const url of validUrls) {
        if (finalPromoUrls.length >= 8) break;
        if (!finalPromoUrls.includes(url)) {
          finalPromoUrls.push(url);
        }
      }
      setPromoImageUrls(finalPromoUrls);
      setPromoUrlDraft('');
      setPromoUrlError(null);
    }

    if (!isUpdate && !apkFile && !safeExternalUrl) {
      setError('يرجى رفع ملف APK أو إدخال رابط استضافة خارجية مباشر (HTTPS) أولاً.');
      return;
    }
    if (apkFile && extracted && !extracted.isValidZipApk) {
      setError(extracted.validationError || 'ملف APK المرفوع غير صالح.');
      return;
    }
    if (!name.trim()) {
      setError('يرجى إدخال اسم التطبيق.');
      return;
    }
    if (!shortDescription.trim()) {
      setError('يرجى كتابة وصف مختصر للتطبيق.');
      return;
    }

    let idToken: string | null = null;
    try {
      idToken = await getAuthToken();
    } catch {
      idToken = null;
    }

    let resolvedExternalUrl = safeExternalUrl || '';
    if (apkFile && !resolvedExternalUrl && githubStatus?.connected && autoUploadToGithub) {
      const ghUpload = await uploadApkToGithubNow(apkFile, idToken);
      if (ghUpload?.assetDownloadUrl) {
        resolvedExternalUrl = ghUpload.assetDownloadUrl;
      }
    }

    const effectiveExistingExternal =
      isUpdate && !clearExternalApkUrl ? sanitizePublicHttpsApkUrl(editingApp?.externalApkUrl) : null;
    if (
      !serverOnline &&
      apkFile &&
      !resolvedExternalUrl &&
      !effectiveExistingExternal &&
      !allowLocalOnlySave
    ) {
      setError(
        'للتثبيت المباشر على هواتف الزوار من GitHub Pages، اربط حساب GitHub أعلاه (للرفع التلقائي إلى Releases) أو الصق رابط استضافة خارجية (HTTPS) للحزمة — أو فعّل خيار الحفظ المحلي لهذا الجهاز فقط.'
      );
      return;
    }

    const parsedManualSize = Number(externalSizeMB);
    const effectiveSizeMB =
      extracted?.sizeMB ||
      (Number.isFinite(parsedManualSize) && parsedManualSize > 0 ? parsedManualSize : editingApp?.sizeMB || 1);

    const formData = new FormData();
    if (apkFile) {
      formData.append('apk', apkFile);
    }
    if (resolvedExternalUrl) {
      formData.append('externalApkUrl', resolvedExternalUrl);
    } else if (clearExternalApkUrl) {
      formData.append('clearExternalApkUrl', 'true');
    }

    formData.append('name', name.trim());
    formData.append('developer', developer.trim() || user.displayName || 'مطور مستقل');
    formData.append('category', category);
    formData.append('shortDescription', shortDescription.trim());
    formData.append('fullDescription', fullDescription.trim() || shortDescription.trim());
    formData.append('whatsNew', whatsNew.trim());
    formData.append(
      'packageName',
      packageName.trim() || extracted?.packageName || editingApp?.packageName || 'com.app.android'
    );
    formData.append(
      'versionName',
      versionName.trim() || extracted?.versionName || editingApp?.versionName || '1.0.0'
    );
    formData.append(
      'versionCode',
      versionCode.trim() || extracted?.versionCode || editingApp?.versionCode || '1'
    );
    formData.append('minAndroid', minAndroid.trim() || editingApp?.minAndroid || 'Android 8.0+');
    formData.append('ageRating', ageRating);
    formData.append('autoSignUnsigned', autoSignUnsigned ? 'true' : 'false');
    formData.append('sizeMB', String(effectiveSizeMB));
    if (extracted) {
      formData.append('permissionsCount', String(extracted.permissionsCount || 0));
      if (extracted.apkSha256) {
        formData.append('apkSha256', extracted.apkSha256);
      }
    }

    if (safeIconInputUrl) {
      formData.append('portableIconUrl', safeIconInputUrl);
    } else if (clearIconUrl || !isUpdate) {
      formData.append('portableIconUrl', './media/store/brand_nabd.svg');
    }

    formData.append('portableScreenshots', JSON.stringify(finalPromoUrls));

    setUploading(true);
    setUploadProgress(0);

    const finalizeSave = async (savedApp: StoreApp, fromServer: boolean) => {
      let workingApp: StoreApp = { ...savedApp };
      let syncedToCloud = Boolean(savedApp.syncedToCloud);
      let serverSynced = fromServer || Boolean(savedApp.serverSynced) || serverOnline;
      let resolvedShortCode = savedApp.shortCode;
      let cloudSyncWarning: string | undefined;

      // If hosted on a publicly reachable Express origin (not github.io, localhost, or session-gated ais-dev),
      // attach the server's direct .apk download URL so static GitHub Pages visitors can also install directly.
      if (
        fromServer &&
        !workingApp.externalApkUrl &&
        typeof window !== 'undefined' &&
        window.location.protocol === 'https:'
      ) {
        const host = window.location.hostname.toLowerCase();
        const isPublicExpressOrigin =
          !host.endsWith('.github.io') &&
          host !== 'localhost' &&
          host !== '127.0.0.1' &&
          !host.startsWith('ais-dev-');
        if (isPublicExpressOrigin) {
          workingApp.externalApkUrl = new URL(
            resolveStorePath(`apps/${encodeURIComponent(workingApp.id)}/download.apk`),
            window.location.origin
          ).toString();
        } else if (host.startsWith('ais-dev-') && savedApp.hasCustomApk) {
          cloudSyncWarning =
            'تنبيه: حزمة APK مخزنة داخل جلسة التطوير الخاصة بك. لتمكين التثبيت المباشر على الهواتف الأخرى من GitHub Pages، اربط حساب GitHub Releases أو أضف رابط استضافة HTTPS عام.';
        }
      }

      const candidateIconUrl =
        safeIconInputUrl ||
        (clearIconUrl ? './media/store/brand_nabd.svg' : workingApp.iconUrl || './media/store/brand_nabd.svg');
      const candidateScreenshots = finalPromoUrls;

      if (user.provider === 'google' && auth.currentUser?.emailVerified) {
        try {
          const cloudCandidate: StoreApp = {
            ...workingApp,
            iconUrl: candidateIconUrl,
            screenshots: candidateScreenshots,
          };

          const cloudResult = await cloudPublishOrUpdateApp(
            cloudCandidate,
            isUpdate,
            editingApp && !clearIconUrl
              ? { iconUrl: editingApp.iconUrl, screenshots: candidateScreenshots }
              : undefined
          );
          if (cloudResult.ok && cloudResult.syncedApp) {
            syncedToCloud = true;
            workingApp = cloudResult.syncedApp;
            resolvedShortCode = cloudResult.syncedApp.shortCode || resolvedShortCode;
            await localMarkAppSynced(savedApp.id, true, {
              iconUrl: workingApp.iconUrl,
              screenshots: workingApp.screenshots,
            });
          } else {
            if (!fromServer) {
              setUploading(false);
              setError(
                'تعذر توثيق الجلسة السحابية لتحديث التطبيق على الرابط الأساسي لجميع الزوار. يرجى إعادة تسجيل الدخول بحساب Google ثم المحاولة مجدداً.'
              );
              return;
            }
            syncedToCloud = false;
            cloudSyncWarning =
              cloudSyncWarning ||
              'تم حفظ التحديث على الخادم، لكن تعذر توثيق الجلسة السحابية لمزامنة التحديث مع GitHub Pages.';
          }
        } catch (cloudErr) {
          console.error('Cloud publish failed:', cloudErr);
          if (!fromServer) {
            setUploading(false);
            setError(
              'فشل حفظ التحديث في قاعدة البيانات السحابية للمتجر، ولن يظهر للزوار على الرابط الأساسي. تأكد من الاتصال وصلاحيات الحساب ثم أعد الضغط على تحديث.'
            );
            return;
          }
          syncedToCloud = false;
          cloudSyncWarning =
            cloudSyncWarning ||
            'تم حفظ التحديث على خادم المتجر، لكن تعذرت المزامنة السحابية الفورية مع Firestore.';
        }
      } else {
        syncedToCloud = false;
        workingApp = {
          ...workingApp,
          iconUrl:
            (await compressImageDataUrlForCloud(candidateIconUrl, 90_000, 256)) ||
            candidateIconUrl,
          screenshots: candidateScreenshots,
          syncedToCloud: false,
        };
        if (!fromServer && !cloudSyncWarning) {
          cloudSyncWarning =
            'تنبيه: تم الحفظ على متصفحك الحالي فقط لأنك لم تربط المزامنة السحابية (Google). ليظهر التحديث فوراً لأي زائر يدخل على الرابط الأساسي، اضغط «ربط Google الآن» ثم أعد الضغط على «تحديث».';
        }
      }

      if (fromServer || serverOnline) {
        try {
          const shortIcon =
            (await compressImageDataUrlForCloud(workingApp.iconUrl || candidateIconUrl, 85_000, 256)) ||
            workingApp.iconUrl;
          const shortPreview = workingApp.screenshots?.[0]
            ? await compressImageDataUrlForCloud(workingApp.screenshots[0], 95_000, 512)
            : undefined;
          const shortHeaders: Record<string, string> = {
            'Content-Type': 'application/json',
            'X-Requested-With': 'OmranPlayStore',
          };
          if (idToken) {
            shortHeaders['Authorization'] = `Bearer ${idToken}`;
          }
          const slRes = await fetch(resolveStorePath('api/short-links'), {
            method: 'POST',
            credentials: 'include',
            headers: shortHeaders,
            body: JSON.stringify({
              appId: workingApp.id,
              appName: workingApp.name,
              developer: workingApp.developer,
              shortDescription: workingApp.shortDescription,
              versionName: workingApp.versionName,
              iconUrl: shortIcon,
              previewImageUrl: shortPreview || undefined,
            }),
          });
          const slCt = slRes.headers.get('content-type') || '';
          if (slRes.ok && slCt.includes('application/json')) {
            const slData = (await slRes.json()) as { code?: string };
            if (slData.code) resolvedShortCode = slData.code;
            serverSynced = true;
          }
        } catch {
          // Keep existing serverSynced state
        }
      }

      const finalApp: StoreApp = {
        ...workingApp,
        shortCode: resolvedShortCode,
        serverSynced,
        syncedToCloud,
      };

      await localUpsertAppCache(finalApp).catch(() => {});

      const effectiveServerLive = Boolean(fromServer || serverOnline);
      const isGlobalShare = syncedToCloud || (serverSynced && effectiveServerLive);
      let canonicalUrl: string;
      let shareUrl: string;
      if (isGlobalShare) {
        const shareOpts = {
          preferPathShortLink: serverSynced && effectiveServerLive,
          serverOnline: effectiveServerLive,
        };
        [canonicalUrl, shareUrl] = await Promise.all([
          buildCompressedCanonicalAppUrl(finalApp, shareOpts),
          buildCompressedShortShareUrl(finalApp, shareOpts),
        ]);
      } else {
        const compactIcon =
          (await compressImageDataUrlForCloud(finalApp.iconUrl, 850, 64)) || '';
        const compactApp: StoreApp = {
          ...finalApp,
          iconUrl: compactIcon || finalApp.iconUrl,
          screenshots: [],
        };
        [canonicalUrl, shareUrl] = await Promise.all([
          buildCompressedCanonicalAppUrl(compactApp, {
            preferPathShortLink: false,
            serverOnline: false,
          }),
          buildCompressedShortShareUrl(compactApp, {
            preferPathShortLink: false,
            serverOnline: false,
          }),
        ]);
      }

      if (!isAlreadyShortUrl(shareUrl)) {
        const shortened = await shortenShareUrl(shareUrl, {
          serverOnline: effectiveServerLive,
        }).catch(() => null);
        if (shortened?.shortened) {
          shareUrl = shortened.shortUrl;
          setShortenedUrlsByApp((prev) => ({ ...prev, [finalApp.id]: shortened.shortUrl }));
        }
      }

      setUploadProgress(100);
      setUploading(false);
      setLastSavedBanner({
        app: finalApp,
        canonicalUrl,
        shareUrl,
        isUpdate,
        cloudSyncWarning,
      });
      resetFormFields();
      setAllowLocalOnlySave(false);
      onAppSaved(finalApp, isUpdate);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    const saveLocally = async () => {
      try {
        setUploadProgress(60);
        const iconSource =
          safeIconInputUrl || (clearIconUrl ? './media/store/brand_nabd.svg' : null);
        const savedApp = editingApp
          ? await localUpdateApp({
              existingApp: editingApp,
              apkFile,
              externalApkUrl: resolvedExternalUrl || undefined,
              clearExternalApkUrl,
              iconSource,
              screenshots: finalPromoUrls,
              replaceScreenshots: true,
              name: name.trim(),
              developer: developer.trim() || user.displayName || 'مطور مستقل',
              category,
              shortDescription: shortDescription.trim(),
              fullDescription: fullDescription.trim() || shortDescription.trim(),
              whatsNew: whatsNew.trim(),
              packageName: packageName.trim() || extracted?.packageName || editingApp.packageName,
              versionName: versionName.trim() || extracted?.versionName || editingApp.versionName,
              versionCode: versionCode.trim() || extracted?.versionCode || editingApp.versionCode,
              minAndroid: minAndroid.trim() || editingApp.minAndroid,
              ageRating,
              sizeMB: effectiveSizeMB,
              isBinaryManifest: extracted?.isBinaryManifest,
              isSignedApk: extracted?.isSignedApk,
              signatureScheme: extracted?.signatureScheme,
              apkSha256: extracted?.apkSha256,
              permissionsCount: extracted?.permissionsCount,
              owner: user,
            })
          : await localPublishApp({
              apkFile,
              externalApkUrl: resolvedExternalUrl || undefined,
              iconSource: iconSource || './media/store/brand_nabd.svg',
              screenshots: finalPromoUrls,
              name: name.trim(),
              developer: developer.trim() || user.displayName || 'مطور مستقل',
              category,
              shortDescription: shortDescription.trim(),
              fullDescription: fullDescription.trim() || shortDescription.trim(),
              whatsNew: whatsNew.trim(),
              packageName: packageName.trim() || extracted?.packageName || 'com.app.android',
              versionName: versionName.trim() || extracted?.versionName || '1.0.0',
              versionCode: versionCode.trim() || extracted?.versionCode || '1',
              minAndroid: minAndroid.trim() || 'Android 8.0+',
              ageRating,
              sizeMB: effectiveSizeMB,
              isBinaryManifest: extracted?.isBinaryManifest,
              isSignedApk: extracted?.isSignedApk,
              signatureScheme: extracted?.signatureScheme,
              apkSha256: extracted?.apkSha256,
              permissionsCount: extracted?.permissionsCount || 0,
              owner: user,
            });
        await finalizeSave(savedApp, false);
      } catch (localErr) {
        setUploading(false);
        setError(
          localErr instanceof Error
            ? localErr.message
            : 'حدث خطأ أثناء حفظ بيانات التطبيق محلياً.'
        );
      }
    };

    const xhr = new XMLHttpRequest();
    xhr.open(
      editingApp ? 'PUT' : 'POST',
      editingApp
        ? resolveStorePath(`api/apps/${encodeURIComponent(editingApp.id)}`)
        : resolveStorePath('api/apps')
    );
    xhr.withCredentials = true;
    xhr.setRequestHeader('X-Requested-With', 'OmranPlayStore');
    if (idToken) {
      xhr.setRequestHeader('Authorization', `Bearer ${idToken}`);
    }

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        setUploadProgress(Math.round((event.loaded / event.total) * 100));
      }
    };

    xhr.onload = () => {
      const contentType = xhr.getResponseHeader('content-type') || '';
      if (xhr.status >= 200 && xhr.status < 300 && contentType.includes('application/json')) {
        try {
          const parsed = JSON.parse(xhr.responseText) as { app: StoreApp };
          void finalizeSave(parsed.app, true);
        } catch {
          setUploading(false);
          setError('تم الرفع ولكن تعذر قراءة استجابة الخادم.');
        }
      } else if (
        xhr.status === 404 ||
        xhr.status === 405 ||
        !contentType.includes('application/json')
      ) {
        void saveLocally();
      } else {
        setUploading(false);
        try {
          const parsed = JSON.parse(xhr.responseText) as { error?: string };
          setError(parsed.error || 'فشل حفظ التطبيق، تأكد من حجم الملفات وحاول مجدداً.');
        } catch {
          setError('حدث خطأ غير متوقع أثناء نشر التطبيق.');
        }
      }
    };

    xhr.onerror = () => {
      void saveLocally();
    };

    xhr.send(formData);
  };

  const validTypedIconUrl = sanitizePublicHttpsImageUrl(iconUrlInput);
  const activeIconPreview =
    validTypedIconUrl ||
    (!clearIconUrl && editingApp ? resolveAssetUrl(editingApp.iconUrl) : null);

  if (authLoading) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-20 text-center space-y-3">
        <div className="w-8 h-8 mx-auto border-2 border-[#01875F]/30 border-t-[#01875F] rounded-full animate-spin" />
        <p className="text-sm text-[#5F6368]">جاري التحقق من حالة حساب المطور...</p>
      </div>
    );
  }

  const handleManualSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setAuthSubmitting(true);
    try {
      await onManualAuth({
        mode: authMode,
        name: authMode === 'register' ? authName : undefined,
        email: authEmail,
        password: authPassword,
      });
    } finally {
      setAuthSubmitting(false);
    }
  };

  if (!user) {
    return (
      <div className="max-w-xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-6">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5F6368] hover:text-[#202124]"
        >
          <ArrowRight className="w-3.5 h-3.5" />
          <span>العودة إلى المتجر</span>
        </button>

        <div className="p-6 sm:p-8 bg-[#F8F9FA] border border-[#E8EAED] rounded-3xl space-y-6">
          <div className="text-center space-y-2">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-[#01875F]/10 text-[#01875F] flex items-center justify-center">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <h1 className="font-display text-2xl font-bold text-[#202124]">
              تسجيل الدخول إلى {STORE_NAME}
            </h1>
            <p className="text-sm text-[#5F6368] leading-relaxed">
              سجّل دخولك أو أنشئ حساب مطور لرفع تطبيقات APK وإدارة الصور الترويجية والروابط القصيرة.
            </p>
          </div>

          {/* Segmented Tabs: Register vs Login */}
          <div className="grid grid-cols-2 gap-1 p-1 bg-[#E8EAED]/70 rounded-xl">
            <button
              type="button"
              onClick={() => setAuthMode('register')}
              className={`py-2 text-xs font-semibold rounded-lg transition-colors ${
                authMode === 'register'
                  ? 'bg-white text-[#202124] shadow-xs'
                  : 'text-[#5F6368] hover:text-[#202124]'
              }`}
            >
              إنشاء حساب جديد
            </button>
            <button
              type="button"
              onClick={() => setAuthMode('login')}
              className={`py-2 text-xs font-semibold rounded-lg transition-colors ${
                authMode === 'login'
                  ? 'bg-white text-[#202124] shadow-xs'
                  : 'text-[#5F6368] hover:text-[#202124]'
              }`}
            >
              تسجيل الدخول
            </button>
          </div>

          <form onSubmit={handleManualSubmit} className="space-y-4">
            {authMode === 'register' && (
              <div>
                <label htmlFor="dev-auth-name" className="block text-xs font-semibold text-[#3C4043] mb-1.5">
                  الاسم الكامل للمطور
                </label>
                <div className="relative">
                  <UserIcon className="w-4 h-4 text-[#5F6368] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="dev-auth-name"
                    type="text"
                    required
                    minLength={2}
                    maxLength={80}
                    value={authName}
                    onChange={(e) => setAuthName(e.target.value)}
                    placeholder="مثال: أحمد السالم"
                    className="w-full pr-10 pl-3.5 py-2.5 text-sm bg-white border border-[#DADCE0] rounded-xl focus:outline-none focus:border-[#01875F]"
                  />
                </div>
              </div>
            )}

            <div>
              <label htmlFor="dev-auth-email" className="block text-xs font-semibold text-[#3C4043] mb-1.5">
                البريد الإلكتروني
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-[#5F6368] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="dev-auth-email"
                  type="email"
                  dir="ltr"
                  autoComplete="email"
                  required
                  value={authEmail}
                  onChange={(e) => setAuthEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full pr-10 pl-3.5 py-2.5 text-sm bg-white border border-[#DADCE0] rounded-xl focus:outline-none focus:border-[#01875F]"
                />
              </div>
            </div>

            <div>
              <label htmlFor="dev-auth-password" className="block text-xs font-semibold text-[#3C4043] mb-1.5">
                كلمة المرور
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-[#5F6368] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="dev-auth-password"
                  type="password"
                  dir="ltr"
                  autoComplete={authMode === 'register' ? 'new-password' : 'current-password'}
                  required
                  minLength={8}
                  maxLength={128}
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  placeholder="8 أحرف على الأقل"
                  className="w-full pr-10 pl-3.5 py-2.5 text-sm bg-white border border-[#DADCE0] rounded-xl focus:outline-none focus:border-[#01875F]"
                />
              </div>
            </div>

            {authError && (
              <div className="p-3.5 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl leading-relaxed">
                {authError}
              </div>
            )}

            <button
              type="submit"
              disabled={authSubmitting}
              className="w-full py-3 text-sm font-semibold text-white bg-[#01875F] hover:bg-[#016E4D] disabled:opacity-60 rounded-xl transition-colors shadow-xs"
            >
              {authSubmitting
                ? 'جاري التحقق...'
                : authMode === 'register'
                ? 'إنشاء الحساب والمتابعة'
                : 'تسجيل الدخول'}
            </button>
          </form>

          <div className="relative flex items-center justify-center">
            <div className="w-full border-t border-[#E8EAED]" />
            <span className="px-3 text-xs text-[#5F6368] bg-[#F8F9FA] shrink-0">
              أو المتابعة عبر
            </span>
          </div>

          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => void onGoogleSignIn()}
              className="w-full inline-flex items-center justify-center gap-3 px-6 py-3 text-sm font-semibold text-[#202124] bg-white hover:bg-[#F1F3F4] border border-[#DADCE0] rounded-xl transition-colors"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                />
              </svg>
              <span>تسجيل الدخول بحساب جوجل</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isAdmin = isAdminUser(user);
  const myApps = isAdmin ? apps : apps.filter((a) => a.ownerUid === user.uid);

  const handleDashboardDelete = async (targetApp: StoreApp) => {
    setDeletingId(targetApp.id);
    let deletedAnywhere = false;
    try {
      const token = await getAuthToken();
      const headers: Record<string, string> = {
        'X-Requested-With': 'OmranPlayStore',
      };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(resolveStorePath(`api/apps/${encodeURIComponent(targetApp.id)}`), {
        method: 'DELETE',
        credentials: 'include',
        headers,
      });
      const ct = res.headers.get('content-type') || '';
      if (res.ok && ct.includes('application/json')) {
        deletedAnywhere = true;
      }
    } catch {
      // Backend unavailable
    }
    const deletedCloud = await cloudDeleteApp(targetApp.id).catch(() => false);
    const deletedLocal = await localDeleteApp(targetApp.id, user.uid, user.email).catch(() => false);
    setDeletingId(null);
    setConfirmDeleteId(null);
    if (deletedAnywhere || deletedCloud || deletedLocal) {
      if (editingApp?.id === targetApp.id) {
        onCancelEdit();
        resetFormFields();
      }
      onAppDeleted?.(targetApp.id);
    }
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      {/* Authenticated Developer / Admin Identity Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 p-4 bg-[#F8F9FA] border border-[#E8EAED] rounded-2xl">
        <div className="flex items-center gap-3 min-w-0">
          {user.photoURL ? (
            <img
              src={user.photoURL}
              alt={user.displayName || 'حساب المطور'}
              referrerPolicy="no-referrer"
              className="w-10 h-10 rounded-full object-cover border border-[#E8EAED]"
            />
          ) : (
            <div className="w-10 h-10 rounded-full bg-[#01875F]/15 text-[#01875F] font-bold text-sm flex items-center justify-center">
              {(user.displayName || user.email || 'م').charAt(0)}
            </div>
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-bold text-[#202124] truncate">
                {user.displayName || 'مطور موثّق'}
              </p>
              {isAdmin && (
                <span className="text-[10px] font-bold text-[#01875F] bg-[#E6F4EA] px-2 py-0.5 rounded-md">
                  مدير {STORE_NAME}
                </span>
              )}
            </div>
            <p className="text-xs text-[#5F6368] truncate" dir="ltr">
              {user.email}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {user.provider !== 'google' && (
            <button
              type="button"
              onClick={() => void onGoogleSignIn()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#01875F] bg-[#E6F4EA] hover:bg-[#D5ECD9] border border-[#01875F]/25 rounded-xl transition-colors"
            >
              <span>تفعيل المزامنة السحابية (Google)</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void onSignOut()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#5F6368] hover:text-[#202124] bg-white border border-[#DADCE0] rounded-xl transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>تسجيل الخروج</span>
          </button>
        </div>
      </div>

      {/* GitHub Integration & Direct Releases Hosting Card */}
      <section className="p-5 bg-white border border-[#E8EAED] rounded-2xl space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[#202124] text-white flex items-center justify-center shrink-0">
              <GitBranch className="w-5 h-5" />
            </div>
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-sm sm:text-base font-bold text-[#202124]">
                  ربط حساب GitHub لاستضافة ملفات APK
                </h2>
                {githubStatus?.connected ? (
                  <span className="text-[11px] font-semibold bg-[#E6F4EA] text-[#01875F] px-2 py-0.5 rounded-md">
                    متصل بـ @{githubStatus.profile?.login}
                  </span>
                ) : (
                  <span className="text-[11px] font-semibold bg-[#F1F3F4] text-[#5F6368] px-2 py-0.5 rounded-md">
                    غير مربوط
                  </span>
                )}
              </div>
              <p className="text-xs text-[#5F6368] leading-relaxed">
                حساب GitHub المخصص للمتجر:{' '}
                <span className="font-mono text-[#202124]" dir="ltr">
                  omranyehya210@gmail.com
                </span>
                {' · '}
                المستودع الافتراضي:{' '}
                <span className="font-mono text-[#202124]" dir="ltr">
                  {githubRepo}
                </span>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {githubStatus?.connected ? (
              <button
                type="button"
                disabled={githubLoading}
                onClick={() => void handleDisconnectGithub()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#5F6368] hover:text-red-600 bg-[#F8F9FA] border border-[#DADCE0] rounded-xl transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>فصل ربط GitHub</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={githubLoading}
                onClick={() => void handleConnectGithub()}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#202124] hover:bg-[#3C4043] disabled:opacity-60 rounded-xl transition-colors"
              >
                <GitBranch className="w-3.5 h-3.5" />
                <span>
                  {githubLoading
                    ? 'جاري الفتح...'
                    : 'ربط GitHub (omranyehya210@gmail.com)'}
                </span>
              </button>
            )}
          </div>
        </div>

        {githubStatus?.connected && (
          <div className="p-3.5 bg-[#F8F9FA] border border-[#E8EAED] rounded-xl grid grid-cols-1 md:grid-cols-2 gap-3 items-center">
            <div>
              <label htmlFor="github-repo-input" className="block text-[11px] font-semibold text-[#3C4043] mb-1">
                مستودع GitHub لرفع حزم APK (Releases)
              </label>
              {githubStatus.profile?.repos && githubStatus.profile.repos.length > 0 ? (
                <select
                  id="github-repo-input"
                  dir="ltr"
                  value={githubRepo}
                  onChange={(e) => setGithubRepo(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono bg-white border border-[#DADCE0] rounded-lg focus:outline-none focus:border-[#01875F]"
                >
                  {!githubStatus.profile.repos.some((r) => r.fullName === githubRepo) && (
                    <option value={githubRepo}>{githubRepo}</option>
                  )}
                  {githubStatus.profile.repos.map((r) => (
                    <option key={r.fullName} value={r.fullName}>
                      {r.fullName}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id="github-repo-input"
                  type="text"
                  dir="ltr"
                  value={githubRepo}
                  onChange={(e) => setGithubRepo(e.target.value)}
                  placeholder="albakal/Play55"
                  className="w-full px-3 py-2 text-xs font-mono bg-white border border-[#DADCE0] rounded-lg focus:outline-none focus:border-[#01875F]"
                />
              )}
            </div>

            <label className="flex items-start gap-2.5 text-xs text-[#3C4043] cursor-pointer pt-2 md:pt-4">
              <input
                type="checkbox"
                checked={autoUploadToGithub}
                onChange={(e) => setAutoUploadToGithub(e.target.checked)}
                className="mt-0.5 accent-[#01875F]"
              />
              <span>
                رفع ملف APK تلقائياً إلى <strong>GitHub Releases</strong> وتوليد رابط استضافة مباشر يعمل على جميع الأجهزة.
              </span>
            </label>
          </div>
        )}

        {showGithubPatForm && !githubStatus?.connected && (
          <div className="p-4 bg-[#F8F9FA] border border-[#E8EAED] rounded-xl space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold text-[#202124]">
                ربط مباشر عبر GitHub Token (يعمل من GitHub Pages ومن أي متصفح)
              </p>
              <a
                href="https://github.com/settings/tokens/new?scopes=repo&description=OmranPlayStore"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[11px] font-semibold text-[#0B57D0] hover:underline inline-flex items-center gap-1"
              >
                <ExternalLink className="w-3 h-3" />
                <span>إنشاء رمز جديد بصلاحية repo</span>
              </a>
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="password"
                dir="ltr"
                value={githubPatInput}
                onChange={(e) => setGithubPatInput(e.target.value)}
                placeholder="ghp_xxxxxxxxxxxxxxxxxxxx أو github_pat_..."
                className="flex-1 px-3 py-2 text-xs font-mono bg-white border border-[#DADCE0] rounded-lg focus:outline-none focus:border-[#01875F]"
              />
              <button
                type="button"
                disabled={githubLoading}
                onClick={() => void handleConnectGithubWithPat()}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#01875F] hover:bg-[#016E4D] disabled:opacity-60 rounded-lg transition-colors shrink-0"
              >
                {githubLoading ? 'جاري التحقق...' : 'تأكيد ربط GitHub'}
              </button>
            </div>
            <p className="text-[11px] text-[#5F6368] leading-relaxed">
              يُحفظ الرمز محلياً على متصفحك فقط لرفع حزم APK مباشرة إلى{' '}
              <span className="font-mono" dir="ltr">
                {githubRepo}
              </span>{' '}
              Releases حتى حجم 2 GB.
            </p>
          </div>
        )}

        {githubUploadingApk && (
          <div className="p-3 bg-[#F8F9FA] border border-[#E8EAED] rounded-xl space-y-1.5">
            <div className="flex items-center justify-between text-xs font-semibold text-[#202124]">
              <span>جاري رفع ملف APK إلى GitHub Releases...</span>
              <span className="tabular-nums">{githubUploadProgress}%</span>
            </div>
            <div className="w-full h-2 bg-[#E8EAED] rounded-full overflow-hidden">
              <div
                className="h-full bg-[#202124] transition-all duration-150"
                style={{ width: `${githubUploadProgress}%` }}
              />
            </div>
          </div>
        )}

        {githubMessage && (
          <div className="p-3 bg-[#E6F4EA] border border-[#01875F]/25 rounded-xl text-xs text-[#016E4D] font-medium flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{githubMessage}</span>
          </div>
        )}

        {githubError && (
          <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800 space-y-1.5">
            <p className="font-medium">{githubError}</p>
            <p className="text-[11px] text-amber-700">
              يمكنك دائماً رفع ملف APK داخل{' '}
              <a
                href={`https://github.com/${githubRepo}/releases/new`}
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-semibold"
              >
                GitHub Releases ({githubRepo})
              </a>{' '}
              ولصق رابط الملف في خانة الاستضافة الخارجية أدناه فوراً دون انتظار.
            </p>
          </div>
        )}
      </section>

      {/* Post-Publish / Post-Update Store Link Banner */}
      {lastSavedBanner && (
        <section className="p-5 bg-[#E6F4EA] border border-[#01875F]/30 rounded-2xl space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-sm font-bold text-[#016E4D]">
              <CheckCircle2 className="w-5 h-5 shrink-0" />
              <span>
                {lastSavedBanner.isUpdate
                  ? `تم تحديث تطبيق «${lastSavedBanner.app.name}» إلى الإصدار v${lastSavedBanner.app.versionName} مع الحفاظ على نفس الرابط الدائم!`
                  : `تم رفع وحفظ ملف APK لتطبيق «${lastSavedBanner.app.name}» على مساحة تخزين المتجر وإنشاء روابطه الخاصة تلقائياً!`}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setLastSavedBanner(null)}
              aria-label="إغلاق الإشعار"
              className="text-[#016E4D] hover:opacity-75 p-1"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-3.5 bg-white border border-[#01875F]/20 rounded-xl space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <AppIcon
                  src={lastSavedBanner.app.iconUrl}
                  alt={lastSavedBanner.app.name}
                  className="w-11 h-11 rounded-xl shrink-0"
                />
                <div className="min-w-0 space-y-0.5">
                  <p className="text-xs font-bold text-[#202124] truncate">
                    {lastSavedBanner.app.name} · v{lastSavedBanner.app.versionName} ·{' '}
                    <span dir="ltr">{lastSavedBanner.app.sizeMB.toFixed(1)} MB</span>
                  </p>
                  <p className="text-[11px] font-medium text-[#01875F] inline-flex items-center gap-1">
                    <HardDrive className="w-3 h-3" />
                    <span>ملف APK مستضاف ومخزن مباشرة على خوادم {STORE_NAME}</span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onOpenApp(lastSavedBanner.app.id)}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#01875F] hover:bg-[#016E4D] rounded-lg transition-colors shrink-0"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>فتح صفحة التطبيق</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-2 border-t border-[#F1F3F4]">
              <div className="flex items-center justify-between gap-2 p-2.5 bg-[#F8F9FA] rounded-lg min-w-0">
                <div className="min-w-0">
                  <span className="block text-[10px] font-semibold text-[#5F6368]">
                    الرابط الدائم لصفحة التطبيق داخل المتجر:
                  </span>
                  <code className="block text-[11px] font-mono text-[#202124] truncate" dir="ltr">
                    {lastSavedBanner.canonicalUrl}
                  </code>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void handleCopyCanonicalLink(lastSavedBanner.app, lastSavedBanner.canonicalUrl)
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-[#01875F] bg-[#E6F4EA] hover:bg-[#D5ECD9] rounded-md shrink-0"
                >
                  <Copy className="w-3 h-3" />
                  <span>{copiedCanonicalId === lastSavedBanner.app.id ? 'تم النسخ' : 'نسخ الدائم'}</span>
                </button>
              </div>

              <div className="flex items-center justify-between gap-2 p-2.5 bg-[#F8F9FA] rounded-lg min-w-0">
                <div className="min-w-0">
                  <span className="block text-[10px] font-semibold text-[#5F6368]">
                    الرابط القصير مع صورة المعاينة:
                  </span>
                  <code className="block text-[11px] font-mono text-[#202124] truncate" dir="ltr">
                    {lastSavedBanner.shareUrl}
                  </code>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={shorteningBanner}
                    onClick={() => void handleShortenBannerUrl()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-[#0B57D0] bg-[#E8F0FE] hover:bg-[#D2E3FC] disabled:opacity-60 rounded-md"
                  >
                    <Link2 className="w-3 h-3" />
                    <span>{shorteningBanner ? 'جارٍ التقصير...' : 'تقصير الرابط'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(lastSavedBanner.shareUrl);
                        setCopiedAppId(lastSavedBanner.app.id);
                        window.setTimeout(() => {
                          setCopiedAppId((prev) =>
                            prev === lastSavedBanner.app.id ? null : prev
                          );
                        }, 2500);
                      } catch {
                        setCopiedAppId(null);
                      }
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-[#01875F] bg-[#E6F4EA] hover:bg-[#D5ECD9] rounded-md"
                  >
                    <Copy className="w-3 h-3" />
                    <span>{copiedAppId === lastSavedBanner.app.id ? 'تم النسخ' : 'نسخ القصير'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void handleShareAppWithImage(lastSavedBanner.app, lastSavedBanner.shareUrl)
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-[#0B57D0] bg-[#E8F0FE] hover:bg-[#D2E3FC] rounded-md"
                  >
                    <Share2 className="w-3 h-3" />
                    <span>مشاركة</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          {lastSavedBanner.cloudSyncWarning && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5 leading-relaxed">
              <span>{lastSavedBanner.cloudSyncWarning}</span>
              {user.provider !== 'google' && (
                <button
                  type="button"
                  onClick={() => void onGoogleSignIn()}
                  className="px-3 py-1.5 text-[11px] font-semibold text-white bg-[#01875F] hover:bg-[#016E4D] rounded-lg shrink-0"
                >
                  ربط Google الآن
                </button>
              )}
            </div>
          )}
        </section>
      )}

      {/* Developer / Admin Dashboard: Hosted Apps, Share Links & Version Management */}
      <section className="p-5 bg-white border border-[#E8EAED] rounded-2xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-lg font-bold text-[#202124]">
              {isAdmin
                ? `لوحة تحكم ${STORE_NAME} — إدارة التطبيقات المستضافة وإصداراتها`
                : 'لوحة تحكم المطور — تطبيقاتي المستضافة وروابط المشاركة'}
            </h2>
            <p className="text-xs text-[#5F6368]">
              يُحفظ كل ملف APK مباشرة على مساحة تخزين المتجر مع رابط دائم ورابط قصير لا يتغيران عند رفع أي إصدار جديد.
            </p>
          </div>
          <span className="text-xs font-semibold text-[#01875F] bg-[#E6F4EA] px-3 py-1 rounded-lg tabular-nums">
            {myApps.length} تطبيق مستضاف
          </span>
        </div>

        {myApps.length === 0 ? (
          <p className="text-xs text-[#5F6368] py-4 text-center bg-[#F8F9FA] rounded-xl">
            لا توجد تطبيقات منشورة بعد. ارفع ملف APK في النموذج أدناه لحفظه على مساحة تخزين المتجر وإنشاء روابطه تلقائياً.
          </p>
        ) : (
          <div className="divide-y divide-[#E8EAED]">
            {myApps.map((item) => {
              const isHostedServer = Boolean(item.serverSynced && serverOnline);
              const canonicalLink = buildCanonicalAppPageUrl(item, {
                preferPathShortLink: isHostedServer,
                serverOnline,
              });
              const shortLink = buildPermanentAppShareUrl(item, {
                preferPathShortLink: isHostedServer,
                serverOnline,
              });
              const isEditingThis = editingApp?.id === item.id;
              const isConfirmingDel = confirmDeleteId === item.id;
              const isDeletingThis = deletingId === item.id;
              const versionsExpanded = expandedVersionsId === item.id;
              const versionRows: AppVersionRecord[] =
                item.versionHistory && item.versionHistory.length > 0
                  ? item.versionHistory
                  : [
                      {
                        id: item.id,
                        versionName: item.versionName,
                        versionCode: item.versionCode,
                        sizeMB: item.sizeMB,
                        apkFilename: item.apkFilename || `${item.packageName}.apk`,
                        apkSha256: item.apkSha256,
                        whatsNew: item.whatsNew,
                        releasedAt: item.updatedAt || item.createdAt,
                      },
                    ];

              return (
                <div
                  key={item.id}
                  className={`py-4 first:pt-2 last:pb-1 space-y-3 ${
                    isEditingThis ? 'bg-[#E6F4EA]/35 -mx-3 px-3 rounded-xl' : ''
                  }`}
                >
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div className="flex items-start gap-3 min-w-0">
                      <AppIcon src={item.iconUrl} alt={item.name} className="w-12 h-12 rounded-xl shrink-0" />
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-display text-sm font-bold text-[#202124] truncate">
                            {item.name}
                          </span>
                          <span className="text-[11px] font-mono bg-[#F1F3F4] text-[#202124] px-2 py-0.5 rounded-md" dir="ltr">
                            v{item.versionName}
                          </span>
                          <span className="text-[11px] text-[#5F6368] tabular-nums" dir="ltr">
                            {item.sizeMB.toFixed(1)} MB
                          </span>
                          <span className="text-[11px] text-[#5F6368] tabular-nums">
                            {item.downloads} تثبيت · {item.reviewCount} تقييم
                          </span>
                          <span
                            className={`text-[10px] font-semibold px-2 py-0.5 rounded-md inline-flex items-center gap-1 ${
                              isHostedServer || item.syncedToCloud || item.hostedOnStore
                                ? 'bg-[#E6F4EA] text-[#01875F]'
                                : 'bg-amber-50 text-amber-700'
                            }`}
                          >
                            <HardDrive className="w-3 h-3" />
                            <span>
                              {item.externalApkUrl && isGitHubReleaseApkUrl(item.externalApkUrl)
                                ? 'مستضاف عبر GitHub Releases'
                                : item.externalApkUrl
                                ? 'استضافة خارجية مباشرة (HTTPS)'
                                : isHostedServer
                                ? 'مستضاف على خوادم المتجر'
                                : item.syncedToCloud
                                ? 'متزامن سحابياً'
                                : 'رابط مستقل ذاتي البيانات'}
                            </span>
                          </span>
                        </div>

                        <div className="space-y-1">
                          <div className="flex items-center gap-1.5 text-xs text-[#5F6368] min-w-0">
                            <Link2 className="w-3.5 h-3.5 text-[#01875F] shrink-0" />
                            <span className="text-[10px] font-semibold text-[#3C4043] shrink-0">
                              الرابط الدائم:
                            </span>
                            <code className="font-mono text-[11px] truncate text-[#202124]" dir="ltr">
                              {canonicalLink}
                            </code>
                          </div>
                          <div className="flex items-center gap-1.5 text-xs text-[#5F6368] min-w-0">
                            <Share2 className="w-3.5 h-3.5 text-[#0B57D0] shrink-0" />
                            <span className="text-[10px] font-semibold text-[#3C4043] shrink-0">
                              القصير:
                            </span>
                            <code className="font-mono text-[11px] truncate" dir="ltr">
                              {shortenedUrlsByApp[item.id] || shortLink}
                            </code>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleCopyCanonicalLink(item)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#202124] bg-[#F8F9FA] hover:bg-[#F1F3F4] border border-[#DADCE0] rounded-lg transition-colors"
                      >
                        <Copy className="w-3.5 h-3.5 text-[#01875F]" />
                        <span>{copiedCanonicalId === item.id ? 'تم النسخ' : 'نسخ الدائم'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={shorteningDashboardId === item.id}
                        onClick={() => void handleShortenDashboardLink(item)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#0B57D0] bg-[#E8F0FE] hover:bg-[#D2E3FC] border border-[#0B57D0]/20 disabled:opacity-60 rounded-lg transition-colors"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                        <span>
                          {shorteningDashboardId === item.id ? 'جارٍ التقصير...' : 'تقصير الرابط'}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopyAppLink(item)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#202124] bg-[#F8F9FA] hover:bg-[#F1F3F4] border border-[#DADCE0] rounded-lg transition-colors"
                      >
                        <Copy className="w-3.5 h-3.5 text-[#0B57D0]" />
                        <span>{copiedAppId === item.id ? 'تم النسخ' : 'نسخ القصير'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleShareAppWithImage(item)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0B57D0] bg-[#E8F0FE] hover:bg-[#D2E3FC] border border-[#D2E3FC] rounded-lg transition-colors"
                      >
                        <Share2 className="w-3.5 h-3.5" />
                        <span>
                          {sharedStatus?.id === item.id ? sharedStatus.text : 'مشاركة + صورة'}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedVersionsId((prev) => (prev === item.id ? null : item.id))
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#202124] bg-[#F8F9FA] hover:bg-[#F1F3F4] border border-[#DADCE0] rounded-lg transition-colors"
                      >
                        <History className="w-3.5 h-3.5 text-[#5F6368]" />
                        <span>الإصدارات ({versionRows.length})</span>
                        {versionsExpanded ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenApp(item.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#202124] bg-[#F8F9FA] hover:bg-[#F1F3F4] border border-[#DADCE0] rounded-lg transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5 text-[#5F6368]" />
                        <span>صفحة التطبيق</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onStartEdit(item)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#01875F] hover:bg-[#016E4D] rounded-lg transition-colors"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>{isEditingThis ? 'جاري التحديث...' : 'رفع تحديث'}</span>
                      </button>
                      {!isConfirmingDel ? (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(item.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#5F6368] hover:text-red-600 bg-white border border-[#E8EAED] rounded-lg transition-colors"
                          title="حذف التطبيق"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>حذف</span>
                        </button>
                      ) : (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isDeletingThis}
                            onClick={() => void handleDashboardDelete(item)}
                            className="px-2.5 py-1.5 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-60 rounded-lg"
                          >
                            {isDeletingThis ? 'جاري الحذف...' : 'تأكيد'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2 py-1.5 text-xs text-[#5F6368]"
                          >
                            إلغاء
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {versionsExpanded && (
                    <div className="p-3.5 bg-[#F8F9FA] border border-[#E8EAED] rounded-xl space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[#202124]">
                          إدارة الإصدارات المستضافة لتطبيق «{item.name}»
                        </span>
                        <button
                          type="button"
                          onClick={() => onStartEdit(item)}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#01875F] hover:underline"
                        >
                          <Upload className="w-3 h-3" />
                          <span>رفع إصدار APK جديد (تحديث بنفس الرابط الدائم)</span>
                        </button>
                      </div>
                      <div className="space-y-2">
                        {versionRows.map((ver, idx) => (
                          <div
                            key={`${ver.id}-${idx}`}
                            className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 bg-white border border-[#E8EAED] rounded-lg text-xs"
                          >
                            <div className="space-y-0.5 min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono font-bold text-[#202124]" dir="ltr">
                                  v{ver.versionName} ({ver.versionCode})
                                </span>
                                {idx === 0 && (
                                  <span className="text-[10px] font-semibold bg-[#E6F4EA] text-[#01875F] px-2 py-0.5 rounded-md">
                                    الإصدار الحالي المُوزَّع
                                  </span>
                                )}
                                <span className="text-[11px] text-[#5F6368] tabular-nums" dir="ltr">
                                  {ver.sizeMB.toFixed(1)} MB
                                </span>
                              </div>
                              {ver.whatsNew && (
                                <p className="text-[11px] text-[#5F6368] truncate">{ver.whatsNew}</p>
                              )}
                            </div>
                            <div className="text-[11px] text-[#5F6368] shrink-0 text-left" dir="ltr">
                              {ver.releasedAt.slice(0, 10)}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-[#E8EAED]">
        <div className="space-y-1">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5F6368] hover:text-[#202124] mb-1"
          >
            <ArrowRight className="w-3.5 h-3.5" />
            <span>العودة إلى المتجر</span>
          </button>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#202124]">
            {editingApp
              ? `تحديث تطبيق «${editingApp.name}»`
              : 'استوديو نشر التطبيقات (APK)'}
          </h1>
          <p className="text-sm text-[#5F6368]">
            {editingApp
              ? `سيتم تحديث التطبيق وتصدير الإصدار الجديد مع الاحتفاظ بنفس الرابط الدائم (${editingApp.id}). يمكنك رفع APK جديد أو تعديل رابط الأيقونة والصور والبيانات مباشرة.`
              : 'ارفع ملف APK لقراءة بيانات الحزمة تلقائياً، ثم أضف رابط الأيقونة والصور الترويجية والوصف للنشر الفوري.'}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {editingApp ? (
            <button
              type="button"
              onClick={() => {
                onCancelEdit();
                resetFormFields();
              }}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-[#5F6368] bg-[#F1F3F4] hover:bg-[#E8EAED] rounded-xl transition-colors whitespace-nowrap"
            >
              <X className="w-4 h-4" />
              <span>إلغاء التحديث والانتقال لنشر جديد</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleLoadSampleApk}
              disabled={parsingApk || uploading}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-[#01875F] bg-[#01875F]/8 hover:bg-[#01875F]/15 rounded-xl transition-colors whitespace-nowrap"
            >
              <Sparkles className="w-4 h-4" />
              <span>تجربة بملف APK نموذجي</span>
            </button>
          )}
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-8">
        {/* Step 1: APK Upload & Icon URL */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-lg font-bold text-[#202124]">
              {editingApp
                ? '1. تحديث ملف APK (اختياري) ورابط أيقونة التطبيق'
                : '1. حزمة التطبيق (APK) ورابط الأيقونة'}
            </h2>
            {apkFile && (
              <button
                type="button"
                onClick={() => apkInputRef.current?.click()}
                className="text-xs font-semibold text-[#01875F] hover:underline"
              >
                تغيير ملف APK
              </button>
            )}
          </div>

          <input
            ref={apkInputRef}
            type="file"
            accept=".apk,application/vnd.android.package-archive"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void processApkFile(file);
            }}
          />

          {!apkFile ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setApkDragging(true);
              }}
              onDragLeave={() => setApkDragging(false)}
              onDrop={handleApkDrop}
              onClick={() => apkInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') apkInputRef.current?.click();
              }}
              className={`cursor-pointer border-2 border-dashed rounded-2xl p-8 sm:p-10 text-center transition-colors ${
                apkDragging
                  ? 'border-[#01875F] bg-[#01875F]/5'
                  : 'border-[#DADCE0] bg-[#F8F9FA] hover:border-[#01875F]/60'
              }`}
            >
              {editingApp ? (
                <div className="flex flex-col items-center gap-3">
                  <AppIcon
                    src={activeIconPreview || './media/store/brand_nabd.svg'}
                    alt={editingApp.name}
                    className="w-16 h-16 rounded-2xl"
                  />
                  <p className="font-display text-sm font-bold text-[#202124]">
                    الحزمة الحالية محفوظة (v{editingApp.versionName}) — اضغط لرفع ملف APK أحدث إذا رغبت
                  </p>
                  <p className="text-xs text-[#5F6368]">
                    أو اكتفِ بتعديل رابط الأيقونة والصور والوصف بالأسفل ثم اضغط «تحديث التطبيق».
                  </p>
                </div>
              ) : (
                <>
                  <div className="w-14 h-14 mx-auto mb-4 rounded-2xl bg-[#01875F]/10 text-[#01875F] flex items-center justify-center">
                    <FileArchive className="w-7 h-7" />
                  </div>
                  <p className="font-display text-base font-bold text-[#202124] mb-1">
                    اسحب ملف APK وأفلته هنا، أو اضغط للاختيار من جهازك
                  </p>
                  <p className="text-xs text-[#5F6368]">
                    يتحقق النظام من سلامة الحزمة ويقرأ اسم الحزمة ورقم الإصدار تلقائياً (حتى 150 MB)
                  </p>
                </>
              )}
            </div>
          ) : (
            <div className="p-5 sm:p-6 bg-[#F8F9FA] border border-[#E8EAED] rounded-2xl space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <AppIcon
                    src={activeIconPreview || './media/store/brand_nabd.svg'}
                    alt={name || 'أيقونة التطبيق'}
                    className="w-20 h-20 rounded-2xl shrink-0"
                  />

                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 text-sm font-bold text-[#202124]">
                      <CheckCircle2 className="w-4 h-4 text-[#01875F] shrink-0" />
                      <span className="truncate" dir="ltr">
                        {apkFile.name}
                      </span>
                    </div>

                    {parsingApk ? (
                      <p className="text-xs text-[#01875F] font-medium">
                        جاري فحص محتويات الحزمة واستخراج بيانات الإصدار...
                      </p>
                    ) : (
                      <div className="text-xs text-[#5F6368] space-y-0.5">
                        <p>
                          تم التحقق من بيانات الحزمة تلقائياً — أدخل رابط صورة الأيقونة في الخانة أدناه بدلاً من الصورة المستخرجة من APK.
                        </p>
                        <p className="font-mono tabular-nums" dir="ltr">
                          {extracted?.packageName} · v{extracted?.versionName} · {extracted?.sizeMB} MB ·{' '}
                          {extracted?.minAndroid}
                        </p>
                        {extracted?.isValidZipApk && (
                          <div className="space-y-1.5 pt-1">
                            <p className={extracted.isSignedApk ? 'text-[#01875F] font-medium' : 'text-amber-700 font-medium'}>
                              حزمة APK سليمة ومكتملة
                              {extracted.isSignedApk
                                ? ` · موقّعة رقمياً (${extracted.signatureScheme || 'Android Signature'}) — سيُحفظ توقيعك الأصلي كما هو`
                                : ' · الحزمة غير موقّعة رقمياً بعد'}
                            </p>
                            {!extracted.isSignedApk && (
                              <label className="flex items-start gap-2 p-2.5 bg-white border border-amber-200 rounded-xl text-[11px] text-[#3C4043] cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={autoSignUnsigned}
                                  onChange={(e) => setAutoSignUnsigned(e.target.checked)}
                                  className="mt-0.5 accent-[#01875F]"
                                />
                                <span>
                                  <strong>توقيع الحزمة تلقائياً على الخادم بمفتاح {STORE_NAME} (RSA-2048 v1)</strong> ليقبلها مُثبّت Android.
                                  <span className="block text-[#5F6368] mt-0.5">
                                    ملاحظة تقنية: أندرويد لا يعتمد شهادات موثوقة عالمياً لملفات APK؛ لذا يزول تنبيه Chrome تدريجياً مع استقرار النطاق والسمعة عبر HTTPS وليس عبر التوقيع وحده.
                                  </span>
                                </span>
                              </label>
                            )}
                            {extracted.apkSha256 && (
                              <p className="font-mono text-[11px] text-[#5F6368] break-all" dir="ltr">
                                SHA-256: {extracted.apkSha256}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* App Icon Image URL Field */}
          <div className="p-4 sm:p-5 bg-[#F8F9FA] border border-[#E8EAED] rounded-2xl space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center gap-4">
              <div className="relative shrink-0">
                <AppIcon
                  src={activeIconPreview || './media/store/brand_nabd.svg'}
                  alt={name || 'معاينة أيقونة التطبيق'}
                  className="w-16 h-16 rounded-2xl"
                />
                {validTypedIconUrl && (
                  <img
                    src={validTypedIconUrl}
                    alt=""
                    referrerPolicy="no-referrer"
                    onLoad={() => setIconLoadError(false)}
                    onError={() => setIconLoadError(true)}
                    className="hidden"
                  />
                )}
              </div>

              <div className="flex-1 space-y-2 min-w-0">
                <label
                  htmlFor="app-icon-url"
                  className="flex items-center gap-2 text-xs sm:text-sm font-bold text-[#202124]"
                >
                  <ImagePlus className="w-4 h-4 text-[#01875F] shrink-0" />
                  <span>رابط صورة أيقونة التطبيق (URL)</span>
                </label>

                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    id="app-icon-url"
                    type="url"
                    dir="ltr"
                    maxLength={1000}
                    value={iconUrlInput}
                    onChange={(e) => {
                      const val = e.target.value;
                      setIconUrlInput(val);
                      setIconLoadError(false);
                      if (val.trim()) setClearIconUrl(false);
                    }}
                    placeholder="https://example.com/app-icon.png"
                    className="flex-1 px-3.5 py-2.5 text-xs sm:text-sm font-mono bg-white border border-[#DADCE0] rounded-xl focus:outline-none focus:border-[#01875F]"
                  />
                  {(iconUrlInput || (editingApp && !clearIconUrl && editingApp.iconUrl)) && (
                    <button
                      type="button"
                      onClick={() => {
                        setIconUrlInput('');
                        setClearIconUrl(true);
                        setIconLoadError(false);
                      }}
                      className="px-3.5 py-2 text-xs font-medium text-[#5F6368] hover:text-red-600 bg-white border border-[#DADCE0] rounded-xl transition-colors shrink-0"
                    >
                      مسح الرابط
                    </button>
                  )}
                </div>

                {iconUrlInput.trim() ? (
                  !validTypedIconUrl ? (
                    <p className="text-[11px] font-medium text-amber-700 flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>يجب أن يبدأ رابط الأيقونة بـ https:// ولا يحتوي على مسافات أو عناوين محلية.</span>
                    </p>
                  ) : iconLoadError ? (
                    <p className="text-[11px] font-medium text-amber-700 flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>تعذر تحميل الصورة من هذا الرابط للمعاينة — تأكد أن الرابط مباشر لصورة وتسمح الخادم بعرضها.</span>
                    </p>
                  ) : (
                    <p className="text-[11px] font-medium text-[#01875F] flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>رابط الأيقونة جاهز وسيظهر لجميع الزوار بدلاً من الأيقونة المستخرجة من ملف APK.</span>
                    </p>
                  )
                ) : (
                  <p className="text-[11px] text-[#5F6368] leading-relaxed">
                    ضع رابط صورة مباشر (PNG أو JPG أو WebP) يبدأ بـ{' '}
                    <span className="font-mono" dir="ltr">
                      https://
                    </span>{' '}
                    لعرض أيقونة التطبيق للزوار في الواجهة الرئيسية وصفحة التطبيق وروابط المشاركة.
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* External APK Hosting URL Field (HTTPS Direct Link or GitHub Releases) */}
          <div className="p-4 sm:p-5 bg-[#F8F9FA] border border-[#E8EAED] rounded-2xl space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="external-apk-url" className="flex items-center gap-2 text-xs sm:text-sm font-bold text-[#202124]">
                <Globe className="w-4 h-4 text-[#01875F] shrink-0" />
                <span>رابط استضافة خارجية مباشر لملف APK (مطلوب للنشر عبر GitHub Pages أو بديل للرفع)</span>
              </label>

              {apkFile && githubStatus?.connected && (
                <button
                  type="button"
                  disabled={githubUploadingApk}
                  onClick={async () => {
                    const token = await getAuthToken().catch(() => null);
                    await uploadApkToGithubNow(apkFile, token);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold text-white bg-[#202124] hover:bg-[#3C4043] disabled:opacity-60 rounded-lg transition-colors"
                >
                  <GitBranch className="w-3.5 h-3.5" />
                  <span>
                    {githubUploadingApk
                      ? `جاري الرفع إلى GitHub (${githubUploadProgress}%)`
                      : 'رفع APK الآن إلى GitHub Releases'}
                  </span>
                </button>
              )}
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5">
              <input
                id="external-apk-url"
                type="url"
                dir="ltr"
                maxLength={500}
                value={externalApkUrl}
                onChange={(e) => {
                  const val = e.target.value;
                  setExternalApkUrl(val);
                  if (val.trim()) setClearExternalApkUrl(false);
                }}
                placeholder="https://github.com/albakal/Play55/releases/download/v1.0.0/app.apk"
                className="flex-1 px-3.5 py-2.5 text-xs sm:text-sm font-mono bg-white border border-[#DADCE0] rounded-xl focus:outline-none focus:border-[#01875F]"
              />
              {!apkFile && (
                <div className="sm:w-36">
                  <input
                    type="number"
                    min="0.1"
                    max="2048"
                    step="0.1"
                    dir="ltr"
                    value={externalSizeMB}
                    onChange={(e) => setExternalSizeMB(e.target.value)}
                    placeholder="الحجم (MB)"
                    aria-label="حجم التطبيق بالميجابايت"
                    className="w-full px-3 py-2.5 text-xs sm:text-sm bg-white border border-[#DADCE0] rounded-xl focus:outline-none focus:border-[#01875F]"
                  />
                </div>
              )}
              {(externalApkUrl || editingApp?.externalApkUrl) && (
                <button
                  type="button"
                  onClick={() => {
                    setExternalApkUrl('');
                    setClearExternalApkUrl(true);
                  }}
                  className="px-3.5 py-2 text-xs font-medium text-[#5F6368] hover:text-red-600 bg-white border border-[#DADCE0] rounded-xl transition-colors shrink-0"
                >
                  إزالة الرابط
                </button>
              )}
            </div>

            {externalApkUrl.trim() ? (
              sanitizePublicHttpsApkUrl(externalApkUrl) ? (
                <p className="text-[11px] font-medium text-[#01875F] flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {isGitHubReleaseApkUrl(externalApkUrl)
                      ? 'رابط GitHub Releases صالح وجاهز للتثبيت المباشر على أي جهاز عبر المتجر.'
                      : 'رابط الاستضافة الخارجية صالح (HTTPS) وجاهز للتثبيت المباشر على جميع الأجهزة.'}
                  </span>
                </p>
              ) : (
                <p className="text-[11px] font-medium text-amber-700 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>يجب أن يبدأ رابط الاستضافة الخارجية بـ https:// ولا يحتوي على مسافات أو عناوين محلية.</span>
                </p>
              )
            ) : (
              <div className="space-y-2">
                <p className="text-[11px] text-[#5F6368] leading-relaxed">
                  يمكنك لصق رابط تنزيل APK مباشر من{' '}
                  <span className="font-mono" dir="ltr">
                    GitHub Releases
                  </span>{' '}
                  أو أي استضافة HTTPS خارجية (أو ربط حساب GitHub بالأعلى لرفع حزم APK تلقائياً حتى 2 GB).
                </p>
                {!serverOnline && apkFile && !githubStatus?.connected && (
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl space-y-2">
                    <p className="text-[11px] font-medium text-amber-900 leading-relaxed">
                      أنت تعمل حالياً عبر GitHub Pages (استضافة ثابتة). لكي يعمل زر «تثبيت» عند مشاركة الرابط مع هواتف أخرى، اربط حساب GitHub بالأعلى للرفع التلقائي أو ضع رابط HTTPS مباشر للحزمة.
                    </p>
                    <label className="flex items-center gap-2 text-[11px] text-amber-900 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowLocalOnlySave}
                        onChange={(e) => setAllowLocalOnlySave(e.target.checked)}
                        className="accent-[#01875F]"
                      />
                      <span>حفظ الحزمة محلياً على هذا المتصفح فقط (للتجربة الشخصية بدون مشاركة خارجية)</span>
                    </label>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        {/* Step 2: Promotional & Visual Guide Screenshots (URLs) */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-lg font-bold text-[#202124]">
                2. الصور الترويجية والتوجيهية للتطبيق (عبر الروابط)
              </h2>
              <p className="text-xs text-[#5F6368]">
                أضف روابط الصور الترويجية (حتى 8 صور) ليتم استدعاؤها وعرضها مباشرة للمستخدمين في صفحة التطبيق والرابط الأساسي.
              </p>
            </div>
            <span className="text-xs font-semibold text-[#5F6368] bg-[#F1F3F4] px-2.5 py-1 rounded-lg tabular-nums">
              {promoImageUrls.length} / 8 صور
            </span>
          </div>

          <div className="p-4 bg-[#F8F9FA] border border-[#E8EAED] rounded-2xl space-y-2.5">
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                id="promo-url-input"
                type="url"
                dir="ltr"
                maxLength={2500}
                value={promoUrlDraft}
                onChange={(e) => {
                  setPromoUrlDraft(e.target.value);
                  if (promoUrlError) setPromoUrlError(null);
                }}
                onKeyDown={handlePromoDraftKeyDown}
                placeholder="https://example.com/promo-screenshot.jpg"
                aria-label="رابط الصورة الترويجية"
                className="flex-1 px-3.5 py-2.5 text-xs sm:text-sm font-mono bg-white border border-[#DADCE0] rounded-xl focus:outline-none focus:border-[#01875F]"
              />
              <button
                type="button"
                disabled={promoImageUrls.length >= 8}
                onClick={handleAddPromoUrls}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-white bg-[#01875F] hover:bg-[#016E4D] disabled:opacity-50 rounded-xl transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="w-4 h-4" />
                <span>إضافة رابط الصورة</span>
              </button>
            </div>
            <p className="text-[11px] text-[#5F6368]">
              الصق رابط صورة مباشر يبدأ بـ{' '}
              <span className="font-mono" dir="ltr">
                https://
              </span>{' '}
              (يمكنك لصق عدة روابط مفصولة بمسافة أو سطر جديد) ثم اضغط «إضافة رابط الصورة».
            </p>
            {promoUrlError && (
              <p className="text-[11px] font-medium text-red-700 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>{promoUrlError}</span>
              </p>
            )}
          </div>

          {promoImageUrls.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
              {promoImageUrls.map((shotUrl, idx) => {
                const isBroken = Boolean(brokenPromoUrls[shotUrl]);
                return (
                  <div
                    key={`${shotUrl}-${idx}`}
                    className="relative group rounded-xl overflow-hidden border border-[#E8EAED] bg-[#F8F9FA] flex flex-col"
                  >
                    <div className="relative aspect-video bg-[#F1F3F4] overflow-hidden">
                      <img
                        src={resolveAssetUrl(shotUrl)}
                        alt={`صورة ترويجية ${idx + 1}`}
                        referrerPolicy="no-referrer"
                        onLoad={() =>
                          setBrokenPromoUrls((prev) => {
                            if (!prev[shotUrl]) return prev;
                            const next = { ...prev };
                            delete next[shotUrl];
                            return next;
                          })
                        }
                        onError={() =>
                          setBrokenPromoUrls((prev) => ({ ...prev, [shotUrl]: true }))
                        }
                        className="w-full h-full object-cover"
                      />
                      {isBroken && (
                        <div className="absolute inset-0 bg-amber-50/95 flex flex-col items-center justify-center p-2 text-center gap-1">
                          <AlertTriangle className="w-4 h-4 text-amber-700" />
                          <span className="text-[10px] font-medium text-amber-900">
                            تعذر تحميل الصورة للمعاينة
                          </span>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => handleRemovePromoUrl(idx)}
                        aria-label="إزالة الصورة"
                        className="absolute top-2 left-2 p-1 bg-black/70 hover:bg-red-600 text-white rounded-full transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="px-2.5 py-1.5 bg-white border-t border-[#E8EAED]">
                      <p className="text-[10px] font-mono text-[#5F6368] truncate" dir="ltr" title={shotUrl}>
                        {shotUrl}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="w-full py-7 px-4 border border-dashed border-[#DADCE0] rounded-2xl text-center text-xs text-[#5F6368] bg-[#F8F9FA]/50">
              لم تتم إضافة روابط صور ترويجية بعد. أضف روابط الصور بالأعلى ليتم عرضها لجميع المستخدمين.
            </div>
          )}
        </section>

        {/* Step 3: App Metadata & Description */}
        <section className="space-y-5">
          <h2 className="font-display text-lg font-bold text-[#202124]">
            3. تفاصيل ووصف التطبيق
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <div>
              <label htmlFor="app-name" className="block text-xs font-semibold text-[#3C4043] mb-1.5">
                اسم التطبيق في المتجر *
              </label>
              <input
                id="app-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="مثال: مفكرة نور الذكية"
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-[#DADCE0] rounded-xl focus:outline-none focus:border-[#01875F]"
              />
            </div>

            <div>
              <label htmlFor="app-dev" className="block text-xs font-semibold text-[#3C4043] mb-1.5">
                اسم المطور أو الشركة
              </label>
              <input
                id="app-dev"
                type="text"
                value={developer}
                onChange={(e) => setDeveloper(e.target.value)}
                placeholder="مثال: مختبرات نور الرقمية"
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-[#DADCE0] rounded-xl focus:outline-none focus:border-[#01875F]"
              />
            </div>

            <div>
              <label htmlFor="app-cat" className="block text-xs font-semibold text-[#3C4043] mb-1.5">
                التصنيف
              </label>
              <select
                id="app-cat"
                value={category}
                onChange={(e) => setCategory(e.target.value as AppCategory)}
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-[#DADCE0] rounded-xl focus:outline-none focus:border-[#01875F]"
              >
                {CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="app-pkg" className="block text-xs font-semibold text-[#3C4043] mb-1.5">
                معرف الحزمة (Package ID)
              </label>
              <input
                id="app-pkg"
                type="text"
                dir="ltr"
                value={packageName}
                onChange={(e) => setPackageName(e.target.value)}
                placeholder="com.example.app"
                className="w-full px-3.5 py-2.5 text-sm font-mono bg-white border border-[#DADCE0] rounded-xl focus:outline-none focus:border-[#01875F]"
              />
            </div>

            <div>
              <label htmlFor="app-ver" className="block text-xs font-semibold text-[#3C4043] mb-1.5">
                رقم الإصدار
              </label>
              <input
                id="app-ver"
                type="text"
                dir="ltr"
                value={versionName}
                onChange={(e) => setVersionName(e.target.value)}
                placeholder="1.0.0"
                className="w-full px-3.5 py-2.5 text-sm font-mono bg-white border border-[#DADCE0] rounded-xl focus:outline-none focus:border-[#01875F]"
              />
            </div>

            <div>
              <label htmlFor="app-age" className="block text-xs font-semibold text-[#3C4043] mb-1.5">
                التصنيف العمري
              </label>
              <select
                id="app-age"
                value={ageRating}
                onChange={(e) => setAgeRating(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-[#DADCE0] rounded-xl focus:outline-none focus:border-[#01875F]"
              >
                <option value="+3">مناسب للجميع (+3)</option>
                <option value="+7">للفئة (+7)</option>
                <option value="+12">للفئة (+12)</option>
                <option value="+16">للفئة (+16)</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="app-short" className="block text-xs font-semibold text-[#3C4043] mb-1.5">
              وصف مختصر *
            </label>
            <input
              id="app-short"
              type="text"
              required
              maxLength={180}
              value={shortDescription}
              onChange={(e) => setShortDescription(e.target.value)}
              placeholder="جملة تعريفية سريعة تظهر أسفل اسم التطبيق في واجهة المتجر..."
              className="w-full px-3.5 py-2.5 text-sm bg-white border border-[#DADCE0] rounded-xl focus:outline-none focus:border-[#01875F]"
            />
          </div>

          <div>
            <label htmlFor="app-full" className="block text-xs font-semibold text-[#3C4043] mb-1.5">
              الوصف الكامل ومميزات التطبيق
            </label>
            <textarea
              id="app-full"
              rows={5}
              value={fullDescription}
              onChange={(e) => setFullDescription(e.target.value)}
              placeholder="اكتب شرحاً وافياً لمميزات التطبيق وكيفية استفادة المستخدمين منه..."
              className="w-full px-3.5 py-2.5 text-sm bg-white border border-[#DADCE0] rounded-xl focus:outline-none focus:border-[#01875F]"
            />
          </div>

          <div>
            <label htmlFor="app-whatsnew" className="block text-xs font-semibold text-[#3C4043] mb-1.5">
              ما الجديد في هذا الإصدار
            </label>
            <input
              id="app-whatsnew"
              type="text"
              value={whatsNew}
              onChange={(e) => setWhatsNew(e.target.value)}
              placeholder="مثال: تحسين سرعة الإقلاع وإصلاح بعض الأخطاء..."
              className="w-full px-3.5 py-2.5 text-sm bg-white border border-[#DADCE0] rounded-xl focus:outline-none focus:border-[#01875F]"
            />
          </div>

          <div className="p-4 bg-[#E6F4EA]/60 border border-[#01875F]/20 rounded-xl flex items-start gap-3">
            <HardDrive className="w-5 h-5 text-[#01875F] shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs">
              <p className="font-bold text-[#016E4D]">
                استضافة وتوزيع مستقل بالكامل على خوادم {STORE_NAME}
              </p>
              <p className="text-[#3C4043] leading-relaxed">
                يُرفع ملف APK الفعلي ويُخزَّن مباشرة على مساحة التخزين الخاصة بالمتجر مع إنشاء رابط خاص ودائم للتطبيق على نفس نطاق المتجر دون أي تحويل أو اعتماد على مواقع خارجية. وعند رفع تحديث جديد يُحفظ الإصدار الجديد في السجل ويحصل الزوار على أحدث نسخة تلقائياً من نفس الرابط.
              </p>
            </div>
          </div>
        </section>

        {editingApp && !serverOnline && user.provider !== 'google' && (
          <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-900">
            <span>
              <strong>ملاحظة هامة للنشر العام:</strong> ليظهر هذا التحديث فوراً لأي زائر يفتح الرابط الأساسي للمتجر عبر GitHub Pages، اربط المزامنة السحابية عبر Google قبل الضغط على «تحديث».
            </span>
            <button
              type="button"
              onClick={() => void onGoogleSignIn()}
              className="px-3.5 py-2 text-xs font-semibold text-white bg-[#01875F] hover:bg-[#016E4D] rounded-lg shrink-0"
            >
              ربط Google للمزامنة العامة
            </button>
          </div>
        )}

        {error && (
          <div className="p-4 bg-red-50 border border-red-200 text-red-700 text-sm rounded-xl flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {uploading && (
          <div className="p-4 bg-[#F8F9FA] border border-[#E8EAED] rounded-xl space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold text-[#202124]">
              <span>
                {editingApp
                  ? 'جاري حفظ التحديث وتجهيز الإصدار الجديد بنفس الرابط...'
                  : 'جاري رفع ملف APK والصور الترويجية إلى المتجر...'}
              </span>
              <span className="tabular-nums">{uploadProgress}%</span>
            </div>
            <div className="w-full h-2 bg-[#E8EAED] rounded-full overflow-hidden">
              <div
                className="h-full bg-[#01875F] transition-all duration-150"
                style={{ width: `${uploadProgress}%` }}
              />
            </div>
          </div>
        )}

        <div className="flex items-center justify-end gap-3 pt-4 border-t border-[#E8EAED]">
          <button
            type="button"
            onClick={() => {
              if (editingApp) {
                onCancelEdit();
                resetFormFields();
              } else {
                onBack();
              }
            }}
            disabled={uploading}
            className="px-5 py-2.5 text-sm font-medium text-[#5F6368] hover:text-[#202124] rounded-xl transition-colors"
          >
            إلغاء
          </button>
          <button
            type="submit"
            disabled={uploading || parsingApk}
            className="inline-flex items-center gap-2 px-7 py-3 text-sm font-semibold text-white bg-[#01875F] hover:bg-[#016E4D] disabled:opacity-60 rounded-xl transition-colors shadow-xs"
          >
            <Upload className="w-4 h-4" />
            <span>
              {uploading
                ? editingApp
                  ? 'جاري حفظ التحديث...'
                  : 'جاري النشر...'
                : editingApp
                ? 'تحديث التطبيق بنفس الرابط'
                : 'نشر التطبيق في المتجر'}
            </span>
          </button>
        </div>
      </form>
    </div>
  );
}
