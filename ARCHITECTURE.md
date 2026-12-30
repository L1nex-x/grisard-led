# Архитектура приложения Grisard LED v1.6.0

Авторское офлайн-приложение управления Bluetooth RGB-лентой **Grisard Electric 20 м** (и совместимыми BLE-контроллерами) в эстетике **«Monolith Dial»** (Bang & Olufsen Beoremote Halo × Leica × Braun) с **автономным нативным Java-ядром Android** (BLE + Audio DSP + 7-алгоритмовая Динамика + ночные таймеры и расписания через `AlarmManager.setAlarmClock`), **120 Гц GPU-хореографией** и **Студией Динамики**.

---

## 1. Структура проекта

```text
grisard-led/
├── android/                         # Нативный Android-проект (Capacitor 9, targetSdk 37, схема 1.6.0, versionCode 10600+)
│   └── app/src/main/
│       ├── AndroidManifest.xml      # BLE API 31+ (neverForLocation), RECORD_AUDIO, FGS (connectedDevice|microphone|mediaProjection), POST_NOTIFICATIONS, WAKE_LOCK, SCHEDULE_EXACT_ALARM, RECEIVE_BOOT_COMPLETED, Quick Settings Tile
│       ├── java/app/grisard/led/
│       │   ├── MainActivity.java         # Регистрация NativeLedPlugin + SystemAudioPlugin, WebView RESOURCE_AUDIO_CAPTURE, удержание таймеров WebView пока активен LedBackgroundService
│       │   ├── NativeLedPlugin.java      # Единый Capacitor-плагин моста к автономному Java-ядру (BLE, Audio, Dynamic, Circadian, Timer, Schedules, Exact Alarms, Battery, QuickTile)
│       │   ├── LedBackgroundService.java # Автономное нативное ядро: единственный владелец BluetoothGatt, Java-музыка (4 полосы + NativeBeatDetector), 20 Гц 7-алгоритмовая Динамика, Циркад, обработка ночных будильников (6 попыток реконнекта + 2-мин мягкое затухание + 3× power:false), QuickTile toggle, watchdog Visualizer(0)/AudioRecord, PARTIAL_WAKE_LOCK
│       │   ├── NativeBleController.java  # Нативный BluetoothGatt-контроллер (единая очередь 50 мс с приоритетным слотом для цвета/питания, таймаут 500 мс, автореконнект, RSSI-пинг только вне стрима)
│       │   ├── LedProtocolCodec.java     # Нативный кодировщик ELK-BLEDOM / Triones / Zengge, калибровка Grisard/2835/RAW + R/G/B баланс + перестановка каналов RGB..BGR
│       │   ├── NativeBeatDetector.java   # Нативный 1:1 порт Rolling Peak/Valley DSP-детектора (Бит/Баланс/Голос/Спектр, Пульс/Ритм/Поток, 0 привыкания)
│       │   ├── LedNativePrefs.java       # SharedPreferences для автономной работы без WebView (последнее устройство, калибровка, таймер, расписания, статус питания)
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
│   │   ├── types.ts                 # Типы протоколов, калибровки, 7 алгоритмов динамики, RSSI и диагностики
│   │   ├── nativeLed.ts             # Типизированный Capacitor-мост к NativeLedPlugin
│   │   ├── channelOrder.ts          # Калибровка порядка каналов RGB/RBG/GRB/GBR/BRG/BGR
│   │   ├── ledCalibration.ts        # Калибровка Grisard RGB (гамма 2.15/2.3, баланс R/G/B, PWM floor >= 14, warp 108°)
│   │   ├── colorTransition.ts       # Плавный OKLab crossfade (200–400 мс), мягкое вкл/выкл и мгновенный snap
│   │   ├── dynamicEngine.ts         # 7 алгоритмов (Перелив, Дыхание, Пульс, Огонь, Искра, Смена, Строб), 6 шаблонов, генератор гармонии (OKLCH/HSV V=100%), делегирование в NativeLed на Android
│   │   ├── circadianEngine.ts       # Циркадные кривые «Засыпание» и «Рассвет»
│   │   ├── protocols.ts             # Автодетект GATT UUID/имени и кодировщики ELK-BLEDOM, Triones, Zengge
│   │   ├── throttleQueue.ts         # Анти-дедлок очередь (52 мс + таймаут 520 мс) с раздельными слотами pendingPriority (цвет/питание) и pending (поток музыки)
│   │   ├── deadband.ts              # Deadband-фильтр (пропускает граничные 0% / 1% / 100%)
│   │   └── BleManager.ts            # Делегирование Android BLE в NativeLed, метод sendMusicColorImmediate (мгновенная смена цвета в Музыке без конфликта с потоком яркости)
│   ├── audio/                       # Изолированный DSP-движок музыкального режима
│   │   ├── types.ts                 # MusicTuningConfig, 3 пресета, AudioStreamHealth
│   │   ├── systemAudio.ts           # 4-полосный микшер combineBandsForFocus и веб/мост типы
│   │   ├── beatDetector.ts          # Самоадаптирующийся Rolling Peak/Valley DSP (0 привыкания на плотном басе)
│   │   ├── demoBeatSynth.ts         # 4-полосный тестовый генератор 124 BPM для веб-превью
│   │   └── AudioEngine.ts           # На Android делегирует цикл в NativeLed (автономная Java-музыка); синхронный setBaseColorImmediate (автоперевод Ритм -> Пульс при тапе по кругу)
│   ├── data/
│   │   └── scenes.ts                # 4 сцены атмосферы (Кино, Фокус, Закат, Ночник 10%)
│   ├── storage/
│   │   ├── storage.ts               # Валидируемый localStorage v4 (+ 7 алгоритмов, depth/brightness динамики, до 10 цветов, moments[], schedules[])
│   │   └── updater.ts               # OTA-апдейтер (@capgo/capacitor-updater@9 + GitHub Pages + SHA-256, nativeSchema 1.6.0)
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
│   │   ├── DynamicPanel.tsx         # Главная полоса Динамики: 8-LED GPU превью, цепочка цветов, 6 шаблонов + библиотека, 7 алгоритмов, кнопка «Студия»
│   │   ├── DynamicPreviewStrip.tsx  # 120 Гц превью из 8 GPU-диодов (0 canvas allocation, contain: strict)
│   │   ├── DynamicStudioSheet.tsx   # Полноценный конструктор Динамики: 7 алгоритмов, 2..10 цветов, «Гармония», Темп/Глубина/Яркость, именованное сохранение
│   │   ├── MusicPanel.tsx           # Музыка: Пульс/Ритм/Поток, Устройство/Микрофон, LightHorizonCanvas, Чувствительность, Тюнинг
│   │   ├── MusicTuningSheet.tsx     # Тюнинг ритма: 3 пресета, 4 частотных фокуса, Резкость, Паузы, Плотность
│   │   ├── LightHorizonCanvas.tsx   # Кэшированный градиент + 24 мс троттлинг (0 отрисовки при document.hidden)
│   │   ├── ScenesPanel.tsx          # Сцены 2×2 + Циркад («Засыпание | Рассвет») + 1-тап «Моменты» комнаты
│   │   ├── PhotoPaletteSheet.tsx    # Офлайн «Цвет по фото» (k-means++ на Canvas)
│   │   ├── DeviceSheet.tsx          # BLE-ядро (RSSI), калибровка Grisard, фоновая работа, батарея, точные будильники Doze, диагностика потока, OTA
│   │   ├── TimerSheet.tsx           # Вкладки «Таймер | Расписание»: произвольное время, до 5 еженедельных расписаний, подсказка Exact Alarms
│   │   └── UpdateSheet.tsx          # Установка OTA в 1 тап или загрузка APK при обновлении нативного ядра
│   └── utils/
│       ├── colorMath.ts             # HSV/RGB/HEX, Kelvin 2200K–6500K, OKLCH-гармонизация и Living Ambient OKLab фон
│       ├── photoPalette.ts          # Офлайн k-means++ экстрактор 5 диодных оттенков
│       ├── timerMath.ts             # Интервалы, переход через полночь, 2-мин затухание
│       ├── scheduleMath.ts          # Еженедельные расписания (daysMask, поиск ближайшего срабатывания, форматирование)
│       └── native.ts                # Capacitor StatusBar, Haptics и кнопка «Назад» Android
├── tests/
│   ├── ble-engine.test.ts           # Протоколы, каналы, приоритетный слот очереди против стрима, таймаут 520 мс, запрет readRssi в стриме
│   ├── ledCalibration.test.ts       # Калибровка Grisard RGB / 2835 / RAW, PWM floor и warp-круга
│   ├── colorTransition.test.ts      # Плавный OKLab crossfade, snap и instant
│   └── beat-engine.test.ts          # 10-мин стресс-тест DSP, 7 алгоритмов динамики, гармония V=100%, фикс RGB-круга в Музыке, еженедельные расписания, OTA v1.6.0
└── .github/workflows/
    ├── deploy.yml                   # Выкладка GitHub Pages + OTA-канал ota/manifest.json (minNativeVersion 1.6.0)
    └── build-android-apk.yml        # Сборка подписанного Release APK (v1+v2+v3 + zipalign + aapt2 + GitHub Release)
```

---

## 2. Ключевые архитектурные решения `v1.6.0`

- **Полная автономность на Android без WebView (`LedBackgroundService.java` + `NativeBleController.java`):** на Android существует ровно один владелец `BluetoothGatt` внутри Foreground Service. После сворачивания приложения или выгрузки WebView Java-сервис самостоятельно продолжает крутить музыкальный DSP (`NativeBeatDetector`), 7-алгоритмовую Динамику (`20 Гц`), циркадные кривые и держит связь с автореконнектом.
- **Железобетонные ночные таймеры и расписания (`AlarmManager.setAlarmClock`):** при установке таймера или еженедельного расписания данные сохраняются в нативный `SharedPreferences`, а системный будильник пробивает Android Doze Mode. При срабатывании `LedAlarmReceiver` запускает `LedBackgroundService` под `PARTIAL_WAKE_LOCK`, выполняет до 6 попыток переподключения, при включённом мягком затухании плавно снижает яркость за 2 минуты и трижды с интервалом `120 мс` отправляет `power: false`. После перезагрузки телефона `LedBootReceiver` автоматически перепланирует активные таймеры и расписания.
- **100% детерминированный RGB-круг в режиме «Музыка»:**
  1. `ThrottleQueue` разделён на приоритетный слот `pendingPriority` (цвет/питание) и потоковый `pending` (амплитуда музыки) — кадры яркости больше не могут перезаписать выбранный цвет.
  2. `AudioEngine.setBaseColorImmediate` синхронно обновляет базовый цвет и при активном подрежиме `Ритм` автоматически переводит его в `Пульс` с тостом «Цвет зафиксирован · Пульс», вызывая `BleManager.sendMusicColorImmediate` (в обход `ColorTransitionEngine` и со сбросом `musicDeadband`).
- **120 Гц GPU-хореография (`0` Long Tasks при `4× CPU`):** все переходы в `src/index.css` ограничены строго GPU-композитными свойствами `transform` и `opacity` (`0` `blur`, `0` `backdrop-filter`, `0` `transition-all`, `0` main-thread color transitions); тяжёлые шторки монтируются поэтапно с отложенным сбросом после закрытия `<dialog>`, а `DynamicPreviewStrip` рисует 8 GPU-диодов без выделения `<canvas>`.
- **Обновление нативной оболочки `v1.6.0`:** так как добавлено нативное Java-ядро (`NativeLedPlugin`, `NativeBleController`, `LedAlarmScheduler`, `LedQuickTileService`), `minNativeVersion` поднят до **`"1.6.0"`** (`versionCode 10600+`). После установки **`Grisard-LED-v1.6.0.apk`** последующие веб-апдейты `1.6.x` снова доставляются бесшовно по OTA внутри приложения.
