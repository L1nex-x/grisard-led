# Архитектура приложения Grisard LED v1.2.0

Авторское офлайн-приложение управления Bluetooth RGB-лентой **Grisard Electric 20 м** (и совместимыми BLE-контроллерами) с аппаратно-калиброванным цветовым кругом (`Спектр` / `Белый 2200K–6500K`), плавным программным OKLab-переливом цвета, конструктором собственных динамических сценариев, мгновенным автоподключением + удержанием связи, нативным захватом системного звука Android, подбором цвета по фото, циркадными сценами, ночным OLED-пультом и бесшовными OTA-обновлениями прямо внутри приложения.

---

## 1. Структура проекта

```text
grisard-led/
├── android/                         # Нативный Android-проект (Capacitor 9, схема 1.1.0 — не трогался в 1.2.0!)
│   └── app/src/main/
│       ├── AndroidManifest.xml      # BLE API 31+ (neverForLocation), API <= 30, RECORD_AUDIO, FGS mediaProjection
│       ├── java/app/grisard/led/
│       │   ├── MainActivity.java    # Регистрация SystemAudioPlugin + WebView RESOURCE_AUDIO_CAPTURE
│       │   ├── SystemAudioPlugin.java    # Capacitor-плагин: Visualizer(0) + Android 10+ AudioPlaybackCapture
│       │   └── AudioCaptureService.java  # Foreground Service (mediaProjection) + 4-частотный суб-бас Гёрцеля
│       └── res/values/styles.xml    # Тёмный фон запуска без белой вспышки
├── src/
│   ├── ble/                         # Изолированный от UI движок Bluetooth Low Energy
│   │   ├── types.ts                 # Типы протоколов, калибровки, переходов, динамики, циркадных сцен и RSSI
│   │   ├── channelOrder.ts          # Калибровка порядка каналов RGB/RBG/GRB/GBR/BRG/BGR
│   │   ├── ledCalibration.ts        # Калибровка Grisard RGB (гамма 2.15/2.3, баланс R/G/B, PWM floor >= 14, warp 108°)
│   │   ├── colorTransition.ts       # Плавный OKLab crossfade (200–400 мс), мягкое вкл/выкл и мгновенный snap
│   │   ├── dynamicEngine.ts         # Программный движок кастомной Динамики (2..8 цветов, Перелив/Дыхание/Смена, KeepAwake)
│   │   ├── circadianEngine.ts       # Циркадные кривые «Засыпание» (закат -> 1% -> выкл) и «Рассвет» (1% -> 4300K)
│   │   ├── protocols.ts             # Автодетект GATT UUID/имени и кодировщики ELK-BLEDOM, Triones, Zengge
│   │   ├── throttleQueue.ts         # Троттлинг 52 мс + коалесцирование + финальный flush на pointerup
│   │   ├── deadband.ts              # Deadband-фильтр (2.5% stream / 3.5% music) против перегрузки GATT
│   │   └── BleManager.ts            # Автоконнект (direct + 3.2с скан), appStateChange watchdog, 18с readRssi keep-alive, HIGH priority
│   ├── audio/                       # Изолированный DSP-движок музыкального режима
│   │   ├── types.ts                 # Источники (device/microphone), каналы, подрежимы и 4 палитры
│   │   ├── systemAudio.ts           # Типизированный JS-мост к SystemAudioPlugin + валидатор FFT/PCM-фреймов
│   │   ├── beatDetector.ts          # Суб-бас 40–160 Гц, скользящее среднее 1.2 с, onset flux, cooldown 145 мс
│   │   ├── demoBeatSynth.ts         # Генератор тестового бита 124 BPM для браузера и Playwright
│   │   └── AudioEngine.ts           # По умолчанию «Звук» устройства, резерв «Мик», KeepAwake, 120 Гц zero-render rAF
│   ├── data/
│   │   └── scenes.ts                # 4 сцены атмосферы (Кино, Фокус, Закат, Ночник 10%)
│   ├── storage/
│   │   ├── storage.ts               # Валидируемый localStorage v3 с миграцией v1.1.1 -> v1.2.0
│   │   └── updater.ts               # Бесшовный OTA-апдейтер (@capgo/capacitor-updater@9 + GitHub Pages + SHA-256)
│   ├── design-system/
│   │   ├── ModalDialog.tsx          # Нативная шторка на <dialog> (closedby="any", allow-discrete, 0 blur)
│   │   └── ToggleSwitch.tsx         # Тактильный переключатель (GPU transform)
│   ├── components/
│   │   ├── TopBar.tsx               # Шапка: статус-точка/имя ленты, OTA, Ночной OLED-пульт, таймер, тема, питание
│   │   ├── CalibratedColorWheel.tsx # Калиброванный цветовой круг (Спектр / Белый 2200K–6500K, ImageData-кэш, линза GPU)
│   │   ├── ColorSwatches.tsx        # Строка цветовых капель + «+» (сохранить) + кнопка «Цвет по фото»
│   │   ├── BrightnessBar.tsx        # Монолитный бар яркости / темпа / скорости / чувствительности (120 Гц)
│   │   ├── BottomDock.tsx           # 4-вкладочный док: Цвет · Динамика · Музыка · Сцены
│   │   ├── DynamicPanel.tsx         # Конструктор своих цветов (2..8 шагов, перестановка, наборы) + аппаратные макросы
│   │   ├── MusicPanel.tsx           # Панель «Музыка» (Пульс/Ритм/Поток, Звук/Мик, LightHorizonCanvas)
│   │   ├── LightHorizonCanvas.tsx   # Органичная парящая световая волна в цвете ленты (zero-render rAF)
│   │   ├── ScenesPanel.tsx          # 4 сцены атмосферы + циркадные карточки «Засыпание» и «Рассвет»
│   │   ├── PhotoPaletteSheet.tsx    # Офлайн «Цвет по фото» (k-means++ на Canvas + 3 кадра + 1-тап в Динамику)
│   │   ├── DeviceSheet.tsx          # Связь (RSSI, автоподключение), калибровка Grisard (профили + R/G/B), плавность, OTA
│   │   ├── TimerSheet.tsx           # Произвольный таймер («Через время» / «В точное время» + мягкое затухание 2 мин)
│   │   └── UpdateSheet.tsx          # 1-тап установка OTA внутри приложения с прогрессом
│   └── utils/
│       ├── colorMath.ts             # HSV/RGB/HEX, Kelvin 2200K–6500K, OKLCH-гармонизация и Living Ambient OKLab фон
│       ├── photoPalette.ts          # Офлайн k-means++ экстрактор 5 диодных оттенков из фото + 3 встроенных кадра
│       ├── timerMath.ts             # Чистые функции интервалов, перехода через полночь и 2-мин кривой затухания
│       └── native.ts                # Capacitor StatusBar, Haptics и системная кнопка «Назад» Android
├── tests/
│   ├── ble-engine.test.ts           # Тесты BLE-протоколов, калибровки каналов, автодетекта и очереди
│   ├── ledCalibration.test.ts       # Тесты калибровки Grisard RGB / 2835 / RAW, PWM floor и warp-круга
│   ├── colorTransition.test.ts      # Тесты плавного OKLab crossfade, перехвата snap и instant-режима
│   └── beat-engine.test.ts          # Тесты DSP, таймера, кастомной динамики, циркадных сцен, фото-палитры и OTA v1.2.0
└── .github/workflows/
    ├── deploy.yml                   # Выкладка GitHub Pages + прямой OTA-канал ota/manifest.json (SHA-256)
    └── build-android-apk.yml        # Сборка Release APK (запускается только при нативных правках в android/)
```

---

## 2. Визуальная система v1.2.0 — «Living Ambient Instrument» (120 Гц, 100% офлайн)

- **Живая световая среда:** при включённой ленте фон и тональные слои мягко дышат оттенком активного света (~4.5–7.5% OKLab-примесь на глубоком графите `#09090B` или матовом фарфоре `#F3F1EC`, 0 `blur` и 0 неона); при выключенной ленте интерфейс остывает до чистого графита.
- **Ночной OLED-пульт:** 1 тап по иконке затмения в шапке переводит интерфейс в истинный `#000000` с приглушённым контрастом, чтобы телефон не слепил в тёмной комнате.
- **Типографика (строго 2 локальных `.woff2` семейства с полной кириллицей, 0 внешних CDN):**
  - `Wix Madefor Display Variable` — выразительное название оттенка, заголовки шторок, крупные цифры яркости/таймера (`tabular-nums`);
  - `Onest Variable` — весь остальной интерфейс, кнопки, подписи и таймер (`tabular-nums`).
- **Калиброванная круговая диаграмма (`CalibratedColorWheel`):**
  - Предвычисленный `192×192` `ImageData`-кэш для `Спектр` и `Белый (2200K–6500K)` — переключение `< 0.5 мс`, **`0` Long Tasks** под `4× CPU throttling`.
  - Тёплая дуга (красный → алый → оранжевый → янтарь → золото) перцептивно расширена до `108°`, центр переходит к чистому сбалансированному белому.
  - Тактильная парящая линза приподнимается на `-26px` и масштабируется `1.24×` строго на GPU (`translate3d` + `scale`), чтобы палец не перекрывал цвет, с лёгким виброоткликом на чистых полюсах спектра.

---

## 3. Аппаратный BLE-движок, калибровка Grisard и постоянная связь

- **Калибровка Grisard Electric 20 м RGB (`src/ble/ledCalibration.ts`):**
  - Перцептивная гамма `2.15–2.30`, компенсация избыточной яркости зелёного/синего диодов 5050/2835 (оранжевый и тёплый белый на стене не зеленят и не уходят в циан), обход «мёртвой зоны» нижнего ШИМ (`>= 14`).
  - 3 профиля (`Grisard RGB`, `2835 / Раздельные диоды`, `Чистый RAW`) + 3 ползунка баланса `R / G / B` (`50–100%`) в `DeviceSheet`.
- **Плавная смена цвета (`ColorTransitionEngine`):** тапы по кругу, свотчи и сцены перетекают в OKLab за `400 мс` (`Мягко`), `200 мс` (`Быстро`) или `0 мс` (`Мгновенно`); драг пальцем мгновенно перехватывает переход; выключение плавно гасит яркость за `280 мс` перед отправкой `power: false`.
- **Удержание связи (`BleManager`):**
  - Мгновенный холодный автоконнект: прямой `BleClient.connect` (4.5 с) → при сбросе кэша Android автоматический 3.2-секундный точечный скан.
  - Watchdog жизненного цикла (`App.appStateChange` + `visibilitychange`) и тихое экспоненциальное автопереподключение (`1 с → 2 с → 4 с → 8 с`).
  - Keep-Alive пинг `BleClient.readRssi` каждые 18 секунд (держит радиоканал живым без мерцания ленты и показывает сигнал дБм в настройках) + `ConnectionPriority.HIGH` в динамике и музыке.

---

## 4. Бесшовные OTA-обновления (`v1.1.0 / v1.1.1 → v1.2.0` без переустановки APK)

- Папка `android/` в **`v1.2.0` не изменена**, `minNativeVersion` и `NATIVE_SCHEMA_VERSION` зафиксированы на **`"1.1.0"`**.
- `.github/workflows/deploy.yml` собирает свежий `ota/grisard-bundle.zip` (`SHA-256`) и публикует `https://l1nex-x.github.io/grisard-led/ota/manifest.json` (`version: "1.2.0"`, `minNativeVersion: "1.1.0"`).
- Установленный на телефоне APK `v1.1.0` (или OTA `v1.1.1`) загружает и применяет **`v1.2.0`** внутри приложения в 1 тап через `@capgo/capacitor-updater@9`.
