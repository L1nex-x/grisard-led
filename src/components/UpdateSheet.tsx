import { ArrowUpCircle, ChevronDown, Download, ExternalLink, RefreshCw } from 'lucide-react';
import { memo, useRef, useState } from 'react';
import { ModalDialog } from '../design-system/ModalDialog';
import {
  type AppUpdateInfo,
  canInstallOtaUpdate,
  installOtaUpdate,
  type OtaInstallStage,
} from '../storage/updater';
import { isNativeAndroid } from '../utils/native';

interface UpdateSheetProps {
  update: AppUpdateInfo | null;
  currentVersion: string;
  onClose: () => void;
}

const STAGE_LABELS: Record<OtaInstallStage, string> = {
  downloading: 'Скачивание пакета…',
  extracting: 'Проверка SHA-256 и распаковка…',
  applying: 'Применение и перезапуск…',
};

declare global {
  interface Window {
    __GRISARD_SIMULATE_NATIVE_OTA__?: boolean;
  }
}

export const UpdateSheet = memo(function UpdateSheet({
  update,
  currentVersion,
  onClose,
}: UpdateSheetProps) {
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState(0);
  const [stage, setStage] = useState<OtaInstallStage>('downloading');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorDetails, setErrorDetails] = useState<string | null>(null);

  const lastUpdateRef = useRef<AppUpdateInfo | null>(update);
  if (update) lastUpdateRef.current = update;
  const shown = update ?? lastUpdateRef.current;

  const isNativeEnv =
    isNativeAndroid() ||
    (typeof window !== 'undefined' && Boolean(window.__GRISARD_SIMULATE_NATIVE_OTA__));
  const canOta = canInstallOtaUpdate(shown, isNativeEnv);
  const otaReadyInManifest = Boolean(
    shown?.otaZipUrl && shown?.otaSha256 && !shown?.requiresApkUpdate,
  );

  const handleInstallOta = async () => {
    if (!shown) return;
    setInstalling(true);
    setProgress(5);
    setStage('downloading');
    setErrorMsg(null);
    setErrorDetails(null);
    const res = await installOtaUpdate(shown, (pct, nextStage) => {
      setProgress(pct);
      setStage(nextStage);
    });
    if (!res.ok) {
      setInstalling(false);
      setErrorMsg(res.error ?? 'Ошибка установки обновления.');
      setErrorDetails(res.technicalDetails ?? null);
    }
  };

  return (
    <ModalDialog
      open={update !== null}
      onClose={() => {
        if (!installing) onClose();
      }}
      title={shown ? `Обновление v${shown.version}` : 'Обновление'}
      subtitle={`Сейчас установлена v${currentVersion}`}
    >
      {shown ? (
        <div className="space-y-4">
          <div className="flex items-start gap-3 rounded-[10px] border border-accent/35 bg-accent-soft p-3.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] bg-accent text-accent-on">
              <ArrowUpCircle className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="text-[14px] font-semibold text-ink">{shown.title}</p>
              <p className="mt-1 whitespace-pre-line text-[13px] leading-relaxed text-ink-muted">
                {shown.notes}
              </p>
              {otaReadyInManifest ? (
                <p
                  data-testid="ota-mode-badge"
                  className="mt-2 text-[13px] font-medium text-accent-bright"
                >
                  Устанавливается внутри приложения без скачивания APK
                </p>
              ) : shown.requiresApkUpdate ? (
                <p
                  data-testid="apk-required-badge"
                  className="mt-2 text-[13px] font-medium text-accent-bright"
                >
                  Содержит нативные улучшения Android — требуется установка нового APK
                </p>
              ) : null}
            </div>
          </div>

          {installing ? (
            <div className="space-y-2.5 rounded-[10px] border border-line bg-surface-2 p-3.5">
              <div className="flex items-center justify-between gap-2 text-[13px] font-medium text-ink">
                <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                  <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-accent-bright" />
                  <span className="truncate">{STAGE_LABELS[stage]}</span>
                </span>
                <span className="font-display tabular-nums shrink-0">{progress}%</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-[4px] bg-canvas">
                <div
                  className="h-full w-full origin-left bg-accent transition-transform duration-200 ease-[var(--ease-out)]"
                  style={{ transform: `scaleX(${Math.max(0.04, progress / 100)})` }}
                />
              </div>
              <div className="flex justify-between text-[12.5px] text-ink-subtle">
                <span className={stage === 'downloading' ? 'font-semibold text-accent-bright' : ''}>
                  1. Загрузка
                </span>
                <span className={stage === 'extracting' ? 'font-semibold text-accent-bright' : ''}>
                  2. Распаковка
                </span>
                <span className={stage === 'applying' ? 'font-semibold text-accent-bright' : ''}>
                  3. Запуск
                </span>
              </div>
            </div>
          ) : null}

          {errorMsg ? (
            <div className="space-y-2 rounded-[10px] bg-terracotta-soft px-3.5 py-3 text-[13px]">
              <p className="font-medium text-terracotta-bright">{errorMsg}</p>
              {errorDetails ? (
                <details className="disclosure">
                  <summary className="flex items-center justify-between gap-2 text-[12.5px] font-medium text-ink-muted">
                    <span>Техническая причина</span>
                    <ChevronDown className="h-4 w-4" aria-hidden="true" />
                  </summary>
                  <pre className="tabular-nums mt-1.5 overflow-x-auto rounded-[8px] border border-line bg-canvas p-2.5 text-[12px] leading-snug whitespace-pre-wrap text-ink-muted">
                    {errorDetails}
                  </pre>
                </details>
              ) : null}
            </div>
          ) : null}

          <div className="space-y-2">
            {canOta ? (
              <button
                type="button"
                data-testid="ota-install-button"
                disabled={installing}
                onClick={() => void handleInstallOta()}
                className="btn-primary flex h-12 w-full items-center justify-center gap-2 rounded-[10px] px-4 text-[14px] font-semibold disabled:opacity-60"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                {installing ? 'Обновляю…' : 'Обновить сейчас'}
              </button>
            ) : shown.apkUrl ? (
              <a
                href={shown.apkUrl}
                target="_blank"
                rel="noreferrer"
                data-testid="apk-fallback-primary"
                className="btn-primary flex h-12 w-full items-center justify-center gap-2 rounded-[10px] px-4 text-[14px] font-semibold"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                Скачать Grisard-LED-v{shown.version}.apk
              </a>
            ) : null}

            {canOta && shown.apkUrl ? (
              <details className="disclosure rounded-[10px] border border-line bg-surface-2 px-3.5 py-2.5 text-[13px] text-ink-muted">
                <summary className="flex items-center justify-between gap-2 font-medium">
                  <span>Альтернатива: скачать APK вручную</span>
                  <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
                </summary>
                <a
                  href={shown.apkUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="btn-tonal mt-2.5 flex h-10 w-full items-center justify-center gap-2 rounded-[8px] text-[13px] font-medium text-ink"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  Grisard-LED-v{shown.version}.apk
                </a>
              </details>
            ) : null}

            <a
              href={shown.releaseUrl}
              target="_blank"
              rel="noreferrer"
              className="btn-ghost flex h-10 w-full items-center justify-center gap-1.5 rounded-[10px] px-3 text-[13px] font-medium"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Список изменений на GitHub
            </a>
          </div>
        </div>
      ) : null}
    </ModalDialog>
  );
});
