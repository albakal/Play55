import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  GitBranch,
  Lock,
  RefreshCw,
  Share2,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';
import type { StoreApp } from '../types.ts';
import { AppIcon } from './AppIcon.tsx';
import {
  getStoredInstallPermission,
  isAndroidDevice,
  launchAndroidPackageInstaller,
  prepareApkForInstall,
  recordInstallLaunch,
  saveApkCopyForDesktop,
  setStoredInstallPermission,
  shareApkFileDirectly,
} from '../utils/apkInstaller.ts';
import type {
  CompletedInstallArtifact,
  InstallLaunchMethod,
  InstallProgressState,
} from '../utils/apkInstaller.ts';
import { resolveStorePath } from '../utils/shareLink.ts';
import { STORE_NAME } from '../config/storeConfig.ts';

interface DirectInstallModalProps {
  app: StoreApp;
  canEditApp?: boolean;
  onEditApp?: (app: StoreApp) => void;
  onClose: () => void;
  onDownloadsChanged?: (appId: string, nextDownloads: number) => void;
}

export function DirectInstallModal({
  app,
  canEditApp = false,
  onEditApp,
  onClose,
  onDownloadsChanged,
}: DirectInstallModalProps) {
  const [progress, setProgress] = useState<InstallProgressState>({
    stage: 'preparing',
    statusLabel: 'جارٍ تجهيز التطبيق...',
    percent: 10,
    downloadedBytes: 0,
    totalBytes: Math.round((app.sizeMB || 1) * 1024 * 1024),
  });
  const [artifact, setArtifact] = useState<CompletedInstallArtifact | null>(null);
  const [permissionGranted, setPermissionGranted] = useState<boolean>(() =>
    getStoredInstallPermission()
  );
  const [rememberPermission, setRememberPermission] = useState<boolean>(() =>
    getStoredInstallPermission()
  );
  const [launchMethod, setLaunchMethod] = useState<InstallLaunchMethod | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [shareFeedback, setShareFeedback] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState<number>(0);

  const permissionGrantedRef = useRef(permissionGranted);
  permissionGrantedRef.current = permissionGranted;
  const launchedOnceRef = useRef(false);
  const artifactRef = useRef<CompletedInstallArtifact | null>(null);
  artifactRef.current = artifact;

  const androidDevice = isAndroidDevice();

  const executeInstallLaunch = (readyArtifact: CompletedInstallArtifact) => {
    if (launchedOnceRef.current) return;
    launchedOnceRef.current = true;

    setProgress((prev) => ({
      ...prev,
      stage: 'installing',
      statusLabel: 'جارٍ التثبيت...',
      percent: 100,
    }));

    const method = launchAndroidPackageInstaller(readyArtifact);
    setLaunchMethod(method);

    void recordInstallLaunch(app, readyArtifact, (nextCount) => {
      onDownloadsChanged?.(app.id, nextCount);
    });

    window.setTimeout(() => {
      setProgress((prev) =>
        prev.stage === 'installing'
          ? {
              ...prev,
              stage: 'launched',
              statusLabel:
                method === 'desktop-qr'
                  ? 'الحزمة جاهزة للتثبيت المباشر على هاتف Android'
                  : 'تم فتح واجهة تثبيت Android مباشرة',
              percent: 100,
            }
          : prev
      );
    }, 350);
  };

  useEffect(() => {
    const controller = new AbortController();
    launchedOnceRef.current = false;

    void (async () => {
      const prepared = await prepareApkForInstall(
        app,
        (nextState) => {
          if (!controller.signal.aborted) {
            setProgress(nextState);
          }
        },
        controller.signal
      );

      if (controller.signal.aborted || !prepared) return;

      setArtifact(prepared);
      artifactRef.current = prepared;

      if (permissionGrantedRef.current) {
        executeInstallLaunch(prepared);
      } else {
        setProgress({
          stage: 'awaiting_permission',
          statusLabel: 'في انتظار إذن التثبيت للمتابعة...',
          percent: 100,
          downloadedBytes: prepared.apkBlob?.size || Math.round((app.sizeMB || 1) * 1024 * 1024),
          totalBytes: prepared.apkBlob?.size || Math.round((app.sizeMB || 1) * 1024 * 1024),
        });
      }
    })();

    return () => {
      controller.abort();
      if (artifactRef.current?.blobUrl) {
        URL.revokeObjectURL(artifactRef.current.blobUrl);
      }
    };
  }, [app, retryToken]);

  useEffect(() => {
    if (launchMethod !== 'desktop-qr' && androidDevice) return;
    if (!artifact) return;
    const directUrl =
      artifact.directHttpsUrl ||
      new URL(
        resolveStorePath(`apps/${encodeURIComponent(app.id)}`),
        window.location.origin
      ).toString();
    let active = true;
    QRCode.toDataURL(directUrl, {
      width: 196,
      margin: 2,
      color: { dark: '#202124', light: '#FFFFFF' },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [artifact, launchMethod, androidDevice, app.id]);

  const handleGrantPermissionAndInstall = () => {
    setPermissionGranted(true);
    permissionGrantedRef.current = true;
    if (rememberPermission) {
      setStoredInstallPermission(true);
    }
    if (artifact) {
      executeInstallLaunch(artifact);
    }
  };

  const handleRelaunchInstaller = () => {
    if (!artifact) return;
    setProgress((prev) => ({
      ...prev,
      stage: 'installing',
      statusLabel: 'جارٍ التثبيت...',
    }));
    const method = launchAndroidPackageInstaller(artifact);
    setLaunchMethod(method);
    window.setTimeout(() => {
      setProgress((prev) => ({
        ...prev,
        stage: 'launched',
        statusLabel:
          method === 'desktop-qr'
            ? 'الحزمة جاهزة للتثبيت المباشر على هاتف Android'
            : 'تم فتح واجهة تثبيت Android مباشرة',
      }));
    }, 350);
  };

  const handleShareToInstaller = async () => {
    if (!artifact) return;
    const ok = await shareApkFileDirectly(artifact);
    if (ok) {
      setShareFeedback('تم إرسال الحزمة إلى مُثبّت حزم النظام.');
    }
  };

  const isPreparingDone =
    artifact !== null ||
    progress.stage === 'awaiting_permission' ||
    progress.stage === 'installing' ||
    progress.stage === 'launched';

  const isInstallingStep =
    progress.stage === 'installing' || progress.stage === 'launched';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="direct-install-modal-title"
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div className="w-full sm:max-w-lg bg-white rounded-t-3xl sm:rounded-3xl border border-[#E8EAED] shadow-2xl overflow-hidden max-h-[92vh] overflow-y-auto">
        {/* Header */}
        <div className="p-5 sm:p-6 border-b border-[#E8EAED] flex items-start justify-between gap-4 bg-[#F8F9FA]">
          <div className="flex items-center gap-3.5 min-w-0">
            <AppIcon
              src={app.iconUrl}
              alt={app.name}
              className="w-14 h-14 rounded-2xl shrink-0"
            />
            <div className="min-w-0 space-y-1">
              <h2
                id="direct-install-modal-title"
                className="font-display text-lg font-bold text-[#202124] truncate"
              >
                {app.name}
              </h2>
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#5F6368]">
                <span>{app.developer}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono" dir="ltr">
                  v{app.versionName}
                </span>
                <span aria-hidden="true">·</span>
                <span dir="ltr">{app.sizeMB.toFixed(1)} MB</span>
              </div>
              <p className="text-[11px] font-medium text-[#01875F]">
                تثبيت مباشر من خوادم {STORE_NAME}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق نافذة التثبيت"
            className="w-8 h-8 rounded-full bg-white border border-[#E8EAED] text-[#5F6368] hover:text-[#202124] flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 sm:p-6 space-y-5">
          {/* Error State */}
          {progress.stage === 'error' ? (
            <div className="p-4 bg-red-50 border border-red-200 rounded-2xl space-y-3.5">
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="text-sm font-bold text-red-800">تعذر إتمام التثبيت</p>
                  <p className="text-xs text-red-700 leading-relaxed">{progress.error}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                {canEditApp && onEditApp && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onEditApp(app);
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#01875F] hover:bg-[#016E4D] rounded-xl transition-colors"
                  >
                    <GitBranch className="w-3.5 h-3.5" />
                    <span>ربط ملف APK الآن (GitHub / HTTPS)</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setArtifact(null);
                    setProgress({
                      stage: 'preparing',
                      statusLabel: 'جارٍ إعادة فحص الحزمة من السحابة...',
                      percent: 12,
                      downloadedBytes: 0,
                      totalBytes: Math.round((app.sizeMB || 1) * 1024 * 1024),
                    });
                    setRetryToken((n) => n + 1);
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-[#01875F] bg-white hover:bg-[#F8F9FA] border border-[#01875F]/30 rounded-xl transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>إعادة الفحص والمحاولة</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 text-xs font-semibold text-[#202124] bg-white border border-[#DADCE0] rounded-xl"
                >
                  إغلاق
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Two-Stage Process Indicator */}
              <div className="p-4 bg-[#F8F9FA] border border-[#E8EAED] rounded-2xl space-y-3.5">
                <div className="grid grid-cols-2 gap-3">
                  {/* Stage 1: Preparing */}
                  <div
                    className={`p-3 rounded-xl border transition-colors ${
                      isPreparingDone
                        ? 'bg-[#E6F4EA] border-[#01875F]/30 text-[#016E4D]'
                        : 'bg-white border-[#01875F] text-[#202124]'
                    }`}
                  >
                    <div className="flex items-center gap-2 text-xs font-bold">
                      {isPreparingDone ? (
                        <CheckCircle2 className="w-4 h-4 text-[#01875F] shrink-0" />
                      ) : (
                        <span className="w-4 h-4 border-2 border-[#01875F]/30 border-t-[#01875F] rounded-full animate-spin shrink-0" />
                      )}
                      <span>
                        {isPreparingDone ? 'تم تجهيز التطبيق' : 'جارٍ تجهيز التطبيق'}
                      </span>
                    </div>
                    <p className="text-[11px] opacity-80 mt-1 tabular-nums">
                      {isPreparingDone
                        ? 'تم جلب وفحص حزمة APK بنجاح'
                        : `جلب الحزمة من المتجر (${progress.percent}%)`}
                    </p>
                  </div>

                  {/* Stage 2: Installing */}
                  <div
                    className={`p-3 rounded-xl border transition-colors ${
                      progress.stage === 'launched'
                        ? 'bg-[#E6F4EA] border-[#01875F]/30 text-[#016E4D]'
                        : progress.stage === 'installing'
                        ? 'bg-white border-[#01875F] text-[#202124]'
                        : 'bg-white border-[#E8EAED] text-[#5F6368]'
                    }`}
                  >
                    <div className="flex items-center gap-2 text-xs font-bold">
                      {progress.stage === 'launched' ? (
                        <CheckCircle2 className="w-4 h-4 text-[#01875F] shrink-0" />
                      ) : progress.stage === 'installing' ? (
                        <span className="w-4 h-4 border-2 border-[#01875F]/30 border-t-[#01875F] rounded-full animate-spin shrink-0" />
                      ) : (
                        <Smartphone className="w-4 h-4 text-[#5F6368] shrink-0" />
                      )}
                      <span>
                        {progress.stage === 'launched'
                          ? 'بدأ التثبيت'
                          : progress.stage === 'installing'
                          ? 'جارٍ التثبيت...'
                          : 'بدء التثبيت المباشر'}
                      </span>
                    </div>
                    <p className="text-[11px] opacity-80 mt-1">
                      {progress.stage === 'launched'
                        ? 'تم فتح واجهة تثبيت Android'
                        : progress.stage === 'installing'
                        ? 'جاري تشغيل مُثبّت حزم Android'
                        : permissionGranted
                        ? 'سيبدأ تلقائياً فور التجهيز'
                        : 'بانتظار موافقتك على الإذن'}
                    </p>
                  </div>
                </div>

                {/* Live Progress Bar */}
                {!isPreparingDone && (
                  <div className="space-y-1.5">
                    <div className="w-full h-2.5 bg-[#E8EAED] rounded-full overflow-hidden">
                      <div
                        className="h-full bg-[#01875F] transition-all duration-150"
                        style={{ width: `${progress.percent}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-[#5F6368] tabular-nums">
                      <span>{progress.statusLabel}</span>
                      <span dir="ltr">
                        {(progress.downloadedBytes / 1048576).toFixed(2)} MB /{' '}
                        {(progress.totalBytes / 1048576).toFixed(2)} MB ({progress.percent}%)
                      </span>
                    </div>
                  </div>
                )}

                {artifact?.apkCheckInfo && (
                  <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-[#016E4D] font-medium">
                    <ShieldCheck className="w-3.5 h-3.5 text-[#01875F] shrink-0" />
                    <span>
                      {artifact.apkCheckInfo.hostedOnExternal
                        ? artifact.apkCheckInfo.externalApkUrl?.includes('github.com')
                          ? 'حزمة APK موثّقة ومستضافة عبر GitHub Releases'
                          : 'حزمة APK جاهزة عبر رابط استضافة خارجية آمن (HTTPS)'
                        : 'حزمة APK موثّقة من خادم المتجر'}
                      {artifact.apkCheckInfo.isSignedApk
                        ? ` · توقيع رقمي (${artifact.apkCheckInfo.signatureScheme || 'APK'})`
                        : ''}
                    </span>
                  </div>
                )}
              </div>

              {/* Install Permission Prompt */}
              {!isInstallingStep && (
                <div className="p-4 bg-[#E6F4EA]/55 border border-[#01875F]/25 rounded-2xl space-y-3.5">
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-xl bg-[#01875F] text-white flex items-center justify-center shrink-0">
                      <Lock className="w-4 h-4" />
                    </div>
                    <div className="space-y-1">
                      <h3 className="text-sm font-bold text-[#202124]">
                        طلب إذن التثبيت المباشر
                      </h3>
                      <p className="text-xs text-[#3C4043] leading-relaxed">
                        هل تسمح لمتجر <strong>{STORE_NAME}</strong> بتثبيت تطبيق{' '}
                        <strong>«{app.name}»</strong> (<span dir="ltr" className="font-mono">{app.packageName}</span>) مباشرة على جهازك دون حفظه والبحث عنه يدوياً؟
                      </p>
                    </div>
                  </div>

                  {!permissionGranted && (
                    <label className="flex items-center gap-2 text-xs text-[#3C4043] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={rememberPermission}
                        onChange={(e) => setRememberPermission(e.target.checked)}
                        className="w-4 h-4 accent-[#01875F] rounded"
                      />
                      <span>تذكر موافقتي للتثبيت المباشر من {STORE_NAME} لاحقاً</span>
                    </label>
                  )}

                  <div className="flex flex-wrap items-center gap-2.5 pt-1">
                    {!permissionGranted ? (
                      <button
                        type="button"
                        onClick={handleGrantPermissionAndInstall}
                        className="flex-1 inline-flex items-center justify-center gap-2 px-5 py-3 text-xs sm:text-sm font-semibold text-white bg-[#01875F] hover:bg-[#016E4D] rounded-xl transition-colors shadow-xs"
                      >
                        <ShieldCheck className="w-4 h-4" />
                        <span>
                          {artifact
                            ? 'السماح والتثبيت الآن'
                            : 'السماح والبدء بالتثبيت فور التجهيز'}
                        </span>
                      </button>
                    ) : (
                      <div className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-[#016E4D] bg-white border border-[#01875F]/30 rounded-xl">
                        <CheckCircle2 className="w-4 h-4 text-[#01875F]" />
                        <span>تم منح إذن التثبيت — سيبدأ التثبيت فور انتهاء التجهيز</span>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={onClose}
                      className="px-4 py-3 text-xs font-semibold text-[#5F6368] hover:text-[#202124] bg-white border border-[#DADCE0] rounded-xl transition-colors"
                    >
                      إلغاء
                    </button>
                  </div>
                </div>
              )}

              {/* Active / Launched Installer Controls */}
              {isInstallingStep && artifact && (
                <div className="space-y-4">
                  {launchMethod === 'desktop-qr' && !androidDevice ? (
                    <div className="p-4 bg-[#F8F9FA] border border-[#E8EAED] rounded-2xl flex flex-col sm:flex-row items-center gap-4">
                      {qrDataUrl && (
                        <img
                          src={qrDataUrl}
                          alt={`رمز QR لتثبيت ${app.name}`}
                          className="w-32 h-32 rounded-xl border border-[#E8EAED] bg-white p-1.5 shrink-0"
                        />
                      )}
                      <div className="space-y-2.5 text-center sm:text-right">
                        <p className="text-xs font-bold text-[#202124]">
                          امسح الرمز من هاتف Android للتثبيت المباشر
                        </p>
                        <p className="text-[11px] text-[#5F6368] leading-relaxed">
                          أنت تتصفح من الحاسوب حالياً؛ مسح رمز QR يفتح مسار التثبيت المباشر على هاتفك مباشرةً من خوادم المتجر.
                        </p>
                        <button
                          type="button"
                          onClick={() => saveApkCopyForDesktop(artifact)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#01875F] bg-[#E6F4EA] hover:bg-[#D5ECD9] rounded-xl transition-colors"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>حفظ ملف APK على الحاسوب</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="p-4 bg-[#E6F4EA] border border-[#01875F]/30 rounded-2xl space-y-3">
                      <div className="flex items-center gap-2 text-xs font-bold text-[#016E4D]">
                        <Smartphone className="w-4 h-4 shrink-0" />
                        <span>{progress.statusLabel}</span>
                      </div>
                      <p className="text-[11px] text-[#3C4043] leading-relaxed">
                        تم تشغيل مسار تثبيت الحزمة مباشرة من خوادم المتجر. إذا ظهرت نافذة إذن التثبيت من هذا المصدر على Android، اختر <strong>«السماح»</strong> ثم <strong>«تثبيت»</strong>.
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={handleRelaunchInstaller}
                          className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-white bg-[#01875F] hover:bg-[#016E4D] rounded-xl transition-colors"
                        >
                          <Smartphone className="w-3.5 h-3.5" />
                          <span>فتح واجهة تثبيت Android مجدداً</span>
                        </button>
                        {artifact.directHttpsUrl && (
                          <a
                            href={artifact.directHttpsUrl}
                            download={artifact.filename}
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold text-[#01875F] bg-white border border-[#01875F]/30 hover:bg-[#F8F9FA] rounded-xl transition-colors"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>تنزيل مباشر (.apk)</span>
                          </a>
                        )}
                        {artifact.canShareFile && (
                          <button
                            type="button"
                            onClick={() => void handleShareToInstaller()}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold text-[#202124] bg-white border border-[#DADCE0] hover:bg-[#F1F3F4] rounded-xl transition-colors"
                          >
                            <Share2 className="w-3.5 h-3.5 text-[#01875F]" />
                            <span>تمرير عبر مُثبّت النظام</span>
                          </button>
                        )}
                      </div>
                      {shareFeedback && (
                        <p className="text-[11px] font-medium text-[#016E4D]">
                          {shareFeedback}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
