/**
 * Очередь защиты GATT-канала от перегрузки при 120 Гц перетаскивании цвета/яркости.
 * — Ограничивает частоту записи до 1 пакета в `intervalMs` (~50 мс);
 * — Коалесцирует (схлопывает) промежуточные события в одно последнее значение;
 * — Сериализует async-записи, чтобы Android BluetoothGatt не возвращал GATT_BUSY;
 * — Гарантирует немедленную отправку финального пакета при вызове `flush()` (на pointerup).
 */
export class BleThrottleQueue<T> {
  private readonly intervalMs: number;
  private readonly sender: (payload: T) => Promise<void>;

  private pending: T | null = null;
  private forceImmediate = false;
  private inFlight = false;
  private lastSentAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(sender: (payload: T) => Promise<void>, intervalMs = 50) {
    this.sender = sender;
    this.intervalMs = intervalMs;
  }

  /** Ставит значение в троттлинговую очередь (коалесцирует частые события во время драга) */
  enqueue(payload: T): void {
    this.pending = payload;
    this.schedule();
  }

  /**
   * Гарантированно отправляет финальное значение без ожидания троттлинга (например, на pointerup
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

  /** Отменяет ожидающую отправку (при отключении устройства или размонтировании) */
  clear(): void {
    this.pending = null;
    this.forceImmediate = false;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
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
    this.lastSentAt = Date.now();

    void this.sender(payload)
      .catch(() => {
        // Ошибки записи обрабатываются внутри sender, очередь не должна зависать
      })
      .finally(() => {
        this.inFlight = false;
        if (this.pending !== null) {
          this.schedule();
        }
      });
  }
}
