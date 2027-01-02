# Архитектура приложения «Ореол» v1.9.1

Авторское офлайн-приложение управления Bluetooth RGB-лентой **Grisard Electric 20 м** (и совместимыми BLE-контроллерами `ELK-BLEDOM` / `MELK` / `Triones` / `Zengge`) в эстетике **«Ореол»** (Nordic Tactile Lamp: локальная переменная гарнитура `Onest`, 6 авторских тем оформления, живой или 5 фиксированных акцентов, настраиваемый световой купол без `blur`, `264°` дуга яркости в 3 стилях вокруг `216px` калиброванного RGB-круга, прямые кнопки яркости `− / Питание / % цикл / +` в нижнем проёме дуги и намертво закреплённый нижний док) с **«масляным» 50 Гц PWM-Space Morpher под постоянным `CONNECTION_PRIORITY_HIGH` (`11.25–15 мс`, 0 рывков `0 → 8/9` и квадратичная Безье-дуга для противоположных оттенков)**, **автономным аппаратным режимом «Без BT (чип)» внутри «Весь RGB» (ELK-BLEDOM `0x87`/`0x88`/`0x8C`, продолжает крутиться в чипе ленты после выключения Bluetooth)**, **непрерывным ходом фазы RGB-круга при отключённом Bluetooth**, **Музыкой под бит и вайб трека (двухконтурный Macro-Loudness Vibe + 50 Гц onset)** и **неизменной точной цветовой моделью `v1.8.5` («Ореол 20м`, `G=8 / B=9`, чистый красный `(R, 0, 0)`, красно-алый `G=11`)**.

> **Совместимость обновлений:** при обновлении до **«Ореол v1.9.1»** строго сохранены `applicationId = "app.grisard.led"`, ключ `localStorage` (`grisard_led_state_v1`, `schemaVersion: 9`), `SharedPreferences` (`grisard_led_native_v16`), побайтовая цветовая калибровка `v1.8.5` и ключ подписи APK, поэтому `v1.9.1` устанавливается поверх прошлых версий без потери настроек, калибровки, пресетов и расписаний.

---

## 1. Структура проекта

```text
grisard-led/
├── public/
│   └── icon.svg                     # Авторская векторная иконка «Ореол» (тёплый купол + тёмный сдвиг + светлое ядро)
├── android/                         # Нативный Android-проект (Capacitor 9, targetSdk 37, схема 1.9.1, versionCode 10901)
│   └── app/src/main/
│       ├── AndroidManifest.xml      # BLE API 31+ (neverForLocation), RECORD_AUDIO, FGS (connectedDevice|microphone|mediaProjection), POST_NOTIFICATIONS, WAKE_LOCK, SCHEDULE_EXACT_ALARM, RECEIVE_BOOT_COMPLETED, Quick Settings Tile
│       ├── java/app/grisard/led/
│       │   ├── MainActivity.java         # Регистрация NativeLedPlugin + SystemAudioPlugin, WebView RESOURCE_AUDIO_CAPTURE, удержание таймеров WebView пока активен LedBackgroundService
│       │   ├── NativeLedPlugin.java      # Единый Capacitor-мост к автономному Java-ядру (morphColor, morphPower, sendDragFrame, sendChipSpectrum, updateChipSpeed, updateChipBrightness, chipStyle, spectrumMode gamut/ring/chip, vibeDepth, customStripName, liveDynamic, безлимитная Динамика, Музыка, Циркад, Таймер, Расписания, QuickTile)
│       │   ├── LedBackgroundService.java # Автономное нативное ядро: единственный владелец BluetoothGatt, ~50 Гц аудио-захват + 1:1 Java Vibe, 50 Гц Динамика с PWM-space кроссфейдом (0 рывков 0→8/9), подрежим «Без BT (чип)» (0 RGB-стрим пакетов + визуальный тикер 160 мс), непрерывный ход фазы при выключенном BT и 400 мс PWM fade-in при обратном подключении без сброса темпа
│       │   ├── NativeBleController.java  # Нативный BluetoothGatt-контроллер: постоянный CONNECTION_PRIORITY_HIGH (11.25–15 мс), FIFO priorityQueue (Brightness → Speed → Mode), 50 Гц PWM-Space Morpher (квадратичная Безье-дуга + 26 мс PWM EMA драг), защита chipModeActive, Adaptive Frame Pacing (18–46 мс), 1-пакетный Точный ШИМ
│       │   ├── LedProtocolCodec.java     # 1:1 порт калибровки v1.8.5 (неизменна: Чистый красный G=0/B=0, Алый G=11, Морковный G=42/32/20, Вишнёвый B=25/15/10, Кармин, Свет над порогом G=8/B=9 + Dominance Lock) + calibrateAtomicStreamFloat, computePwmBezierControl, samplePwmMorphPoint, buildChipSpectrumModePacket (0x87/0x88/0x8C), stepSecondsToChipSpeed
│       │   ├── NativeBeatDetector.java   # Нативный 1:1 порт двухконтурного DSP: macroRms (420/880 мс) vs trackLoudPeak (40 с спад, референс 0.62) -> vibeEnergy/vibeFactor + Positive Spectral Flux Onset
│       │   ├── LedNativePrefs.java       # SharedPreferences для автономной работы без WebView (dynamicStateJson вкл. chipStyle, activeEngineMode, customStripName, последнее устройство, калибровка G=8/B=9, streamSmoothness, musicBackdrop, таймер, расписания, питание)
│       │   ├── LedAlarmScheduler.java    # Планировщик AlarmManager.setAlarmClock (пробивает Doze) + проверка canScheduleExactAlarms()
│       │   ├── LedAlarmReceiver.java     # BroadcastReceiver срабатывания ночных таймеров и расписаний
│       │   ├── LedBootReceiver.java      # Восстановление всех таймеров и расписаний после перезагрузки
│       │   ├── LedQuickTileService.java  # Плитка быстрых настроек «Ореол» в шторке Android
│       │   └── SystemAudioPlugin.java    # Обратная совместимость аудио-захвата
│       └── res/                     # Adaptive Icon «Ореол» (background + foreground + monochrome + mipmap PNG + ic_tile_led)
├── src/
│   ├── ble/                         # Изолированный от UI движок Bluetooth Low Energy
│   │   ├── types.ts                 # Типы протоколов, FloatRgb, SpectrumSubMode ('gamut'|'ring'|'chip'), ChipSpectrumStyle, TransitionSpeedMode, StreamSmoothnessMode, 8 стилей динамики
│   │   ├── nativeLed.ts             # Типизированный Capacitor-мост к NativeLedPlugin (v1.9.1: sendChipSpectrum, updateChipSpeed, updateChipBrightness, chipStyle, morphColor/Power, sendDragFrame, vibeDepth, customStripName, liveDynamic)
│   │   ├── channelOrder.ts          # Калибровка порядка каналов RGB/RBG/GRB/GBR/BRG/BGR
│   │   ├── ledCalibration.ts        # Неизменная калибровка v1.8.5 + calibrateAtomicStreamFloat (вещественный PWM-вектор до округления) + pacing 45–50 Гц (18–46 мс)
│   │   ├── colorTransition.ts       # 50 Гц PwmTransitionEngine + samplePwmMorphPoint (PWM-space интерполяция без скачка 0→8/9 + квадратичная Безье-дуга) + OKLab smootherstep / Catmull-Rom
│   │   ├── dynamicEngine.ts         # 8 алгоритмов (вкл. «Весь RGB» с 3 подрежимами Макс. цветов / Чистый круг / Без BT чип), 50 Гц PWM-space кроссфейд, непрерывная фаза при выключении BT и 400 мс PWM fade-in на реконнекте
│   │   ├── circadianEngine.ts       # Циркадные кривые «Засыпание» и «Рассвет»
│   │   ├── protocols.ts             # Автодетект GATT и кодировщики ELK-BLEDOM, Triones, Zengge + buildChipSpectrumModePacket (0x87/0x88/0x8C) + stepSecondsToChipSpeed
│   │   ├── throttleQueue.ts         # Adaptive Frame Pacing очередь (EMA RTT, таймаут 520 мс) + FIFO priorityQueue (flushSequence BR → Speed → Mode)
│   │   ├── deadband.ts              # AtomicRgbDeadband (порог 1) и BrightnessDeadband
│   │   └── BleManager.ts            # 50 Гц PWM-Space Morpher (sendPowerSmooth, sendColorSmooth, sendBrightnessSmooth, sendDragSmooth 26 мс PWM EMA), sendChipSpectrumMode + защита chipModeActive, постоянный CONNECTION_PRIORITY_HIGH
│   ├── audio/                       # Изолированный DSP-движок музыкального режима
│   │   ├── types.ts                 # MusicSubMode, MusicBaseMode, MusicBackdrop, MusicTuningConfig (с vibeDepth 0..100, дефолт 70)
│   │   ├── systemAudio.ts           # 4-полосный микшер combineBandsForFocus
│   │   ├── beatDetector.ts          # Двухконтурный Vibe (macroRms vs 40-с trackLoudPeak) + Positive Spectral Flux Onset + адаптивный спад
│   │   ├── demoBeatSynth.ts         # 4-полосный тестовый генератор 124 BPM для веб-превью
│   │   └── AudioEngine.ts           # Музыка поверх унаследованного режима с учётом vibeFactor во всех 4 подрежимах + синхронизация vibeDepth в NativeLed
│   ├── data/
│   │   └── scenes.ts                # 4 сцены атмосферы (Кино, Фокус, Закат, Ночник 10%)
│   ├── storage/
│   │   ├── storage.ts               # Валидируемый localStorage v9 (6 тем, 6 акцентов, купол, дуга, имя ленты, dynamicSpectrumMode gamut/ring/chip, dynamicChipStyle, полная сохранность калибровки v1.8.5)
│   │   └── updater.ts               # OTA-апдейтер (@capgo/capacitor-updater@9 + GitHub Pages + SHA-256, nativeSchema 1.9.1)
│   ├── design-system/
│   │   ├── ModalDialog.tsx          # Нативная шторка на <dialog> (closedby="any", allow-discrete, onBeforeClose, headerLeft, instantBody, 0 blur)
│   │   └── ToggleSwitch.tsx         # Тактильный переключатель (строго GPU transform)
│   ├── components/
│   │   ├── TopBar.tsx               # Шапка с поддержкой пользовательского имени ленты/комнаты, статуса связи, OTA, OLED, таймера/расписания и переключения темы
│   │   ├── LightStage.tsx           # Центральный узел «Ореол»: 216px RGB-круг, 264° дуга яркости в 3 стилях (6/9/12px), zero-render HEX/RGB код под названием, плавные 50 Гц переходы
│   │   ├── ModeRail.tsx             # Намертво закреплённый нижний pill-док со скользящим GPU-индикатором
│   │   ├── PrecisionSlider.tsx      # 120 Гц фейдер (zero-render в драге, GPU scaleX, touch-action: pan-y + 8px защита от скролла)
│   │   ├── ColorSwatches.tsx        # Воздушные свотчи-бусины + «+» + быстрые «Тёплый белый» и «Цвет по фото»
│   │   ├── DynamicPanel.tsx         # Полоса Динамики: 12-LED O(1) GPU превью, 3-сегментный «Весь RGB» (Макс. цветов | Чистый круг | Без BT), выбор 3 стилей чипа + подсказка, безлимитная цепочка цветов, пресеты, алгоритмы и «Студия»
│   │   ├── DynamicPreviewStrip.tsx  # 120 Гц превью из 12 фиксированных GPU-диодов O(1) с паузой во время анимаций шторок
│   │   ├── DynamicStudioSheet.tsx   # Конструктор Динамики: 8 алгоритмов, 3 подрежима Весь RGB (вкл. Без BT + стили чипа), безлимитные цвета (2..∞), «Гармония», темп до 180 с
│   │   ├── MusicPanel.tsx           # Музыка: Пульс/Шаг/Разгон/Поток, источник звука, строка «База: ...» с 1-тап «Эффект», LightHorizonCanvas
│   │   ├── MusicTuningSheet.tsx     # Тюнинг музыки: Цветовая база, 3 пресета, 4 фокуса, Вайб громкости (0–100%), Резкость, Паузы, Плотность
│   │   ├── LightHorizonCanvas.tsx   # Кэшированный градиент + 24 мс троттлинг (0 отрисовки при document.hidden)
│   │   ├── ScenesPanel.tsx          # Сцены 2×2 + Циркад («Засыпание | Рассвет») + 1-тап «Моменты» комнаты
│   │   ├── PhotoPaletteSheet.tsx    # Офлайн «Цвет по фото» (k-means++ на Canvas)
│   │   ├── DeviceSheet.tsx          # Быстрый Drill-Down с изолированными React.memo-панелями и LRU-разгрузкой (0 Long Tasks под 4× CPU)
│   │   ├── DeviceAppearancePane.tsx # Раздел «Персонализация и Ореол»: 6 тем (3×2), 6 акцентов, Световой купол, Дуга яркости, Имя ленты, HEX/RGB, Стартовая вкладка, 3 уровня отклика, OTA
│   │   ├── TimerSheet.tsx           # Вкладки «Таймер | Расписание»: произвольное время, до 5 еженедельных расписаний
│   │   └── UpdateSheet.tsx          # Установка OTA в 1 тап или загрузка Oreol-v1.9.1.apk при обновлении нативного ядра
│   └── utils/
│       ├── colorDictionary.ts       # Словарь 158 уникальных живых русских названий цветов + плоские Float64Array таблицы OKLab
│       ├── colorMath.ts             # HSV/RGB/HEX, Kelvin 2200K–6500K, 6 палитр THEME_PALETTES, 6 режимов акцента, 3 уровня купола (0 blur)
│       ├── photoPalette.ts          # Офлайн k-means++ экстрактор 5 диодных оттенков
│       ├── timerMath.ts             # Интервалы, переход через полночь, 2-мин затухание
│       ├── scheduleMath.ts          # Еженедельные расписания
│       └── native.ts                # Capacitor StatusBar (6 тем), 3-уровневый Haptics (off/soft/crisp) и кнопка «Назад» Android
├── tests/
│   ├── ble-engine.test.ts           # Протоколы, каналы, атомарный поток, Adaptive Frame Pacing, 3-пакетный «Без BT (чип)» BR→Speed→Mode (0x87/0x88/0x8C) и блокировка RGB
│   ├── ledCalibration.test.ts       # Неизменные эталонные тесты v1.8.5 (Чистый красный (R,0,0), Алый G=11, Морковный, Вишнёвый, Кармин, Dominance Lock)
│   ├── colorTransition.test.ts      # 50 Гц PWM-Space Morpher (0 скачка 0→9, Безье для противоположных оттенков, 1:1 финал v1.8.5), OKLab smootherstep
│   └── beat-engine.test.ts          # 10-мин стресс-тест DSP, Вайб громкости + Onset, неубиваемый реконнект, непрерывный ход RGB-круга без BT, Без BT чип, миграция storage v8→v9, OTA v1.9.1
└── .github/workflows/
    ├── deploy.yml                   # Выкладка GitHub Pages + OTA-канал ota/manifest.json (minNativeVersion 1.9.1, Oreol-v1.9.1.apk)
    └── build-android-apk.yml        # Сборка подписанного Release APK Oreol-v1.9.1.apk (v1+v2+v3 + zipalign + aapt2 + GitHub Release)
```

---

## 2. Ключевые архитектурные решения `v1.9.1` («Ореол»)

- **«Масляный» 50 Гц PWM-Space Morpher + постоянный High-Priority BLE (`ledCalibration.ts`, `colorTransition.ts`, `BleManager.ts`, `LedProtocolCodec.java`, `NativeBleController.java`):**
  - Вместо повторного прогона нелинейной калибровки (`turnOnFloorG/B`, границы чистого красного `357.3°..2.7°` и `Dominance Lock`) на каждом промежуточном кадре переход теперь интерполируется **напрямую в откалиброванном вещественном PWM-пространстве** (`currentPwmFloat → targetPwmFloat`) на **50 Гц (`20 мс`)** с деликатным гамма-варпом нижней зоны (`< 40` ШИМ) — полностью убран физический скачок `0 → 8/9` при появлении/гашении каналов `G`/`B`.
  - Для переходов через противоположные оттенки (`hueDiff > 105°`, например Красный ↔ Голубой) вычисляется откалиброванная промежуточная точка Безье (`computePwmBezierControl`), сохраняющая живую насыщенность без тускло-серого провала в середине.
  - Финальный кадр покоя гарантированно отправляет **100% побайтово точную калибровку `v1.8.5`** (Чистый красный `(R, 0, 0)`, Алый `G=11`, Морковный `G=42/32/20`, Вишнёвый `B=25/15/10`, Кармин).
  - Нативный Android-контроллер (`NativeBleController.java`) всегда запрашивает **`BluetoothGatt.CONNECTION_PRIORITY_HIGH` (`11.25–15 мс`)** сразу в `onServicesDiscovered`, работает по `WRITE_TYPE_NO_RESPONSE` и адаптивному pacing `18–46 мс`, полностью исключая слипание пакетов в пачки на дефолтном `BALANCED` интервале (`30–50 мс`).
- **Реальная работа RGB-круга после выключения Bluetooth (`protocols.ts`, `dynamicEngine.ts`, `BleManager.ts`, `LedProtocolCodec.java`, `LedBackgroundService.java`, `DynamicPanel.tsx`):**
  - Внутри «Весь RGB» добавлен 3-й подрежим **`Без BT`** (`spectrumMode: 'chip'`): отправляет строгую 3-пакетную последовательность через `FIFO priorityQueue` (`Brightness 7E 00 01 BR` → `Speed 7E 00 02 SPD` → `Hardware Mode 7E 00 03 87/88/8C 03 ... EF`), позволяя выбрать стиль чипа (**Плавный RGB `0x87` · Радуга-шаг `0x88` · Дыхание `0x8C`**), темп (`5–180 с` → скорость `100–4`) и яркость. Пока активен `chipModeActive`, любые RGB-стрим пакеты строго заблокированы, а при выключении Bluetooth лента продолжает автономно крутить перелив внутри своего микроконтроллера.
  - В потоковых режимах (`Макс. цветов`, `Чистый круг`, пользовательские эффекты) при выключении Bluetooth/обрыве связи цикл и фаза (`startedAtMs`, `stepSeconds`) **не останавливаются и не сбрасываются** — визуальный круг в приложении продолжает ход в реальном времени, а при обратном включении BT лента мягко (`400 мс` PWM fade-in) подхватывает текущую живую фазу (в режиме `Без BT` обратное подключение НЕ перезаписывает работающий чип!).
- **Сохранение всех достижений `v1.8.5–v1.9.0`:**
  - Двухконтурная Музыка «под бит и вайб трека» (`NativeBeatDetector` + `vibeDepth`), 6 авторских тем и персонализация, закреплённый нижний док на `360×740` и `390×844`, быстрый Drill-Down в настройках (`0` Long Tasks под `4× CPU`) и побайтовая калибровка `v1.8.5`.
- **Обновление нативной оболочки `v1.9.1`:**
  - Из-за обновления Java-ядра (`LedProtocolCodec`, `NativeBleController`, `LedBackgroundService`, `NativeLedPlugin`) поднят `minNativeVersion: "1.9.1"` (`versionCode 10901`). После установки **`Oreol-v1.9.1.apk`** последующие веб-релизы `1.9.1+` доставляются по OTA внутри приложения.
