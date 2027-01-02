# Архитектура приложения «Ореол» v1.9.0

Авторское офлайн-приложение управления Bluetooth RGB-лентой **Grisard Electric 20 м** (и совместимыми BLE-контроллерами `ELK-BLEDOM` / `MELK` / `Triones` / `Zengge`) в эстетике **«Ореол»** (Nordic Tactile Lamp: локальная переменная гарнитура `Onest`, 6 авторских тем оформления, живой или 5 фиксированных акцентов, настраиваемый световой купол без `blur`, `264°` дуга яркости в 3 стилях вокруг `216px` калиброванного RGB-круга, прямые кнопки яркости `− / Питание / % цикл / +` в нижнем проёме дуги и намертво закреплённый нижний док) с **непрерывным Continuous State Morpher (`Шёлк`, OKLab `smootherstep` в JS и Java)**, **Музыкой под бит и вайб трека (двухконтурный Macro-Loudness Vibe + 50 Гц onset)**, **неубиваемым сохранением темпа Динамики при обрывах BLE** и **точной цветовой моделью `v1.8.5` («Ореол 20м`, `G=8 / B=9`, чистый красный `(R, 0, 0)`, красно-алый `G=11`)**.

> **Совместимость обновлений:** при обновлении до **«Ореол v1.9.0»** строго сохранены `applicationId = "app.grisard.led"`, ключ `localStorage` (`grisard_led_state_v1`, автомиграция `v8 → v9`), `SharedPreferences` (`grisard_led_native_v16`), побайтовая цветовая калибровка `v1.8.5` и ключ подписи APK, поэтому `v1.9.0` устанавливается поверх прошлых версий без потери настроек, калибровки, пресетов и расписаний.

---

## 1. Структура проекта

```text
grisard-led/
├── public/
│   └── icon.svg                     # Авторская векторная иконка «Ореол» (тёплый купол + тёмный сдвиг + светлое ядро)
├── android/                         # Нативный Android-проект (Capacitor 9, targetSdk 37, схема 1.9.0, versionCode 10900)
│   └── app/src/main/
│       ├── AndroidManifest.xml      # BLE API 31+ (neverForLocation), RECORD_AUDIO, FGS (connectedDevice|microphone|mediaProjection), POST_NOTIFICATIONS, WAKE_LOCK, SCHEDULE_EXACT_ALARM, RECEIVE_BOOT_COMPLETED, Quick Settings Tile
│       ├── java/app/grisard/led/
│       │   ├── MainActivity.java         # Регистрация NativeLedPlugin + SystemAudioPlugin, WebView RESOURCE_AUDIO_CAPTURE, удержание таймеров WebView пока активен LedBackgroundService
│       │   ├── NativeLedPlugin.java      # Единый Capacitor-мост к автономному Java-ядру (morphColor, morphPower, sendDragFrame, vibeDepth, customStripName, liveDynamic в getDiagnostics, turnOnFloorG/B, staticDimming, spectrumMode gamut/ring, безлимитная Динамика, Музыка, Циркад, Таймер, Расписания, QuickTile)
│       │   ├── LedBackgroundService.java # Автономное нативное ядро: единственный владелец BluetoothGatt, ~50 Гц аудио-захват (CHUNK_SAMPLES=768, MIN_AUDIO_EMIT_MS=20, Visualizer 48000 mHz) + 1:1 Java Vibe во всех 4 подрежимах, 33 Гц Динамика с 650/750 мс OKLab-кроссфейдом, bindServiceBleReconnectHook() (500 мс fade-in с сохранением dynStepSeconds даже без WebView), customStripName в уведомлении
│       │   ├── NativeBleController.java  # Нативный BluetoothGatt-контроллер: 33 Гц Java Continuous State Morpher (OKLab smootherstep для morphColor / morphPower + 38 мс EMA sendDragFrame), умный backoff реконнекта 1.2→2→3.5→5 с (до 24 попыток в стриме), прямой serviceReconnectHook, Adaptive Frame Pacing, 1-пакетный Точный ШИМ
│       │   ├── LedProtocolCodec.java     # 1:1 порт калибровки v1.8.5 (неизменна: Чистый красный G=0/B=0, Алый G=11, Морковный G=42/32/20, Вишнёвый B=25/15/10, Кармин, Свет над порогом G=8/B=9 + Dominance Lock) + smootherstep(t), 3-осевая спираль Весь RGB, OKLab Catmull-Rom
│       │   ├── NativeBeatDetector.java   # Нативный 1:1 порт двухконтурного DSP v1.9.0: macroRms (420/880 мс) vs trackLoudPeak (40 с спад, референс 0.62) -> vibeEnergy/vibeFactor + Positive Spectral Flux Onset
│       │   ├── LedNativePrefs.java       # SharedPreferences для автономной работы без WebView (dynamicStateJson, activeEngineMode, customStripName, последнее устройство, калибровка G=8/B=9, streamSmoothness, musicBackdrop, таймер, расписания, питание)
│       │   ├── LedAlarmScheduler.java    # Планировщик AlarmManager.setAlarmClock (пробивает Doze) + проверка canScheduleExactAlarms()
│       │   ├── LedAlarmReceiver.java     # BroadcastReceiver срабатывания ночных таймеров и расписаний
│       │   ├── LedBootReceiver.java      # Восстановление всех таймеров и расписаний после перезагрузки
│       │   ├── LedQuickTileService.java  # Плитка быстрых настроек «Ореол» в шторке Android
│       │   └── SystemAudioPlugin.java    # Обратная совместимость аудио-захвата
│       └── res/                     # Adaptive Icon «Ореол» (background + foreground + monochrome + mipmap PNG + ic_tile_led)
├── src/
│   ├── ble/                         # Изолированный от UI движок Bluetooth Low Energy
│   │   ├── types.ts                 # Типы протоколов, FloatRgb, TransitionSpeedMode (вкл. 'silk'), StreamSmoothnessMode, 8 стилей динамики
│   │   ├── nativeLed.ts             # Типизированный Capacitor-мост к NativeLedPlugin (v1.9.0: morphColor, morphPower, sendDragFrame, vibeDepth, customStripName, liveDynamic)
│   │   ├── channelOrder.ts          # Калибровка порядка каналов RGB/RBG/GRB/GBR/BRG/BGR
│   │   ├── ledCalibration.ts        # Неизменная калибровка v1.8.5 («Ореол 20м» G=8/B=9, Чистый красный (R,0,0), Алый G=11, Dominance Lock)
│   │   ├── colorTransition.ts       # Continuous State Morpher v1.9.0: smootherstep C²-кривая, 33 Гц шаг, режим «Шёлк» (950/480/800/1000 мс), trackLiveOutput, OKLab Catmull-Rom
│   │   ├── dynamicEngine.ts         # 8 алгоритмов (вкл. «Весь RGB»), безлимитные цвета, 750/650 мс OKLab-кроссфейд входа/смены эффекта + 500 мс fade-in при реконнекте без сброса темпа
│   │   ├── circadianEngine.ts       # Циркадные кривые «Засыпание» и «Рассвет»
│   │   ├── protocols.ts             # Автодетект GATT и кодировщики ELK-BLEDOM, Triones, Zengge + buildAtomicRgbPacket
│   │   ├── throttleQueue.ts         # Adaptive Frame Pacing очередь (EMA RTT, таймаут 520 мс) + приоритетный слот
│   │   ├── deadband.ts              # AtomicRgbDeadband (порог 1) и BrightnessDeadband
│   │   └── BleManager.ts            # Continuous State Morpher (sendPowerSmooth, sendColorSmooth, sendBrightnessSmooth, sendDragSmooth 38 мс EMA), backoff 1.2→2→3.5→5 с, защита активного стрима при реконнекте
│   ├── audio/                       # Изолированный DSP-движок музыкального режима
│   │   ├── types.ts                 # MusicSubMode, MusicBaseMode, MusicBackdrop, MusicTuningConfig (с vibeDepth 0..100, дефолт 70)
│   │   ├── systemAudio.ts           # 4-полосный микшер combineBandsForFocus
│   │   ├── beatDetector.ts          # Двухконтурный Vibe (macroRms vs 40-с trackLoudPeak) + Positive Spectral Flux Onset + адаптивный спад
│   │   ├── demoBeatSynth.ts         # 4-полосный тестовый генератор 124 BPM для веб-превью
│   │   └── AudioEngine.ts           # Музыка поверх унаследованного режима с учётом vibeFactor во всех 4 подрежимах + синхронизация vibeDepth в NativeLed
│   ├── data/
│   │   └── scenes.ts                # 4 сцены атмосферы (Кино, Фокус, Закат, Ночник 10%)
│   ├── storage/
│   │   ├── storage.ts               # Валидируемый localStorage v9 (6 тем themeId, 6 акцентов accentMode, domeIntensity, arcStyle, customStripName, showColorCode, startTab, lastDockTab, hapticLevel, vibeDepth, transitionSpeed='silk', полная сохранность калибровки v1.8.5)
│   │   └── updater.ts               # OTA-апдейтер (@capgo/capacitor-updater@9 + GitHub Pages + SHA-256, nativeSchema 1.9.0)
│   ├── design-system/
│   │   ├── ModalDialog.tsx          # Нативная шторка на <dialog> (closedby="any", allow-discrete, onBeforeClose, headerLeft, instantBody, 0 blur)
│   │   └── ToggleSwitch.tsx         # Тактильный переключатель (строго GPU transform)
│   ├── components/
│   │   ├── TopBar.tsx               # Шапка с поддержкой пользовательского имени ленты/комнаты, статуса связи, OTA, OLED, таймера/расписания и переключения темы
│   │   ├── LightStage.tsx           # Центральный узел «Ореол»: 216px RGB-круг, 264° дуга яркости в 3 стилях (6/9/12px), zero-render HEX/RGB код под названием, плавные 480 мс переходы для кнопок −/+/15-50-100%
│   │   ├── ModeRail.tsx             # Намертво закреплённый нижний pill-док со скользящим GPU-индикатором
│   │   ├── PrecisionSlider.tsx      # 120 Гц фейдер (zero-render в драге, GPU scaleX, touch-action: pan-y + 8px защита от скролла)
│   │   ├── ColorSwatches.tsx        # Воздушные свотчи-бусины + «+» + быстрые «Тёплый белый» и «Цвет по фото»
│   │   ├── DynamicPanel.tsx         # Полоса Динамики: 12-LED O(1) GPU превью, кнопка «Весь RGB», безлимитная цепочка цветов, пресеты, алгоритмы и «Студия»
│   │   ├── DynamicPreviewStrip.tsx  # 120 Гц превью из 12 фиксированных GPU-диодов O(1) с паузой во время анимаций шторок
│   │   ├── DynamicStudioSheet.tsx   # Конструктор Динамики: 8 алгоритмов, безлимитные цвета (2..∞), «Гармония», темп до 180 с
│   │   ├── MusicPanel.tsx           # Музыка: Пульс/Шаг/Разгон/Поток, источник звука, строка «База: ...» с 1-тап «Эффект», LightHorizonCanvas
│   │   ├── MusicTuningSheet.tsx     # Тюнинг музыки: Цветовая база, 3 пресета, 4 фокуса, Вайб громкости (0–100%), Резкость, Паузы, Плотность
│   │   ├── LightHorizonCanvas.tsx   # Кэшированный градиент + 24 мс троттлинг (0 отрисовки при document.hidden)
│   │   ├── ScenesPanel.tsx          # Сцены 2×2 + Циркад («Засыпание | Рассвет») + 1-тап «Моменты» комнаты
│   │   ├── PhotoPaletteSheet.tsx    # Офлайн «Цвет по фото» (k-means++ на Canvas)
│   │   ├── DeviceSheet.tsx          # Быстрый Drill-Down с изолированными React.memo-панелями и LRU-разгрузкой (0 Long Tasks, p95 = 16.8 ms под 4× CPU)
│   │   ├── DeviceAppearancePane.tsx # Раздел «Персонализация и Ореол»: 6 тем (3×2), 6 акцентов, Световой купол, Дуга яркости, Имя ленты, HEX/RGB, Стартовая вкладка, 3 уровня отклика, OTA
│   │   ├── TimerSheet.tsx           # Вкладки «Таймер | Расписание»: произвольное время, до 5 еженедельных расписаний
│   │   └── UpdateSheet.tsx          # Установка OTA в 1 тап или загрузка Oreol-v1.9.0.apk при обновлении нативного ядра
│   └── utils/
│       ├── colorDictionary.ts       # Словарь 158 уникальных живых русских названий цветов + плоские Float64Array таблицы OKLab
│       ├── colorMath.ts             # HSV/RGB/HEX, Kelvin 2200K–6500K, 6 палитр THEME_PALETTES, 6 режимов акцента, 3 уровня купола (0 blur)
│       ├── photoPalette.ts          # Офлайн k-means++ экстрактор 5 диодных оттенков
│       ├── timerMath.ts             # Интервалы, переход через полночь, 2-мин затухание
│       ├── scheduleMath.ts          # Еженедельные расписания
│       └── native.ts                # Capacitor StatusBar (6 тем), 3-уровневый Haptics (off/soft/crisp) и кнопка «Назад» Android
├── tests/
│   ├── ble-engine.test.ts           # Протоколы, каналы, атомарный поток, Adaptive Frame Pacing, приоритетный слот
│   ├── ledCalibration.test.ts       # Неизменные эталонные тесты v1.8.5 (Чистый красный (R,0,0), Алый G=11, Морковный, Вишнёвый, Кармин, Dominance Lock)
│   ├── colorTransition.test.ts      # OKLab smootherstep C², режим «Шёлк» (950/480/800/1000 мс), live tracking, snap, instant
│   └── beat-engine.test.ts          # 10-мин стресс-тест DSP, Вайб громкости + Onset, неубиваемый реконнект Динамики (сохранение stepSeconds), миграция storage v8→v9, словарь 158 цветов, «Весь RGB», OTA v1.9.0
└── .github/workflows/
    ├── deploy.yml                   # Выкладка GitHub Pages + OTA-канал ota/manifest.json (minNativeVersion 1.9.0, Oreol-v1.9.0.apk)
    └── build-android-apk.yml        # Сборка подписанного Release APK Oreol-v1.9.0.apk (v1+v2+v3 + zipalign + aapt2 + GitHub Release)
```

---

## 2. Ключевые архитектурные решения `v1.9.0` («Ореол»)

- **Непрерывный Continuous State Morpher и режим «Шёлк» (`colorTransition.ts`, `BleManager.ts`, `NativeBleController.java`, `dynamicEngine.ts`):**
  - Вся лента в JS и нативной Java отслеживает реальное физическое выходное состояние `lastOutputRgbFloat` + `lastOutputBrightnessFloat`. Любое дискретное переключение (свотчи, тапы по кругу, кнопки яркости `− / + / 15-50-100%`, «Тёплый белый», смена сцен, вход/выход из Динамики и Музыки, включение/выключение питания) стартует строго от фактического текущего света через C²-кривую **`smootherstep(t) = t³(t(6t − 15) + 10)`** в пространстве **OKLab** на 33 Гц (`30 мс`, `deadband = 1`).
  - Режим **`Шёлк` (`silk`)** стал стандартом по умолчанию (цвет/сцена `950 мс`, кнопки яркости `480 мс`, мягкое включение `800 мс`, плавное выключение в `0` за `1000 мс`), при живом драге пальцем работает 38 мс EMA-фильтр. Переключение эффектов в Динамике также идёт через 650/750 мс OKLab-кроссфейд.
- **Музыка «под бит и вайб трека» (`beatDetector.ts`, `NativeBeatDetector.java`, `AudioEngine.ts`, `LedBackgroundService.java`, `MusicTuningSheet.tsx`):**
  - Введён независимый двухконтурный **Macro-Loudness Vibe**: быстрая огибающая громкости `macroRms` (`420 мс` атака / `880 мс` спад) сопоставляется с долгой памятью пика трека `trackLoudPeak` (**`40 000 мс` спад**, минимальный референс `0.62`), формируя `vibeFactor = 1 − vibeDepth · (1 − (0.18 + 0.82 · vibeEnergy^1.35))` (регулятор **«Вайб громкости»** `0–100%`, по умолчанию `70%`). Тихие куплеты и ямы остаются мягкими (`< 55%` яркости) и спокойными, а громкие дропы раскрываются до `100%`.
  - Добавлена детекция переднего фронта удара (**Positive Spectral Flux Onset**) и ускорен нативный аудио-захват Android до ~50 Гц (`CHUNK_SAMPLES = 768`, `MIN_AUDIO_EMIT_MS = 20 мс`, `Visualizer` `48000 mHz`).
- **Неубиваемое сохранение темпа и активной Динамики при потере BLE (`BleManager.ts`, `dynamicEngine.ts`, `NativeBleController.java`, `LedBackgroundService.java`, `LedNativePrefs.java`):**
  - Полный снимок Динамики (`colors`, `style`, `spectrumMode`, `stepSeconds`, `depth`, `brightness`, `label`) и активный движок персистятся в `LedNativePrefs` и `localStorage`.
  - При обрыве BLE активная Динамика и её `stepSeconds` **не сбрасываются**; умный backoff `1.2 → 2 → 3.5 → 5 с` (до 24 попыток в стриме) восстанавливает соединение через прямой `serviceReconnectHook` даже при выгруженном WebView, возвращает `power(true)` без перезаписи статическим цветом и плавно продолжает тот же эффект с `500 мс` fade-in.
- **Персонализация «Ореол» и 120 Гц Drill-Down (`DeviceAppearancePane.tsx`, `DeviceSheet.tsx`, `colorMath.ts`, `LightStage.tsx`, `TopBar.tsx`):**
  - 6 авторских тем (*Обсидиан, Керамика, Ночной OLED, Графит, Полночь, Тёплый шёлк*), 6 акцентов (*Живой + Янтарь/Лёд/Нефрит/Роза/Моно*), 3 уровня купола без `blur`, 3 стиля дуги яркости (`6/9/12 px`), пользовательское имя ленты в шапке и уведомлении Android, zero-render HEX/RGB-код, выбор стартовой вкладки и 3 уровня тактильного отклика (*Выкл / Мягкая / Чёткая*).
  - Изолированные `React.memo`-панели с LRU-разгрузкой и отказ от наследуемого `visibility` на `.drill-pane` обеспечивают **`0` Long Tasks** и **`p95 = 16.8 ms` (`maxFrame = 17.2 ms`)** даже под `4× CPU throttling`.
- **Обновление нативной оболочки `v1.9.0`:**
  - Из-за обновления Java-ядра (`NativeBleController`, `NativeBeatDetector`, `LedBackgroundService`, `LedNativePrefs`, `NativeLedPlugin`) поднят `minNativeVersion: "1.9.0"` (`versionCode 10900`). После установки **`Oreol-v1.9.0.apk`** последующие веб-релизы `1.9.0+` доставляются по OTA внутри приложения.
