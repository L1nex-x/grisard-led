# Архитектура приложения Grisard LED v1.7.0

Авторское офлайн-приложение управления Bluetooth RGB-лентой **Grisard Electric 20 м** (и совместимыми BLE-контроллерами) в эстетике **«Monolith Dial»** (Bang & Olufsen Beoremote Halo × Leica × Braun) с **автономным нативным Java-ядром Android** (высокочастотный атомарный BLE-стрим 20–35 Гц + Adaptive Frame Pacing + Audio DSP поверх любого активного режима + безлимитная 7-алгоритмовая Динамика + ночные таймеры и расписания через `AlarmManager.setAlarmClock`), **120 Гц GPU-хореографией** и **Студией Динамики**.

---

## 1. Структура проекта

```text
grisard-led/
├── android/                         # Нативный Android-проект (Capacitor 9, targetSdk 37, схема 1.7.0, versionCode 10700+)
│   └── app/src/main/
│       ├── AndroidManifest.xml      # BLE API 31+ (neverForLocation), RECORD_AUDIO, FGS (connectedDevice|microphone|mediaProjection), POST_NOTIFICATIONS, WAKE_LOCK, SCHEDULE_EXACT_ALARM, RECEIVE_BOOT_COMPLETED, Quick Settings Tile
│       ├── java/app/grisard/led/
│       │   ├── MainActivity.java         # Регистрация NativeLedPlugin + SystemAudioPlugin, WebView RESOURCE_AUDIO_CAPTURE, удержание таймеров WebView пока активен LedBackgroundService
│       │   ├── NativeLedPlugin.java      # Единый Capacitor-плагин моста к автономному Java-ядру (атомарный RGB, streamSmoothness, адаптивный интервал BLE, Audio поверх Динамики/Сцен, безлимитная Динамика, Циркад, Таймер, Расписания, Exact Alarms, QuickTile)
│       │   ├── LedBackgroundService.java # Автономное нативное ядро: единственный владелец BluetoothGatt, ~33 Гц (30 мс) тикер безлимитной Динамики, автономная Java-музыка поверх унаследованной Динамики или Сцены (Пульс / Шаг 170 мс OKLab / Разгон / Поток, 28 мс Audio emit, Visualizer 32 Гц), Циркад, ночные будильники (6 попыток реконнекта + 2-мин затухание + 3× power:false), QuickTile, PARTIAL_WAKE_LOCK
│       │   ├── NativeBleController.java  # Нативный BluetoothGatt-контроллер: Adaptive Frame Pacing (20 Гц / 30 Гц / Макс 28..54 мс по RTT), 1-пакетный атомарный RGB×яркость стрим с ELK-BLEDOM full-scale arming, deadband = 1, приоритетный слот, таймаут 500 мс, автореконнект
│       │   ├── LedProtocolCodec.java     # Нативный кодировщик ELK-BLEDOM / Triones / Zengge (вкл. buildAtomicRgbPacket), float-точность калибровки Grisard/2835/RAW, гладкая toe-кривая нижнего ШИМ (без скачка 0→14), замкнутый OKLab Catmull-Rom сплайн, безлимитная Динамика (темп до 30 с)
│       │   ├── NativeBeatDetector.java   # Нативный 1:1 порт Rolling Peak/Valley DSP-детектора (Бит/Баланс/Голос/Спектр, 0 привыкания)
│       │   ├── LedNativePrefs.java       # SharedPreferences для автономной работы без WebView (последнее устройство, калибровка, streamSmoothness, musicBackdrop, таймер, расписания, статус питания)
│       │   ├── LedAlarmScheduler.java    # Планировщик AlarmManager.setAlarmClock (пробивает Doze) + проверка canScheduleExactAlarms() + вычисление следующего дня недели
│       │   ├── LedAlarmReceiver.java     # BroadcastReceiver срабатывания ночных таймеров и расписаний (будит LedBackgroundService под WakeLock)
│       │   ├── LedBootReceiver.java      # Восстановление всех таймеров и расписаний после перезагрузки Android (BOOT_COMPLETED / MY_PACKAGE_REPLACED)
│       │   ├── LedQuickTileService.java  # Плитка быстрых настроек в шторке Android (вкл/выкл ленты в 1 тап без открытия приложения)
│       │   └── SystemAudioPlugin.java    # Обратная совместимость аудио-захвата (без сброса сервиса при уничтожении WebView)
│       └── res/
│           ├── drawable/ic_tile_led.xml  # Векторная иконка плитки быстрых настроек
│           └── values/styles.xml         # Тёмный фон запуска без белой вспышки
├── src/
│   ├── ble/                         # Изолированный от UI движок Bluetooth Low Energy
│   │   ├── types.ts                 # Типы протоколов, FloatRgb, StreamSmoothnessMode, адаптивный интервал BLE, 7 алгоритмов динамики
│   │   ├── nativeLed.ts             # Типизированный Capacitor-мост к NativeLedPlugin (v1.7.0)
│   │   ├── channelOrder.ts          # Калибровка порядка каналов RGB/RBG/GRB/GBR/BRG/BGR
│   │   ├── ledCalibration.ts        # Float-калибровка Grisard RGB, гладкая toe-кривая нижнего ШИМ, calibrateAtomicStreamBytes (RGB×яркость в double до финального байта), getStreamPacingBounds
│   │   ├── colorTransition.ts       # Замкнутый OKLab Catmull-Rom сплайн (sampleOklabCatmullRomFloat), interpolateOklabFloat, плавные переходы (600/240 мс, шаг 32 мс), мягкое вкл/выкл 420 мс
│   │   ├── dynamicEngine.ts         # 7 алгоритмов (Перелив на OKLab Catmull-Rom, Дыхание, Пульс, Огонь, Искра, Смена, Строб), 2..∞ цветов без лимита, темп до 30 с, appendHarmonicSteps, 32 мс тикер
│   │   ├── circadianEngine.ts       # Циркадные кривые «Засыпание» и «Рассвет»
│   │   ├── protocols.ts             # Автодетект GATT UUID/имени и кодировщики ELK-BLEDOM, Triones, Zengge + buildAtomicRgbPacket
│   │   ├── throttleQueue.ts         # Adaptive Frame Pacing очередь (EMA RTT-замер, откат при задержках и восстановление, таймаут 520 мс) + раздельные слоты pendingPriority и pending
│   │   ├── deadband.ts              # AtomicRgbDeadband (порог 1 на откалиброванных байтах, всегда пропускает 0,0,0) и BrightnessDeadband
│   │   └── BleManager.ts            # Атомарный 1-пакетный поток (ELK full-scale arm/disarm), делегирование в NativeLed на Android, sendMusicAtomicFrame и sendMusicColorImmediate
│   ├── audio/                       # Изолированный DSP-движок музыкального режима
│   │   ├── types.ts                 # MusicSubMode (pulse/rhythm/boost/flow), MusicBaseMode (inherit/color/dynamic), MusicBackdrop, MusicTuningConfig
│   │   ├── systemAudio.ts           # 4-полосный микшер combineBandsForFocus и веб/мост типы
│   │   ├── beatDetector.ts          # Самоадаптирующийся Rolling Peak/Valley DSP (0 привыкания на плотном басе)
│   │   ├── demoBeatSynth.ts         # 4-полосный тестовый генератор 124 BPM для веб-превью
│   │   └── AudioEngine.ts           # Музыка поверх унаследованного режима (static/scene/dynamic 2..∞ цв.), 4 реакции (Пульс, Шаг 170 мс OKLab, Разгон фазы, Поток), атомарные кадры, делегирование в NativeLed, синхронный setBaseColorImmediate
│   ├── data/
│   │   └── scenes.ts                # 4 сцены атмосферы (Кино, Фокус, Закат, Ночник 10%)
│   ├── storage/
│   │   ├── storage.ts               # Валидируемый localStorage v5 (без лимита 10 цветов, темп до 30 с, streamSmoothness, musicBaseMode, musicBackdrop)
│   │   └── updater.ts               # OTA-апдейтер (@capgo/capacitor-updater@9 + GitHub Pages + SHA-256, nativeSchema 1.7.0)
│   ├── design-system/
│   │   ├── ModalDialog.tsx          # Нативная шторка на <dialog> (closedby="any", allow-discrete, 0 blur, отложенный unmount и 0 Long Tasks на закрытии)
│   │   └── ToggleSwitch.tsx         # Тактильный переключатель (строго GPU transform)
│   ├── components/
│   │   ├── TopBar.tsx               # Статус ленты, OTA, OLED, единый бейдж активных процессов (таймер / расписание / фоновая музыка), тема
│   │   ├── LightStage.tsx           # 120 Гц пружинный прицел (0 мс в драге, 190 мс на тапе), быстрые прыжки яркости 15/50/100%, быстрый тёплый белый 2700K
│   │   ├── ModeRail.tsx             # Линейка режимов с единым GPU-скользящим индикатором translate3d
│   │   ├── PowerKey.tsx             # Нижняя аппаратная клавиша питания с LED-индикатором
│   │   ├── PrecisionSlider.tsx      # Студийный 120 Гц фейдер (zero-render в драге, GPU scaleX)
│   │   ├── ColorSwatches.tsx        # 8 крупных свотчей + «+ В избранное | По фото»
│   │   ├── DynamicPanel.tsx         # Главная полоса Динамики: 12-LED O(1) GPU превью, безлимитная цепочка цветов, 6 шаблонов + библиотека, 7 алгоритмов, темп до 30 с
│   │   ├── DynamicPreviewStrip.tsx  # 120 Гц превью из 12 фиксированных GPU-диодов O(1) для любого числа цветов (2..∞)
│   │   ├── DynamicStudioSheet.tsx   # Полноценный конструктор Динамики: 7 алгоритмов, безлимитная сетка цветов (2..∞), «Гармония», «+4 оттенка», «Из свотчей», «До 2», темп до 30 с, открывается и из Музыки
│   │   ├── MusicPanel.tsx           # Музыка: Пульс/Шаг/Разгон/Поток, компактный выбор источника, строка «База: ...» с возвратом в 1 тап и кнопкой «Эффект», LightHorizonCanvas, Чувствительность, Баланс
│   │   ├── MusicTuningSheet.tsx     # Тюнинг музыки: Цветовая база (Текущий режим / Свой цвет / Эффект), 3 пресета, 4 частотных фокуса, Резкость, Паузы, Плотность
│   │   ├── LightHorizonCanvas.tsx   # Кэшированный градиент + 24 мс троттлинг (0 отрисовки при document.hidden)
│   │   ├── ScenesPanel.tsx          # Сцены 2×2 + Циркад («Засыпание | Рассвет») + 1-тап «Моменты» комнаты
│   │   ├── PhotoPaletteSheet.tsx    # Офлайн «Цвет по фото» (k-means++ на Canvas)
│   │   ├── DeviceSheet.tsx          # BLE-ядро (RSSI), калибровка Grisard, Плавность потока (20 Гц / 30 Гц / Макс + живой интервал мс), фоновая работа, батарея, точные будильники Doze, OTA
│   │   ├── TimerSheet.tsx           # Вкладки «Таймер | Расписание»: произвольное время, до 5 еженедельных расписаний, подсказка Exact Alarms
│   │   └── UpdateSheet.tsx          # Установка OTA в 1 тап или загрузка APK при обновлении нативного ядра
│   └── utils/
│       ├── colorMath.ts             # HSV/RGB/HEX, Kelvin 2200K–6500K, OKLCH-гармонизация и Living Ambient OKLab фон
│       ├── photoPalette.ts          # Офлайн k-means++ экстрактор 5 диодных оттенков
│       ├── timerMath.ts             # Интервалы, переход через полночь, 2-мин затухание
│       ├── scheduleMath.ts          # Еженедельные расписания (daysMask, поиск ближайшего срабатывания, форматирование)
│       └── native.ts                # Capacitor StatusBar, Haptics и кнопка «Назад» Android
├── tests/
│   ├── ble-engine.test.ts           # Протоколы, каналы, атомарный 1-пакетный поток, плавная toe-кривая + AtomicRgbDeadband(1), Adaptive Frame Pacing (откат и возврат), приоритетный слот, запрет readRssi в стриме
│   ├── ledCalibration.test.ts       # Калибровка Grisard RGB / 2835 / RAW, PWM floor и warp-круга
│   ├── colorTransition.test.ts      # Плавный OKLab crossfade, замкнутый OKLab Catmull-Rom сплайн (непрерывность на узлах), snap и instant
│   └── beat-engine.test.ts          # 10-мин стресс-тест DSP, безлимитные цепочки 15/25/50 цветов и localStorage roundtrip, наследование 14-цветной Динамики в Музыке (4 режима + 5/5 RGB-круг + возврат базы), расписания, OTA v1.7.0
└── .github/workflows/
    ├── deploy.yml                   # Выкладка GitHub Pages + OTA-канал ota/manifest.json (minNativeVersion 1.7.0)
    └── build-android-apk.yml        # Сборка подписанного Release APK (v1+v2+v3 + zipalign + aapt2 + GitHub Release)
```

---

## 2. Ключевые архитектурные решения `v1.7.0`

- **«Жидкая» плавность перелива до аппаратного предела BLE (`NativeBleController.java` + `LedProtocolCodec.java` + `BleManager.ts`):**
  1. **Атомарный 1-пакетный поток (`RGB × яркость`):** во время Динамики, Музыки и плавных переходов контроллер больше не получает два отдельных пакета (`цвет` + `яркость`). Аппаратная яркость `ELK-BLEDOM` выставляется в `100%` один раз при старте потока (`armElkFullScaleForAtomicStream`), после чего каждый кадр несёт предварительно масштабированный и откалиброванный RGB в **одном** BLE-пакете. Это удваивает фактический FPS и устраняет двойное моргание на кадр.
  2. **Adaptive Frame Pacing (`20 Гц` / `30 Гц` / `Макс до ~35 Гц`):** `BleThrottleQueue` (JS) и `NativeBleController` (Java) замеряют реальную длительность GATT-записей (`EMA RTT`): при быстрых ответах держат `28–32 мс`, при задержках мягко откатываются до `52–54 мс` без обрыва связи, а после стабилизации плавно возвращают максимум. Режим выбирается в `DeviceSheet` («Плавность потока»).
  3. **Непрерывная математика цвета без ступенек:** `Перелив` переведён с линейного `lerp` на замкнутый **OKLab Catmull-Rom сплайн** (равномерная перцептивная скорость без пауз на узловых цветах); расчёт идёт в `double`/`float` до самого выходного байта; нижняя зона ШИМ использует гладкую toe-кривую без скачка `0 → 14`; `AtomicRgbDeadband(1)` пропускает каждый реально изменившийся шаг байта.
- **Полное снятие лимита в 10 цветов (`2..∞`):** удалены все обрезки на уровне `storage.ts`, `dynamicEngine.ts`, `App.tsx`, `DynamicStudioSheet.tsx`, `NativeLedPlugin.java`, `LedProtocolCodec.java` и `LedBackgroundService.java`. Сетка цветов в Студии прокручивается с фиксированной высотой, превью `DynamicPreviewStrip` всегда рендерит ровно 12 GPU-диодов за `O(1)` вне зависимости от того, задано ли 2, 19 или 50 оттенков, а темп шага расширен до **`30 с`**.
- **Музыка поверх активного режима и кастомизация базы (JS + автономный Java-сервис):** при переходе на вкладку «Музыка» фиксируется `MusicBackdrop` (статический цвет, сцена или запущенная безлимитная Динамика). Доступны 3 источника базы (`Текущий режим`, `Свой цвет`, `Эффект` с переходом прямо в Студию) и 4 реакции (`Пульс`, `Шаг` с мягким 170 мс OKLab-переходом по цепочке, `Разгон` скорости эффекта от ритма, `Поток`). Тап по RGB-кругу мгновенно и предсказуемо фиксирует цвет (5/5), а клик по строке «База» в 1 тап возвращает унаследованный эффект. Всё выполняется нативно внутри `LedBackgroundService.java` при свёрнутом приложении и погашенном экране.
- **120 Гц GPU-хореография (`0` Long Tasks при `4× CPU`):** все переходы ограничены `transform` и `opacity`, шторки монтируются поэтапно сверху вниз (`content-visibility: auto`, 0 сдвига лэйаута, 0 Long Tasks на `4× CPU` во всех сценариях).
- **Обновление нативной оболочки `v1.7.0`:** так как обновлены Java-ядро (`NativeBleController`, `LedProtocolCodec`, `LedBackgroundService`, `NativeLedPlugin`, `LedNativePrefs`) и нативный протокол, `minNativeVersion` поднят до **`"1.7.0"`** (`versionCode 10700`). После установки **`Grisard-LED-v1.7.0.apk`** последующие веб-апдейты `1.7.x` снова доставляются по OTA внутри приложения.
