# Архитектура приложения «Ореол» v1.8.2

Авторское офлайн-приложение управления Bluetooth RGB-лентой **Grisard Electric 20 м** (и совместимыми BLE-контроллерами `ELK-BLEDOM` / `MELK` / `Triones` / `Zengge`) в эстетике **«Ореол»** (Nordic Tactile Lamp: локальная переменная гарнитура `Onest`, живой световой купол без `blur`, `264°` тактильная дуга яркости вокруг `216px` калиброванного RGB-круга, круглая клавиша питания + `%` в нижнем проёме дуги, воздушные свотчи-бусины и плавающий нижний док) с **автономным нативным Java-ядром Android**, **физической моделью компенсации порога зажигания 20-метровой ленты (Deadzone-Offset для G/B)**, **выровненным переходом розовый/малиновый ↔ красный**, **словарем 165+ живых русских названий цветов (OKLab)** и **3-осевым режимом «Весь RGB · Макс. цветов»** (квазипериодическая спираль золотого сечения $\varphi$ по всему цветовому охвату).

> **Совместимость обновлений:** при обновлении до **«Ореол v1.8.2»** строго сохранены `applicationId = "app.grisard.led"`, ключ `localStorage` (`grisard_led_state_v1`), `SharedPreferences` (`grisard_led_native_v16`) и ключ подписи APK, поэтому `v1.8.2` устанавливается поверх `v1.8.1`/`v1.8.0`/`v1.7.0` без потери настроек, калибровки, пресетов и расписаний.

---

## 1. Структура проекта

```text
grisard-led/
├── public/
│   └── icon.svg                     # Авторская векторная иконка «Ореол» (тёплый купол + тёмный сдвиг + светлое ядро)
├── android/                         # Нативный Android-проект (Capacitor 9, targetSdk 37, схема 1.8.2, versionCode 10802)
│   └── app/src/main/
│       ├── AndroidManifest.xml      # BLE API 31+ (neverForLocation), RECORD_AUDIO, FGS (connectedDevice|microphone|mediaProjection), POST_NOTIFICATIONS, WAKE_LOCK, SCHEDULE_EXACT_ALARM, RECEIVE_BOOT_COMPLETED, Quick Settings Tile
│       ├── java/app/grisard/led/
│       │   ├── MainActivity.java         # Регистрация NativeLedPlugin + SystemAudioPlugin, WebView RESOURCE_AUDIO_CAPTURE, удержание таймеров WebView пока активен LedBackgroundService
│       │   ├── NativeLedPlugin.java      # Единый Capacitor-мост к автономному Java-ядру (turnOnFloorG/B, staticDimming, spectrumMode gamut/ring, темп до 180 с, Audio поверх Динамики/Сцен/Весь RGB, безлимитная Динамика, Циркад, Таймер, Расписания, Exact Alarms, QuickTile)
│       │   ├── LedBackgroundService.java # Автономное нативное ядро: единственный владелец BluetoothGatt, ~33 Гц (30 мс) тикер безлимитной Динамики и 3-осевого «Весь RGB · Макс. цветов» (цикл 5–180 с), автономная Java-музыка поверх унаследованного режима (включая золотой угол 137.5° в Шаге для gamut), Циркад, ночные будильники, QuickTile, PARTIAL_WAKE_LOCK, уведомления «Ореол»
│       │   ├── NativeBleController.java  # Нативный BluetoothGatt-контроллер: Adaptive Frame Pacing (20/30/Макс 28..54 мс по RTT), 1-пакетный «Точный ШИМ» (software, BR=100%) по умолчанию + предкомпенсация регистра BR (hardware), парная очередь pendingElkArm + pendingPriorityFollowUp, deadband = 1, таймаут 500 мс, автореконнект
│       │   ├── LedProtocolCodec.java     # 1:1 порт цветовой математики v1.8.2: Deadzone-Offset (effectivePwm = floor + L*brScale*(255-floor) для активных, 0 для неактивных), смягчение гаммы на вишнёвой (B) и морковной (G) дугах, computeHardwarePrecompensated, 3-осевая спираль золотого сечения (gamut) + чистый круг (ring), OKLab Catmull-Rom сплайн, кодировщики ELK-BLEDOM / Triones / Zengge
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
│   │   ├── storage.ts               # Валидируемый localStorage v6 (ключ grisard_led_state_v1, turnOnFloorG/B, staticDimming='software', dynamicSpectrumMode, темп до 180 с)
│   │   └── updater.ts               # OTA-апдейтер (@capgo/capacitor-updater@9 + GitHub Pages + SHA-256, nativeSchema 1.8.2)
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

## 2. Ключевые архитектурные решения `v1.8.2` («Ореол»)

- **Физическая модель Deadzone-Offset для 20-метровой RGB-ленты (`ledCalibration.ts`, `LedProtocolCodec.java`, `BleManager.ts`, `NativeBleController.java`):**
  - На 20-метровой ленте `ELK-BLEDOM` красный диод (`Vf ≈ 1.9 В`) светится от ШИМ `1–3`, тогда как зелёный и синий (`Vf ≈ 3.1 В` + падение на линии) гаснут при эффективном ШИМ ниже `~10–14 / 255`.
  - Введена калибруемая физическая модель порога зажигания (`turnOnFloorG = 12`, `turnOnFloorB = 13`, диапазон `0..28`, `turnOnFloorR = 1`): для каждого активного канала вычисляется `effectivePwm_c = floor_c + L_c * br^1.12 * (255 - floor_c)`, а неактивные каналы остаются строго `0` (Чистый красный `(255, 0, 0)` всегда даёт `G = 0, B = 0`).
  - Смягчена гамма на **обеих** проблемных дугах — красно-вишнёво-карминной (`roseWeight` → `gammaB` до `1.22`) и красно-морковно-алой (`coralWeight` → `gammaG` до `1.38`, затухает к жёлтому, чтобы жёлтый не зеленил).
  - По умолчанию в статике включён 1-пакетный **«Точный ШИМ»** (`staticDimming: 'software'`, одноразовый arm `BR = 100%`, разрешение `1/255` без целочисленной обрезки `floor(ch * BR / 100)` внутри прошивки `ELK-BLEDOM`). Альтернативный режим **«Регистр BR»** (`staticDimming: 'hardware'`) использует математическую предкомпенсацию `computeHardwarePrecompensatedCommand` (`floor(sent * brUsed / 100) >= eff`).
  - В `DeviceSheet` добавлен компактный блок **«Порог зажигания (20 м)»** с ползунками `Зелёный (G)` и `Синий (B)` (`0..28`) и тремя 1-тап тестами (`Морковный 25%`, `Вишнёвый 35%`, `Кармин 5%`) для 5-секундной подгонки под конкретный блок питания и длину ленты.
- **Прокачанный «Весь RGB · Макс. цветов» (`dynamicEngine.ts`, `LedProtocolCodec.java`, `LedBackgroundService.java`, `AudioEngine.ts`, `DynamicPanel.tsx`):**
  - Внутри режима «Весь RGB» появились два подрежима:
    - **`Макс. цветов` (`gamut`, по умолчанию):** 3-осевая квазипериодическая спираль на золотом сечении ($\varphi \approx 1.61803398875$): непрерывный оттенок $H$ + несоизмеримая волна насыщенности на частоте $1/\varphi^2 \approx 0.381966$ (уход к пастелям, персику, лаванде, льду) + третья волна $1/\varphi^3 \approx 0.236068$ и микродыхание яркости $V \in [90..100\%]$ на $1/\varphi^4 \approx 0.145898$. Даёт > 2 500 уникальных калиброванных RGB-троек за 6 000 шагов с шагом 1 единица ШИМ (`AtomicRgbDeadband(1)`) и работает автономно в Java-фоне при выключенном экране.
    - **`Чистый круг` (`ring`):** классический 100%-насыщенный обход внешнего периметра `0°–360°`.
  - Темп витка расширен до **`5–180 с`**, в `DynamicPanel` добавлены переключатель подрежима и регулятор `Охват пастели` / `Насыщенность`, а в «Музыке» при наследовании `gamut` подрежим `Шаг` прыгает на золотой угол `137.508°` с модуляцией насыщенности.
- **Обновление нативной оболочки `v1.8.2`:**
  - Из-за обновлений в Java-ядре (`LedProtocolCodec`, `NativeBleController`, `LedBackgroundService`, `LedNativePrefs`, `NativeLedPlugin`) `minNativeVersion` поднят до **`"1.8.2"`** (`versionCode 10802`). После установки **`Oreol-v1.8.2.apk`** последующие веб-релизы `1.8.2+` доставляются по OTA внутри приложения.
