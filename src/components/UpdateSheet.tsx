import { ArrowUpCircle, Download, ExternalLink, RefreshCw } from 'lucide-react';
import { useRef, useState } from 'react';
import { ModalDialog } from '../design-system/ModalDialog';
import { type AppUpdateInfo, installOtaUpdate, type OtaInstallStage } from '../storage/updater';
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

export function UpdateSheet({ update, currentVersion, onClose }: UpdateSheetProps) {
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState(0);
  const [stage, setStage] = useState<OtaInstallStage>('downloading');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const lastUpdateRef = useRef<AppUpdateInfo | null>(update);
  if (update) lastUpdateRef.current = update;
  const shown = update ?? lastUpdateRef.current;

  const canOta = Boolean(
    isNativeAndroid() && shown?.otaZipUrl && shown?.otaSha256 && !shown?.requiresApkUpdate,
  );

  const handleInstallOta = async () => {
    if (!shown) return;
    setInstalling(true);
    setProgress(4);
    setStage('downloading');
    setErrorMsg(null);
    const res = await installOtaUpdate(shown, (pct, nextStage) => {
      setProgress(pct);
      setStage(nextStage);
    });
    if (!res.ok) {
      setInstalling(false);
      setErrorMsg(res.error ?? 'Ошибка установки обновления.');
    }
  };

  return (
    <ModalDialog
      open={update !== null}
      onClose={() => {
        if (!installing) onClose();
      }}
      title={shown ? `Обновление v${shown.version}` : 'Обновление'}
      subtitle={`Установлена v${currentVersion}`}
    >
      {shown ? (
        <div className="space-y-4">
          <div className="flex items-start gap-3 rounded-2xl border border-line bg-surface-raised/60 p-3.5">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-accent text-accent-on">
              <ArrowUpCircle className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="text-[14px] font-semibold text-ink">{shown.title}</p>
              <p className="mt-1 whitespace-pre-line text-[13px] leading-relaxed text-ink-muted">
                {shown.notes}
              </p>
            </div>
          </div>

          {installing ? (
            <div className="animate-reveal space-y-2 rounded-2xl border border-line bg-surface-raised/60 p-3.5">
              <div className="flex items-center justify-between gap-2 text-[13px] font-semibold text-ink">
                <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                  <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-accent-bright" />
                  <span className="truncate">{STAGE_LABELS[stage]}</span>
                </span>
                <span className="shrink-0 tabular-nums">{progress}%</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-surface">
                <div
                  className="h-full w-full origin-left rounded-full bg-accent transition-transform duration-200 ease-[var(--ease-out)]"
                  style={{ transform: `scaleX(${Math.max(0.04, progress / 100)})` }}
                />
              </div>
            </div>
          ) : null}

          {errorMsg ? (
            <div className="rounded-2xl border border-terracotta/40 bg-terracotta-soft px-3.5 py-2.5 text-[13px] text-terracotta-bright">
              {errorMsg}
            </div>
          ) : null}

          <div className="space-y-2">
            {canOta ? (
              <button
                type="button"
                disabled={installing}
                onClick={() => void handleInstallOta()}
                className="btn-primary flex h-12 w-full items-center justify-center gap-2 rounded-full px-4 text-[14px] font-semibold disabled:opacity-60"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                {installing ? 'Обновляю…' : 'Установить OTA-обновление'}
              </button>
            ) : null}

            {shown.apkUrl ? (
              <a
                href={shown.apkUrl}
                target="_blank"
                rel="noreferrer"
                className={`flex h-11 w-full items-center justify-center gap-2 rounded-full px-4 text-[13.5px] font-semibold ${
                  canOta ? 'btn-subtle' : 'btn-primary'
                }`}
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                Скачать Grisard-LED-v{shown.version}.apk
              </a>
            ) : null}

            <a
              href={shown.releaseUrl}
              target="_blank"
              rel="noreferrer"
              className="btn-outline flex h-10 w-full items-center justify-center gap-1.5 rounded-full px-3 text-[13px] font-semibold text-ink-muted"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Открыть релиз на GitHub
            </a>
          </div>
        </div>
      ) : null}
    </ModalDialog>
  );
}
