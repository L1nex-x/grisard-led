import { ImagePlus, Play } from 'lucide-react';
import { memo, useRef, useState } from 'react';
import type { RgbColor } from '../ble/types';
import { ModalDialog } from '../design-system/ModalDialog';
import { describeRgbColor, hexToRgb } from '../utils/colorMath';
import {
  BUILTIN_PHOTO_SCENES,
  type ExtractedSwatch,
  extractPaletteFromImageFile,
} from '../utils/photoPalette';

interface PhotoPaletteSheetProps {
  open: boolean;
  onClose: () => void;
  onApplyColor: (rgb: RgbColor) => void;
  onSendToDynamic: (hexColors: string[], presetLabel: string) => void;
}

function sceneToSwatches(colors: readonly string[]): ExtractedSwatch[] {
  return colors.map((hex) => {
    const rgb = hexToRgb(hex);
    return { rgb, hex, name: describeRgbColor(rgb) };
  });
}

/**
 * Шторка «Цвет по фото» (100% офлайн, локальный Canvas k-means++):
 * — Извлекает 5 диодных оттенков из любой фотографии пользователя;
 * — 3 встроенных атмосферных кадра для мгновенного применения в 1 тап;
 * — Тап по оттенку плавно применяет его к ленте; кнопка внизу загружает всю палитру в Динамику.
 */
export const PhotoPaletteSheet = memo(function PhotoPaletteSheet({
  open,
  onClose,
  onApplyColor,
  onSendToDynamic,
}: PhotoPaletteSheetProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [activeLabel, setActiveLabel] = useState<string>(BUILTIN_PHOTO_SCENES[0].label);
  const [activeSceneId, setActiveSceneId] = useState<string | null>(BUILTIN_PHOTO_SCENES[0].id);
  const [swatches, setSwatches] = useState<ExtractedSwatch[]>(() =>
    sceneToSwatches(BUILTIN_PHOTO_SCENES[0].colors),
  );
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setBusy(true);
    setErrorText(null);
    try {
      const extracted = await extractPaletteFromImageFile(file);
      if (extracted.length === 0) {
        setErrorText('Не удалось считать палитру из этого файла');
      } else {
        setSwatches(extracted);
        setActiveSceneId(null);
        setActiveLabel(file.name.replace(/\.[^.]+$/, '').slice(0, 22) || 'Из фото');
      }
    } catch {
      setErrorText('Не удалось открыть изображение');
    } finally {
      setBusy(false);
    }
  };

  const handlePickBuiltin = (scene: (typeof BUILTIN_PHOTO_SCENES)[number]) => {
    setErrorText(null);
    setActiveSceneId(scene.id);
    setActiveLabel(scene.label);
    setSwatches(sceneToSwatches(scene.colors));
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Цвет по фото"
      subtitle="Локальный подбор оттенков для ленты без интернета"
    >
      {() => (
        <div data-testid="photo-palette-sheet" className="space-y-4">
          <input
            ref={inputRef}
            data-testid="photo-file-input"
            type="file"
            accept="image/*"
            onChange={(e) => void handleFileChange(e)}
            className="sr-only"
          />

          <button
            type="button"
            data-testid="pick-photo-button"
            disabled={busy}
            onClick={() => inputRef.current?.click()}
            className="btn-tonal flex h-12 w-full items-center justify-center gap-2 rounded-[16px] px-4 text-[14.5px] font-semibold"
          >
            <ImagePlus className="h-4 w-4 text-accent-bright" aria-hidden="true" />
            {busy ? 'Считываю палитру…' : 'Выбрать фото из галереи'}
          </button>

          {errorText ? (
            <p className="rounded-[14px] bg-terracotta-soft px-3.5 py-2.5 text-[13px] text-terracotta-bright">
              {errorText}
            </p>
          ) : null}

          {/* 3 встроенных атмосферных кадра */}
          <div className="grid grid-cols-3 gap-2">
            {BUILTIN_PHOTO_SCENES.map((scene) => {
              const active = activeSceneId === scene.id;
              return (
                <button
                  key={scene.id}
                  type="button"
                  data-testid={`photo-scene-${scene.id}`}
                  aria-pressed={active}
                  onClick={() => handlePickBuiltin(scene)}
                  className={`pressable overflow-hidden rounded-[16px] text-left ${
                    active ? 'ring-2 ring-accent-bright' : ''
                  }`}
                >
                  <div
                    className="h-14 w-full"
                    style={{ backgroundImage: scene.gradientCss }}
                    aria-hidden="true"
                  />
                  <div className="bg-surface-2 px-2.5 py-2">
                    <p className="truncate text-[13px] font-semibold text-ink">{scene.label}</p>
                  </div>
                </button>
              );
            })}
          </div>

          {/* 5 извлечённых диодных цветов (крупные чистые капли без обрезанных подписей) */}
          <section className="space-y-2">
            <p className="text-[13.5px] font-medium text-ink-muted">
              Палитра: <span className="font-semibold text-ink">{activeLabel}</span>
            </p>
            <div data-testid="photo-extracted-swatches" className="grid grid-cols-5 gap-2">
              {swatches.map((swatch, idx) => (
                <button
                  key={`${swatch.hex}-${idx}`}
                  type="button"
                  data-testid={`photo-swatch-${idx}`}
                  aria-label={`Применить ${swatch.name}`}
                  title={swatch.name}
                  onClick={() => {
                    onApplyColor(swatch.rgb);
                    onClose();
                  }}
                  className="pressable flex h-14 items-center justify-center rounded-[16px] bg-surface-2"
                >
                  <span
                    aria-hidden="true"
                    className="h-9 w-9 rounded-full ring-1 ring-black/15"
                    style={{ backgroundColor: swatch.hex }}
                  />
                </button>
              ))}
            </div>
          </section>

          <button
            type="button"
            data-testid="photo-send-dynamic-button"
            disabled={swatches.length < 2}
            onClick={() => {
              onSendToDynamic(
                swatches.map((s) => s.hex),
                activeLabel,
              );
              onClose();
            }}
            className="btn-primary flex h-12 w-full items-center justify-center gap-2 rounded-[16px] px-4 text-[14.5px] font-semibold disabled:opacity-45"
          >
            <Play className="h-4 w-4 fill-current" aria-hidden="true" />
            Запустить в Динамике ({swatches.length} цв.)
          </button>
        </div>
      )}
    </ModalDialog>
  );
});
