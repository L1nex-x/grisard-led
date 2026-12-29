# Архитектура приложения Grisard LED v1.1.1

Минималистичное офлайн-приложение управления Bluetooth RGB-лентой **Grisard Electric 20 м** (и совместимыми BLE-контроллерами) с 2D Световым Полотном (`Цвет` / `Белый 2200K–6500K`), нативным захватом внутреннего звука Android, произвольным таймером погашения и бесшовными OTA-обновлениями прямо внутри приложения.

---

## 1. Структура проекта

```text
grisard-led/
├── android/                         # Нативный Android-проект (Capacitor 9, схема 1.1.0 — не требует переустановки APK для 1.1.1!)
│   └── app/src/main/
│       ├── AndroidManifest.xml      # BLE API 31+ (neverForLocation), API <= 30, RECORD_AUDIO, FGS mediaProjection
│       ├── java/app/grisard/led/
│       │   ├── MainActivity.java    # Регистрация SystemAudioPlugin + WebView RESOURCE_AUDIO_CAPTURE для микрофона
│       │   ├── SystemAudioPlugin.java    # Capacitor-плагин: Visualizer(0) + Android 10+ AudioPlaybackCapture
│       │   └── AudioCaptureService.java  # Foreground Service (mediaProjection) + 4-частотный суб-бас Гёрцеля
│       └── res/values/styles.xml    # Тёмный фон запуска без белой вспышки
├── src/
│   ├── ble/                         # Изолированный от UI движок Bluetooth Low Energy
│   │   ├── types.ts                 # Типы протоколов, устройств, команд и телеметрии
│   │   ├── channelOrder.ts          # Калибровка порядка каналов RGB/RBG/GRB/GBR/BRG/BGR
│   │   ├── protocols.ts             # Автодетект GATT UUID/имени и кодировщики ELK-BLEDOM, Triones, Zengge
│   │   ├── throttleQueue.ts         # Троттлинг 55 мс + коалесцирование + финальный flush на pointerup
│   │   ├── deadband.ts              # Deadband-фильтр (>= 3.5% яркости / >= 5 RGB) против спама в музыке
│   │   └── BleManager.ts            # Адаптеры Capacitor BLE, Web Bluetooth и Demo-симулятор
│   ├── audio/                       # Изолированный DSP-движок музыкального режима
│   │   ├── types.ts                 # Источники (device/microphone), каналы, подрежимы и 4 сдержанные палитры
│   │   ├── systemAudio.ts           # Типизированный JS-мост к SystemAudioPlugin + валидатор FFT/PCM-фреймов
│   │   ├── beatDetector.ts          # Суб-бас 40–160 Гц, скользящее среднее 1.2 с, onset flux, cooldown 145 мс
│   │   ├── demoBeatSynth.ts         # Генератор тестового бита 124 BPM для браузера и Playwright
│   │   └── AudioEngine.ts           # По умолчанию «Устройство», резерв «Микрофон», KeepAwake, 120 Гц zero-render rAF
│   ├── data/
│   │   └── scenes.ts                # 4 сцены атмосферы (Кино, Фокус, Закат, Ночник 10% + затухание 15 мин)
│   ├── storage/
│   │   ├── storage.ts               # Валидируемый localStorage v2 (включая activeTimer и musicSource)
│   │   └── updater.ts               # Бесшовный OTA-апдейтер (@capgo/capacitor-updater@9 + GitHub Pages + SHA-256)
│   ├── design-system/
│   │   ├── ModalDialog.tsx          # Нативная шторка на <dialog> (closedby="any", allow-discrete, 0 blur)
│   │   └── ToggleSwitch.tsx         # Минималистичный переключатель (GPU transform)
│   ├── components/
│   │   ├── TopBar.tsx               # Чистая шапка: «Лента», OTA-кнопка (при обновлении), таймер, тема, питание
│   │   ├── LightPad.tsx             # 2D Световое Полотно («Цвет» и «Белый 2200K–6500K») с прицелом-линзой (GPU)
│   │   ├── ColorSwatches.tsx        # Чистая строка цветовых точек без рамок (+ сохранение / 460 мс удаление)
│   │   ├── BrightnessBar.tsx        # Монолитный бар яркости / скорости / чувствительности (Apple Home стиль)
│   │   ├── BottomDock.tsx           # Компактный 4-секционный док: Свет · Сцены · Динамика · Музыка
│   │   ├── ScenesPanel.tsx          # 4 мягкие тональные плитки сцен + затухание Ночника
│   │   ├── DynamicPanel.tsx         # 4 динамических режима + монолитный бар скорости
│   │   ├── LightHorizonCanvas.tsx   # Органичная парящая световая волна-горизонт для «Музыки» (zero-render rAF)
│   │   ├── MusicPanel.tsx           # Панель «Музыка» (Пульс/Ритм/Поток, Звук/Мик, LightHorizon, DRM-подсказка)
│   │   ├── DeviceSheet.tsx          # Вся техника: BLE-сканер, калибровка RGB, протоколы, версия и проверка OTA
│   │   ├── TimerSheet.tsx           # Произвольный таймер («Через время» / «В точное время» + мягкое затухание 2 мин)
│   │   └── UpdateSheet.tsx          # 1-тап установка OTA внутри приложения с прогрессом (1 в 1 с «Формой»)
│   └── utils/
│       ├── colorMath.ts             # HSV/RGB/HEX, Kelvin 2200K–6500K (Tanner Helland), OKLCH-гармонизация WCAG AA+
│       ├── timerMath.ts             # Чистые функции интервалов, перехода через полночь и 2-мин кривой затухания
│       └── native.ts                # Capacitor StatusBar, Haptics и системная кнопка «Назад» Android
├── tests/
│   ├── ble-engine.test.ts           # Тесты BLE-протоколов, калибровки каналов, автодетекта и очереди
│   └── beat-engine.test.ts          # Тесты DSP, LightPad Kelvin, SystemAudio, таймера, deadband и in-app OTA
└── .github/workflows/
    ├── deploy.yml                   # Выкладка GitHub Pages + прямой OTA-канал ota/manifest.json (SHA-256)
    └── build-android-apk.yml        # Сборка подписанного Release APK (v1+v2+v3) для первичной установки
```

---

## 2. Визуальная система v1.1.1 (120 Гц, 100% офлайн)

- **Продуктовый минимализм (Apple Home / Philips Hue / B&O):** разделение только мягким тоном без `1px` рамок-клеток, без технического шума (`#HEX`, `ELK-BLEDOM`, `DEMO`, линеек/засечек) на главном экране — вся техника убрана в `DeviceSheet`.
- **Темы:** тёмная — тёплый уголь (`#0B0B0D` / `#151518` / `#1F1F24`), светлая — матовый фарфор (`#F5F4F0` / `#EAE8E2` / `#FFFFFF`) с живой OKLCH-подстройкой акцента.
- **Шрифты:** локальные `.woff2` (0 внешних CDN): `Golos Text Variable` для всего интерфейса (`tabular-nums` для процентов) и `JetBrains Mono Variable` только для тикающих цифр таймера и технических полей внутри шторки.
- **Контроллеры 120 Гц:**
  - `LightPad`: нативные Canvas-градиенты (`< 0.3 мс` перерисовка), вкладки **`Цвет`** и **`Белый` (`2200K–6500K`)**, прицел-линза приподнимается на `22px` и увеличивается при касании (`translate3d` + `scale`).
  - `BrightnessBar`: монолитный бар без внешних подписей (`scaleX` на GPU).
  - `LightHorizonCanvas`: парящая органичная световая волна в цвете ленты (0 столбиков эквалайзера, 0 CSS `blur`).
  - **0 Long Tasks** под `4× CPU throttling` в реальном Chrome.

---

## 3. BLE-протоколы, аудио и произвольный таймер

- **BLE-протоколы:** `ELK-BLEDOM` (`0xFFF0`/`0xFFF3`), `Triones` (`0xFFD5`/`0xFFD9`, `0xFFE5`/`0xFFE9`), `Zengge` (`0xFFFF`/`0xFF01`, `0xFFE0`/`0xFFE1`), калибровка `RGB`..`BGR`, 55 мс очередь с финальным `flush` и deadband-фильтром (`>= 3.5%` яркости / `>= 5` RGB).
- **Внутренний звук Android:** по умолчанию источник **`Звук`** (`SystemAudioPlugin`: `Visualizer(0)` + усиленный Android 10+ `AudioPlaybackCapture` в `AudioCaptureService` с `foregroundServiceType="mediaProjection"`), ручное переключение на **`Мик`** (`Web Audio AnalyserNode`), защита от DRM-тишины и 124 BPM тест в браузере.
- **Произвольный таймер:** быстрые пресеты (`15 м`, `30 м`, `1 ч`, `2 ч`), «Через время» (`0–12 ч`, `0–59 мин`), «В точное время» (`ЧЧ:ММ` с переносом на завтра), 2-минутное плавное затухание, сохранение в `localStorage`.

---

## 4. Бесшовные OTA-обновления (`v1.1.0 → v1.1.1` без переустановки APK)

- **Нативная совместимость:** папка `android/` в `v1.1.1` не изменена, `minNativeVersion` и `NATIVE_SCHEMA_VERSION` зафиксированы на **`"1.1.0"`**.
- **Механика 1 в 1 с «Формой»:**
  1. `.github/workflows/deploy.yml` собирает `dist/` с `base='/'`, пакует корень `index.html` + `assets/` в `ota/grisard-bundle.zip`, вычисляет `SHA-256` и публикует `https://l1nex-x.github.io/grisard-led/ota/manifest.json` с `version: "1.1.1"` и `minNativeVersion: "1.1.0"`.
  2. Установленный на телефоне APK `v1.1.0` проверяет `manifest.json?t=...` при запуске (кэш 10 мин) или по кнопке «Проверить» в настройках.
  3. Поскольку `minNativeVersion ("1.1.0") <= currentNative ("1.1.0")`, приложение показывает кнопку **«Обновить сейчас»**, скачивает архив через `@capgo/capacitor-updater@9`, сверяет `SHA-256` и мгновенно перезагружает WebView уже в `v1.1.1` без скачивания и установки `.apk`.
