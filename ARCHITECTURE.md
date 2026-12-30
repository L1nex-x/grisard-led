# Архитектура приложения «Ореол» v1.8.0

Авторское офлайн-приложение управления Bluetooth RGB-лентой **Grisard Electric 20 м** (и совместимыми BLE-контроллерами `ELK-BLEDOM` / `MELK` / `Triones` / `Zengge`) в эстетике **«Ореол»** (Nordic Tactile Lamp: локальная переменная гарнитура `Onest`, живой световой купол без `blur`, `264°` тактильная дуга яркости вокруг `216px` калиброванного RGB-круга, круглая клавиша питания + `%` в нижнем проёме дуги, воздушные свотчи-бусины и плавающий нижний док) с **автономным нативным Java-ядром Android**, **хроматической защитой низкой яркости**, **словарем 158 живых русских названий цветов (OKLab)** и **бесшовным режимом «Весь RGB»**.

> **Совместимость обновлений:** при ребрендинге в **«Ореол»** строго сохранены `applicationId = "app.grisard.led"`, ключ `localStorage` (`grisard_led_state_v1`), `SharedPreferences` (`grisard_led_native_v16`) и ключ подписи APK, поэтому `v1.8.0` обновляется поверх `v1.7.0` без потери настроек, калибровки, пресетов и расписаний.

---

## 1. Структура проекта

```text
grisard-led/
├── public/
│   └── icon.svg                     # Авторская векторная иконка «Ореол» (тёплый купол + тёмный сдвиг + светлое ядро)
├── android/                         # Нативный Android-проект (Capacitor 9, targetSdk 37, схема 1.8.0, versionCode 10800)
│   └── app/src/main/
│       ├── AndroidManifest.xml      # BLE API 31+ (neverForLocation), RECORD_AUDIO, FGS (connectedDevice|microphone|mediaProjection), POST_NOTIFICATIONS, WAKE_LOCK, SCHEDULE_EXACT_ALARM, RECEIVE_BOOT_COMPLETED, Quick Settings Tile
│       ├── java/app/grisard/led/
│       │   ├── MainActivity.java         # Регистрация NativeLedPlugin + SystemAudioPlugin, WebView RESOURCE_AUDIO_CAPTURE, удержание таймеров WebView пока активен LedBackgroundService
│       │   ├── NativeLedPlugin.java      # Единый Capacitor-мост к автономному Java-ядру (атомарный RGB, streamSmoothness, адаптивный интервал BLE, «Весь RGB» spectrum до 120 с, Audio поверх Динамики/Сцен/Весь RGB, безлимитная Динамика, Циркад, Таймер, Расписания, Exact Alarms, QuickTile)
│       │   ├── LedBackgroundService.java # Автономное нативное ядро: единственный владелец BluetoothGatt, ~33 Гц (30 мс) тикер безлимитной Динамики и «Весь RGB» (цикл 5–120 с), автономная Java-музыка поверх унаследованного режима (включая «Весь RGB» и +30° Шаг), Циркад, ночные будильники, QuickTile, PARTIAL_WAKE_LOCK, уведомления «Ореол»
│       │   ├── NativeBleController.java  # Нативный BluetoothGatt-контроллер: Adaptive Frame Pacing (20/30/Макс 28..54 мс по RTT), 1-пакетный атомарный RGB×яркость стрим, автоматическое переключение статики <28% в атомарный режим (защита от вырождения в красный), deadband = 1, приоритетный слот, таймаут 500 мс, автореконнект
│       │   ├── LedProtocolCodec.java     # 1:1 порт цветовой математики: C∞-периодический спектр, Chromaticity-Locked Low-End Scaling (адаптивная гамма + порог зажигания R/G/B по raw maxIn * 0.08), замкнутый OKLab Catmull-Rom сплайн, режим "spectrum" (360° без шва), кодировщики ELK-BLEDOM / Triones / Zengge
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

## 2. Ключевые архитектурные решения `v1.8.0` («Ореол»)

- **Дизайн-система «Ореол» (`Onest` + Living Dome + `264°` Arc):**
  - Верхний живой световой купол `.oreol-dome-layer` (фиксированная высота `260px`, чистый CSS `radial-gradient`, строго `0` `blur` и `0` `backdrop-filter`) окрашивает атмосферу экрана в оттенок ленты и изолирован в свой GPU-слой.
  - Вокруг `216px` калиброванного RGB-круга проходит `264°` дуга яркости (`R = 144`, зазор `19px` + жёсткое радиально-угловое разделение hit-test с `pointer-capture`), а в нижнем `96°` проёме дуги расположена круглая кнопка питания с индикацией процентов и быстрым переключением `15 / 50 / 100%`.
  - Маркер цветового круга полностью симметричен по всем `360°`: одинаковый вылет `15.2px` как в верхней точке `0°`, так и в нижней `180°`, при свободном зазоре `17.8px` до кнопки питания.
- **Бесшовный спектр `330° ↔ 0° ↔ 15°` ($C^\infty$-периодичность):**
  - Старая кусочно-линейная деформация оттенков заменена гладкой гармонической функцией $H(\theta) = \theta - 22\sin(\theta) - 5\sin(2\theta) \pmod{360^\circ}$ с точным обратным методом Ньютона (`hueToWarpedAngle`) и плотной 120-шаговой синхронизацией градиента. Переход от малинового и розового к красному абсолютно плавный без скачков в JS и Java.
- **Хроматическая защита низкой яркости (`<28%`):**
  - На дешёвых контроллерах `ELK-BLEDOM` при аппаратной яркости `<20%` ослабленные зелёный и синий диоды гаснут раньше красного, из-за чего розовый, оранжевый, сиреневый и бирюзовый вырождаются в чистый красный.
  - В `ledCalibration.ts` и `LedProtocolCodec.java` реализован единый алгоритм **Chromaticity-Locked Low-End Scaling**: ниже `30%` яркости гамма плавно смягчается (`2.15 → 1.32`), активные каналы определяются по исходному `maxIn * 0.08`, и при падении младшего активного канала ниже физического порога зажигания диода (`R=2.0, G=3.5, B=3.5`) все активные каналы пропорционально поднимаются с сохранением точного отношения `R:G:B`.
  - В `BleManager.ts` и `NativeBleController.java` даже статический цвет ниже `28%` автоматически переводится на атомарный 1-пакетный тракт при 100% аппаратном ШИМ контроллера (а при возврате `>=28%` аппаратная яркость корректно восстанавливается).
- **Словарь 158 живых русских оттенков (`colorDictionary.ts`):**
  - Предвычисленные плоские `Float64Array` таблицы в перцептивном пространстве **OKLab** позволяют мгновенно (за `<0.02 мс`, `0` аллокаций на драге) определять точное русское название любого цвета («Фламинго», «Закатный персик», «Шалфей», «Электрик», «Тёплая свеча 2200K» и т.д.).
- **Режим «Весь RGB» (`spectrum`):**
  - Отдельная 1-тап вкладка прямо под кругом (и пресет в Динамике) запускает непрерывный `360°` супер-плавный перелив по всему калиброванному RGB-спектру с настройкой полного цикла (`5–120 с`) и насыщенности (`25–100%`). Работает автономно в нативном Java-фоне (`LedBackgroundService.java`) и бесшовно наследуется в Музыке (`Пульс`, `Шаг +30°`, `Разгон`, `Поток`).
- **Обновление нативной оболочки `v1.8.0`:**
  - Из-за обновления Java-кодека (`LedProtocolCodec`), BLE-контроллера (`NativeBleController`), фонового сервиса (`LedBackgroundService`), иконок и названия приложения `minNativeVersion` поднят до **`"1.8.0"`** (`versionCode 10800`). После установки **`Oreol-v1.8.0.apk`** дальнейшие веб-обновления `1.8.x` доставляются по OTA внутри приложения.
