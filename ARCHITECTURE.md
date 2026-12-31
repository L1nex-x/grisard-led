# Архитектура приложения «Ореол» v1.8.4

Авторское офлайн-приложение управления Bluetooth RGB-лентой **Grisard Electric 20 м** (и совместимыми BLE-контроллерами `ELK-BLEDOM` / `MELK` / `Triones` / `Zengge`) в эстетике **«Ореол»** (Nordic Tactile Lamp: локальная переменная гарнитура `Onest`, живой световой купол без `blur`, `264°` тактильная дуга яркости вокруг `216px` калиброванного RGB-круга, прямые кнопки яркости `−` / `Питание` / `% цикл 15→50→100` / `+` в нижнем проёме дуги, воздушные свотчи-бусины, 1-тап «Тёплый белый» и плавающий нижний док) с **автономным нативным Java-ядром Android**, **точной цветовой моделью «Свет над порогом» (`Ореол 20м`, `G=8 / B=9`) + Dominance Lock**, **мгновенными Drill-Down настройками** и **3-осевым режимом «Весь RGB · Макс. цветов»**.

> **Совместимость обновлений:** при обновлении до **«Ореол v1.8.4»** строго сохранены `applicationId = "app.grisard.led"`, ключ `localStorage` (`grisard_led_state_v1`), `SharedPreferences` (`grisard_led_native_v16`) и ключ подписи APK, поэтому `v1.8.4` устанавливается поверх прошлых версий без потери настроек, пресетов и расписаний.

---

## 1. Структура проекта

```text
grisard-led/
├── public/
│   └── icon.svg                     # Авторская векторная иконка «Ореол» (тёплый купол + тёмный сдвиг + светлое ядро)
├── android/                         # Нативный Android-проект (Capacitor 9, targetSdk 37, схема 1.8.4, versionCode 10804)
│   └── app/src/main/
│       ├── AndroidManifest.xml      # BLE API 31+ (neverForLocation), RECORD_AUDIO, FGS (connectedDevice|microphone|mediaProjection), POST_NOTIFICATIONS, WAKE_LOCK, SCHEDULE_EXACT_ALARM, RECEIVE_BOOT_COMPLETED, Quick Settings Tile
│       ├── java/app/grisard/led/
│       │   ├── MainActivity.java         # Регистрация NativeLedPlugin + SystemAudioPlugin, WebView RESOURCE_AUDIO_CAPTURE, удержание таймеров WebView пока активен LedBackgroundService
│       │   ├── NativeLedPlugin.java      # Единый Capacitor-мост к автономному Java-ядру (turnOnFloorG/B 0..16, staticDimming, spectrumMode gamut/ring, живой depth, темп до 180 с, Audio поверх Динамики/Сцен/Весь RGB, безлимитная Динамика, Циркад, Таймер, Расписания, Exact Alarms, QuickTile)
│       │   ├── LedBackgroundService.java # Автономное нативное ядро: единственный владелец BluetoothGatt, ~33 Гц (30 мс) тикер безлимитной Динамики и «Весь RGB · Макс. цветов» (флаг dynForceImmediate для мгновенного отклика Охвата пастели), автономная Java-музыка поверх унаследованного режима, Циркад, ночные будильники, QuickTile, PARTIAL_WAKE_LOCK, уведомления «Ореол»
│       │   ├── NativeBleController.java  # Нативный BluetoothGatt-контроллер: Adaptive Frame Pacing (20/30/Макс 28..54 мс по RTT), 1-пакетный «Точный ШИМ» (software, BR=100%) по умолчанию + предкомпенсация регистра BR (hardware), парная очередь pendingElkArm + pendingPriorityFollowUp, deadband = 1, таймаут 500 мс, автореконнект
│       │   ├── LedProtocolCodec.java     # 1:1 порт цветовой математики v1.8.4: раздельные мягкие кривые R/G/B («Ореол 20м» и исправленный 2835), физический димминг «Свет над порогом» (дефолты G=8/B=9, диапазон 0..16) + Dominance Lock, опциональная защита RAW на <100%, computeHardwarePrecompensated, 3-осевая спираль «Весь RGB», OKLab Catmull-Rom сплайн, кодировщики ELK-BLEDOM / Triones / Zengge
│       │   ├── NativeBeatDetector.java   # Нативный 1:1 порт Rolling Peak/Valley DSP-детектора (Бит/Баланс/Голос/Спектр, 0 привыкания)
│       │   ├── LedNativePrefs.java       # SharedPreferences для автономной работы без WebView (последнее устройство, авто-миграция v1.8.4 на «Ореол 20м» G=8/B=9, streamSmoothness, musicBackdrop, таймер, расписания, питание)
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
│   │   ├── storage.ts               # Валидируемый localStorage v8 (ключ grisard_led_state_v1, миграция на «Ореол 20м» G=8/B=9 в 0..16, staticDimming='software', dynamicSpectrumMode, темп до 180 с)
│   │   └── updater.ts               # OTA-апдейтер (@capgo/capacitor-updater@9 + GitHub Pages + SHA-256, nativeSchema 1.8.4)
│   ├── design-system/
│   │   ├── ModalDialog.tsx          # Нативная шторка на <dialog> (closedby="any", allow-discrete, headerLeft для ← Назад, instantBody для лёгкого Drill-Down, 0 blur)
│   │   └── ToggleSwitch.tsx         # Тактильный переключатель (строго GPU transform)
│   ├── components/
│   │   ├── TopBar.tsx               # Тактильная капсула статуса связи/настроек, OTA, OLED, единый бейдж таймера/расписания, тема Dark/Light
│   │   ├── LightStage.tsx           # Центральный узел «Ореол»: 216px RGB-круг с симметричным вылетом маркера (0°–360°), 264° дуга яркости с изолированным hit-test, прямой пульт (− шаг 5% с удержанием · Питание · % цикл 15→50→100 · + шаг 5% с удержанием), вкладки «Спектр | Белый свет | Весь RGB»
│   │   ├── ModeRail.tsx             # Плавающий нижний pill-док (Свет / Динамика / Музыка / Сцены) со скользящим GPU-индикатором
│   │   ├── PrecisionSlider.tsx      # 120 Гц фейдер (zero-render в драге, GPU scaleX)
│   │   ├── ColorSwatches.tsx        # Воздушные свотчи-бусины + «+» + быстрые «Тёплый белый» и «Цвет по фото»
│   │   ├── DynamicPanel.tsx         # Полоса Динамики: 12-LED O(1) GPU превью, кнопка быстрого «Весь RGB», безлимитная цепочка цветов, укрупнённые чипы шаблонов/алгоритмов и «Студия»
│   │   ├── DynamicPreviewStrip.tsx  # 120 Гц превью из 12 фиксированных GPU-диодов O(1) (отложенный mount для 0 Long Tasks)
│   │   ├── DynamicStudioSheet.tsx   # Конструктор Динамики: 8 алгоритмов (вкл. «Весь RGB»), безлимитная сетка цветов (2..∞), «Гармония», «+4 оттенка», темп до 180 с
│   │   ├── MusicPanel.tsx           # Музыка: Пульс/Шаг/Разгон/Поток, источник звука, строка «База: ...» с 1-тап «Эффект», LightHorizonCanvas, Чувствительность, Баланс
│   │   ├── MusicTuningSheet.tsx     # Тюнинг музыки: Цветовая база, 3 пресета, 4 частотных фокуса, Резкость, Паузы, Плотность
│   │   ├── LightHorizonCanvas.tsx   # Кэшированный градиент + 24 мс троттлинг (0 отрисовки при document.hidden)
│   │   ├── ScenesPanel.tsx          # Сцены 2×2 + Циркад («Засыпание | Рассвет») + 1-тап «Моменты» комнаты
│   │   ├── PhotoPaletteSheet.tsx    # Офлайн «Цвет по фото» (k-means++ на Canvas)
│   │   ├── DeviceSheet.tsx          # Быстрый Drill-Down (4 корневые строки -> мгновенный GPU-слайд в подразделы, 4 теста на стене + живые байты, 0 setTimeout-волн, 0 Long Tasks)
│   │   ├── TimerSheet.tsx           # Вкладки «Таймер | Расписание»: произвольное время, до 5 еженедельных расписаний
│   │   └── UpdateSheet.tsx          # Установка OTA в 1 тап или загрузка Oreol-v1.8.4.apk при обновлении нативного ядра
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

## 2. Ключевые архитектурные решения `v1.8.4` («Ореол»)

- **Точная цветовая модель «Свет над порогом» под замеры 20-метровой ленты Grisard Electric (`ledCalibration.ts`, `LedProtocolCodec.java`):**
  - В профиле **`Ореол 20м`** (`grisard-rgb`) разрушительная гамма `2.15` заменена на раздельные мягкие кривые по каналам: красный `gammaR = 1.15, gainR = 1.00`, зелёный `gammaG = 1.26, gainG = 0.62` (при участии `R` — Алый строго алый, а Морковный держит `G = 48` на 100% и `G = 36` на 74%), синий `gammaB = 1.12, gainB = 0.94` в красно-синей дуге (Вишнёвый на 100% равен эталонному `RAW` по богатству синего, при этом в тёпло-белой зоне `R > G > B` сохраняется).
  - В профиле **`2835`** (`discrete-2835`) убрано агрессивное обнуление `<14%` единственного вторичного канала, из-за которого Вишнёвый и Морковный превращались в чистый красный; очищается только слабая 3-я примесь при наличии ≥2 сильных каналов.
  - Физический димминг масштабирует **излучаемый свет сверх физического порога зажигания** (`turnOnFloorG = 8`, `turnOnFloorB = 9`, диапазон `0..16`, `turnOnFloorR = 1`): `eff_c = min(base_c, floor_c) + max(0, base_c - floor_c) * (br / 100)^1.15` (с опциональной защитой низкой яркости и для `RAW`, если пороги > 0; при `base_c = 0` строго `0`).
  - **Dominance Lock** на `1–15%` мягко удерживает ведущий канал впереди (`R >= B * 2.65` для ягодных, `R >= G * 2.35` для тёплых), гарантируя отсутствие переворота красных оттенков в синий/зелёный на любых порогах `0..16`.
- **Мгновенные настройки Drill-Down без лагов (`DeviceSheet.tsx`, `ModalDialog.tsx`):**
  - Убраны 3 вкладки, 4-волновой монтаж через `setTimeout` и `content-visibility: auto`. Корневой экран из 4 крупных строк открывается за 1 кадр (`instantBody`), переходы в подразделы идут чистым GPU-слайдом `160 ms` (`translate3d + opacity`) с `← Назад` в шапке.
  - Внутри «Настройка цвета и ленты» вынесены **4 эталонных теста на стене в 1 тап** (**Алый 100%**, **Морковный 40%**, **Вишнёвый 40%**, **Кармин 15%**) + живые исходящие байты `R · G · B` прямо под ними и лёгкие нативные range-слайдеры.
- **Улучшенная эргономика одной рукой (`LightStage.tsx`, `TopBar.tsx`, `ColorSwatches.tsx`, `DynamicPanel.tsx`, `MusicPanel.tsx`):**
  - В нижнем проёме 264° дуги яркости добавлены прямые тактильные кнопки **`−`** и **`+`** (`40×40px`, шаг `5%`, плавный повтор при удержании), а тап по самой цифре **`%`** циклично переключает **`15% → 50% → 100%`** без скрытого поповера.
  - На вкладке «Цвет» добавлен явный 1-тап чип **`Тёплый белый`**, в шапке — чёткая тактильная капсула статуса связи, в Динамике и Музыке — укрупнённые чипы пресетов и алгоритмов.
- **Обновление нативной оболочки `v1.8.4`:**
  - Из-за обновлений в Java-ядре (`LedProtocolCodec`, `LedNativePrefs`, `NativeBleController`) `minNativeVersion` поднят до **`"1.8.4"`** (`versionCode 10804`), а `schemaVersion` — до **`8`** (авто-миграция на `Ореол 20м · G8/B9 · Точный ШИМ` без потери пресетов и расписаний). После установки **`Oreol-v1.8.4.apk`** последующие веб-релизы `1.8.4+` доставляются по OTA внутри приложения.
