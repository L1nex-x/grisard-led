# Архитектура приложения Grisard LED v1.0.0

Тактильное офлайн-приложение управления Bluetooth RGB-лентой **Grisard Electric 20 м** (и совместимыми BLE-контроллерами) с музыкальным DSP-режимом, быстрыми сценами атмосферы, подписанным Android APK и встроенными OTA-обновлениями по схеме «Формы».

---

## 1. Структура проекта

```text
grisard-led/
├── android/                         # Нативный Android-проект (Capacitor 9)
│   └── app/src/main/
│       ├── AndroidManifest.xml      # BLE Android 12+ (neverForLocation), API <= 30, RECORD_AUDIO, WAKE_LOCK
│       ├── java/app/grisard/led/
│       │   └── MainActivity.java    # BridgeWebChromeClient: выдача RESOURCE_AUDIO_CAPTURE + runtime RECORD_AUDIO
│       └── res/values/styles.xml    # Тёмный фон запуска #0c0d10 без белой вспышки
├── src/
│   ├── ble/                         # Изолированный от UI движок Bluetooth Low Energy
│   │   ├── types.ts                 # Типы протоколов, устройств, команд и телеметрии
│   │   ├── channelOrder.ts          # Калибровка порядка каналов RGB/RBG/GRB/GBR/BRG/BGR
│   │   ├── protocols.ts             # Автодетект GATT UUID/имени и кодировщики ELK-BLEDOM, Triones, Zengge
│   │   ├── throttleQueue.ts         # Троттлинг 55 мс + коалесцирование + финальный flush на pointerup
│   │   ├── deadband.ts              # Deadband-фильтр (>= 3.5% яркости / >= 5 RGB) против спама в музыке
│   │   └── BleManager.ts            # Адаптеры Capacitor BLE, Web Bluetooth и Demo-симулятор
│   ├── audio/                       # Изолированный DSP-движок музыкального режима
│   │   ├── types.ts                 # Подрежимы (Пульс/Ритм/Поток) и 4 сдержанные палитры
│   │   ├── beatDetector.ts          # Суб-бас 40–160 Гц, скользящее среднее 1.2 с, onset flux, cooldown 145 мс
│   │   ├── demoBeatSynth.ts         # Генератор тестового бита 124 BPM для браузера и Playwright
│   │   └── AudioEngine.ts           # Web Audio AnalyserNode, KeepAwake/WakeLock и 120 Гц zero-render rAF
│   ├── data/
│   │   └── scenes.ts                # 4 сцены атмосферы (Кино, Фокус, Закат, Ночник 10% + 15 мин затухание)
│   ├── storage/
│   │   ├── storage.ts               # Валидируемый localStorage (grisard_led_state_v1)
│   │   └── updater.ts               # OTA-апдейтер (@capgo/capacitor-updater@9 + GitHub Pages + SHA-256)
│   ├── design-system/
│   │   ├── ModalDialog.tsx          # Нативный Bottom Sheet на <dialog> (closedby="any", allow-discrete)
│   │   └── ToggleSwitch.tsx         # Контурный GPU-переключатель в стиле «Формы»
│   ├── components/
│   │   ├── TopBar.tsx               # Капсула BLE (+ точка обновления), таймер, тема, тактильная клавиша питания
│   │   ├── RgbColorWheel.tsx        # 120 Гц статический Canvas 2D RGB-круг (GPU-слой, 0 ре-рендеров в драге)
│   │   ├── ColorSwatches.tsx        # 8 базовых свотчей + избранное («+» / долгий тап удалить)
│   │   ├── SceneStrip.tsx           # 1-тап строка сцен атмосферы
│   │   ├── TactileSlider.tsx        # 120 Гц ползунок (яркость / скорость / чувствительность, ResizeObserver)
│   │   ├── ModeStrip.tsx            # 6 режимов: Статика, Музыка, Плавная смена, Пульсация, Строб, Вечерний уют
│   │   ├── VuMeterCanvas.tsx        # Студийный 24-сегментный canvas VU-метр с засечкой порога (zero-render)
│   │   ├── MusicPanel.tsx           # Контекстная панель «Музыка» (VU, Пульс/Ритм/Поток, палитры, чувствительность)
│   │   ├── DeviceSheet.tsx          # Сканер BLE, фильтр устройств, диагностика ИК, калибровка RGB, блок OTA/APK
│   │   ├── TimerSheet.tsx           # Шторка таймера выключения (Выкл, 15м, 30м, 1ч, 2ч)
│   │   └── UpdateSheet.tsx          # Шторка установки OTA-обновления (прогресс, SHA-256) или скачивания APK
│   └── utils/
│       ├── colorMath.ts             # HSV/RGB/HEX, русские названия оттенков, OKLCH-гармонизация WCAG AA+
│       └── native.ts                # Capacitor StatusBar, Haptics и системная кнопка «Назад» Android
├── tests/
│   ├── ble-engine.test.ts           # Тесты BLE-протоколов, калибровки каналов, автодетекта и очереди
│   └── beat-engine.test.ts          # Тесты DSP-детектора бита, deadband-фильтра и логики OTA-версий
└── .github/workflows/
    ├── build-android-apk.yml        # Сборка подписанного Release APK (v1+v2+v3) + валидация + GitHub Release
    └── deploy.yml                   # Выкладка GitHub Pages + прямой OTA-канал ota/manifest.json (SHA-256)
```

---

## 2. BLE-протоколы, калибровка и защита очереди

`BleManager` автоматически определяет протокол сначала по GATT Service/Characteristic UUID (`resolveGattEndpoint`), затем по имени устройства (плюс ручной выбор в шторке).

| Протокол | Сервисы / Запись | Питание (Вкл / Выкл) | Статический RGB | Яркость / Скорость | Динамический режим |
| --- | --- | --- | --- | --- | --- |
| **ELK-BLEDOM** (Grisard, MELK, Lotus) | `0xFFF0` / `0xFFF3` | `7E 00 04 F0 00 01 FF 00 EF` / `...00 00 00...` | `7E 00 05 03 C1 C2 C3 00 EF` | `7E 00 01 BR ... EF` / `7E 00 02 SP ... EF` | `7E 00 03 MODE 03 ... EF` |
| **Triones** (HappyLighting, QHM, LEDBLE) | `0xFFD5`,`0xFFE5` / `0xFFD9`,`0xFFE9` | `CC 23 33` / `CC 24 33` | `56 C1 C2 C3 00 F0 AA` | Встроено в RGB / инв. скорость `01..1F` | `BB MODE SPEED 44` |
| **Zengge** (MagicHome BLE) | `0xFFFF`,`0xFFE0` / `0xFF01`,`0xFFE1` | `71 23 0F A3` / `71 24 0F A4` | `31 C1 C2 C3 00 F0 0F CS` | Встроено в RGB / инв. скорость `01..1F` | `61 MODE SPEED 0F CS` |

- **Троттлинг и Deadband:** во время драга и в музыкальном режиме записи идут через `BleThrottleQueue` (**55 мс**) с коалесцированием и `BleDeadbandFilter` (отбрасывает изменения `< 3.5%` яркости и `< 5` по каналам RGB). На `pointerup` и при возврате в «Статику» вызывается гарантированный `flush()`.

---

## 3. Музыкальный движок («Бит под музыку»)

- **Захват аудио:** `Web Audio API` (`fftSize = 512`, `smoothingTimeConstant = 0.55`, отключены `echoCancellation`, `noiseSuppression`, `autoGainControl`, чтобы Android не глушил музыку).
- **Android WebView:** в `MainActivity.java` перехватывается `BridgeWebChromeClient.onPermissionRequest` для `RESOURCE_AUDIO_CAPTURE` с запросом runtime `RECORD_AUDIO`; во время работы микрофона активен `KeepAwake` / `navigator.wakeLock`, при выходе ресурсы (`track.stop()`, `AudioContext.close()`, `allowSleep()`) освобождаются мгновенно.
- **DSP-детектор (`src/audio/beatDetector.ts`):** полоса суб-баса `40–160 Гц`, скользящее среднее фона `1.2 с` (инвариантно к 60/90/120 Гц), требование положительного фронта (`onset flux`, игнорирует ровный шум любой громкости), адаптивный порог от `Чувствительности`, `cooldown 145 мс` и мягкий экспоненциальный спад огибающей.
- **3 подрежима:** **Пульс** (вспышка яркости в текущем цвете без гашения в ноль), **Ритм** (смена оттенка на чётком бите по 4 сдержанным палитрам), **Поток** (плавное дыхание яркости по общей громкости).

---

## 4. Доставка Android APK и OTA-обновления (как в «Форме»)

- **Версионирование:** синхронная версия `1.0.0` (`versionCode 10000+`) в `package.json`, `src/storage/updater.ts` и `android/app/build.gradle`.
- **Постоянная подпись APK:** релизные APK подписываются постоянным PKCS#12 keystore из GitHub Secrets (`v1+v2+v3`, `zipalign`, проверка `resources.arsc`, `apksigner`, `aapt2`) и публикуются в **GitHub Releases** с прямой ссылкой `Grisard-LED-v<VER>.apk`.
- **Прямой OTA-канал:** `.github/workflows/deploy.yml` публикует на GitHub Pages `ota/grisard-bundle.zip` и `ota/manifest.json` с `SHA-256` контрольной суммой. Внутри приложения `updater.ts` проверяет манифест напрямую (HTTP 200 без редиректов) и применяет веб-обновления через `@capgo/capacitor-updater@9` без переустановки APK (а при изменении `minNativeVersion` предлагает скачать свежий APK).

```powershell
# Проверки и тесты
pnpm check
pnpm exec tsc -b
pnpm test:ble
pnpm test:beat

# Сборка для Android и синхронизация
pnpm build:android
pnpm exec cap sync android
```
