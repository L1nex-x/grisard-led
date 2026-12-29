/**
 * Неубиваемая очередь защиты GATT-канала от перегрузки и дедлоков при 120 Гц драге и стриме музыки:
 * — Ограничивает частоту записи до 1 пакета в `intervalMs` (~52 мс);
 * — Коалесцирует промежуточные события в одно последнее значение;
 * — Сериализует async-записи, чтобы Android BluetoothGatt не возвращал GATT_BUSY;
 * — Защищена жёстким таймаутом `timeoutMs` (~520 мс) с `generation`-меткой: если Android
 *   потерял callback `onCharacteristicWrite` и Promise завис навсегда, очередь принудительно
 *   сбрасывает `inFlight`, вызывает `onTimeout` и немедленно продолжает отправку свежих кадров;
 * — Гарантирует немедленную отправку финального пакета при `flush()`.
 */
export interface BleThrottleQueueOptions {
  /** Минимальный интервал между пакетами, мс (по умолчанию 52) */
  intervalMs?: number;
  /** Жёсткий таймаут одного вызова sender, мс (по умолчанию 520) */
  timeoutMs?: number;
  /** Колбэк при срабатывании таймаута (получает число таймаутов подряд) */
  onTimeout?: (consecutiveTimeouts: number) => void;
}

export class BleThrottleQueue<T> {
  private readonly intervalMs: number;
  private readonly timeoutMs: number;
  private readonly onTimeout?: (consecutiveTimeouts: number) => void;
  private readonly sender: (payload: T) => Promise<void>;

  private pending: T | null = null;
  private forceImmediate = false;
  private inFlight = false;
  private inFlightGen = 0;
  private consecutiveTimeouts = 0;
  private lastSentAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private watchdogTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    sender: (payload: T) => Promise<void>,
    intervalOrOptions: number | BleThrottleQueueOptions = 50,
  ) {
    this.sender = sender;
    if (typeof intervalOrOptions === 'number') {
      this.intervalMs = intervalOrOptions;
      this.timeoutMs = 520;
    } else {
      this.intervalMs = intervalOrOptions.intervalMs ?? 52;
      this.timeoutMs = Math.max(30, intervalOrOptions.timeoutMs ?? 520);
      this.onTimeout = intervalOrOptions.onTimeout;
    }
  }

  /** Ставит значение в троттлинговую очередь (коалесцирует частые события во время драга/стрима) */
  enqueue(payload: T): void {
    this.pending = payload;
    this.schedule();
  }

  /**
   * Гарантированно отправляет финальное значение без ожидания троттлинга (на pointerup
   * или при клике на пресет / кнопку питания).
   */
  flush(payload?: T): void {
    if (payload !== undefined) {
      this.pending = payload;
    }
    this.forceImmediate = true;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.drain();
  }

  /** Отменяет ожидающую отправку и сбрасывает зависшее состояние (при отключении/реконнекте) */
  clear(): void {
    this.pending = null;
    this.forceImmediate = false;
    this.inFlight = false;
    this.inFlightGen += 1;
    this.consecutiveTimeouts = 0;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.clearWatchdog();
  }

  private clearWatchdog(): void {
    if (this.watchdogTimer !== null) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private schedule(): void {
    if (this.inFlight) return;
    if (this.forceImmediate) {
      this.drain();
      return;
    }
    const elapsed = Date.now() - this.lastSentAt;
    if (elapsed >= this.intervalMs) {
      this.drain();
      return;
    }
    if (this.timer === null) {
      const waitMs = Math.max(1, this.intervalMs - elapsed);
      this.timer = setTimeout(() => {
        this.timer = null;
        this.drain();
      }, waitMs);
    }
  }

  private drain(): void {
    if (this.inFlight || this.pending === null) return;
    const payload = this.pending;
    this.pending = null;
    this.forceImmediate = false;
    this.inFlight = true;
    this.inFlightGen += 1;
    const myGen = this.inFlightGen;
    this.lastSentAt = Date.now();

    this.clearWatchdog();
    this.watchdogTimer = setTimeout(() => {
      if (this.inFlightGen !== myGen || !this.inFlight) return;
      this.watchdogTimer = null;
      this.inFlight = false;
      this.inFlightGen += 1;
      this.consecutiveTimeouts += 1;
      this.onTimeout?.(this.consecutiveTimeouts);
      if (this.pending !== null) {
        this.schedule();
      }
    }, this.timeoutMs);

    void this.sender(payload)
      .then(() => {
        if (this.inFlightGen !== myGen) return;
        this.consecutiveTimeouts = 0;
      })
      .catch(() => {
        // Ошибки записи обрабатываются внутри sender, очередь не должна зависать
      })
      .finally(() => {
        if (this.inFlightGen !== myGen) return;
        this.clearWatchdog();
        this.inFlight = false;
        if (this.pending !== null) {
          this.schedule();
        }
      });
  }
}
