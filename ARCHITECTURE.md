# Архитектура приложения «Ореол» v1.8.1

Авторское офлайн-приложение управления Bluetooth RGB-лентой **Grisard Electric 20 м** (и совместимыми BLE-контроллерами `ELK-BLEDOM` / `MELK` / `Triones` / `Zengge`) в эстетике **«Ореол»** (Nordic Tactile Lamp: локальная переменная гарнитура `Onest`, живой световой купол без `blur`, `264°` тактильная дуга яркости вокруг `216px` калиброванного RGB-круга, круглая клавиша питания + `%` в нижнем проёме дуги, воздушные свотчи-бусины и плавающий нижний док) с **автономным нативным Java-ядром Android**, **единой аппаратной яркостью `1%–100%` без свала в красный**, **выровненным переходом розовый/малиновый ↔ красный**, **словарем 165+ живых русских названий цветов (OKLab)** и **бесшовным режимом «Весь RGB»**.

> **Совместимость обновлений:** при обновлении до **«Ореол v1.8.1»** строго сохранены `applicationId = "app.grisard.led"`, ключ `localStorage` (`grisard_led_state_v1`), `SharedPreferences` (`grisard_led_native_v16`) и ключ подписи APK, поэтому `v1.8.1` устанавливается поверх `v1.8.0`/`v1.7.0` без потери настроек, калибровки, пресетов и расписаний.

---

## 1. Структура проекта

```text
grisard-led/
├── public/
│   └── icon.svg                     # Авторская векторная иконка «Ореол» (тёплый купол + тёмный сдвиг + светлое ядро)
├── android/                         # Нативный Android-проект (Capacitor 9, targetSdk 37, схема 1.8.1, versionCode 10801)
│   └── app/src/main/
│       ├── AndroidManifest.xml      # BLE API 31+ (neverForLocation), RECORD_AUDIO, FGS (connectedDevice|microphone|mediaProjection), POST_NOTIFICATIONS, WAKE_LOCK, SCHEDULE_EXACT_ALARM, RECEIVE_BOOT_COMPLETED, Quick Settings Tile
│       ├── java/app/grisard/led/
│       │   ├── MainActivity.java         # Регистрация NativeLedPlugin + SystemAudioPlugin, WebView RESOURCE_AUDIO_CAPTURE, удержание таймеров WebView пока активен LedBackgroundService
│       │   ├── NativeLedPlugin.java      # Единый Capacitor-мост к автономному Java-ядру (атомарный RGB, streamSmoothness, адаптивный интервал BLE, «Весь RGB» spectrum до 120 с, Audio поверх Динамики/Сцен/Весь RGB, безлимитная Динамика, Циркад, Таймер, Расписания, Exact Alarms, QuickTile)
│       │   ├── LedBackgroundService.java # Автономное нативное ядро: единственный владелец BluetoothGatt, ~33 Гц (30 мс) тикер безлимитной Динамики и «Весь RGB» (цикл 5–120 с), автономная Java-музыка поверх унаследованного режима (включая «Весь RGB» и +30° Шаг), Циркад, ночные будильники, QuickTile, PARTIAL_WAKE_LOCK, уведомления «Ореол»
│       │   ├── NativeBleController.java  # Нативный BluetoothGatt-контроллер: Adaptive Frame Pacing (20/30/Макс 28..54 мс по RTT), единый аппаратный регистр яркости ELK-BLEDOM 1–100% в статике (или опциональный программный режим), парная очередь pendingElkArm + pendingPriorityFollowUp, 1-пакетный атомарный стрим для эффектов, deadband = 1, таймаут 500 мс, автореконнект
│       │   ├── LedProtocolCodec.java     # 1:1 порт цветовой математики v1.8.1: C∞-периодический спектр, гладкая toe-кривая без обрыва 17->0, перцептивная компенсация синего на красно-малиновой дуге (gammaB 2.15->1.27), программный димминг с физическим полом 20м ленты (min R=3, G=10, B=11), OKLab Catmull-Rom сплайн, режим "spectrum" (360° без шва), кодировщики ELK-BLEDOM / Triones / Zengge
│       │   ├── NativeBeatDetector.java   # Нативный 1:1 порт Rolling Peak/Valley DSP-детектора (Бит/Баланс/Голос/Спектр, 0 привыкания)
│       │   ├── LedNativePrefs.java       # SharedPreferences для автономной работы без WebView (последнее устройство, калибровка, streamSmoothness, musicBackdrop, таймер, расписания, статус питания)
│       │   ├── LedAlarmScheduler.java    # Планировщик AlarmManager.setAlarmClock (пробивает Doze) + проверка canScheduleExactAlarms()
│       │   ├── LedAlarmReceiver.java     # BroadcastReceiver срабатывания ночных таймеров и расписаний (будит LedBackgroundService под WakeLock)
│       │   ├── LedBootReceiver.java      # Восстановление всех таймеров и расписаний после перезагрузки (BOOT_COMPLETED / MY_PACKAGE_REPLACED)
│       │   ├── LedQuickTileService.java  # Плитка быстрых настроек «Ореол» в шторке Android (вкл/выкл ленты в 1 тап)
│       │   └── SystemAudioPlugin.java    # Обратная совместимость аудио-захвата (без сброса сервиса при уничтожении WebView)
│       └── res/
│           ├── drawable/ic_launcher_background.xml  # Тёмный фон адаптивной иконки (#0F1016)
│           ├── drawable-v24/ic_launcher_foreground.xml # Векторный купол «Ореол» (tёплый градиент + ядро)
│           ├── drawable/ic_launcher_monochrome.xml  # Android 13+ Themed Icon (монохромный силуэт)
│           ├── drawable/ic_tile_led.xml             # Монохромная иконка «Ореол» для плитки шторки
│           ├── mipmap-anydpi-v26/ic_launcher*.xml   # Adaptive Icon (background + foreground + monochrome)
│           ├── mipmap-{mdpi..xxxhdpi}/ic_launcher*.png # Растровые fallback-иконки всех плотностей
│           └── values/{strings,styles,ic_launcher_background}.xml # Имя «Ореол» и фон запуска #0c0d11
├── src/
│   ├── ble/                         # Изолированный от UI движок Bluetooth Low Energy
│   │   ├── types.ts                 # Типы протоколов, FloatRgb, StreamSmoothnessMode, 8 стилей динамики (вкл. 'spectrum')
│   │   ├── nativeLed.ts             # Типизированный Capacitor-мост к NativeLedPlugin (v1.8.0)
│   │   ├── channelOrder.ts          # Калибровка порядка каналов RGB/RBG/GRB/GBR/BRG/BGR
│   │   ├── ledCalibration.ts        # C∞-периодический warpedAngleToHue + обратный метод Ньютона hueToWarpedAngle, Chromaticity-Locked Low-End Scaling (<28% яркости), calibrateAtomicStreamBytes, getStreamPacingBounds
│   │   ├── colorTransition.ts       # Замкнутый OKLab Catmull-Rom сплайн, interpolateOklabFloat, плавные переходы (600/240 мс, шаг 32 мс)
│   │   ├── dynamicEngine.ts         # 8 алгоритмов (Перелив, Дыхание, Пульс, Огонь, Искра, Смена, Строб + «Весь RGB» spectrum 5–120 с), 2..∞ цветов без лимита
│   │   ├── circadianEngine.ts       # Циркадные кривые «Засыпание» и «Рассвет»
│   │   ├── protocols.ts             # Автодетект GATT UUID/имени и кодировщики ELK-BLEDOM, Triones, Zengge + buildAtomicRgbPacket
│   │   ├── throttleQueue.ts         # Adaptive Frame Pacing очередь (EMA RTT, таймаут 520 мс) + pendingPriority и pending
│   │   ├── deadband.ts              # AtomicRgbDeadband (порог 1, всегда пропускает 0,0,0) и BrightnessDeadband
│   │   └── BleManager.ts            # Атомарный 1-пакетный поток + статическая защита <28% яркости (с корректным возвратом ELK brightness >=28%), делегирование в NativeLed
│   ├── audio/                       # Изолированный DSP-движок музыкального режима
│   │   ├── types.ts                 # MusicSubMode (pulse/rhythm/boost/flow), MusicBaseMode, MusicBackdrop, MusicTuningConfig
│   │   ├── systemAudio.ts           # 4-полосный микшер combineBandsForFocus
│   │   ├── beatDetector.ts          # Rolling Peak/Valley DSP (0 привыкания на плотном басе)
│   │   ├── demoBeatSynth.ts         # 4-полосный тестовый генератор 124 BPM для веб-превью
│   │   └── AudioEngine.ts           # Музыка поверх унаследованного режима (static/scene/dynamic/spectrum), 4 реакции (Пульс, Шаг +30° для spectrum, Разгон, Поток), делегирование в NativeLed
│   ├── data/
│   │   └── scenes.ts                # 4 сцены атмосферы (Кино, Фокус, Закат, Ночник 10%)
│   ├── storage/
│   │   ├── storage.ts               # Валидируемый localStorage v5 (ключ grisard_led_state_v1, поддержка 'spectrum' и темпа до 120 с)
│   │   └── updater.ts               # OTA-апдейтер (@capgo/capacitor-updater@9 + GitHub Pages + SHA-256, nativeSchema 1.8.0)
│   ├── design-system/
│   │   ├── ModalDialog.tsx          # Нативная шторка на <dialog> (closedby="any", allow-discrete, 0 blur, 0 Long Tasks на открытии/закрытии)
│   │   └── ToggleSwitch.tsx         # Тактильный переключатель (строго GPU transform)
│   ├── components/
│   │   ├── TopBar.tsx               # Бренд «Ореол», статус BLE, OTA, OLED, единый бейдж процессов, тема Dark/Light
│   │   ├── LightStage.tsx           # Центральный узел «Ореол»: 216px RGB-круг с симметричным вылетом маркера (0°–360°), 264° дуга яркости с изолированным hit-test, круглая кнопка питания + %, быстрые уровни 15/50/100%, вкладки «Спектр | Белый свет | Весь RGB»
│   │   ├── ModeRail.tsx             # Плавающий нижний pill-док (Свет / Динамика / Музыка / Сцены) со скользящим GPU-индикатором
│   │   ├── PrecisionSlider.tsx      # 120 Гц фейдер (zero-render в драге, GPU scaleX)
│   │   ├── ColorSwatches.tsx        # Воздушные свотчи-бусины + «+» + быстрые «Цвет по фото» и «Тёплый 2700K»
│   │   ├── DynamicPanel.tsx         # Полоса Динамики: 12-LED O(1) GPU превью, кнопка быстрого «Весь RGB», безлимитная цепочка цветов, 6 шаблонов + библиотека
│   │   ├── DynamicPreviewStrip.tsx  # 120 Гц превью из 12 фиксированных GPU-диодов O(1) (отложенный mount для 0 Long Tasks)
│   │   ├── DynamicStudioSheet.tsx   # Конструктор Динамики: 8 алгоритмов (вкл. «Весь RGB»), безлимитная сетка цветов (2..∞), «Гармония», «+4 оттенка», темп до 120 с
│   │   ├── MusicPanel.tsx           # Музыка: Пульс/Шаг/Разгон/Поток, источник звука, строка «База: ...» (вкл. «Весь RGB»), LightHorizonCanvas, Чувствительность, Баланс
│   │   ├── MusicTuningSheet.tsx     # Тюнинг музыки: Цветовая база, 3 пресета, 4 частотных фокуса, Резкость, Паузы, Плотность
│   │   ├── LightHorizonCanvas.tsx   # Кэшированный градиент + 24 мс троттлинг (0 отрисовки при document.hidden)
│   │   ├── ScenesPanel.tsx          # Сцены 2×2 + Циркад («Засыпание | Рассвет») + 1-тап «Моменты» комнаты
│   │   ├── PhotoPaletteSheet.tsx    # Офлайн «Цвет по фото» (k-means++ на Canvas)
│   │   ├── DeviceSheet.tsx          # BLE-ядро, калибровка Grisard, Плавность потока, фоновая работа, батарея, точные будильники Doze, OTA (поэтапный монтаж без Long Tasks)
│   │   ├── TimerSheet.tsx           # Вкладки «Таймер | Расписание»: произвольное время, до 5 еженедельных расписаний
│   │   └── UpdateSheet.tsx          # Установка OTA в 1 тап или загрузка Oreol-v1.8.0.apk при обновлении нативного ядра
│   └── utils/
│       ├── colorDictionary.ts       # Словарь 158 уникальных живых русских названий цветов + плоские Float64Array таблицы OKLab (0 аллокаций на драге)
│       ├── colorMath.ts             # HSV/RGB/HEX, Kelvin 2200K–6500K, привязка к colorDictionary.ts, токены Dark (#0c0d11) / Light (#f4f2ec) / OLED (#000000) и --dome-top/--dome-mid
│       ├── photoPalette.ts          # Офлайн k-means++ экстрактор 5 диодных оттенков
│       ├── timerMath.ts             # Интервалы, переход через полночь, 2-мин затухание
│       ├── scheduleMath.ts          # Еженедельные расписания
│       └── native.ts                # Capacitor StatusBar, Haptics и кнопка «Назад» Android
├── tests/
│   ├── ble-engine.test.ts           # Протоколы, каналы, атомарный 1-пакетный поток, статика 10% розового через full-scale атомарный тракт, Adaptive Frame Pacing, приоритетный слот
│   ├── ledCalibration.test.ts       # Непрерывность 330°→359°→0°→15° (OKLab), Chromaticity-Locked проверка на 1/2/5/10/18% яркости для 7 цветов, калибровка Grisard/2835/RAW
│   ├── colorTransition.test.ts      # Плавный OKLab crossfade, замкнутый OKLab Catmull-Rom сплайн, snap и instant
│   └── beat-engine.test.ts          # 10-мин стресс-тест DSP, словарь 158 русских цветов, «Весь RGB» (0.999→0.001 без шва + наследование в Музыке), безлимитные цепочки, расписания, OTA v1.8.0
└── .github/workflows/
    ├── deploy.yml                   # Выкладка GitHub Pages + OTA-канал ota/manifest.json (minNativeVersion 1.8.0, Oreol-v1.8.0.apk)
    └── build-android-apk.yml        # Сборка подписанного Release APK Oreol-v1.8.0.apk (v1+v2+v3 + zipalign + aapt2 + GitHub Release)
```

---

## 2. Ключевые архитектурные решения `v1.8.1` («Ореол»)

- **Единая аппаратная яркость `1%–100%` в статике + усиленный программный димминг (`BleManager.ts`, `NativeBleController.java`, `ledCalibration.ts`, `LedProtocolCodec.java`):**
  - В статическом режиме `ELK-BLEDOM` по умолчанию (`staticDimming: 'hardware'`) убран искусственный порог `28%`: на всём диапазоне **`1%–100%`** отправляются полные 8-битные калиброванные каналы `R, G, B` и чистый аппаратный регистр яркости `7E 00 01 BR` (`0x01..0x64`), полностью исключая свал оттенка в красный на `27%` и ниже и двойное затемнение.
  - В `BleThrottleQueue` (`flushArm` / `flushPair`) и `NativeBleController` (`pendingElkArm` / `pendingPriorityFollowUp`) гарантирована строго последовательная доставка пары пакетов `RGB + BR` при возврате из потоков в статику.
  - В `DeviceSheet` добавлен переключатель **`Яркость в статике: Аппаратная / Программная`** (сохраняется в `localStorage` и `LedNativePrefs`).
  - Для программного димминга (Динамика, Музыка, плавные переходы, `Triones`/`Zengge` и опциональный режим «Программная») ниже `28%` используется мягкая кривая яркости (`br^1.08`), смягчённая гамма (`≤ 1.30`) и физический хроматический пол 20-метровой RGB-ленты (`R ≥ 3`, `G ≥ 10`, `B ≥ 11` с учётом `Vf ≈ 3.1 В` зелёного и синего диодов).
- **Плавный переход `Розовый / Малиновый ↔ Красный` на RGB-круге (`ledCalibration.ts`, `LedProtocolCodec.java`, `LightStage.tsx`):**
  - Удалён жёсткий обрыв `if (curved < 0.012) return 0` (`17 → 0`) из статической `calibrateRgbForLed`; используется единая непрерывная toe-кривая.
  - В красно-малиновой дуге (`300°..360°`, гладкий вес `roseWeight`) эффективная гамма синего канала мягко снижена (`2.15 → 1.27`), а базовое усиление `B` компенсировано (`0.72 → 0.88`), что даёт монотонное убывание откалиброванного `B` вплоть до `359° → 0°` без мёртвой красной зоны.
  - Градиент диска в `LightStage.tsx` строится с плотным шагом **`3°`** (`120` стопов) через единую с `pointToColor` функцию `angleAndRadiusToSpectrumRgb` (`0` расхождения между визуалом и касанием).
- **Точный словарь 165+ живых русских оттенков и строгое правило «Чистый красный» (`colorDictionary.ts`):**
  - Красно-розово-оранжевая дуга (`300°..360°..20°`) плотно заполнена высокояркими (`V=100%`) и пастельными опорными точками (*Фуксия, Неоновый розовый, Ярко-розовый, Клубничный розовый, Малиновый, Спелая малина, Рубиновый, Кармин, Вишнёвый, Алый, Киноварь, Коралловый*).
  - Введено строгое правило: название **«Чистый красный»** возвращается **только** при `H ∈ [357°..3°]` и `S ≥ 85%` (`0` ложных срабатываний на малиновых, рубиновых, вишнёвых и коралловых оттенках).
- **Обновление нативной оболочки `v1.8.1`:**
  - Из-за обновлений в Java-ядре (`LedProtocolCodec`, `NativeBleController`, `LedNativePrefs`, `NativeLedPlugin`) `minNativeVersion` поднят до **`"1.8.1"`** (`versionCode 10801`). После установки **`Oreol-v1.8.1.apk`** последующие веб-релизы `1.8.x` доставляются по OTA внутри приложения.
