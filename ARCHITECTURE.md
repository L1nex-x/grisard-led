# Архитектура приложения Grisard LED v1.4.0

Авторское офлайн-приложение управления Bluetooth RGB-лентой **Grisard Electric 20 м** (и совместимыми BLE-контроллерами) с пространственной архитектурой **«Monolith Dial»** (Bang & Olufsen Beoremote Halo × Leica × Braun Dieter Rams × Teenage Engineering) и **полноценной фоновой работой на Android** — при сворачивании приложения, переключении в другой плеер и при погашенном экране.

---

## 1. Структура проекта

```text
grisard-led/
├── android/                         # Нативный Android-проект (Capacitor 9, targetSdk 37, схема 1.4.0, versionCode 10400+)
│   └── app/src/main/
│       ├── AndroidManifest.xml      # BLE API 31+ (neverForLocation), RECORD_AUDIO, FGS (connectedDevice|microphone|mediaProjection), POST_NOTIFICATIONS, WAKE_LOCK, REQUEST_IGNORE_BATTERY_OPTIMIZATIONS
│       ├── java/app/grisard/led/
│       │   ├── MainActivity.java         # Регистрация SystemAudioPlugin, WebView RESOURCE_AUDIO_CAPTURE, удержание таймеров WebView пока активен LedBackgroundService
│       │   ├── LedBackgroundService.java # Единый Foreground Service: PARTIAL_WAKE_LOCK, Visualizer(0), AudioPlaybackCapture, нативный AudioRecord (40–160 Гц суб-бас + 160–2500 Гц голос + RMS), ScheduledExecutorService тикер, тихое уведомление с кнопкой «Стоп»
│       │   └── SystemAudioPlugin.java    # Capacitor-плагин: startVisualizer, startMicrophone, startPlaybackCapture, startBackgroundKeepAlive/stop, батарея, POST_NOTIFICATIONS
│       └── res/values/styles.xml    # Тёмный фон запуска без белой вспышки
├── src/
│   ├── ble/                         # Изолированный от UI движок Bluetooth Low Energy
│   │   ├── types.ts                 # Типы протоколов, калибровки, переходов, динамики, циркадных сцен и RSSI
│   │   ├── channelOrder.ts          # Калибровка порядка каналов RGB/RBG/GRB/GBR/BRG/BGR
│   │   ├── ledCalibration.ts        # Калибровка Grisard RGB (гамма 2.15/2.3, баланс R/G/B, PWM floor >= 14, warp 108°)
│   │   ├── colorTransition.ts       # Плавный OKLab crossfade (200–400 мс), мягкое вкл/выкл и мгновенный snap
│   │   ├── dynamicEngine.ts         # Кастомная Динамика (2..8 цветов, Перелив/Дыхание/Смена, tickNow от нативного фонового тикера + setInterval без rAF)
│   │   ├── circadianEngine.ts       # Циркадные кривые «Засыпание» (закат -> 1% -> выкл) и «Рассвет» (1% -> 4300K)
│   │   ├── protocols.ts             # Автодетект GATT UUID/имени и кодировщики ELK-BLEDOM, Triones, Zengge
│   │   ├── throttleQueue.ts         # Троттлинг 52 мс + коалесцирование + финальный flush на pointerup
│   │   ├── deadband.ts              # Deadband-фильтр (2.5% stream / 3.5% music) против перегрузки GATT
│   │   └── BleManager.ts            # Автоконнект (direct + 3.2с скан), appStateChange watchdog, 18с readRssi keep-alive, HIGH priority
│   ├── audio/                       # Изолированный DSP-движок музыкального режима
│   │   ├── types.ts                 # Источники (device/microphone), каналы (visualizer/playbackCapture/nativeMicrophone/microphone/demo)
│   │   ├── systemAudio.ts           # Типизированный JS-мост к SystemAudioPlugin + парсер и многополосный сумматор суб-бас/голос
│   │   ├── beatDetector.ts          # Детектор бита (суб-бас 40–160 Гц + голосовой диапазон 160–2500 Гц на микрофоне, скользящее среднее 1.2 с, cooldown 145 мс)
│   │   ├── demoBeatSynth.ts         # Генератор тестового бита 124 BPM для браузера и Playwright
│   │   └── AudioEngine.ts           # Прямая обработка нативных audioFrame без rAF + фоновый 55 мс интервал в браузере при document.hidden
│   ├── data/
│   │   └── scenes.ts                # 4 сцены атмосферы (Кино, Фокус, Закат, Ночник 10%)
│   ├── storage/
│   │   ├── storage.ts               # Валидируемый localStorage v3 (+ backgroundModeEnabled по умолчанию true)
│   │   └── updater.ts               # Бесшовный OTA-апдейтер (@capgo/capacitor-updater@9 + GitHub Pages + SHA-256, nativeSchema 1.4.0)
│   ├── design-system/
│   │   ├── ModalDialog.tsx          # Нативная шторка на <dialog> (closedby="any", allow-discrete, 0 blur)
│   │   └── ToggleSwitch.tsx         # Тактильный переключатель (GPU transform)
│   ├── components/
│   │   ├── TopBar.tsx               # Тонкая утилитарная полоса: статус-точка/имя ленты, OTA, OLED, таймер, тема
│   │   ├── LightStage.tsx           # Асимметричная сцена: 46px Unbounded яркость + диск Leica (248px) + вертикальный фейдер (54×260px)
│   │   ├── ModeRail.tsx             # Архитектурная типографическая линейка режимов (Цвет · Динамика · Музыка · Сцены)
│   │   ├── PowerKey.tsx             # Нижняя аппаратная клавиша питания на всю ширину с физическим LED-диодом
│   │   ├── PrecisionSlider.tsx      # Плоский утопленный студийный фейдер 10px с рисками
│   │   ├── ColorSwatches.tsx        # 8 крупных капель (34px) + hairline-панель «+ В избранное | По фото»
│   │   ├── DynamicPanel.tsx         # Конструктор своих цветов (2..8 шагов, перестановка, наборы) + аппаратные макросы
│   │   ├── MusicPanel.tsx           # Панель «Музыка» (Пульс/Ритм/Поток, Звук/Мик, LightHorizonCanvas)
│   │   ├── LightHorizonCanvas.tsx   # Органичная парящая световая линия в цвете ленты (0 отрисовки при document.hidden)
│   │   ├── ScenesPanel.tsx          # Hairline-сетка 2×2 сцен атмосферы + циркадная полоса «Засыпание | Рассвет»
│   │   ├── PhotoPaletteSheet.tsx    # Офлайн «Цвет по фото» (k-means++ на Canvas + 3 кадра + 1-тап в Динамику)
│   │   ├── DeviceSheet.tsx          # Связь (RSSI), калибровка Grisard, блок «Фоновая работа» (тумблер + снятие ограничений батареи), OTA
│   │   ├── TimerSheet.tsx           # Произвольный таймер («Через время» / «В точное время» + мягкое затухание 2 мин)
│   │   └── UpdateSheet.tsx          # Установка OTA в 1 тап или загрузка APK при обновлении нативной оболочки
│   └── utils/
│       ├── colorMath.ts             # HSV/RGB/HEX, Kelvin 2200K–6500K, OKLCH-гармонизация и Living Ambient OKLab фон
│       ├── photoPalette.ts          # Офлайн k-means++ экстрактор 5 диодных оттенков из фото + 3 встроенных кадра
│       ├── timerMath.ts             # Чистые функции интервалов, перехода через полночь и 2-мин кривой затухания
│       └── native.ts                # Capacitor StatusBar, Haptics и системная кнопка «Назад» Android
├── tests/
│   ├── ble-engine.test.ts           # Тесты BLE-протоколов, калибровки каналов, автодетекта и очереди
│   ├── ledCalibration.test.ts       # Тесты калибровки Grisard RGB / 2835 / RAW, PWM floor и warp-круга
│   ├── colorTransition.test.ts      # Тесты плавного OKLab crossfade, перехвата snap и instant-режима
│   └── beat-engine.test.ts          # Тесты DSP, голосового диапазона, фоновой работы без rAF, таймера, динамики и OTA v1.4.0
└── .github/workflows/
    ├── deploy.yml                   # Выкладка GitHub Pages + прямой OTA-канал ota/manifest.json (minNativeVersion 1.4.0)
    └── build-android-apk.yml        # Сборка подписанного Release APK (v1+v2+v3 + zipalign + aapt2 + GitHub Release)
```

---

## 2. Архитектура фоновой работы Android (`v1.4.0`, Android 14/15/16+ compliant)

- **Единый Foreground Service (`LedBackgroundService.java`):**
  - Зарегистрирован с `foregroundServiceType="connectedDevice|microphone|mediaProjection"` и динамически передаёт в `ServiceCompat.startForeground(...)` **только разрешённые и актуальные для текущего режима флаги** (`CONNECTED_DEVICE` при выданном `BLUETOOTH_CONNECT`, `MICROPHONE` при `RECORD_AUDIO`, `MEDIA_PROJECTION` только при активном `MediaProjection` Intent), что исключает `SecurityException` и `MissingForegroundServiceTypeException` на Android 14/15/16 (`targetSdk 37`).
  - Удерживает `PowerManager.PARTIAL_WAKE_LOCK` (с 6-часовым предохранителем и гарантированным `release()` при остановке) — музыка, микрофон, динамика и таймер работают **с погашенным экраном** без разряда дисплея.
  - Тихое уведомление (`IMPORTANCE_LOW`, без звука и вибрации) с возвратом в приложение и кнопкой **`Стоп`** прямо в шторке Android, которая мгновенно освобождает все ресурсы, убирает уведомление и переводит ленту в статику.
  - В `MainActivity.java` при активном `LedBackgroundService.isRunning()` в `onPause()` / `onStop()` вызываются `webView.onResume()` и `webView.resumeTimers()`, чтобы JS-обработчики и BLE-очередь оставались живыми; в простое возвращается стандартное энергосберегающее поведение Android.
- **Полностью нативный захват обоих аудио-источников:**
  - **Звук устройства:** `Visualizer(0)` на глобальном миксе или Android 10+ `AudioPlaybackCapture` (`MediaProjection`) внутри `LedBackgroundService`.
  - **Микрофон / Голос:** нативный `AudioRecord` (16-bit PCM mono, 44.1 кГц, приоритет источников `UNPROCESSED → VOICE_RECOGNITION → MIC`) прямо на фоновом потоке сервиса. Фильтры Гёрцеля одновременно считают **суб-бас (`40–160 Гц`)**, **голосовой диапазон (`160–2500 Гц`)** и общий RMS (~29 Гц), поэтому лента чётко реагирует и на речь/вокал, и на музыку из внешних колонок даже при выключенном экране.
- **Развязка BLE-цикла от `requestAnimationFrame`:**
  - `AudioEngine.ts` обрабатывает входящие `audioFrame` напрямую в callback события (0 зависимости от `rAF`), а `LightHorizonCanvas` пропускает отрисовку при `document.hidden === true`.
  - `CustomDynamicEngine`, циркадные сцены (`Засыпание` / `Рассвет`) и таймер погашения приводятся в движение нативным тикером `backgroundTick` из `LedBackgroundService` + `setInterval` (полная независимость от `rAF`).
- **Настройки в стиле «Monolith Dial» (`DeviceSheet.tsx`):**
  - В шторке настроек добавлена секция **«Фоновая работа»**: тумблер «Работать при сворачивании» (по умолчанию `Вкл`) и прямая кнопка «Снять ограничения батареи» (`ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`) с живым индикатором статуса.

---

## 3. Дизайн-система («Monolith Dial» v1.3.0, 120 Гц, 100% офлайн)

- **3 коллекции материалов:** Тёмная (*Anodized Obsidian & Warm Brass*, `#0A0B0D` + OKLab-подстройка под цвет ленты), Светлая (*Braun Matte Ceramic*, `#EFEDE7`) и Ночной OLED-пульт (`#000000` + `opacity: 0.68` на диске).
- **Типографика (локальные `.woff2`, 0 CDN):** `Unbounded Variable` + `Geologica Variable`.
- **Главный экран (`390×844`):** `TopBar` → асимметричная сцена `LightStage` (`46px` цифра яркости + калиброванный диск Leica `248px` + вертикальный студийный фейдер яркости `54×260px`) → типографическая линейка режимов `ModeRail` → контекстная зона → нижняя аппаратная клавиша `PowerKey`.

---

## 4. Обновление `v1.4.0` (APK) и последующие OTA (`1.4.x`)

- В **`v1.4.0`** добавлена новая нативная подсистема (`LedBackgroundService`, нативный `AudioRecord`, `MainActivity`), поэтому `minNativeVersion` и `NATIVE_SCHEMA_VERSION` подняты до **`"1.4.0"`** (`versionCode 10400+`).
- Текущим пользователям с `v1.1.0–v1.3.0` шторка обновлений автоматически предложит скачать и установить подписанный **`Grisard-LED-v1.4.0.apk`** поверх установленного приложения (подпись постоянным keystore сохранена). Все последующие UI/BLE-обновления `1.4.x` снова будут устанавливаться бесшовно внутри приложения через OTA.
