import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import QRCode from 'qrcode';
import {
  ArrowRight,
  CheckCircle2,
  Copy,
  Download,
  Edit3,
  HardDrive,
  History,
  Link2,
  QrCode,
  RefreshCw,
  Share2,
  Smartphone,
  Star,
  ThumbsUp,
  Trash2,
  X,
} from 'lucide-react';
import type { AppVersionRecord, DeveloperSessionUser, ReviewItem, StoreApp } from '../types.ts';
import { resolveAssetUrl } from '../catalog/fallbackStore.ts';
import { STORE_NAME, isAdminUser } from '../config/storeConfig.ts';
import { auth, cloudDeleteApp, cloudSubmitReview } from '../firebase.ts';
import {
  localDeleteApp,
  localSubmitReview,
  localVoteHelpful,
} from '../utils/localStoreEngine.ts';
import {
  getAppDownloadInfo,
  getDownloadedAppsMap,
  INSTALL_HISTORY_EVENT,
} from '../utils/installHistory.ts';
import type { DownloadedAppRecord } from '../utils/installHistory.ts';
import {
  buildCanonicalAppPageUrl,
  buildCompressedCanonicalAppUrl,
  buildCompressedShortShareUrl,
  buildPermanentAppShareUrl,
  isGloballyHostedShareTarget,
  resolveStorePath,
} from '../utils/shareLink.ts';
import { isAlreadyShortUrl, shortenShareUrl } from '../utils/urlShortener.ts';
import { shareShortLinkWithAppImage } from '../utils/shareWithImage.ts';
import { AppIcon } from './AppIcon.tsx';
import { StarRating } from './StarRating.tsx';

interface AppDetailViewProps {
  app: StoreApp;
  reviews: ReviewItem[];
  currentUser: DeveloperSessionUser | null;
  serverOnline?: boolean;
  getAuthToken: () => Promise<string | null>;
  onBack: () => void;
  onEditApp: (app: StoreApp) => void;
  onAppUpdated: (updatedApp: StoreApp, updatedReviews?: ReviewItem[]) => void;
  onAppDeleted: (appId: string) => void;
  onRequestInstall: (app: StoreApp) => void;
}

function formatInstalls(count: number): string {
  if (count >= 1_000_000) return `+${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `+${Math.round(count / 1_000)}K`;
  return `${count}`;
}

function formatArabicDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat('ar-SA', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

export function AppDetailView({
  app,
  reviews,
  currentUser,
  serverOnline = false,
  getAuthToken,
  onBack,
  onEditApp,
  onAppUpdated,
  onAppDeleted,
  onRequestInstall,
}: AppDetailViewProps) {
  const [downloadHistory, setDownloadHistory] = useState<Record<string, DownloadedAppRecord>>(() =>
    getDownloadedAppsMap()
  );
  const [showQrPanel, setShowQrPanel] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedShare, setCopiedShare] = useState(false);
  const [copiedCanonical, setCopiedCanonical] = useState(false);
  const [shorteningLink, setShorteningLink] = useState(false);
  const [shortenedFeedback, setShortenedFeedback] = useState<string | null>(null);
  const [shareImageStatus, setShareImageStatus] = useState<string | null>(null);
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);
  const [brokenShots, setBrokenShots] = useState<Record<string, boolean>>({});
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Review form state
  const [ratingInput, setRatingInput] = useState<number>(5);
  const [authorInput, setAuthorInput] = useState('');
  const [commentInput, setCommentInput] = useState('');
  const [submittingReview, setSubmittingReview] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewSuccess, setReviewSuccess] = useState(false);
  const [helpfulVoted, setHelpfulVoted] = useState<Record<string, boolean>>({});

  const shareOpts = { preferPathShortLink: serverOnline, serverOnline };
  const [canonicalAppUrl, setCanonicalAppUrl] = useState<string>(() =>
    buildCanonicalAppPageUrl(app, shareOpts)
  );
  const [shortAppUrl, setShortAppUrl] = useState<string>(() =>
    buildPermanentAppShareUrl(app, shareOpts)
  );

  useEffect(() => {
    let active = true;
    const opts = { preferPathShortLink: serverOnline, serverOnline };
    setCanonicalAppUrl(buildCanonicalAppPageUrl(app, opts));
    setShortAppUrl(buildPermanentAppShareUrl(app, opts));
    setShortenedFeedback(null);
    void Promise.all([
      buildCompressedCanonicalAppUrl(app, opts),
      buildCompressedShortShareUrl(app, opts),
    ]).then(async ([compressedCanonical, compressedShort]) => {
      if (!active) return;
      setCanonicalAppUrl(compressedCanonical);
      setShortAppUrl(compressedShort);
      if (!isAlreadyShortUrl(compressedShort)) {
        const shortened = await shortenShareUrl(compressedShort, { serverOnline });
        if (active && shortened.shortened) {
          setShortAppUrl(shortened.shortUrl);
        }
      }
    });
    return () => {
      active = false;
    };
  }, [app, serverOnline]);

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
    setShowQrPanel(false);
    setBrokenShots({});
    setConfirmDelete(false);
    setReviewError(null);
    setReviewSuccess(false);
  }, [app.id, app.updatedAt]);

  useEffect(() => {
    if (!showQrPanel) return;
    let cancelled = false;
    (async () => {
      let qrTarget =
        !isGloballyHostedShareTarget(app, { serverOnline }) && shortAppUrl.length > 2200
          ? await buildCompressedShortShareUrl(app, {
              preferPathShortLink: false,
              serverOnline: false,
              qrCompact: true,
            })
          : shortAppUrl;
      const storeApkUrl = new URL(
        resolveStorePath(`apps/${encodeURIComponent(app.id)}/download.apk?mode=open`),
        window.location.origin
      ).toString();
      if (serverOnline) {
        qrTarget = storeApkUrl;
      } else {
        try {
          const res = await fetch(resolveStorePath('api/health'));
          const ct = res.headers.get('content-type') || '';
          if (res.ok && ct.includes('application/json')) {
            qrTarget = storeApkUrl;
          }
        } catch {
          // Static fallback URL already selected
        }
      }
      if (cancelled) return;
      QRCode.toDataURL(qrTarget, {
        width: 220,
        margin: 2,
        color: { dark: '#202124', light: '#FFFFFF' },
      })
        .then((url) => {
          if (!cancelled) setQrDataUrl(url);
        })
        .catch(() => {
          if (!cancelled) setQrDataUrl('');
        });
    })();
    return () => {
      cancelled = true;
    };
  }, [showQrPanel, app, shortAppUrl, serverOnline]);

  const handleDirectInstall = () => {
    onRequestInstall(app);
  };

  const handleCopyCanonicalUrl = async () => {
    try {
      const liveCanonical = await buildCompressedCanonicalAppUrl(app, {
        preferPathShortLink: serverOnline,
        serverOnline,
      });
      await navigator.clipboard.writeText(liveCanonical || canonicalAppUrl);
      setCopiedCanonical(true);
      window.setTimeout(() => setCopiedCanonical(false), 2500);
    } catch {
      setCopiedCanonical(false);
    }
  };

  const resolveShortestShareLink = async (forceRefresh = false): Promise<string> => {
    if (!forceRefresh && isAlreadyShortUrl(shortAppUrl)) {
      return shortAppUrl;
    }
    const baseShort = await buildCompressedShortShareUrl(app, {
      preferPathShortLink: serverOnline,
      serverOnline,
    });
    if (isAlreadyShortUrl(baseShort)) {
      setShortAppUrl(baseShort);
      return baseShort;
    }
    const res = await shortenShareUrl(baseShort, { serverOnline, forceRefresh });
    setShortAppUrl(res.shortUrl);
    return res.shortUrl;
  };

  const handleCopyShortUrl = async () => {
    try {
      const liveShort = await resolveShortestShareLink(false);
      await navigator.clipboard.writeText(liveShort);
      setCopiedShare(true);
      window.setTimeout(() => setCopiedShare(false), 2500);
    } catch {
      setCopiedShare(false);
    }
  };

  const handleShortenAndCopyUrl = async () => {
    setShorteningLink(true);
    setShortenedFeedback(null);
    try {
      const finalShort = await resolveShortestShareLink(true);
      await navigator.clipboard.writeText(finalShort).catch(() => {});
      setShortenedFeedback(
        isAlreadyShortUrl(finalShort)
          ? 'تم تقصير الرابط ونسخه بنجاح'
          : 'تم تجهيز ونسخ الرابط المختصر'
      );
      window.setTimeout(() => setShortenedFeedback(null), 3000);
    } finally {
      setShorteningLink(false);
    }
  };

  const handleShareWithImage = async () => {
    setShareImageStatus(null);
    try {
      const liveShort = await resolveShortestShareLink(false);
      const outcome = await shareShortLinkWithAppImage(app, liveShort);
      if (outcome === 'shared-with-image') {
        setShareImageStatus('تمت مشاركة الرابط القصير مع صورة التطبيق');
      } else if (outcome === 'shared-link') {
        setShareImageStatus('تمت مشاركة الرابط القصير بنجاح');
      } else {
        setCopiedShare(true);
        setShareImageStatus('تم نسخ الرابط القصير');
      }
      window.setTimeout(() => {
        setShareImageStatus(null);
        setCopiedShare(false);
      }, 2800);
    } catch {
      // User cancelled native share sheet
    }
  };

  const scrollToReviews = () => {
    const section = document.getElementById('reviews-section');
    if (section) {
      section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    window.setTimeout(() => {
      document.getElementById('reviewer-comment')?.focus();
    }, 350);
  };

  const handleReviewSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setReviewError(null);
    setReviewSuccess(false);

    const effectiveAuthor =
      authorInput.trim() || currentUser?.displayName || 'مستخدم المتجر';
    const effectiveComment =
      commentInput.trim() || `تقييم ${ratingInput} من 5 نجوم`;

    const saveReviewFallback = async () => {
      if (auth.currentUser?.emailVerified) {
        const cloudSaved = await cloudSubmitReview({
          app,
          authorName: effectiveAuthor,
          rating: ratingInput,
          comment: effectiveComment,
          existingReviews: reviews,
        }).catch(() => null);
        if (cloudSaved) {
          onAppUpdated(cloudSaved.app, [cloudSaved.review, ...reviews]);
          return;
        }
      }
      const localSaved = await localSubmitReview({
        app,
        authorName: effectiveAuthor,
        rating: ratingInput,
        comment: effectiveComment,
        existingReviews: reviews,
      });
      onAppUpdated(localSaved.app, [localSaved.review, ...reviews]);
    };

    setSubmittingReview(true);
    try {
      const res = await fetch(
        resolveStorePath(`api/apps/${encodeURIComponent(app.id)}/reviews`),
        {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'OmranPlayStore',
        },
        body: JSON.stringify({
          authorName: effectiveAuthor,
          rating: ratingInput,
          comment: effectiveComment,
        }),
      });

      const contentType = res.headers.get('content-type') || '';
      if (
        !contentType.includes('application/json') ||
        res.status === 404 ||
        res.status === 405 ||
        res.status >= 500
      ) {
        await saveReviewFallback();
        setAuthorInput('');
        setCommentInput('');
        setRatingInput(5);
        setReviewSuccess(true);
        return;
      }

      const payload = (await res.json()) as {
        error?: string;
        review?: ReviewItem;
        app?: StoreApp;
      };

      if (!res.ok || !payload.review || !payload.app) {
        setReviewError(payload.error || 'تعذر حفظ المراجعة، يرجى المحاولة مجدداً.');
        return;
      }

      onAppUpdated(payload.app, [payload.review, ...reviews]);
      setAuthorInput('');
      setCommentInput('');
      setRatingInput(5);
      setReviewSuccess(true);
    } catch {
      try {
        await saveReviewFallback();
        setAuthorInput('');
        setCommentInput('');
        setRatingInput(5);
        setReviewSuccess(true);
      } catch {
        setReviewError('تعذر حفظ المراجعة، يرجى المحاولة مجدداً.');
      }
    } finally {
      setSubmittingReview(false);
    }
  };

  const handleHelpful = async (reviewId: string) => {
    if (helpfulVoted[reviewId]) return;
    setHelpfulVoted((prev) => ({ ...prev, [reviewId]: true }));
    const targetReview = reviews.find((r) => r.id === reviewId);
    try {
      const res = await fetch(
        resolveStorePath(
          `api/apps/${encodeURIComponent(app.id)}/reviews/${encodeURIComponent(reviewId)}/helpful`
        ),
        { method: 'POST' }
      );
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        const data = (await res.json()) as { helpfulCount: number };
        const updated = reviews.map((r) =>
          r.id === reviewId ? { ...r, helpfulCount: data.helpfulCount } : r
        );
        onAppUpdated(app, updated);
        return;
      }
    } catch {
      // Fallback below
    }
    const nextCount = await localVoteHelpful(reviewId, targetReview?.helpfulCount ?? 0).catch(
      () => (targetReview?.helpfulCount ?? 0) + 1
    );
    const updated = reviews.map((r) =>
      r.id === reviewId ? { ...r, helpfulCount: nextCount } : r
    );
    onAppUpdated(app, updated);
  };

  const handleDeleteApp = async () => {
    if (!currentUser) return;
    let deletedAnywhere = false;
    try {
      const token = await getAuthToken();
      const headers: Record<string, string> = {
        'X-Requested-With': 'OmranPlayStore',
      };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      const res = await fetch(resolveStorePath(`api/apps/${encodeURIComponent(app.id)}`), {
        method: 'DELETE',
        credentials: 'include',
        headers,
      });
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        deletedAnywhere = true;
      }
    } catch {
      // Backend unavailable
    }

    const deletedCloud = await cloudDeleteApp(app.id).catch(() => false);
    const deletedLocal = await localDeleteApp(app.id, currentUser.uid, currentUser.email).catch(() => false);
    if (deletedAnywhere || deletedCloud || deletedLocal) {
      onAppDeleted(app.id);
    }
  };

  const totalDist = Math.max(app.reviewCount, 1);
  const downloadInfo = getAppDownloadInfo(app, downloadHistory);
  const hasNewUpdate = downloadInfo.status === 'update';
  const alreadyInstalledLatest = downloadInfo.status === 'installed';
  const canManageApp = Boolean(currentUser && (app.ownerUid === currentUser.uid || isAdminUser(currentUser)));

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-10">
      {/* Back navigation */}
      <div className="flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 text-sm font-medium text-[#5F6368] hover:text-[#202124] transition-colors"
        >
          <ArrowRight className="w-4 h-4" />
          <span>العودة إلى واجهة المتجر</span>
        </button>

        {canManageApp && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onEditApp(app)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#01875F] bg-[#E6F4EA] hover:bg-[#D5ECD9] transition-colors px-3 py-1.5 rounded-lg"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>تحديث الإصدار</span>
            </button>

            {!confirmDelete ? (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5F6368] hover:text-red-600 transition-colors px-3 py-1.5 rounded-lg border border-[#E8EAED]"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>حذف التطبيق</span>
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleDeleteApp}
                  className="text-xs font-semibold text-white bg-red-600 hover:bg-red-700 px-3 py-1.5 rounded-lg transition-colors"
                >
                  تأكيد الحذف
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="text-xs font-medium text-[#5F6368] px-2 py-1.5"
                >
                  إلغاء
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* App Header Module */}
      <section className="flex flex-col lg:flex-row lg:items-start justify-between gap-8 pb-8 border-b border-[#E8EAED]">
        <div className="flex items-start gap-5 sm:gap-7">
          <AppIcon
            src={app.iconUrl}
            alt={app.name}
            className="w-24 h-24 sm:w-28 sm:h-28 rounded-3xl"
          />
          <div className="space-y-2 min-w-0">
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#202124] leading-tight">
              {app.name}
            </h1>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-semibold text-[#01875F]">{app.developer}</span>
              <span aria-hidden="true" className="text-[#DADCE0]">
                ·
              </span>
              <span className="text-[#5F6368]">{app.category}</span>
              <span aria-hidden="true" className="text-[#DADCE0]">
                ·
              </span>
              <span className="font-mono text-xs text-[#202124] bg-[#F1F3F4] px-2 py-0.5 rounded-md" dir="ltr">
                v{app.versionName}
              </span>
              <span className="font-mono text-xs text-[#5F6368]" dir="ltr">
                {app.packageName}
              </span>
            </div>
            <p className="text-sm text-[#5F6368] max-w-2xl leading-relaxed pt-1">
              {app.shortDescription}
            </p>
          </div>
        </div>

        {/* Direct Install & Share Action Column */}
        <div className="flex flex-col sm:flex-row lg:flex-col items-stretch sm:items-center lg:items-end gap-3 shrink-0 lg:min-w-[270px]">
          <button
            type="button"
            onClick={handleDirectInstall}
            className={`w-full inline-flex items-center justify-center gap-2.5 px-7 py-3.5 text-sm font-semibold rounded-xl transition-colors shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 ${
              hasNewUpdate
                ? 'bg-[#0B57D0] hover:bg-[#0842A0] text-white focus-visible:outline-[#0B57D0]'
                : alreadyInstalledLatest
                ? 'bg-[#E6F4EA] hover:bg-[#D5ECD9] text-[#01875F] border border-[#01875F]/25 focus-visible:outline-[#01875F]'
                : 'bg-[#01875F] hover:bg-[#016E4D] text-white focus-visible:outline-[#01875F]'
            }`}
          >
            {hasNewUpdate ? (
              <>
                <RefreshCw className="w-4 h-4" />
                <span>تحديث وتثبيت (v{app.versionName})</span>
              </>
            ) : alreadyInstalledLatest ? (
              <>
                <CheckCircle2 className="w-4 h-4" />
                <span>إعادة تثبيت التطبيق</span>
              </>
            ) : (
              <>
                <Download className="w-4 h-4" />
                <span>تثبيت التطبيق</span>
              </>
            )}
          </button>

          {hasNewUpdate && downloadInfo.previousRecord && (
            <p className="text-[11px] font-medium text-[#0B57D0] bg-[#E8F0FE] border border-[#0B57D0]/20 rounded-lg px-3 py-1.5 w-full text-center">
              يتوفر تحديث جديد منذ آخر تثبيت لك: لديك{' '}
              <span dir="ltr" className="font-mono font-bold">v{downloadInfo.previousRecord.versionName}</span>
              {' ← '}
              <span dir="ltr" className="font-mono font-bold">v{app.versionName}</span>
            </p>
          )}

          <div className="flex items-center gap-2 w-full">
            <button
              type="button"
              onClick={() => setShowQrPanel((prev) => !prev)}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-medium text-[#202124] bg-[#F8F9FA] hover:bg-[#F1F3F4] border border-[#E8EAED] rounded-xl transition-colors whitespace-nowrap"
            >
              <QrCode className="w-4 h-4 text-[#01875F]" />
              <span>تثبيت على الجوال (QR)</span>
            </button>
            <button
              type="button"
              onClick={handleShareWithImage}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-medium text-[#202124] bg-[#F8F9FA] hover:bg-[#F1F3F4] border border-[#E8EAED] rounded-xl transition-colors whitespace-nowrap"
            >
              <Share2 className="w-4 h-4 text-[#01875F]" />
              <span>{shareImageStatus ? 'تمت المشاركة' : 'مشاركة + صورة'}</span>
            </button>
          </div>
        </div>
      </section>

      {/* Dedicated Permanent Store Link & Short Share Link Card */}
      <section className="p-4 sm:p-5 bg-[#F8F9FA] border border-[#E8EAED] rounded-2xl space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="flex items-center gap-2 shrink-0">
              <AppIcon
                src={app.iconUrl}
                alt={app.name}
                className="w-12 h-12 rounded-xl border border-[#E8EAED] bg-white"
              />
              {app.screenshots?.[0] && resolveAssetUrl(app.screenshots[0]) && !brokenShots[resolveAssetUrl(app.screenshots[0])] && (
                <img
                  src={resolveAssetUrl(app.screenshots[0])}
                  alt={`صورة معاينة ${app.name}`}
                  referrerPolicy="no-referrer"
                  onError={() =>
                    setBrokenShots((prev) => ({
                      ...prev,
                      [resolveAssetUrl(app.screenshots[0])]: true,
                    }))
                  }
                  className="hidden sm:block w-16 h-12 rounded-xl object-cover border border-[#E8EAED] bg-white"
                />
              )}
            </div>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <HardDrive className="w-3.5 h-3.5 text-[#01875F] shrink-0" />
                <span className="text-xs font-bold text-[#202124]">
                  رابط التطبيق المستضاف على {STORE_NAME}:
                </span>
                <span className="text-[11px] font-medium text-[#01875F] bg-[#E6F4EA] px-2 py-0.5 rounded-md">
                  {app.name} · v{app.versionName}
                </span>
              </div>
              <p className="text-[11px] text-[#5F6368]">
                رابط خاص ودائم على نطاق المتجر يفتح صفحة التطبيق ويوفر التنزيل المباشر لأحدث إصدار بدون أي تحويل خارجي.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCopyCanonicalUrl}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#202124] bg-white border border-[#DADCE0] hover:bg-[#F1F3F4] rounded-xl transition-colors"
            >
              <Copy className="w-3.5 h-3.5 text-[#01875F]" />
              <span>{copiedCanonical ? 'تم نسخ الدائم' : 'نسخ الرابط الدائم'}</span>
            </button>
            <button
              type="button"
              disabled={shorteningLink}
              onClick={() => void handleShortenAndCopyUrl()}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#0B57D0] bg-[#E8F0FE] border border-[#0B57D0]/20 hover:bg-[#D2E3FC] disabled:opacity-60 rounded-xl transition-colors"
            >
              <Link2 className="w-3.5 h-3.5" />
              <span>
                {shorteningLink
                  ? 'جارٍ التقصير...'
                  : shortenedFeedback || 'تقصير الرابط'}
              </span>
            </button>
            <button
              type="button"
              onClick={handleCopyShortUrl}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#202124] bg-white border border-[#DADCE0] hover:bg-[#F1F3F4] rounded-xl transition-colors"
            >
              <Copy className="w-3.5 h-3.5 text-[#0B57D0]" />
              <span>{copiedShare ? 'تم نسخ القصير' : 'نسخ القصير'}</span>
            </button>
            <button
              type="button"
              onClick={handleShareWithImage}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#01875F] hover:bg-[#016E4D] rounded-xl transition-colors"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>{shareImageStatus || 'مشاركة مع الصورة'}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-3 border-t border-[#E8EAED]">
          <div className="p-2.5 bg-white border border-[#E8EAED] rounded-xl min-w-0">
            <span className="block text-[10px] font-semibold text-[#5F6368] mb-0.5">
              الرابط الدائم للصفحة:
            </span>
            <code className="block text-[11px] font-mono text-[#202124] truncate" dir="ltr">
              {canonicalAppUrl}
            </code>
          </div>
          <div className="p-2.5 bg-white border border-[#E8EAED] rounded-xl min-w-0">
            <span className="block text-[10px] font-semibold text-[#5F6368] mb-0.5">
              الرابط القصير للمشاركة السريعة:
            </span>
            <code className="block text-[11px] font-mono text-[#202124] truncate" dir="ltr">
              {shortAppUrl}
            </code>
          </div>
        </div>
      </section>

      {/* QR Phone Direct Install Panel */}
      {showQrPanel && qrDataUrl && (
        <section className="p-5 sm:p-6 bg-[#F8F9FA] border border-[#E8EAED] rounded-2xl flex flex-col sm:flex-row items-center justify-between gap-6">
          <div className="space-y-1.5 text-center sm:text-right">
            <h3 className="text-sm font-bold text-[#202124]">
              التثبيت المباشر على هاتف Android عبر رمز QR
            </h3>
            <p className="text-xs text-[#5F6368] leading-relaxed max-w-xl">
              امسح الرمز بكاميرا هاتفك لفتح حزمة {app.name} (v{app.versionName}) المستضافة على خوادم {STORE_NAME} وبدء التثبيت مباشرةً.
            </p>
          </div>
          <div className="flex flex-col items-center gap-2 p-3 bg-white border border-[#E8EAED] rounded-xl shrink-0">
            <img
              src={qrDataUrl}
              alt={`رمز QR لتثبيت ${app.name}`}
              className="w-36 h-36"
            />
            <span className="text-xs text-[#5F6368] inline-flex items-center gap-1">
              <Smartphone className="w-3.5 h-3.5 text-[#01875F]" />
              <span>امسح من هاتفك للتثبيت</span>
            </span>
          </div>
        </section>
      )}

      {/* 4-Column Storefront Metrics Strip */}
      <section className="grid grid-cols-2 sm:grid-cols-4 border border-[#E8EAED] rounded-2xl divide-y sm:divide-y-0 sm:divide-x sm:divide-x-reverse divide-[#E8EAED] bg-white">
        <button
          type="button"
          onClick={scrollToReviews}
          className="p-4 sm:p-5 text-center space-y-1 hover:bg-[#F8F9FA] transition-colors rounded-tr-2xl sm:rounded-r-2xl cursor-pointer focus-visible:outline-2 focus-visible:outline-[#01875F]"
        >
          <div className="flex items-center justify-center gap-1 text-lg font-bold text-[#202124] tabular-nums">
            <span>{app.averageRating > 0 ? app.averageRating.toFixed(1) : 'جديد'}</span>
            <Star className="w-4 h-4 fill-[#01875F] text-[#01875F]" />
          </div>
          <p className="text-xs text-[#01875F] font-medium tabular-nums underline-offset-2 hover:underline">
            {app.reviewCount} مراجعة · قيّم الآن
          </p>
        </button>

        <div className="p-4 sm:p-5 text-center space-y-1">
          <div className="text-lg font-bold text-[#202124] tabular-nums" dir="ltr">
            {app.sizeMB.toFixed(1)} MB
          </div>
          <p className="text-xs text-[#5F6368]">حجم حزمة APK</p>
        </div>

        <div className="p-4 sm:p-5 text-center space-y-1">
          <div className="text-lg font-bold text-[#202124] tabular-nums" dir="ltr">
            {formatInstalls(app.downloads)}
          </div>
          <p className="text-xs text-[#5F6368]">عملية تثبيت</p>
        </div>

        <div className="p-4 sm:p-5 text-center space-y-1">
          <div className="text-lg font-bold text-[#202124] tabular-nums" dir="ltr">
            {app.ageRating}
          </div>
          <p className="text-xs text-[#5F6368]">التصنيف العمري</p>
        </div>
      </section>

      {/* Promotional & Visual Guide Screenshots Gallery */}
      {(() => {
        const resolvedShots = (app.screenshots || [])
          .map((shot) => resolveAssetUrl(shot))
          .filter((resolvedShot) => Boolean(resolvedShot) && !brokenShots[resolvedShot]);
        return (
          <section className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-display text-lg font-bold text-[#202124]">
                الصور الترويجية والتوجيهية للتطبيق
              </h2>
              {resolvedShots.length > 0 && (
                <span className="text-xs text-[#5F6368] tabular-nums">
                  {resolvedShots.length} صورة للمعاينة
                </span>
              )}
            </div>

            {resolvedShots.length > 0 && (
              <div className="flex gap-4 overflow-x-auto pb-2 no-scrollbar">
                {resolvedShots.map((resolvedShot, idx) => (
                  <button
                    key={`${resolvedShot}-${idx}`}
                    type="button"
                    onClick={() => setLightboxImage(resolvedShot)}
                    className="group relative shrink-0 w-72 sm:w-96 aspect-video rounded-2xl overflow-hidden border border-[#E8EAED] bg-[#F8F9FA] focus-visible:outline-2 focus-visible:outline-[#01875F]"
                  >
                    <img
                      src={resolvedShot}
                      alt={`صورة ترويجية وتوجيهية ${idx + 1} لتطبيق ${app.name}`}
                      referrerPolicy="no-referrer"
                      onError={() =>
                        setBrokenShots((prev) => ({ ...prev, [resolvedShot]: true }))
                      }
                      className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-200"
                    />
                  </button>
                ))}
              </div>
            )}

            {/* Visual Step-by-Step User Orientation Guide */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="flex items-center gap-3 p-3.5 bg-[#F8F9FA] border border-[#E8EAED] rounded-2xl">
                <span className="w-8 h-8 rounded-xl bg-[#01875F] text-white text-xs font-bold flex items-center justify-center shrink-0">
                  1
                </span>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-[#202124]">تنزيل APK المباشر</p>
                  <p className="text-[11px] text-[#5F6368] leading-snug">
                    اضغط زر «تثبيت التطبيق» ليتم فحص الحزمة وتنزيلها فوراً.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3 p-3.5 bg-[#F8F9FA] border border-[#E8EAED] rounded-2xl">
                <span className="w-8 h-8 rounded-xl bg-[#01875F] text-white text-xs font-bold flex items-center justify-center shrink-0">
                  2
                </span>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-[#202124]">تشغيل مُثبّت النظام تلقائياً</p>
                  <p className="text-[11px] text-[#5F6368] leading-snug">
                    عند اكتمال 100% اضغط «فتح» لتثبيت التطبيق بدون دخول ملفات الهاتف.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3 p-3.5 bg-[#F8F9FA] border border-[#E8EAED] rounded-2xl">
                <AppIcon
                  src={app.iconUrl}
                  alt={app.name}
                  className="w-8 h-8 rounded-xl shrink-0"
                />
                <div className="min-w-0">
                  <p className="text-xs font-bold text-[#202124]">تأكيد الأمان والتشغيل</p>
                  <p className="text-[11px] text-[#5F6368] leading-snug">
                    اختر «التثبيت من هذا المصدر» إذا طُلب منك، ثم استمتع بالتطبيق.
                  </p>
                </div>
              </div>
            </div>
          </section>
        );
      })()}

      {/* About This App & Technical Specs */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-8 pt-2">
        <div className="lg:col-span-2 space-y-5">
          <h2 className="font-display text-lg font-bold text-[#202124]">حول هذا التطبيق</h2>
          <p className="text-[15px] text-[#3C4043] leading-[1.8] whitespace-pre-line">
            {app.fullDescription}
          </p>

          {app.whatsNew && (
            <div className="p-5 bg-[#F8F9FA] border border-[#E8EAED] rounded-2xl space-y-2">
              <h3 className="text-sm font-bold text-[#202124]">ما الجديد في الإصدار {app.versionName}</h3>
              <p className="text-sm text-[#5F6368] leading-relaxed">{app.whatsNew}</p>
            </div>
          )}

          {(() => {
            const versionsList: AppVersionRecord[] =
              app.versionHistory && app.versionHistory.length > 0
                ? app.versionHistory
                : [
                    {
                      id: app.id,
                      versionName: app.versionName,
                      versionCode: app.versionCode,
                      sizeMB: app.sizeMB,
                      apkFilename: app.apkFilename || `${app.packageName}.apk`,
                      apkSha256: app.apkSha256,
                      whatsNew: app.whatsNew,
                      releasedAt: app.updatedAt || app.createdAt,
                    },
                  ];
            return (
              <div className="p-5 bg-[#F8F9FA] border border-[#E8EAED] rounded-2xl space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <History className="w-4 h-4 text-[#01875F]" />
                    <h3 className="text-sm font-bold text-[#202124]">سجل الإصدارات المستضافة</h3>
                  </div>
                  <span className="text-[11px] text-[#5F6368] tabular-nums">
                    {versionsList.length} إصدار
                  </span>
                </div>
                <div className="space-y-2">
                  {versionsList.map((ver, idx) => (
                    <div
                      key={`${ver.id}-${idx}`}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 bg-white border border-[#E8EAED] rounded-xl text-xs"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-[#202124]" dir="ltr">
                            v{ver.versionName} ({ver.versionCode})
                          </span>
                          {idx === 0 && (
                            <span className="text-[10px] font-semibold bg-[#E6F4EA] text-[#01875F] px-2 py-0.5 rounded-md">
                              الإصدار الأحدث
                            </span>
                          )}
                          <span className="text-[11px] text-[#5F6368] tabular-nums" dir="ltr">
                            {ver.sizeMB.toFixed(1)} MB
                          </span>
                        </div>
                        {ver.whatsNew && (
                          <p className="text-[11px] text-[#5F6368] leading-relaxed">{ver.whatsNew}</p>
                        )}
                      </div>
                      <span className="text-[11px] text-[#5F6368] shrink-0">
                        {formatArabicDate(ver.releasedAt)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}
        </div>

        <aside className="p-5 bg-[#F8F9FA] border border-[#E8EAED] rounded-2xl space-y-4 h-fit">
          <h3 className="font-display text-base font-bold text-[#202124]">المواصفات التقنية للحزمة</h3>
          <dl className="space-y-3 text-sm">
            <div className="flex items-center justify-between gap-4 py-1.5 border-b border-[#E8EAED]">
              <dt className="text-[#5F6368]">رقم الإصدار</dt>
              <dd className="font-mono text-xs text-[#202124] tabular-nums" dir="ltr">
                {app.versionName} ({app.versionCode})
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-1.5 border-b border-[#E8EAED]">
              <dt className="text-[#5F6368]">استضافة الحزمة</dt>
              <dd className="text-[#01875F] font-semibold text-xs">
                {app.hasCustomApk && !app.externalApkUrl
                  ? `خوادم ${STORE_NAME} المباشرة`
                  : app.externalApkUrl?.includes('github.com')
                  ? 'GitHub Releases المباشر'
                  : app.externalApkUrl
                  ? 'استضافة خارجية آمنة (HTTPS)'
                  : `خوادم ${STORE_NAME} المباشرة`}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-1.5 border-b border-[#E8EAED]">
              <dt className="text-[#5F6368]">يتطلب أندرويد</dt>
              <dd className="font-mono text-xs text-[#202124]" dir="ltr">
                {app.minAndroid}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-1.5 border-b border-[#E8EAED]">
              <dt className="text-[#5F6368]">معرف الحزمة</dt>
              <dd className="font-mono text-xs text-[#202124] truncate max-w-[160px]" dir="ltr">
                {app.packageName}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-1.5 border-b border-[#E8EAED]">
              <dt className="text-[#5F6368]">الأذونات المطلوبة</dt>
              <dd className="text-[#202124] tabular-nums">
                {app.permissionsCount > 0 ? `${app.permissionsCount} أذونات` : 'قياسية'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-1.5 border-b border-[#E8EAED]">
              <dt className="text-[#5F6368]">حالة التوقيع</dt>
              <dd className={app.isSignedApk ? 'text-[#01875F] font-semibold text-xs' : 'text-[#5F6368] text-xs'}>
                {app.isSignedApk
                  ? `موقّعة رقمياً (${app.signatureScheme || 'APK'})`
                  : 'موقّعة عند التنزيل (v1)'}
              </dd>
            </div>
            {app.signerCertSha256 && (
              <div className="py-1.5 border-b border-[#E8EAED] space-y-1">
                <dt className="text-[#5F6368]">بصمة شهادة التوقيع</dt>
                <dd className="font-mono text-[11px] text-[#202124] break-all" dir="ltr">
                  {app.signerCertSha256}
                </dd>
              </div>
            )}
            {app.apkSha256 && (
              <div className="py-1.5 border-b border-[#E8EAED] space-y-1">
                <dt className="text-[#5F6368]">بصمة التحقق (SHA-256)</dt>
                <dd className="font-mono text-[11px] text-[#202124] break-all" dir="ltr">
                  {app.apkSha256}
                </dd>
              </div>
            )}
            <div className="flex items-center justify-between gap-4 py-1.5">
              <dt className="text-[#5F6368]">آخر تحديث</dt>
              <dd className="text-[#202124]">{formatArabicDate(app.updatedAt)}</dd>
            </div>
          </dl>
        </aside>
      </section>

      {/* Ratings & Reviews Section */}
      <section id="reviews-section" className="pt-8 border-t border-[#E8EAED] space-y-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h2 className="font-display text-xl font-bold text-[#202124]">التقييمات والمراجعات</h2>
          <span className="text-xs text-[#5F6368]">آراء المستخدمين الموثقة حول التجربة الفعلية</span>
        </div>

        {/* Summary Score + 5-Bar Distribution */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-8 items-center">
          <div className="md:col-span-4 flex flex-col items-start gap-2">
            <div className="text-5xl font-bold text-[#202124] tabular-nums">
              {app.averageRating > 0 ? app.averageRating.toFixed(1) : '0.0'}
            </div>
            <StarRating rating={app.averageRating} size="md" />
            <p className="text-xs text-[#5F6368] tabular-nums">
              بناءً على {app.reviewCount} تقييم ومراجعة
            </p>
          </div>

          <div className="md:col-span-8 space-y-2">
            {([5, 4, 3, 2, 1] as const).map((starLevel) => {
              const count = app.ratingDistribution[starLevel] || 0;
              const pct = app.reviewCount > 0 ? Math.round((count / totalDist) * 100) : 0;
              return (
                <div key={starLevel} className="flex items-center gap-3 text-xs">
                  <span className="w-4 font-semibold text-[#202124] tabular-nums">{starLevel}</span>
                  <div className="flex-1 h-2.5 bg-[#F1F3F4] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#01875F] rounded-full transition-all duration-300"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <span className="w-10 text-left text-[#5F6368] tabular-nums">{pct}%</span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Write a Review Card */}
        <form
          onSubmit={handleReviewSubmit}
          className="p-6 bg-[#F8F9FA] border border-[#E8EAED] rounded-2xl space-y-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-bold text-[#202124]">أضف تقييمك وتعليقك</h3>
              <p className="text-xs text-[#5F6368]">شارك تجربتك مع التطبيق لمساعدة الآخرين</p>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-[#5F6368]">تقييمك:</span>
              <StarRating
                rating={ratingInput}
                size="lg"
                interactive
                onChange={setRatingInput}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="sm:col-span-1">
              <label htmlFor="reviewer-name" className="block text-xs font-medium text-[#3C4043] mb-1.5">
                الاسم
              </label>
              <input
                id="reviewer-name"
                type="text"
                value={authorInput}
                onChange={(e) => setAuthorInput(e.target.value)}
                placeholder="مثال: محمد العلي"
                maxLength={60}
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-[#DADCE0] rounded-xl focus:outline-none focus:border-[#01875F]"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="reviewer-comment" className="block text-xs font-medium text-[#3C4043] mb-1.5">
                تعليقك على التطبيق
              </label>
              <textarea
                id="reviewer-comment"
                rows={2}
                value={commentInput}
                onChange={(e) => setCommentInput(e.target.value)}
                placeholder="اكتب رأيك في الأداء، التصميم، وسرعة التثبيت..."
                maxLength={1200}
                className="w-full px-3.5 py-2 text-sm bg-white border border-[#DADCE0] rounded-xl focus:outline-none focus:border-[#01875F] resize-none"
              />
            </div>
          </div>

          {reviewError && <p className="text-xs text-red-600 font-medium">{reviewError}</p>}
          {reviewSuccess && (
            <p className="text-xs text-[#01875F] font-medium">
              تم نشر تقييمك ومراجعتك بنجاح!
            </p>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submittingReview}
              className="px-6 py-2.5 text-sm font-semibold text-white bg-[#01875F] hover:bg-[#016E4D] disabled:opacity-60 rounded-xl transition-colors"
            >
              {submittingReview ? 'جاري النشر...' : 'نشر المراجعة'}
            </button>
          </div>
        </form>

        {/* Reviews Feed */}
        <div className="divide-y divide-[#E8EAED]">
          {reviews.length === 0 ? (
            <p className="py-8 text-center text-sm text-[#5F6368]">
              لا توجد مراجعات حتى الآن. كن أول من يقيّم هذا التطبيق!
            </p>
          ) : (
            reviews.map((review) => (
              <article key={review.id} className="py-6 space-y-3">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-full bg-[#01875F]/10 text-[#01875F] font-bold text-sm flex items-center justify-center shrink-0">
                      {review.authorName.trim().charAt(0)}
                    </div>
                    <div>
                      <div className="text-sm font-semibold text-[#202124]">
                        {review.authorName}
                      </div>
                      <div className="flex items-center gap-2 text-xs text-[#5F6368]">
                        <StarRating rating={review.rating} size="sm" />
                        <span aria-hidden="true">·</span>
                        <span>{formatArabicDate(review.createdAt)}</span>
                      </div>
                    </div>
                  </div>
                </div>

                <p className="text-sm text-[#3C4043] leading-relaxed">{review.comment}</p>

                <div className="flex items-center gap-4 pt-1">
                  <button
                    type="button"
                    onClick={() => handleHelpful(review.id)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border transition-colors ${
                      helpfulVoted[review.id]
                        ? 'bg-[#01875F]/10 border-[#01875F]/30 text-[#01875F] font-medium'
                        : 'bg-white border-[#E8EAED] text-[#5F6368] hover:bg-[#F8F9FA]'
                    }`}
                  >
                    <ThumbsUp className="w-3.5 h-3.5" />
                    <span className="tabular-nums">
                      مفيد ({review.helpfulCount})
                    </span>
                  </button>
                </div>
              </article>
            ))
          )}
        </div>
      </section>

      {/* Lightbox Modal for Promotional Images */}
      {lightboxImage && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setLightboxImage(null)}
        >
          <div
            className="relative max-w-4xl w-full bg-white rounded-2xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setLightboxImage(null)}
              aria-label="إغلاق الصورة"
              className="absolute top-3 left-3 z-10 p-2 bg-black/60 hover:bg-black/80 text-white rounded-full transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
            <img
              src={lightboxImage}
              alt="معاينة الصورة الترويجية"
              referrerPolicy="no-referrer"
              className="w-full max-h-[82vh] object-contain bg-[#111]"
            />
          </div>
        </div>
      )}
    </div>
  );
}
