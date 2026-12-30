/**
 * Неубиваемая очередь защиты GATT-канала от перегрузки и дедлоков при 120 Гц драге и стриме музыки (v1.6.0):
 * — Два раздельных слота: `pendingPriority` (цвет / питание / финальный коммит) и `pending` (стрим яркости);
 *   потоковые кадры яркости музыки НИКОГДА не могут перетереть ожидающий пакет цвета из RGB-круга!
 * — Ограничивает частоту стрима до 1 пакета в `intervalMs` (~52 мс);
 * — Сериализует async-записи, чтобы Android BluetoothGatt не возвращал GATT_BUSY;
 * — Защищена жёстким таймаутом `timeoutMs` (~520 мс) с `generation`-меткой от зависших GATT-колбэков;
 * — Гарантирует немедленную отправку приоритетного пакета при `flush()`.
 */
export interface BleThrottleQueueOptions {
  /** Минимальный интервал между стримовыми пакетами, мс (по умолчанию 52) */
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

  private pendingPriority: T | null = null;
  private pending: T | null = null;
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

  /** Ставит потоковое значение в троттлинговый слот (не затирает pendingPriority!) */
  enqueue(payload: T): void {
    this.pending = payload;
    this.schedule();
  }

  /**
   * Гарантированно отправляет приоритетное значение (цвет из круга / питание / финальный коммит)
   * поверх стрима без ожидания троттлинга.
   */
  flush(payload?: T): void {
    if (payload !== undefined) {
      this.pendingPriority = payload;
    } else if (this.pending !== null && this.pendingPriority === null) {
      this.pendingPriority = this.pending;
      this.pending = null;
    }
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.drain();
  }

  /** Отменяет ожидающую отправку и сбрасывает зависшее состояние (при отключении/реконнекте) */
  clear(): void {
    this.pendingPriority = null;
    this.pending = null;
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

  private hasPending(): boolean {
    return this.pendingPriority !== null || this.pending !== null;
  }

  private schedule(): void {
    if (this.inFlight || !this.hasPending()) return;
    if (this.pendingPriority !== null) {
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
    if (this.inFlight || !this.hasPending()) return;

    let payload: T;
    if (this.pendingPriority !== null) {
      payload = this.pendingPriority;
      this.pendingPriority = null;
    } else if (this.pending !== null) {
      payload = this.pending;
      this.pending = null;
    } else {
      return;
    }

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
      if (this.hasPending()) {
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
        if (this.hasPending()) {
          this.schedule();
        }
      });
  }
}
