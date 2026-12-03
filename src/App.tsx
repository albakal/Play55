import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import {
  ArrowUpLeft,
  CheckCircle2,
  Download,
  RefreshCw,
  Search,
  Star,
  Upload,
} from 'lucide-react';
import type {
  AppCategory,
  AppDetailResponse,
  DeveloperSessionUser,
  ReviewItem,
  StoreApp,
} from './types.ts';
import {
  auth,
  cloudGetAppDetail,
  cloudListApps,
  cloudPublishOrUpdateApp,
  cloudResolveShortLink,
  isPortableMediaRef,
  isUnportableMediaRef,
  needsCloudMediaRepair,
  signInWithGoogle,
  signOutDeveloper,
  syncDeveloperProfile,
} from './firebase.ts';
import {
  BUNDLED_HERO_BANNER,
  FALLBACK_APPS,
} from './catalog/fallbackStore.ts';
import {
  LEGACY_DEMO_APP_IDS,
  STORE_NAME,
  isAdminEmail,
  isAdminUser,
} from './config/storeConfig.ts';
import {
  localClearSession,
  localGetAppDetail,
  localGetAppReviews,
  localGetAppStatsOverlay,
  localGetSession,
  localListApps,
  localLoginDeveloper,
  localMarkAppSynced,
  localRegisterDeveloper,
  localSaveSession,
} from './utils/localStoreEngine.ts';
import {
  getAppDownloadInfo,
  getDownloadedAppsMap,
  INSTALL_HISTORY_EVENT,
} from './utils/installHistory.ts';
import type { DownloadedAppRecord } from './utils/installHistory.ts';
import {
  buildCompressedCanonicalAppUrl,
  decodeSharedAppSnapshotAsync,
  extractAppIdFromLocation,
  extractShortCodeFromLocation,
  extractTabFromLocation,
  FALLBACK_APP_IDS,
  generateShortCodeForAppId,
  getAppBasePathname,
  hasEmbeddedSnapshotInHash,
  hasInstallIntentInLocation,
  isGloballyHostedShareTarget,
  resolveStorePath,
} from './utils/shareLink.ts';
import { StoreHeader } from './components/StoreHeader.tsx';
import type { NavTab } from './components/StoreHeader.tsx';
import { AppIcon } from './components/AppIcon.tsx';
import { AppDetailView } from './components/AppDetailView.tsx';
import { DirectInstallModal } from './components/DirectInstallModal.tsx';
import { UploadStudioView } from './components/UploadStudioView.tsx';

const CATEGORIES: Array<'الكل' | AppCategory> = [
  'الكل',
  'الإنتاجية',
  'الأدوات',
  'الصوتيات',
  'التعليم',
  'الأعمال',
  'التصوير',
  'الألعاب',
];

function formatInstalls(count: number): string {
  if (count >= 1_000_000) return `+${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `+${Math.round(count / 1_000)}K`;
  return `${count}`;
}

export default function App() {
  const [apps, setApps] = useState<StoreApp[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [serverOnline, setServerOnline] = useState(false);

  const [activeTab, setActiveTab] = useState<NavTab>(() => {
    if (
      !extractAppIdFromLocation() &&
      !extractShortCodeFromLocation() &&
      !hasEmbeddedSnapshotInHash() &&
      extractTabFromLocation() === 'upload'
    ) {
      return 'upload';
    }
    return 'apps';
  });
  const [selectedCategory, setSelectedCategory] = useState<'الكل' | AppCategory>('الكل');
  const [searchQuery, setSearchQuery] = useState('');

  const [selectedAppId, setSelectedAppId] = useState<string | null>(() =>
    extractAppIdFromLocation()
  );
  const [pendingShortCode, setPendingShortCode] = useState<string | null>(() =>
    extractAppIdFromLocation() ? null : extractShortCodeFromLocation()
  );
  const [pendingSnapshotRoute, setPendingSnapshotRoute] = useState<boolean>(() =>
    !extractAppIdFromLocation() && !extractShortCodeFromLocation() && hasEmbeddedSnapshotInHash()
  );
  const autoInstallTriggeredRef = useRef(false);
  const [detailData, setDetailData] = useState<AppDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [activeInstallApp, setActiveInstallApp] = useState<StoreApp | null>(null);
  const [downloadHistory, setDownloadHistory] = useState<Record<string, DownloadedAppRecord>>(() =>
    getDownloadedAppsMap()
  );

  const [editingApp, setEditingApp] = useState<StoreApp | null>(null);

  const [currentUser, setCurrentUser] = useState<DeveloperSessionUser | null>(null);
  const [manualToken, setManualToken] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    const refreshHistory = () => setDownloadHistory(getDownloadedAppsMap());
    window.addEventListener(INSTALL_HISTORY_EVENT, refreshHistory);
    window.addEventListener('storage', refreshHistory);
    return () => {
      window.removeEventListener(INSTALL_HISTORY_EVENT, refreshHistory);
      window.removeEventListener('storage', refreshHistory);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      if (active) setAuthLoading(false);
    }, 2500);

    const restoreManualOrLocalSession = async () => {
      try {
        const res = await fetch(resolveStorePath('api/auth/me'), {
          credentials: 'include',
        });
        const contentType = res.headers.get('content-type') || '';
        if (res.ok && contentType.includes('application/json')) {
          const data = (await res.json()) as { user?: DeveloperSessionUser };
          if (active && data.user) {
            const normalizedUser: DeveloperSessionUser = {
              ...data.user,
              isAdmin: isAdminUser(data.user),
            };
            setCurrentUser((prev) => prev || normalizedUser);
            setAuthLoading(false);
            return;
          }
        } else if (!contentType.includes('application/json') || res.status === 404 || res.status === 405) {
          const localSess = await localGetSession();
          if (active && localSess) {
            const normalizedLocal: DeveloperSessionUser = {
              ...localSess.user,
              isAdmin: isAdminUser(localSess.user),
            };
            setManualToken(localSess.token);
            setCurrentUser((prev) => prev || normalizedLocal);
            setAuthLoading(false);
            return;
          }
        }
      } catch {
        const localSess = await localGetSession().catch(() => null);
        if (active && localSess) {
          const normalizedLocal: DeveloperSessionUser = {
            ...localSess.user,
            isAdmin: isAdminUser(localSess.user),
          };
          setManualToken(localSess.token);
          setCurrentUser((prev) => prev || normalizedLocal);
        }
      } finally {
        if (active) setAuthLoading(false);
      }
    };

    void restoreManualOrLocalSession();

    const unsubscribe = onAuthStateChanged(auth, (fbUser) => {
      window.clearTimeout(timer);
      if (!active) return;
      if (fbUser) {
        setManualToken(null);
        const baseGoogleUser: DeveloperSessionUser = {
          uid: fbUser.uid,
          displayName: fbUser.displayName || fbUser.email || 'مطور جوجل',
          email: fbUser.email || '',
          photoURL: fbUser.photoURL,
          provider: 'google',
          isAdmin: isAdminEmail(fbUser.email),
        };
        setCurrentUser(baseGoogleUser);
        void syncDeveloperProfile(fbUser).catch(() => {
          // Handled inside syncDeveloperProfile error logging
        });
        void fbUser
          .getIdToken()
          .then(async (idToken) => {
            const res = await fetch(resolveStorePath('api/auth/session-token'), {
              credentials: 'include',
              headers: { Authorization: `Bearer ${idToken}` },
            });
            const ct = res.headers.get('content-type') || '';
            if (active && res.ok && ct.includes('application/json')) {
              const data = (await res.json()) as { user?: DeveloperSessionUser };
              if (data.user) {
                setCurrentUser({
                  ...data.user,
                  photoURL: data.user.photoURL || fbUser.photoURL,
                  isAdmin: isAdminUser(data.user),
                });
              }
            }
          })
          .catch(() => {});
        setAuthLoading(false);
      } else {
        setCurrentUser((prev) =>
          prev?.provider === 'manual' || prev?.provider === 'github' ? prev : null
        );
      }
    });
    return () => {
      active = false;
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, []);

  const runLocalManualAuth = async (params: {
    mode: 'login' | 'register';
    name?: string;
    email: string;
    password: string;
  }) => {
    try {
      const localResult =
        params.mode === 'register'
          ? await localRegisterDeveloper({
              name: params.name || '',
              email: params.email,
              password: params.password,
            })
          : await localLoginDeveloper({
              email: params.email,
              password: params.password,
            });
      await localSaveSession(localResult.user, localResult.token).catch(() => {});
      setManualToken(localResult.token);
      setCurrentUser(localResult.user);
    } catch (localErr) {
      setAuthError(
        localErr instanceof Error
          ? localErr.message
          : 'تعذر إنشاء الحساب أو تسجيل الدخول، يرجى المحاولة مرة أخرى.'
      );
    }
  };

  const handleManualAuth = async (params: {
    mode: 'login' | 'register';
    name?: string;
    email: string;
    password: string;
  }) => {
    setAuthError(null);
    const endpoint = resolveStorePath(
      params.mode === 'register' ? 'api/auth/register' : 'api/auth/login'
    );
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'OmranPlayStore',
        },
        body: JSON.stringify({
          name: params.name,
          email: params.email,
          password: params.password,
        }),
      });
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json') || res.status === 405) {
        await runLocalManualAuth(params);
        return;
      }
      const data = (await res.json()) as {
        error?: string;
        token?: string;
        user?: DeveloperSessionUser;
      };
      if (!res.ok || !data.token || !data.user) {
        setAuthError(data.error || 'تعذر إتمام العملية، يرجى التحقق من البيانات.');
        return;
      }
      setManualToken(data.token);
      setCurrentUser({
        ...data.user,
        isAdmin: isAdminUser(data.user),
      });
    } catch {
      await runLocalManualAuth(params);
    }
  };

  const handleGoogleSignIn = async (loginHint?: string) => {
    setAuthError(null);
    try {
      await signInWithGoogle(loginHint);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-closed-by-user' || msg.includes('popup-closed-by-user')) {
        setAuthError('تم إغلاق نافذة تسجيل الدخول قبل إتمام العملية.');
      } else if (code === 'auth/unauthorized-domain' || msg.includes('unauthorized-domain')) {
        setAuthError(
          `النطاق (${window.location.hostname}) غير مضاف في النطاقات المصرح بها لحساب جوجل. يمكنك التسجيل أو الدخول يدوياً بالأعلى عبر الاسم والبريد وكلمة المرور مباشرة.`
        );
      } else if (code === 'auth/popup-blocked' || msg.includes('popup-blocked')) {
        setAuthError('حظر المتصفح نافذة تسجيل الدخول المنبثقة. يمكنك التسجيل يدوياً بالأعلى أو السماح بالنوافذ المنبثقة.');
      } else {
        setAuthError(
          `تعذر تسجيل الدخول بحساب جوجل (${code || 'خطأ غير معروف'})، يمكنك استخدام التسجيل اليدوي بالأعلى مباشرة.`
        );
      }
    }
  };

  const handleSignOut = async () => {
    setAuthError(null);
    setManualToken(null);
    setCurrentUser(null);
    setEditingApp(null);
    await fetch(resolveStorePath('api/auth/logout'), {
      method: 'POST',
      credentials: 'include',
      headers: { 'X-Requested-With': 'OmranPlayStore' },
    }).catch(() => {});
    await localClearSession().catch(() => {});
    await signOutDeveloper().catch(() => {});
  };

  const getAuthToken = useCallback(async (): Promise<string | null> => {
    if (manualToken) return manualToken;
    if (auth.currentUser) {
      try {
        return await auth.currentUser.getIdToken();
      } catch {
        return null;
      }
    }
    return null;
  }, [manualToken]);

  const autoSyncedIdsRef = useRef<Set<string>>(new Set());

  const sortCatalogApps = useCallback(
    (list: StoreApp[], sort: 'popular' | 'rating' | 'newest'): StoreApp[] => {
      const next = [...list];
      if (sort === 'rating') {
        next.sort((a, b) => b.averageRating - a.averageRating || b.reviewCount - a.reviewCount);
      } else if (sort === 'newest') {
        next.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      } else {
        next.sort((a, b) => b.downloads - a.downloads);
      }
      return next;
    },
    []
  );

  const mergeAppLists = useCallback((primary: StoreApp[], secondary: StoreApp[]): StoreApp[] => {
    const merged = new Map<string, StoreApp>();
    for (const item of primary) {
      if (!LEGACY_DEMO_APP_IDS.has(item.id)) {
        merged.set(item.id, item);
      }
    }
    for (const item of secondary) {
      if (LEGACY_DEMO_APP_IDS.has(item.id)) continue;
      const existing = merged.get(item.id);
      if (!existing) {
        merged.set(item.id, item);
      } else {
        const existingTime = new Date(existing.updatedAt).getTime() || 0;
        const incomingTime = new Date(item.updatedAt).getTime() || 0;
        const newer = incomingTime > existingTime ? item : existing;
        const older = incomingTime > existingTime ? existing : item;

        const bestIconUrl = isPortableMediaRef(newer.iconUrl)
          ? newer.iconUrl
          : isPortableMediaRef(older.iconUrl)
          ? older.iconUrl
          : newer.iconUrl || older.iconUrl;

        const newerShots = newer.screenshots || [];
        const olderShots = older.screenshots || [];
        const newerHasUnportableShots = newerShots.some((s) => isUnportableMediaRef(s));
        const olderHasPortableShots =
          olderShots.length > 0 && olderShots.every((s) => isPortableMediaRef(s));
        const bestScreenshots = !newerHasUnportableShots
          ? newerShots
          : olderHasPortableShots
          ? olderShots
          : newerShots;

        const statsWinner =
          (older.reviewCount || 0) > (newer.reviewCount || 0) ? older : newer;

        const bestVersions =
          (newer.versionHistory?.length || 0) >= (older.versionHistory?.length || 0)
            ? newer.versionHistory
            : older.versionHistory;

        const timeClose = Math.abs(existingTime - incomingTime) <= 2000;

        merged.set(item.id, {
          ...newer,
          iconUrl: bestIconUrl,
          screenshots: bestScreenshots,
          hostedOnStore: Boolean(
            newer.hostedOnStore || older.hostedOnStore || newer.hasCustomApk || older.hasCustomApk
          ),
          ...(bestVersions ? { versionHistory: bestVersions } : {}),
          downloads: Math.max(newer.downloads || 0, older.downloads || 0),
          averageRating: statsWinner.averageRating,
          reviewCount: statsWinner.reviewCount,
          ratingDistribution: statsWinner.ratingDistribution,
          syncedToCloud: Boolean(newer.syncedToCloud || (older.syncedToCloud && timeClose)),
        });
      }
    }
    return Array.from(merged.values());
  }, []);

  const applyLocalStatsOverlayList = useCallback(async (list: StoreApp[]): Promise<StoreApp[]> => {
    return await Promise.all(
      list.map(async (item) => {
        const patch = await localGetAppStatsOverlay(item.id).catch(() => null);
        if (!patch) return item;
        const nextDownloads = Math.max(item.downloads || 0, patch.downloads || 0);
        if ((patch.reviewCount || 0) > (item.reviewCount || 0)) {
          return {
            ...item,
            downloads: nextDownloads,
            averageRating: patch.averageRating ?? item.averageRating,
            reviewCount: patch.reviewCount ?? item.reviewCount,
            ratingDistribution: patch.ratingDistribution ?? item.ratingDistribution,
          };
        }
        return { ...item, downloads: nextDownloads };
      })
    );
  }, []);

  const fetchApps = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    const sort: 'popular' | 'rating' | 'newest' =
      activeTab === 'top-rated' ? 'rating' : activeTab === 'newest' ? 'newest' : 'popular';

    const cloudPromise = cloudListApps().catch(() => [] as StoreApp[]);

    try {
      const res = await fetch(resolveStorePath(`api/apps?sort=${encodeURIComponent(sort)}`), {
        cache: 'no-store',
      });
      const contentType = res.headers.get('content-type') || '';
      if (!res.ok || !contentType.includes('application/json')) {
        throw new Error('Static fallback');
      }
      setServerOnline(true);
      const data = (await res.json()) as { apps: StoreApp[] };
      const cloudApps = await cloudPromise;
      const cloudMap = new Map(cloudApps.map((c) => [c.id, c]));
      const backendApps = data.apps.map((a) => {
        const cloudCounterpart = cloudMap.get(a.id);
        const backendTime = new Date(a.updatedAt).getTime() || 0;
        const cloudTime = cloudCounterpart ? new Date(cloudCounterpart.updatedAt).getTime() || 0 : 0;
        const isCloudCurrent = Boolean(cloudCounterpart && cloudTime >= backendTime - 1000);
        return {
          ...a,
          serverSynced: true,
          syncedToCloud: FALLBACK_APP_IDS.has(a.id) || isCloudCurrent,
        };
      });
      const overlaid = await applyLocalStatsOverlayList(mergeAppLists(backendApps, cloudApps));
      setApps(sortCatalogApps(overlaid, sort));
    } catch {
      setServerOnline(false);
      try {
        const [localApps, cloudApps] = await Promise.all([
          localListApps(sort),
          cloudPromise,
        ]);
        const overlaid = await applyLocalStatsOverlayList(mergeAppLists(localApps, cloudApps));
        setApps(sortCatalogApps(overlaid, sort));
      } catch {
        const cloudApps = await cloudPromise;
        const overlaid = await applyLocalStatsOverlayList(mergeAppLists(FALLBACK_APPS, cloudApps));
        setApps(sortCatalogApps(overlaid, sort));
      }
    } finally {
      setLoading(false);
    }
  }, [activeTab, applyLocalStatsOverlayList, mergeAppLists, sortCatalogApps]);

  useEffect(() => {
    if (activeTab !== 'upload') {
      void fetchApps();
    }
  }, [activeTab, fetchApps]);

  useEffect(() => {
    if (
      !currentUser ||
      currentUser.provider !== 'google' ||
      !auth.currentUser?.emailVerified ||
      apps.length === 0
    ) {
      return;
    }

    const candidates = apps.filter(
      (a) =>
        (a.ownerUid === currentUser.uid ||
          !a.syncedToCloud ||
          isAdminUser(currentUser)) &&
        (!a.syncedToCloud || needsCloudMediaRepair(a)) &&
        !FALLBACK_APP_IDS.has(a.id) &&
        !autoSyncedIdsRef.current.has(a.id)
    );
    if (candidates.length === 0) return;

    let cancelled = false;
    (async () => {
      for (const item of candidates) {
        autoSyncedIdsRef.current.add(item.id);
        try {
          const result = await cloudPublishOrUpdateApp(item, Boolean(item.syncedToCloud));
          if (result.ok && result.syncedApp && !cancelled) {
            await localMarkAppSynced(item.id, true, {
              iconUrl: result.syncedApp.iconUrl,
              screenshots: result.syncedApp.screenshots,
            });
            setApps((prev) =>
              prev.map((a) => (a.id === item.id ? result.syncedApp! : a))
            );
          }
        } catch {
          // Non-fatal auto-sync attempt
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [apps, currentUser]);

  const selectedAppIdRef = useRef<string | null>(selectedAppId);
  useEffect(() => {
    selectedAppIdRef.current = selectedAppId;
  }, [selectedAppId]);

  const syncBrowserAddressBarForApp = useCallback(
    async (resolvedApp: StoreApp, isBackendLive: boolean) => {
      if (isGloballyHostedShareTarget(resolvedApp, { serverOnline: isBackendLive })) {
        return;
      }
      try {
        const selfContainedUrl = await buildCompressedCanonicalAppUrl(resolvedApp, {
          preferPathShortLink: false,
          serverOnline: false,
        });
        if (selectedAppIdRef.current === resolvedApp.id && selfContainedUrl.includes('#p55')) {
          window.history.replaceState({ appId: resolvedApp.id }, '', selfContainedUrl);
        }
      } catch {
        // Ignore history API issues
      }
    },
    []
  );

  const syncAppQueryUrl = useCallback(
    (appId: string | null) => {
      try {
        const url = new URL(window.location.href);
        const basePath = getAppBasePathname(url.pathname);
        if (appId) {
          url.searchParams.delete('app');
          url.searchParams.delete('s');
          url.searchParams.delete('tab');
          if (serverOnline) {
            const cleanBase = basePath === '/' ? '' : pathnameWithBase(basePath, appId);
            url.pathname = cleanBase;
          } else {
            url.pathname = basePath;
            url.searchParams.set('app', appId);
          }
          if (!url.hash.startsWith('#p55=') && !url.hash.startsWith('#p55z=')) {
            url.hash = '';
          }
        } else {
          url.pathname = basePath;
          url.searchParams.delete('app');
          url.searchParams.delete('s');
          url.searchParams.delete('install');
          url.searchParams.delete('tab');
          if (
            url.hash.startsWith('#p55=') ||
            url.hash.startsWith('#p55z=') ||
            url.hash.includes('app=')
          ) {
            url.hash = '';
          }
        }
        window.history.pushState({ appId }, '', url.toString());
      } catch {
        // Ignore history API issues
      }
    },
    [serverOnline]
  );

  function pathnameWithBase(basePath: string, appId: string): string {
    const cleanBase = basePath === '/' ? '' : basePath.replace(/\/$/, '');
    return `${cleanBase}/apps/${encodeURIComponent(appId)}`;
  }

  const applyLocalDetailOverlay = useCallback(
    async (detail: AppDetailResponse): Promise<AppDetailResponse> => {
      const [localReviews, statsOverlay] = await Promise.all([
        localGetAppReviews(detail.app.id).catch(() => []),
        localGetAppStatsOverlay(detail.app.id).catch(() => null),
      ]);
      const reviewMap = new Map<string, ReviewItem>();
      for (const r of detail.reviews) reviewMap.set(r.id, r);
      for (const r of localReviews) {
        if (!reviewMap.has(r.id)) reviewMap.set(r.id, r);
      }
      const mergedReviews = Array.from(reviewMap.values()).sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
      let mergedApp = detail.app;
      if (statsOverlay) {
        const nextDownloads = Math.max(mergedApp.downloads || 0, statsOverlay.downloads || 0);
        if ((statsOverlay.reviewCount || 0) > (mergedApp.reviewCount || 0)) {
          mergedApp = {
            ...mergedApp,
            downloads: nextDownloads,
            averageRating: statsOverlay.averageRating ?? mergedApp.averageRating,
            reviewCount: statsOverlay.reviewCount ?? mergedApp.reviewCount,
            ratingDistribution: statsOverlay.ratingDistribution ?? mergedApp.ratingDistribution,
          };
        } else {
          mergedApp = { ...mergedApp, downloads: nextDownloads };
        }
      }
      if (mergedReviews.length > (mergedApp.reviewCount || 0)) {
        const dist = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
        let sum = 0;
        for (const r of mergedReviews) {
          const star = Math.min(5, Math.max(1, Math.round(r.rating))) as 1 | 2 | 3 | 4 | 5;
          dist[star] += 1;
          sum += r.rating;
        }
        mergedApp = {
          ...mergedApp,
          reviewCount: mergedReviews.length,
          averageRating: Number((sum / mergedReviews.length).toFixed(1)),
          ratingDistribution: dist,
        };
      }
      return { app: mergedApp, reviews: mergedReviews };
    },
    []
  );

  const openAppDetail = useCallback(
    async (appId: string, pushHistory = true) => {
      setPendingShortCode(null);
      setPendingSnapshotRoute(false);
      setSelectedAppId(appId);
      selectedAppIdRef.current = appId;
      setDetailError(null);
      setLoadingDetail(true);
      if (pushHistory) {
        const currentParam = extractAppIdFromLocation();
        const currentShort = extractShortCodeFromLocation();
        const targetCode = generateShortCodeForAppId(appId);
        if (currentParam !== appId && currentShort !== targetCode) {
          syncAppQueryUrl(appId);
        }
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });

      const maybeAutoInstall = (app: StoreApp) => {
        if (!autoInstallTriggeredRef.current && hasInstallIntentInLocation()) {
          autoInstallTriggeredRef.current = true;
          setActiveInstallApp(app);
        }
      };

      const hasHashSnapshot =
        typeof window !== 'undefined' &&
        (window.location.hash.includes('p55=') || window.location.hash.includes('p55z='));
      const snapshotPromise = hasHashSnapshot
        ? decodeSharedAppSnapshotAsync(appId).then((res) => res ?? decodeSharedAppSnapshotAsync())
        : Promise.resolve(null);

      try {
        let effectiveServerOnline = serverOnline;
        let backendDetail: AppDetailResponse | null = null;
        try {
          const res = await fetch(resolveStorePath(`api/apps/${encodeURIComponent(appId)}`), {
            cache: 'no-store',
          });
          const contentType = res.headers.get('content-type') || '';
          if (res.ok && contentType.includes('application/json')) {
            effectiveServerOnline = true;
            setServerOnline(true);
            backendDetail = (await res.json()) as AppDetailResponse;
          }
        } catch {
          // Backend unavailable
        }

        const cloudFetchPromise = cloudGetAppDetail(appId).catch(() => null);
        const cloudDetail = await Promise.race([
          cloudFetchPromise,
          new Promise<null>((resolve) =>
            window.setTimeout(() => resolve(null), hasHashSnapshot ? 3500 : 7500)
          ),
        ]);

        if (backendDetail && cloudDetail) {
          const [mergedApp] = mergeAppLists(
            [{ ...backendDetail.app, serverSynced: true, syncedToCloud: true }],
            [cloudDetail.app]
          );
          const mergedReviews =
            cloudDetail.reviews.length >= backendDetail.reviews.length
              ? cloudDetail.reviews
              : backendDetail.reviews;
          const finalDetail = await applyLocalDetailOverlay({
            app: mergedApp,
            reviews: mergedReviews,
          });
          setDetailData(finalDetail);
          maybeAutoInstall(finalDetail.app);
          return;
        }

        if (cloudDetail) {
          const finalDetail = await applyLocalDetailOverlay(cloudDetail);
          setDetailData(finalDetail);
          maybeAutoInstall(finalDetail.app);
          return;
        }

        if (backendDetail) {
          const finalDetail = await applyLocalDetailOverlay({
            app: {
              ...backendDetail.app,
              serverSynced: true,
              syncedToCloud:
                FALLBACK_APP_IDS.has(backendDetail.app.id) ||
                Boolean(backendDetail.app.syncedToCloud),
            },
            reviews: backendDetail.reviews,
          });
          setDetailData(finalDetail);
          maybeAutoInstall(finalDetail.app);
          void syncBrowserAddressBarForApp(finalDetail.app, effectiveServerOnline);
          return;
        }

        const localDetail = await localGetAppDetail(appId).catch(() => null);
        if (localDetail) {
          const finalDetail = await applyLocalDetailOverlay(localDetail);
          setDetailData(finalDetail);
          maybeAutoInstall(finalDetail.app);
          void syncBrowserAddressBarForApp(finalDetail.app, effectiveServerOnline);
          return;
        }

        const snapshotApp =
          (await snapshotPromise) ||
          (await decodeSharedAppSnapshotAsync(appId)) ||
          (await decodeSharedAppSnapshotAsync());
        if (snapshotApp) {
          const finalDetail = await applyLocalDetailOverlay({ app: snapshotApp, reviews: [] });
          setDetailData(finalDetail);
          maybeAutoInstall(finalDetail.app);
          return;
        }

        setDetailData(null);
        setDetailError(
          hasHashSnapshot
            ? 'تعذر قراءة بيانات الرابط لأن الرابط طويل أو انقطع أثناء الإرسال. اطلب من المطور إرسال الرابط القصير الجديد.'
            : 'التطبيق المطلوب غير موجود أو تم حذفه.'
        );
      } finally {
        setLoadingDetail(false);
      }
    },
    [applyLocalDetailOverlay, mergeAppLists, serverOnline, syncAppQueryUrl, syncBrowserAddressBarForApp]
  );

  const openShortCodeDetail = useCallback(
    async (shortCode: string) => {
      setPendingSnapshotRoute(false);
      setDetailError(null);
      setLoadingDetail(true);
      window.scrollTo({ top: 0, behavior: 'smooth' });

      const maybeAutoInstall = (app: StoreApp) => {
        if (!autoInstallTriggeredRef.current && hasInstallIntentInLocation()) {
          autoInstallTriggeredRef.current = true;
          setActiveInstallApp(app);
        }
      };

      try {
        // 1. Try Express backend short-link resolver (/api/short-links/:code)
        try {
          const res = await fetch(
            resolveStorePath(`api/short-links/${encodeURIComponent(shortCode)}`),
            { cache: 'no-store' }
          );
          const ct = res.headers.get('content-type') || '';
          if (res.ok && ct.includes('application/json')) {
            setServerOnline(true);
            const data = (await res.json()) as {
              app?: StoreApp | null;
              reviews?: ReviewItem[];
              shortLink?: { appId: string };
            };
            if (data.app) {
              setSelectedAppId(data.app.id);
              setPendingShortCode(null);
              const overlaid = await applyLocalDetailOverlay({
                app: { ...data.app, serverSynced: true },
                reviews: data.reviews || [],
              });
              setDetailData(overlaid);
              maybeAutoInstall(overlaid.app);
              return;
            }
            if (data.shortLink?.appId) {
              await openAppDetail(data.shortLink.appId, false);
              return;
            }
          }
        } catch {
          // Server unreachable; continue with cloud/local/snapshot
        }

        // 2. Try Firestore /shortLinks/{code} -> full /apps/{appId} (with image preview fallback)
        const hasHashSnapshot =
          typeof window !== 'undefined' &&
          (window.location.hash.includes('p55=') || window.location.hash.includes('p55z='));
        const cloudResolved = await Promise.race([
          cloudResolveShortLink(shortCode).catch(() => null),
          new Promise<null>((resolve) =>
            window.setTimeout(() => resolve(null), hasHashSnapshot ? 3500 : 7500)
          ),
        ]);
        if (cloudResolved) {
          setSelectedAppId(cloudResolved.record.appId);
          setPendingShortCode(null);
          const fullDetail = await Promise.race([
            cloudGetAppDetail(cloudResolved.record.appId).catch(() => null),
            new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 6000)),
          ]);
          if (fullDetail) {
            const overlaid = await applyLocalDetailOverlay(fullDetail);
            setDetailData(overlaid);
            maybeAutoInstall(overlaid.app);
            return;
          }
          const previewOverlaid = await applyLocalDetailOverlay({
            app: cloudResolved.previewApp,
            reviews: [],
          });
          setDetailData(previewOverlaid);
          maybeAutoInstall(previewOverlaid.app);
          return;
        }

        // 3. Try matching locally stored apps & built-in catalog apps by deterministic shortCode
        const localCatalog = await localListApps('popular').catch(() => FALLBACK_APPS);
        const combined = mergeAppLists(localCatalog, FALLBACK_APPS);
        const matched = combined.find(
          (item) => (item.shortCode || generateShortCodeForAppId(item.id)) === shortCode
        );
        if (matched) {
          await openAppDetail(matched.id, false);
          return;
        }

        // 4. Finally decode compressed/compact embedded snapshot in URL hash (#p55z= / #p55=)
        const snapshotApp = await decodeSharedAppSnapshotAsync();
        if (snapshotApp) {
          setSelectedAppId(snapshotApp.id);
          setPendingShortCode(null);
          const snapOverlaid = await applyLocalDetailOverlay({ app: snapshotApp, reviews: [] });
          setDetailData(snapOverlaid);
          maybeAutoInstall(snapOverlaid.app);
          return;
        }

        setDetailData(null);
        setDetailError(
          window.location.hash.includes('p55')
            ? 'تعذر قراءة الرابط القصير لأن بياناته انقطعت أثناء الإرسال. اطلب من المطور إعادة مشاركة الرابط الجديد.'
            : 'الرابط القصير غير صالح أو أن التطبيق المطلوب قد تم حذفه.'
        );
      } finally {
        setLoadingDetail(false);
      }
    },
    [applyLocalDetailOverlay, mergeAppLists, openAppDetail]
  );

  const openEmbeddedSnapshotDetail = useCallback(async () => {
    setDetailError(null);
    setLoadingDetail(true);
    try {
      const snapshotApp = await decodeSharedAppSnapshotAsync();
      if (snapshotApp) {
        setSelectedAppId(snapshotApp.id);
        selectedAppIdRef.current = snapshotApp.id;
        setPendingSnapshotRoute(false);
        await openAppDetail(snapshotApp.id, false);
        return;
      }
      setPendingSnapshotRoute(false);
      setLoadingDetail(false);
    } catch {
      setPendingSnapshotRoute(false);
      setLoadingDetail(false);
    }
  }, [openAppDetail]);

  useEffect(() => {
    if (selectedAppId && !detailData && !detailError) {
      void openAppDetail(selectedAppId, false);
    } else if (!selectedAppId && pendingShortCode && !detailData && !detailError) {
      void openShortCodeDetail(pendingShortCode);
    } else if (!selectedAppId && !pendingShortCode && pendingSnapshotRoute && !detailData && !detailError) {
      void openEmbeddedSnapshotDetail();
    }
  }, [
    selectedAppId,
    pendingShortCode,
    pendingSnapshotRoute,
    detailData,
    detailError,
    openAppDetail,
    openShortCodeDetail,
    openEmbeddedSnapshotDetail,
  ]);

  useEffect(() => {
    const syncRouteFromLocation = () => {
      const appParam = extractAppIdFromLocation();
      const shortParam = extractShortCodeFromLocation();
      if (appParam) {
        setActiveTab('apps');
        void openAppDetail(appParam, false);
      } else if (shortParam) {
        setActiveTab('apps');
        setSelectedAppId(null);
        setPendingShortCode(shortParam);
        void openShortCodeDetail(shortParam);
      } else if (hasEmbeddedSnapshotInHash()) {
        setActiveTab('apps');
        setSelectedAppId(null);
        setPendingShortCode(null);
        setPendingSnapshotRoute(true);
        void openEmbeddedSnapshotDetail();
      } else if (extractTabFromLocation() === 'upload') {
        setPendingSnapshotRoute(false);
        setPendingShortCode(null);
        setSelectedAppId(null);
        setDetailData(null);
        setDetailError(null);
        setActiveTab('upload');
      } else {
        setPendingSnapshotRoute(false);
        setPendingShortCode(null);
        setSelectedAppId(null);
        setDetailData(null);
        setDetailError(null);
      }
    };
    window.addEventListener('popstate', syncRouteFromLocation);
    window.addEventListener('hashchange', syncRouteFromLocation);
    return () => {
      window.removeEventListener('popstate', syncRouteFromLocation);
      window.removeEventListener('hashchange', syncRouteFromLocation);
    };
  }, [openAppDetail, openEmbeddedSnapshotDetail, openShortCodeDetail]);

  const handleSelectTab = (tab: NavTab) => {
    setActiveTab(tab);
    if (tab !== 'upload') {
      setEditingApp(null);
    }
    setPendingSnapshotRoute(false);
    setPendingShortCode(null);
    setSelectedAppId(null);
    setDetailData(null);
    setDetailError(null);
    if (
      extractAppIdFromLocation() ||
      extractShortCodeFromLocation() ||
      hasEmbeddedSnapshotInHash() ||
      extractTabFromLocation()
    ) {
      syncAppQueryUrl(null);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const filteredApps = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return apps.filter((item) => {
      if (selectedCategory !== 'الكل' && item.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.developer.toLowerCase().includes(q) ||
        item.packageName.toLowerCase().includes(q) ||
        item.shortDescription.toLowerCase().includes(q)
      );
    });
  }, [apps, selectedCategory, searchQuery]);

  const featuredApp = useMemo(() => {
    return apps.find((a) => a.featured) || apps[0] || null;
  }, [apps]);

  const handleStartDirectInstall = (app: StoreApp) => {
    setActiveInstallApp(app);
  };

  const handleInstallDownloadsChanged = (appId: string, nextDownloads: number) => {
    setApps((prev) =>
      prev.map((a) => (a.id === appId ? { ...a, downloads: nextDownloads } : a))
    );
    setDetailData((prev) =>
      prev && prev.app.id === appId
        ? { ...prev, app: { ...prev.app, downloads: nextDownloads } }
        : prev
    );
  };

  const handleAppUpdated = (updatedApp: StoreApp, updatedReviews?: ReviewItem[]) => {
    setApps((prev) => prev.map((a) => (a.id === updatedApp.id ? updatedApp : a)));
    setDetailData((prev) =>
      prev
        ? {
            app: updatedApp,
            reviews: updatedReviews ?? prev.reviews,
          }
        : null
    );
  };

  const handleAppDeleted = (appId: string) => {
    setApps((prev) => prev.filter((a) => a.id !== appId));
    setPendingShortCode(null);
    setSelectedAppId(null);
    setDetailData(null);
    setDetailError(null);
    syncAppQueryUrl(null);
  };

  const handleStartEdit = (app: StoreApp) => {
    setEditingApp(app);
    setPendingShortCode(null);
    setSelectedAppId(null);
    setDetailData(null);
    setDetailError(null);
    if (extractAppIdFromLocation() || extractShortCodeFromLocation()) {
      syncAppQueryUrl(null);
    }
    setActiveTab('upload');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleAppSaved = (savedApp: StoreApp, isUpdate: boolean) => {
    if (isUpdate) {
      setApps((prev) =>
        prev.some((a) => a.id === savedApp.id)
          ? prev.map((a) => (a.id === savedApp.id ? savedApp : a))
          : [savedApp, ...prev]
      );
      setDetailData((prev) =>
        prev && prev.app.id === savedApp.id ? { ...prev, app: savedApp } : prev
      );
      setEditingApp(null);
    } else {
      setApps((prev) => [savedApp, ...prev.filter((a) => a.id !== savedApp.id)]);
    }
  };

  const handleOpenAppFromStudio = (appId: string) => {
    setActiveTab('apps');
    setEditingApp(null);
    void openAppDetail(appId);
  };

  const showHero =
    activeTab === 'apps' &&
    selectedCategory === 'الكل' &&
    searchQuery.trim() === '' &&
    featuredApp !== null &&
    !selectedAppId &&
    !pendingShortCode;

  return (
    <div className="min-h-screen flex flex-col bg-white text-[#202124]">
      <StoreHeader activeTab={activeTab} onSelectTab={handleSelectTab} />

      <main className="flex-1">
        {activeTab === 'upload' ? (
          <UploadStudioView
            user={currentUser}
            apps={apps}
            editingApp={editingApp}
            serverOnline={serverOnline}
            authLoading={authLoading}
            authError={authError}
            onManualAuth={handleManualAuth}
            onGoogleSignIn={handleGoogleSignIn}
            onSignOut={handleSignOut}
            getAuthToken={getAuthToken}
            onBack={() => handleSelectTab('apps')}
            onOpenApp={handleOpenAppFromStudio}
            onStartEdit={handleStartEdit}
            onCancelEdit={() => setEditingApp(null)}
            onAppSaved={handleAppSaved}
            onAppDeleted={handleAppDeleted}
          />
        ) : selectedAppId || pendingShortCode || pendingSnapshotRoute ? (
          detailError ? (
            <div className="max-w-xl mx-auto px-4 sm:px-6 lg:px-8 py-20 text-center space-y-4">
              <p className="text-base font-bold text-[#202124]">{detailError}</p>
              <button
                type="button"
                onClick={() => handleSelectTab('apps')}
                className="px-5 py-2.5 text-xs font-semibold text-white bg-[#01875F] hover:bg-[#016E4D] rounded-xl transition-colors"
              >
                العودة إلى المتجر
              </button>
            </div>
          ) : loadingDetail || !detailData ? (
            <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-20 text-center space-y-3">
              <div className="w-8 h-8 mx-auto border-2 border-[#01875F]/30 border-t-[#01875F] rounded-full animate-spin" />
              <p className="text-sm text-[#5F6368]">جاري تحميل صفحة التطبيق والمراجعات...</p>
            </div>
          ) : (
            <AppDetailView
              app={detailData.app}
              reviews={detailData.reviews}
              currentUser={currentUser}
              serverOnline={serverOnline}
              getAuthToken={getAuthToken}
              onBack={() => {
                setPendingSnapshotRoute(false);
                setPendingShortCode(null);
                setSelectedAppId(null);
                setDetailData(null);
                setDetailError(null);
                syncAppQueryUrl(null);
              }}
              onEditApp={handleStartEdit}
              onAppUpdated={handleAppUpdated}
              onAppDeleted={handleAppDeleted}
              onRequestInstall={handleStartDirectInstall}
            />
          )
        ) : (
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-8">
            {/* Search & Category Filter Toolbar */}
            <section className="space-y-4">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="relative flex-1 max-w-xl">
                  <Search className="w-4 h-4 text-[#5F6368] absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="ابحث عن تطبيق، اسم مطور، أو معرف الحزمة..."
                    className="w-full pr-11 pl-4 py-2.5 text-sm bg-[#F1F3F4] focus:bg-white border border-transparent focus:border-[#01875F] rounded-full transition-colors focus:outline-none"
                  />
                </div>

                {/* Mobile Navigation Quick Switch */}
                <div className="flex md:hidden items-center gap-2 overflow-x-auto no-scrollbar">
                  <button
                    type="button"
                    onClick={() => handleSelectTab('apps')}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 ${
                      activeTab === 'apps'
                        ? 'bg-[#01875F] text-white'
                        : 'bg-[#F1F3F4] text-[#5F6368]'
                    }`}
                  >
                    التطبيقات
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectTab('top-rated')}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 ${
                      activeTab === 'top-rated'
                        ? 'bg-[#01875F] text-white'
                        : 'bg-[#F1F3F4] text-[#5F6368]'
                    }`}
                  >
                    الأعلى تقييماً
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectTab('newest')}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 ${
                      activeTab === 'newest'
                        ? 'bg-[#01875F] text-white'
                        : 'bg-[#F1F3F4] text-[#5F6368]'
                    }`}
                  >
                    الأحدث
                  </button>
                </div>
              </div>

              {/* Category Tabs */}
              <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
                {CATEGORIES.map((cat) => {
                  const active = selectedCategory === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setSelectedCategory(cat)}
                      className={`px-4 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                        active
                          ? 'bg-[#E6F4EA] border-[#01875F]/30 text-[#01875F] font-semibold'
                          : 'bg-white border-[#E8EAED] text-[#5F6368] hover:bg-[#F8F9FA] hover:text-[#202124]'
                      }`}
                    >
                      {cat}
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Featured Hero Spotlight */}
            {showHero && featuredApp && (
              <section className="grid grid-cols-1 lg:grid-cols-12 items-stretch border border-[#E8EAED] rounded-3xl overflow-hidden bg-[#F8F9FA]">
                <div className="lg:col-span-6 p-6 sm:p-8 lg:p-10 flex flex-col justify-between gap-6">
                  <div className="space-y-4">
                    <div className="flex items-center gap-2 text-xs font-semibold text-[#01875F]">
                      <span>اختيار المحررين</span>
                      <span aria-hidden="true">·</span>
                      <span>تثبيت مباشر بصيغة APK</span>
                    </div>

                    <div className="flex items-center gap-4">
                      <AppIcon
                        src={featuredApp.iconUrl}
                        alt={featuredApp.name}
                        className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl"
                      />
                      <div className="min-w-0">
                        <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#202124] leading-snug text-balance">
                          {featuredApp.name}
                        </h1>
                        <p className="text-sm text-[#5F6368]">{featuredApp.developer}</p>
                      </div>
                    </div>

                    <p className="text-sm sm:text-base text-[#3C4043] leading-relaxed max-w-xl">
                      {featuredApp.shortDescription}
                    </p>
                  </div>

                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center gap-4 text-xs text-[#5F6368] tabular-nums">
                      <span className="inline-flex items-center gap-1 font-semibold text-[#202124]">
                        {Number(featuredApp.averageRating || 0).toFixed(1)}
                        <Star className="w-3.5 h-3.5 fill-[#01875F] text-[#01875F]" />
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{formatInstalls(Number(featuredApp.downloads || 0))} تثبيت</span>
                      <span aria-hidden="true">·</span>
                      <span dir="ltr">{Number(featuredApp.sizeMB || 1).toFixed(1)} MB</span>
                      <span aria-hidden="true">·</span>
                      <span>{featuredApp.category}</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      {(() => {
                        const heroDl = getAppDownloadInfo(featuredApp, downloadHistory);
                        const isHeroUpdate = heroDl.status === 'update';
                        const isHeroInstalled = heroDl.status === 'installed';
                        return (
                          <button
                            type="button"
                            onClick={() => handleStartDirectInstall(featuredApp)}
                            className={`inline-flex items-center gap-2 px-6 py-3 text-sm font-semibold rounded-xl transition-colors whitespace-nowrap ${
                              isHeroUpdate
                                ? 'bg-[#0B57D0] hover:bg-[#0842A0] text-white'
                                : isHeroInstalled
                                ? 'bg-[#E6F4EA] hover:bg-[#D5ECD9] text-[#01875F]'
                                : 'bg-[#01875F] hover:bg-[#016E4D] text-white'
                            }`}
                          >
                            {isHeroUpdate ? (
                              <RefreshCw className="w-4 h-4" />
                            ) : isHeroInstalled ? (
                              <CheckCircle2 className="w-4 h-4" />
                            ) : (
                              <Download className="w-4 h-4" />
                            )}
                            <span>
                              {isHeroUpdate
                                ? `تحديث وتثبيت (v${featuredApp.versionName})`
                                : isHeroInstalled
                                ? 'إعادة تثبيت التطبيق'
                                : 'تثبيت التطبيق'}
                            </span>
                          </button>
                        );
                      })()}

                      <button
                        type="button"
                        onClick={() => openAppDetail(featuredApp.id)}
                        className="inline-flex items-center gap-1.5 px-5 py-3 text-sm font-medium text-[#202124] bg-white hover:bg-[#F1F3F4] border border-[#DADCE0] rounded-xl transition-colors whitespace-nowrap"
                      >
                        <span>التفاصيل والتقييمات</span>
                        <ArrowUpLeft className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>

                <div className="lg:col-span-6 relative min-h-[240px] lg:min-h-full bg-[#E8EAED]">
                  <img
                    src={BUNDLED_HERO_BANNER}
                    alt="استعراض تطبيقات أندرويد المميزة"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover lg:h-full"
                  />
                </div>
              </section>
            )}

            {/* Catalog Section */}
            <section className="space-y-5">
              <div className="flex items-center justify-between gap-4">
                <h2 className="font-display text-xl font-bold text-[#202124]">
                  {activeTab === 'top-rated'
                    ? 'التطبيقات الأعلى تقييماً'
                    : activeTab === 'newest'
                    ? 'أحدث التطبيقات المضافة'
                    : selectedCategory === 'الكل'
                    ? 'التطبيقات المقترحة لك'
                    : `تطبيقات ${selectedCategory}`}
                </h2>
                <span className="text-xs text-[#5F6368] tabular-nums">
                  {filteredApps.length} تطبيق
                </span>
              </div>

              {loading ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
                  {[1, 2, 3, 4, 5, 6].map((n) => (
                    <div
                      key={n}
                      className="h-44 rounded-2xl bg-[#F8F9FA] border border-[#E8EAED] animate-pulse"
                    />
                  ))}
                </div>
              ) : loadError ? (
                <div className="p-8 text-center border border-[#E8EAED] rounded-2xl space-y-3">
                  <p className="text-sm text-red-600">{loadError}</p>
                  <button
                    type="button"
                    onClick={() => void fetchApps()}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#01875F] rounded-lg"
                  >
                    إعادة المحاولة
                  </button>
                </div>
              ) : apps.length === 0 ? (
                <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch border border-[#E8EAED] rounded-3xl overflow-hidden bg-[#F8F9FA]">
                  <div className="lg:col-span-6 p-8 sm:p-10 flex flex-col justify-center space-y-5">
                    <div className="space-y-2">
                      <span className="inline-block text-xs font-semibold text-[#01875F]">
                        {STORE_NAME}
                      </span>
                      <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#202124]">
                        مرحباً بك في {STORE_NAME}
                      </h2>
                      <p className="text-sm text-[#5F6368] leading-relaxed">
                        لا توجد تطبيقات منشورة في المتجر حالياً. ادخل إلى لوحة التحكم لرفع أول تطبيق APK بصوره الترويجية ورابطه القصير.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={() => handleSelectTab('upload')}
                        className="inline-flex items-center gap-2 px-6 py-3 text-sm font-semibold text-white bg-[#01875F] hover:bg-[#016E4D] rounded-xl transition-colors shadow-xs"
                      >
                        <Upload className="w-4 h-4" />
                        <span>الدخول إلى لوحة التحكم ورفع تطبيق</span>
                      </button>
                    </div>
                  </div>
                  <div className="lg:col-span-6 relative min-h-[220px] bg-[#E8EAED]">
                    <img
                      src={BUNDLED_HERO_BANNER}
                      alt={STORE_NAME}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  </div>
                </div>
              ) : filteredApps.length === 0 ? (
                <div className="p-12 text-center border border-[#E8EAED] rounded-2xl space-y-3">
                  <p className="text-base font-semibold text-[#202124]">
                    لا توجد تطبيقات مطابقة لبحثك
                  </p>
                  <p className="text-sm text-[#5F6368]">
                    جرّب البحث بكلمة أخرى أو ارفع تطبيقك الخاص بصيغة APK الآن.
                  </p>
                  <div className="pt-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setSelectedCategory('الكل');
                      }}
                      className="px-4 py-2 text-xs font-semibold text-[#01875F] bg-[#E6F4EA] rounded-lg"
                    >
                      عرض جميع التطبيقات
                    </button>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                  {filteredApps.map((app) => {
                    const dlInfo = getAppDownloadInfo(app, downloadHistory);
                    const hasUpdate = dlInfo.status === 'update';
                    const alreadyDownloaded = dlInfo.status === 'installed';

                    return (
                      <article
                        key={app.id}
                        className="group flex flex-col justify-between p-5 bg-white hover:bg-[#F8F9FA] border border-[#E8EAED] hover:border-[#DADCE0] rounded-2xl transition-all duration-150 hover:-translate-y-0.5 hover:shadow-sm"
                      >
                        <div
                          onClick={() => void openAppDetail(app.id)}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              void openAppDetail(app.id);
                            }
                          }}
                          className="cursor-pointer space-y-4 focus-visible:outline-none"
                        >
                          <div className="flex items-start gap-4">
                            <AppIcon
                              src={app.iconUrl}
                              alt={app.name}
                              className="w-16 h-16 rounded-2xl"
                            />
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex items-center justify-between gap-2">
                                <h3 className="font-display text-base font-bold text-[#202124] truncate group-hover:text-[#01875F] transition-colors">
                                  {app.name}
                                </h3>
                                {hasUpdate && (
                                  <span className="shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-md bg-[#E8F0FE] text-[#0B57D0]">
                                    تحديث متاح
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-1.5 text-xs text-[#5F6368] truncate">
                                <span className="truncate">{app.developer}</span>
                                <span aria-hidden="true">·</span>
                                <span className="shrink-0">{app.category}</span>
                              </div>
                              <div className="flex items-center gap-2 text-xs text-[#5F6368] tabular-nums pt-0.5">
                                <span className="inline-flex items-center gap-0.5 font-semibold text-[#202124]">
                                  {Number(app.averageRating || 0) > 0 ? Number(app.averageRating || 0).toFixed(1) : 'جديد'}
                                  <Star className="w-3 h-3 fill-[#01875F] text-[#01875F]" />
                                </span>
                                <span aria-hidden="true">·</span>
                                <span dir="ltr">{Number(app.sizeMB || 1).toFixed(1)} MB</span>
                                <span aria-hidden="true">·</span>
                                <span dir="ltr">{formatInstalls(Number(app.downloads || 0))}</span>
                              </div>
                            </div>
                          </div>

                          <p className="text-xs text-[#5F6368] line-clamp-2 leading-relaxed">
                            {app.shortDescription}
                          </p>
                        </div>

                        <div className="flex items-center justify-between gap-3 pt-4 mt-4 border-t border-[#F1F3F4]">
                          <button
                            type="button"
                            onClick={() => void openAppDetail(app.id)}
                            className="text-xs font-medium text-[#5F6368] hover:text-[#202124] transition-colors"
                          >
                            عرض الصور والمراجعات ({app.reviewCount})
                          </button>

                          <button
                            type="button"
                            onClick={() => handleStartDirectInstall(app)}
                            className={`inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                              hasUpdate
                                ? 'bg-[#0B57D0] hover:bg-[#0842A0] text-white'
                                : alreadyDownloaded
                                ? 'bg-[#E6F4EA] hover:bg-[#D5ECD9] text-[#01875F]'
                                : 'bg-[#01875F] hover:bg-[#016E4D] text-white'
                            }`}
                          >
                            {hasUpdate ? (
                              <>
                                <RefreshCw className="w-3.5 h-3.5" />
                                <span>تحديث وتثبيت</span>
                              </>
                            ) : alreadyDownloaded ? (
                              <>
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>إعادة تثبيت</span>
                              </>
                            ) : (
                              <>
                                <Download className="w-3.5 h-3.5" />
                                <span>تثبيت</span>
                              </>
                            )}
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}
      </main>

      {activeInstallApp && (
        <DirectInstallModal
          app={activeInstallApp}
          canEditApp={Boolean(
            currentUser &&
              (activeInstallApp.ownerUid === currentUser.uid || isAdminUser(currentUser))
          )}
          onEditApp={handleStartEdit}
          onClose={() => setActiveInstallApp(null)}
          onDownloadsChanged={handleInstallDownloadsChanged}
        />
      )}

      <footer className="border-t border-[#E8EAED] bg-[#F8F9FA] mt-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#5F6368]">
          <span>{STORE_NAME} — منصة تثبيت ومراجعة تطبيقات أندرويد</span>
          <div className="flex items-center gap-5">
            <button
              type="button"
              onClick={() => handleSelectTab('apps')}
              className="hover:text-[#202124] transition-colors"
            >
              تصفح التطبيقات
            </button>
            <button
              type="button"
              onClick={() => handleSelectTab('upload')}
              className="inline-flex items-center gap-1 text-[#01875F] font-semibold hover:underline"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>رفع حزمة APK</span>
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
