# Архитектура приложения Grisard LED v1.1.0

Аппаратный офлайн-пульт управления Bluetooth RGB-лентой **Grisard Electric 20 м** (и совместимыми BLE-контроллерами) с авторским индустриальным интерфейсом (`Golos Text` + `JetBrains Mono`), нативным захватом внутреннего звука Android, произвольным таймером погашения, подписанным Android APK и встроенными OTA-обновлениями.

---

## 1. Структура проекта

```text
grisard-led/
├── android/                         # Нативный Android-проект (Capacitor 9)
│   └── app/src/main/
│       ├── AndroidManifest.xml      # BLE API 31+ (neverForLocation), API <= 30, RECORD_AUDIO, FGS mediaProjection
│       ├── java/app/grisard/led/
│       │   ├── MainActivity.java    # Регистрация SystemAudioPlugin + WebView RESOURCE_AUDIO_CAPTURE для микрофона
│       │   ├── SystemAudioPlugin.java    # Capacitor-плагин: Visualizer(0) + Android 10+ AudioPlaybackCapture
│       │   └── AudioCaptureService.java  # Foreground Service (mediaProjection) + 4-частотный суб-бас Гёрцеля
│       └── res/values/styles.xml    # Тёмный матовый фон запуска #0e0f11 без белой вспышки
├── src/
│   ├── ble/                         # Изолированный от UI движок Bluetooth Low Energy
│   │   ├── types.ts                 # Типы протоколов, устройств, команд и телеметрии
│   │   ├── channelOrder.ts          # Калибровка порядка каналов RGB/RBG/GRB/GBR/BRG/BGR
│   │   ├── protocols.ts             # Автодетект GATT UUID/имени и кодировщики ELK-BLEDOM, Triones, Zengge
│   │   ├── throttleQueue.ts         # Троттлинг 55 мс + коалесцирование + финальный flush на pointerup
│   │   ├── deadband.ts              # Deadband-фильтр (>= 3.5% яркости / >= 5 RGB) против спама в музыке
│   │   └── BleManager.ts            # Адаптеры Capacitor BLE, Web Bluetooth и Demo-симулятор
│   ├── audio/                       # Изолированный DSP-движок музыкального режима
│   │   ├── types.ts                 # Источники (device/microphone), каналы, подрежимы и 4 сдержанные палитры
│   │   ├── systemAudio.ts           # Типизированный JS-мост к SystemAudioPlugin + валидатор FFT/PCM-фреймов
│   │   ├── beatDetector.ts          # Суб-бас 40–160 Гц, скользящее среднее 1.2 с, onset flux, cooldown 145 мс
│   │   ├── demoBeatSynth.ts         # Генератор тестового бита 124 BPM для браузера и Playwright
│   │   └── AudioEngine.ts           # По умолчанию «Устройство», резерв «Микрофон», KeepAwake, 120 Гц zero-render rAF
│   ├── data/
│   │   └── scenes.ts                # 4 сцены атмосферы (Кино, Фокус, Закат, Ночник 10% + затухание 15 мин)
│   ├── storage/
│   │   ├── storage.ts               # Валидируемый localStorage v2 (включая activeTimer и musicSource)
│   │   └── updater.ts               # OTA-апдейтер (@capgo/capacitor-updater@9 + GitHub Pages + SHA-256)
│   ├── design-system/
│   │   ├── ModalDialog.tsx          # Нативная шторка на <dialog> (closedby="any", allow-discrete, 0 blur)
│   │   └── ToggleSwitch.tsx         # Аппаратный ползунковый переключатель (GPU transform)
│   ├── components/
│   │   ├── TopBar.tsx               # Дисплей BLE (+ точка обновления), моно-бейдж таймера, тема, тумблер питания
│   │   ├── RgbColorWheel.tsx        # 120 Гц циферблат (208px) с 12 радиальными делениями и оптическим прицелом
│   │   ├── ColorSwatches.tsx        # Фрезерованный лоток 8 клавиш-свотчей + избранное («+» / 460 мс удаление)
│   │   ├── SceneStrip.tsx           # Монолитная 4-секционная линейка сцен
│   │   ├── TactileSlider.tsx        # 120 Гц калиброванный фейдер с рисками и металлической кареткой
│   │   ├── ModeStrip.tsx            # Архитектурная 3×2 матрица режимов с физическими светодиодами
│   │   ├── VuMeterCanvas.tsx        # 24-сегментный canvas VU-метр во фрезерованном жёлобе (zero-render)
│   │   ├── MusicPanel.tsx           # Панель «Музыка» (Устройство | Микрофон, VU, Пульс/Ритм/Поток, DRM-подсказка)
│   │   ├── DeviceSheet.tsx          # Сканер BLE, фильтр устройств, диагностика ИК, калибровка RGB, блок OTA/APK
│   │   ├── TimerSheet.tsx           # Произвольный таймер («Через время» / «В точное время» + мягкое затухание 2 мин)
│   │   └── UpdateSheet.tsx          # Шторка установки OTA-обновления или скачивания APK
│   └── utils/
│       ├── colorMath.ts             # HSV/RGB/HEX, русские названия оттенков, OKLCH-гармонизация WCAG AA+
│       ├── timerMath.ts             # Чистые функции интервалов, перехода через полночь и 2-мин кривой затухания
│       └── native.ts                # Capacitor StatusBar, Haptics и системная кнопка «Назад» Android
├── tests/
│   ├── ble-engine.test.ts           # Тесты BLE-протоколов, калибровки каналов, автодетекта и очереди
│   └── beat-engine.test.ts          # Тесты DSP-детектора, парсера SystemAudio, произвольного таймера, deadband, OTA
└── .github/workflows/
    ├── build-android-apk.yml        # Сборка подписанного Release APK (v1+v2+v3) + валидация + GitHub Release
    └── deploy.yml                   # Выкладка GitHub Pages + прямой OTA-канал ota/manifest.json (SHA-256)
```

---

## 2. Дизайн-система v1.1.0 (120 Гц, 100% офлайн)

- **Типографика:** строго 2 локальные вариативные гарнитуры `.woff2` с полной кириллицей (0 внешних CDN): **`Golos Text Variable`** для интерфейса и **`JetBrains Mono Variable`** для приборных показаний (проценты, `#HEX`, таймер, `BPM`, `GRB`, байты BLE, версия).
- **Материальность и темы:**
  - *Тёмная* (по умолчанию): матовый обсидиан (`#0e0f11` корпус, `#17181b` дека, `#090a0c` фрезерованные жёлоба, `#212328` клавиши) с тёплым янтарным OKLCH-акцентом по умолчанию и живой адаптацией под цвет ленты.
  - *Светлая*: тёплая керамика и матовый алюминий Braun (`#eae7e0` корпус, `#f6f4ef` дека, `#dcd8cf` жёлоба).
- **Жёсткие правила 120 Гц:** `0` `backdrop-filter`, `0` `filter: blur`, `0` `transition: all`, `0` layout-анимаций; zero-render `rAF` + `translate3d` / `scaleX` на драге и VU-метре; `0` Long Tasks под `4× CPU throttling` в реальном Chrome.

---

## 3. BLE-протоколы, калибровка и защита очереди

`BleManager` автоматически определяет протокол сначала по GATT Service/Characteristic UUID (`resolveGattEndpoint`), затем по имени устройства (плюс ручной выбор в шторке).

| Протокол | Сервисы / Запись | Питание (Вкл / Выкл) | Статический RGB | Яркость / Скорость | Динамический режим |
| --- | --- | --- | --- | --- | --- |
| **ELK-BLEDOM** (Grisard, MELK, Lotus) | `0xFFF0` / `0xFFF3` | `7E 00 04 F0 00 01 FF 00 EF` / `...00 00 00...` | `7E 00 05 03 C1 C2 C3 00 EF` | `7E 00 01 BR ... EF` / `7E 00 02 SP ... EF` | `7E 00 03 MODE 03 ... EF` |
| **Triones** (HappyLighting, QHM, LEDBLE) | `0xFFD5`,`0xFFE5` / `0xFFD9`,`0xFFE9` | `CC 23 33` / `CC 24 33` | `56 C1 C2 C3 00 F0 AA` | Встроено в RGB / инв. скорость `01..1F` | `BB MODE SPEED 44` |
| **Zengge** (MagicHome BLE) | `0xFFFF`,`0xFFE0` / `0xFF01`,`0xFFE1` | `71 23 0F A3` / `71 24 0F A4` | `31 C1 C2 C3 00 F0 0F CS` | Встроено в RGB / инв. скорость `01..1F` | `61 MODE SPEED 0F CS` |

- **Троттлинг и Deadband:** записи во время драга и в музыкальном режиме проходят через `BleThrottleQueue` (**55 мс**) с коалесцированием и `BleDeadbandFilter` (`>= 3.5%` яркости / `>= 5` RGB). На `pointerup` и возврате в «Статику» выполняется гарантированный `flush()`.

---

## 4. Захват внутреннего звука Android и музыкальный DSP-движок

По умолчанию режим «Музыка» слушает **внутренний звук самого Android-устройства** (источник **`Устройство`**), игнорируя шумы комнаты и работая даже в наушниках; **`Микрофон`** доступен ручным переключателем в 1 тап.

- **Двухступенчатый нативный плагин (`SystemAudioPlugin.java` + `AudioCaptureService.java`):**
  1. *Основной путь (без окна записи экрана):* `android.media.audiofx.Visualizer(0)` на глобальном выходном миксе устройства (~28 Гц FFT, полоса суб-баса `40–160 Гц` + широкополосная энергия в Java, на JS уходит лёгкий JSON-фрейм). При тишине > 3.2 с выставляется `silent: true` для спокойной подсказки DRM.
  2. *Усиленный путь (Android 10+):* `AudioPlaybackCapture` через `MediaProjection` + `AudioCaptureService` (`android:foregroundServiceType="mediaProjection"`, строго `ServiceCompat.startForeground(...)` до `getMediaProjection()` для Android 14/15/16 `targetSdk 35+`), PCM-16 моно и 4 фильтра Гёрцеля (`55 / 85 / 120 / 155 Гц`).
  3. *Гарантированная очистка:* при выходе из «Музыки», выключении ленты или `handleOnDestroy()` освобождаются `Visualizer`, `AudioRecord`, `MediaProjection`, останавливается Foreground Service и отпускается `KeepAwake`.
- **Резервный микрофон и Demo:** `Web Audio AnalyserNode` (через `BridgeWebChromeClient` в `MainActivity.java`) + встроенный генератор `124 BPM` для браузерного превью и Playwright.
- **DSP-детектор (`src/audio/beatDetector.ts`):** скользящее среднее `1.2 с`, положительный `onset flux`, адаптивный порог от «Чувствительности», `cooldown 145 мс`, 3 подрежима (**Пульс** / **Ритм** / **Поток**).

---

## 5. Произвольный таймер погашения (`TimerSheet` + `timerMath.ts`)

- **Быстрые пресеты 1-тап:** `15 м`, `30 м`, `1 ч`, `2 ч`.
- **Через время:** выбор `0–12 ч` и `0–59 мин` (минимум 1 минута, защита от `0 ч 0 м`).
- **В точное время:** выбор `ЧЧ:ММ` с автоматическим переносом на завтра, если время уже прошло сегодня (`завтра в 01:30`).
- **Плавное затухание:** в последние 2 минуты до выключения яркость мягко снижается до `1%`, затем отправляется `power: false`.
- **Персистентность:** `activeTimer` сохраняется в `localStorage` и переживает перезапуск; в шапке отображается моноширинный отсчёт (`01:24:59` или `до 01:30`), в шторке доступны `+15 мин` и `Отменить`.

---

## 6. Доставка Android APK и OTA-обновления

- **Версионирование:** синхронная версия `1.1.0` (`versionCode 10100` локально / монотонный в CI, `minNativeVersion: "1.1.0"`) в `package.json`, `src/storage/updater.ts`, `android/app/build.gradle` и `.github/workflows/deploy.yml`.
- **Постоянная подпись APK:** релизные APK подписываются постоянным PKCS#12 keystore из GitHub Secrets (`v1+v2+v3`, `zipalign`, `resources.arsc`, `apksigner`, `aapt2`) и публикуются в **GitHub Releases** (`Grisard-LED-v1.1.0.apk`).
- **Прямой OTA-канал:** GitHub Pages публикует `ota/grisard-bundle.zip` и `ota/manifest.json` (`SHA-256` + `minNativeVersion`). Клиенты `v1.0.0` увидят `requiresApkUpdate: true` и получат прямую кнопку скачивания `Grisard-LED-v1.1.0.apk` (из-за новых нативных классов `SystemAudioPlugin` / `AudioCaptureService`).

```powershell
# Проверки и тесты
pnpm check
pnpm exec tsc -b
pnpm test:ble
pnpm test:beat

# Сборка для Android и синхронизация
pnpm build:android
pnpm exec cap sync android
```
