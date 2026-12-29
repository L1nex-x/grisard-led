# Архитектура приложения Grisard LED v1.5.0

Авторское офлайн-приложение управления Bluetooth RGB-лентой **Grisard Electric 20 м** (и совместимыми BLE-контроллерами) в эстетике **«Monolith Dial»** (Bang & Olufsen Beoremote Halo × Leica × Braun) с **многочасовой фоновой стабильностью музыкального бита** и **гибким 4-полосным тюнингом ритма**.

---

## 1. Структура проекта

```text
grisard-led/
├── android/                         # Нативный Android-проект (Capacitor 9, targetSdk 37, схема 1.5.0, versionCode 10500+)
│   └── app/src/main/
│       ├── AndroidManifest.xml      # BLE API 31+ (neverForLocation), RECORD_AUDIO, FGS (connectedDevice|microphone|mediaProjection), POST_NOTIFICATIONS, WAKE_LOCK, REQUEST_IGNORE_BATTERY_OPTIMIZATIONS
│       ├── java/app/grisard/led/
│       │   ├── MainActivity.java         # Регистрация SystemAudioPlugin, WebView RESOURCE_AUDIO_CAPTURE, двойное удержание таймеров WebView (+150 мс страховка для MIUI/OneUI) пока активен LedBackgroundService
│       │   ├── LedBackgroundService.java # Единый самовосстанавливающийся FGS: 4-полосный анализ (35–140 / 180–2600 / 2600–8000 Гц + RMS), 1 Гц watchdog Visualizer(0) + AudioRecord, автопродление PARTIAL_WAKE_LOCK каждые 30 мин, тихое уведомление с кнопкой «Стоп»
│       │   └── SystemAudioPlugin.java    # Capacitor-плагин: startVisualizer, startMicrophone, startPlaybackCapture, restartAudioCapture, audioHealth, startBackgroundKeepAlive/stop, батарея, POST_NOTIFICATIONS
│       └── res/values/styles.xml    # Тёмный фон запуска без белой вспышки
├── src/
│   ├── ble/                         # Изолированный от UI движок Bluetooth Low Energy
│   │   ├── types.ts                 # Типы протоколов, калибровки, переходов, динамики, циркадных сцен, RSSI и recoveriesCount
│   │   ├── channelOrder.ts          # Калибровка порядка каналов RGB/RBG/GRB/GBR/BRG/BGR
│   │   ├── ledCalibration.ts        # Калибровка Grisard RGB (гамма 2.15/2.3, баланс R/G/B, PWM floor >= 14, warp 108°)
│   │   ├── colorTransition.ts       # Плавный OKLab crossfade (200–400 мс), мягкое вкл/выкл и мгновенный snap
│   │   ├── dynamicEngine.ts         # Кастомная Динамика (2..8 цветов, Перелив/Дыхание/Смена, tickNow от фонового тикера + автоподхват после BLE-реконнекта)
│   │   ├── circadianEngine.ts       # Циркадные кривые «Засыпание» и «Рассвет»
│   │   ├── protocols.ts             # Автодетект GATT UUID/имени и кодировщики ELK-BLEDOM, Triones, Zengge (включая яркость 0% для тёмных пауз в музыке)
│   │   ├── throttleQueue.ts         # Анти-дедлок очередь (52 мс троттлинг + жёсткий таймаут 520 мс с generation-меткой и авто-сбросом inFlight)
│   │   ├── deadband.ts              # Deadband-фильтр (пропускает граничные 0% / 1% / 100%)
│   │   └── BleManager.ts            # Запрет readRssi во время активного стрима, тихий реконнект при >= 3 таймаутах, автовосстановление питания/потока
│   ├── audio/                       # Изолированный DSP-движок музыкального режима
│   │   ├── types.ts                 # MusicTuningConfig (focus, punch, floor, cooldownMs), 3 пресета, AudioStreamHealth
│   │   ├── systemAudio.ts           # Типизированный мост к SystemAudioPlugin + 4-полосный микшер combineBandsForFocus
│   │   ├── beatDetector.ts          # Самоадаптирующийся DSP (Rolling Peak 4.8 с + Rolling Valley 3.2 с — 0 привыкания на плотном басе, паузы > 1.5 с, защита NaN/dt)
│   │   ├── demoBeatSynth.ts         # 4-полосный тестовый генератор 124 BPM (бочка + вокал + хай-хэт)
│   │   └── AudioEngine.ts           # Прямая обработка audioFrame без rAF + JS-watchdog (3.2 с) + автоподхват после реконнекта BLE + применение тюнинга на лету
│   ├── data/
│   │   └── scenes.ts                # 4 сцены атмосферы (Кино, Фокус, Закат, Ночник 10%)
│   ├── storage/
│   │   ├── storage.ts               # Валидируемый localStorage v3 (+ backgroundModeEnabled и musicTuning)
│   │   └── updater.ts               # OTA-апдейтер (@capgo/capacitor-updater@9 + GitHub Pages + SHA-256, nativeSchema 1.5.0)
│   ├── design-system/
│   │   ├── ModalDialog.tsx          # Нативная шторка на <dialog> (closedby="any", allow-discrete, 0 blur)
│   │   └── ToggleSwitch.tsx         # Тактильный переключатель (GPU transform)
│   ├── components/
│   │   ├── TopBar.tsx               # Тонкая утилитарная полоса: статус-точка/имя ленты, OTA, OLED, таймер, тема
│   │   ├── LightStage.tsx           # Асимметричная сцена: 46px Unbounded яркость + диск Leica (248px) + вертикальный фейдер (54×260px)
│   │   ├── ModeRail.tsx             # Архитектурная типографическая линейка режимов (Цвет · Динамика · Музыка · Сцены)
│   │   ├── PowerKey.tsx             # Нижняя аппаратная клавиша питания на всю ширину с физическим LED-диодом
│   │   ├── PrecisionSlider.tsx      # Плоский утопленный студийный фейдер 10px с рисками (120 Гц)
│   │   ├── ColorSwatches.tsx        # 8 крупных капель (34px) + hairline-панель «+ В избранное | По фото»
│   │   ├── DynamicPanel.tsx         # Конструктор своих цветов (2..8 шагов, перестановка, наборы) + аппаратные макросы
│   │   ├── MusicPanel.tsx           # Панель «Музыка» (Пульс/Ритм/Поток, Звук/Мик, LightHorizonCanvas, Чувствительность + кнопка Тюнинга)
│   │   ├── MusicTuningSheet.tsx     # Шторка тюнинга ритма: 3 пресета, фокус (Бит/Баланс/Голос/Спектр), Резкость, Паузы 0–60%, Плотность 85–260 мс
│   │   ├── LightHorizonCanvas.tsx   # Органичная парящая световая линия в цвете ленты (0 отрисовки при document.hidden)
│   │   ├── ScenesPanel.tsx          # Hairline-сетка 2×2 сцен атмосферы + циркадная полоса «Засыпание | Рассвет»
│   │   ├── PhotoPaletteSheet.tsx    # Офлайн «Цвет по фото» (k-means++ на Canvas + 3 кадра + 1-тап в Динамику)
│   │   ├── DeviceSheet.tsx          # Связь (RSSI), калибровка Grisard, «Фоновая работа» (+ 1-строчная диагностика потока/BLE восст.), OTA
│   │   ├── TimerSheet.tsx           # Произвольный таймер («Через время» / «В точное время» + мягкое затухание 2 мин)
│   │   └── UpdateSheet.tsx          # Установка OTA в 1 тап или загрузка APK при обновлении нативной оболочки
│   └── utils/
│       ├── colorMath.ts             # HSV/RGB/HEX, Kelvin 2200K–6500K, OKLCH-гармонизация и Living Ambient OKLab фон
│       ├── photoPalette.ts          # Офлайн k-means++ экстрактор 5 диодных оттенков из фото + 3 встроенных кадра
│       ├── timerMath.ts             # Чистые функции интервалов, перехода через полночь и 2-мин кривой затухания
│       └── native.ts                # Capacitor StatusBar, Haptics и системная кнопка «Назад» Android
├── tests/
│   ├── ble-engine.test.ts           # Протоколы, каналы, анти-дедлок таймаут очереди, запрет readRssi в стриме, яркость 0%
│   ├── ledCalibration.test.ts       # Калибровка Grisard RGB / 2835 / RAW, PWM floor и warp-круга
│   ├── colorTransition.test.ts      # Плавный OKLab crossfade, перехват snap и instant-режим
│   └── beat-engine.test.ts          # 10-мин стресс-тест 18 000+ кадров DSP, фокус/резкость/паузы/плотность, фон без rAF и OTA v1.5.0
└── .github/workflows/
    ├── deploy.yml                   # Выкладка GitHub Pages + прямой OTA-канал ota/manifest.json (minNativeVersion 1.5.0)
    └── build-android-apk.yml        # Сборка подписанного Release APK (v1+v2+v3 + zipalign + aapt2 + GitHub Release)
```

---

## 2. Стабильность многочасовой работы под бит (`v1.5.0`)

- **Анти-дедлок BLE-очереди (`throttleQueue.ts`, `BleManager.ts`):** каждая запись BLE ограничена жёстким таймаутом `520 мс` с `generation`-защитой; при потере Android `onCharacteristicWrite` очередь сама сбрасывает `inFlight` и продолжает стрим, а при `>= 3` таймаутах подряд инициирует тихий реконнект с автовосстановлением питания и музыкального/динамического потока.
- **Исключение коллизий GATT (`shouldRunKeepAlivePing`):** вызов `readRssi` полностью запрещён во время активного стрима (`streamActive === true`) и выполняется только в спокойной статике спустя `>= 15 с` тишины.
- **Самовосстанавливающийся нативный захват (`LedBackgroundService.java`):** 1 Гц watchdog отслеживает залипание `Visualizer(0)` при активной музыке (`AudioManager.isMusicActive()` + `>= 2.5 с` тишины/отсутствия колбэков) и ошибки `AudioRecord` (`>= 1.5 с`), мягко пересоздавая захват без сброса режима пользователя, и продлевает `PARTIAL_WAKE_LOCK` каждые 30 минут. JS-watchdog в `AudioEngine.ts` дополнительно подстраховывает тишину моста `> 3.2 с`.
- **Самоадаптирующийся DSP без «привыкания» (`beatDetector.ts`):** Rolling Peak (`4.8 с`) + Rolling Valley (`3.2 с`) с верхним потолком нормализованного порога `0.86` и сбросом после пауз `> 1.5 с` не уходят в насыщение на плотном басе (рэп/EDM) и за 1–2 секунды подстраиваются при смене громкого дропа на тихий куплет.

---

## 3. Тюнинг ритма и обновление `v1.5.0`

- **Шторка `MusicTuningSheet.tsx`** (открывается в 1 тап из `MusicPanel` без увеличения высоты главного экрана `390×844`):
  - **Быстрые профили:** `Клуб / Бит`, `Вечер / Чилл`, `Голос` (+ сброс);
  - **Фокус частот:** `Бит` (`35–140 Гц`), `Баланс`, `Голос` (`180–2600 Гц`), `Спектр` (до `8000 Гц`);
  - **Параметры на лету (120 Гц):** `Резкость удара` (`0–100%`, спад `400 → 95 мс`), `Яркость в паузах` (`0–60%`, `0%` = полное затемнение между битами), `Плотность бита` (`85–260 мс`).
- В **`v1.5.0`** обновлены нативные файлы (`LedBackgroundService`, `SystemAudioPlugin`, `MainActivity`), поэтому `minNativeVersion` поднят до **`"1.5.0"`** (`versionCode 10500+`). После установки **`Grisard-LED-v1.5.0.apk`** следующие UI-обновления `1.5.x` снова будут прилетать бесшовно по OTA.
