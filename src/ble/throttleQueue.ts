/**
 * Адаптивная анти-дедлок очередь защиты GATT-канала v1.7.0 (до 35 Гц при быстром контроллере):
 * — Два раздельных слота: `pendingPriority` (цвет / питание / коммит) и `pending` (стрим);
 * — Adaptive Frame Pacing: измеряет реальное время записи `sender` (EMA RTT).
 *   Если контроллер отвечает быстро — держит целевые `28–32 мс` (~31–35 Гц).
 *   Если возникают задержки или перегрузки — мягко поднимает шаг (`36 -> 44 -> 52 мс`),
 *   а после серии чистых быстрых пакетов плавно возвращает обратно к максимуму;
 * — Жёсткий анти-дедлок таймаут `timeoutMs` (~520 мс) с `generation`-меткой.
 */
export interface BleThrottleQueueOptions {
  /** Базовый интервал между стримовыми пакетами, мс (по умолчанию 32) */
  intervalMs?: number;
  /** Минимальный шаг при адаптивном ускорении, мс */
  minIntervalMs?: number;
  /** Максимальный шаг при откате из-за задержек GATT, мс */
  maxIntervalMs?: number;
  /** Включить адаптивный pacing по реальному RTT записей */
  adaptive?: boolean;
  /** Жёсткий таймаут одного вызова sender, мс (по умолчанию 520) */
  timeoutMs?: number;
  /** Колбэк при срабатывании таймаута (получает число таймаутов подряд) */
  onTimeout?: (consecutiveTimeouts: number) => void;
  /** Колбэк при изменении текущего адаптивного интервала */
  onPacingChange?: (intervalMs: number) => void;
}

export class BleThrottleQueue<T> {
  private minIntervalMs: number;
  private maxIntervalMs: number;
  private currentIntervalMs: number;
  private adaptive: boolean;
  private readonly timeoutMs: number;
  private readonly onTimeout?: (consecutiveTimeouts: number) => void;
  private readonly onPacingChange?: (intervalMs: number) => void;
  private readonly sender: (payload: T) => Promise<void>;

  private pendingArm: T | null = null;
  private priorityQueue: T[] = [];
  private pending: T | null = null;
  private inFlight = false;
  private inFlightGen = 0;
  private consecutiveTimeouts = 0;
  private fastStreak = 0;
  private emaRttMs = 12;
  private lastSentAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private watchdogTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    sender: (payload: T) => Promise<void>,
    intervalOrOptions: number | BleThrottleQueueOptions = 32,
  ) {
    this.sender = sender;
    if (typeof intervalOrOptions === 'number') {
      this.minIntervalMs = intervalOrOptions;
      this.maxIntervalMs = Math.max(intervalOrOptions, 54);
      this.currentIntervalMs = intervalOrOptions;
      this.adaptive = false;
      this.timeoutMs = 520;
    } else {
      const base = intervalOrOptions.intervalMs ?? 32;
      this.minIntervalMs = intervalOrOptions.minIntervalMs ?? base;
      this.maxIntervalMs = Math.max(this.minIntervalMs, intervalOrOptions.maxIntervalMs ?? 54);
      this.currentIntervalMs = Math.max(this.minIntervalMs, Math.min(this.maxIntervalMs, base));
      this.adaptive = Boolean(intervalOrOptions.adaptive);
      this.timeoutMs = Math.max(30, intervalOrOptions.timeoutMs ?? 520);
      this.onTimeout = intervalOrOptions.onTimeout;
      this.onPacingChange = intervalOrOptions.onPacingChange;
    }
  }

  /** Обновляет границы pacing (например, при переключении Стандарт / Ультра 45 Гц / Макс 50 Гц) */
  setPacing(opts: { minMs: number; baseMs: number; maxMs: number; adaptive: boolean }): void {
    this.minIntervalMs = Math.max(14, Math.round(opts.minMs));
    this.maxIntervalMs = Math.max(this.minIntervalMs, Math.round(opts.maxMs));
    this.adaptive = opts.adaptive;
    const next = Math.max(
      this.minIntervalMs,
      Math.min(this.maxIntervalMs, Math.round(opts.baseMs)),
    );
    if (next !== this.currentIntervalMs) {
      this.currentIntervalMs = next;
      this.onPacingChange?.(this.currentIntervalMs);
    }
    this.fastStreak = 0;
  }

  getCurrentIntervalMs(): number {
    return this.currentIntervalMs;
  }

  /** Ставит потоковое значение в троттлинговый слот (не затирает pendingPriority!) */
  enqueue(payload: T): void {
    this.pending = payload;
    this.schedule();
  }

  /** Ставит служебный пакет подготовки (например ELK BR=100%) с наивысшим приоритетом ДО pendingPriority */
  flushArm(payload: T): void {
    this.pendingArm = payload;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.drain();
  }

  /** Гарантированно отправляет приоритетное значение поверх стрима без ожидания троттлинга */
  flush(payload?: T): void {
    if (payload !== undefined) {
      this.priorityQueue = [payload];
    } else if (this.pending !== null && this.priorityQueue.length === 0) {
      this.priorityQueue = [this.pending];
      this.pending = null;
    }
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.drain();
  }

  /** Гарантированно отправляет пару приоритетных пакетов строго по порядку (например RGB + BR) */
  flushPair(first: T, second: T): void {
    this.flushSequence([first, second]);
  }

  /** Гарантированно отправляет последовательность приоритетных пакетов по порядку (например BR -> Speed -> Mode) */
  flushSequence(items: readonly T[], dropStream = false): void {
    if (items.length === 0) return;
    if (dropStream) {
      this.pending = null;
      this.pendingArm = null;
    }
    this.priorityQueue = [...items];
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.drain();
  }

  /** Сбрасывает устаревший пакет из стримового слота (например, при переходе в аппаратный режим чипа) */
  clearStream(): void {
    this.pending = null;
    this.pendingArm = null;
  }

  clear(): void {
    this.pendingArm = null;
    this.priorityQueue = [];
    this.pending = null;
    this.inFlight = false;
    this.inFlightGen += 1;
    this.consecutiveTimeouts = 0;
    this.fastStreak = 0;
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
    return this.pendingArm !== null || this.priorityQueue.length > 0 || this.pending !== null;
  }

  private adjustPacingOnWrite(rttMs: number, ok: boolean): void {
    if (!this.adaptive) return;
    if (!ok) {
      this.fastStreak = 0;
      const bumped = Math.min(this.maxIntervalMs, this.currentIntervalMs + 8);
      if (bumped !== this.currentIntervalMs) {
        this.currentIntervalMs = bumped;
        this.onPacingChange?.(this.currentIntervalMs);
      }
      return;
    }

    this.emaRttMs = this.emaRttMs * 0.72 + rttMs * 0.28;

    if (rttMs > this.currentIntervalMs * 1.15 || this.emaRttMs > this.currentIntervalMs * 0.92) {
      this.fastStreak = 0;
      const target = Math.min(
        this.maxIntervalMs,
        Math.max(this.currentIntervalMs + 4, Math.ceil(this.emaRttMs * 1.18)),
      );
      if (target !== this.currentIntervalMs) {
        this.currentIntervalMs = target;
        this.onPacingChange?.(this.currentIntervalMs);
      }
    } else if (this.currentIntervalMs > this.minIntervalMs) {
      this.fastStreak += 1;
      if (this.fastStreak >= 14 && this.emaRttMs < this.currentIntervalMs * 0.74) {
        this.fastStreak = 0;
        const faster = Math.max(this.minIntervalMs, this.currentIntervalMs - 2);
        if (faster !== this.currentIntervalMs) {
          this.currentIntervalMs = faster;
          this.onPacingChange?.(this.currentIntervalMs);
        }
      }
    }
  }

  private schedule(): void {
    if (this.inFlight || !this.hasPending()) return;
    if (this.pendingArm !== null || this.priorityQueue.length > 0) {
      this.drain();
      return;
    }
    const elapsed = Date.now() - this.lastSentAt;
    if (elapsed >= this.currentIntervalMs) {
      this.drain();
      return;
    }
    if (this.timer === null) {
      const waitMs = Math.max(1, this.currentIntervalMs - elapsed);
      this.timer = setTimeout(() => {
        this.timer = null;
        this.drain();
      }, waitMs);
    }
  }

  private drain(): void {
    if (this.inFlight || !this.hasPending()) return;

    let payload: T;
    if (this.pendingArm !== null) {
      payload = this.pendingArm;
      this.pendingArm = null;
    } else if (this.priorityQueue.length > 0) {
      payload = this.priorityQueue.shift() as T;
    } else if (this.pending !== null) {
      payload = this.pending;
      this.pending = null;
    } else {
      return;
    }

    this.inFlight = true;
    this.inFlightGen += 1;
    const myGen = this.inFlightGen;
    const writeStartedAt = Date.now();
    this.lastSentAt = writeStartedAt;

    this.clearWatchdog();
    this.watchdogTimer = setTimeout(() => {
      if (this.inFlightGen !== myGen || !this.inFlight) return;
      this.watchdogTimer = null;
      this.inFlight = false;
      this.inFlightGen += 1;
      this.consecutiveTimeouts += 1;
      this.adjustPacingOnWrite(this.timeoutMs, false);
      this.onTimeout?.(this.consecutiveTimeouts);
      if (this.hasPending()) {
        this.schedule();
      }
    }, this.timeoutMs);

    void this.sender(payload)
      .then(() => {
        if (this.inFlightGen !== myGen) return;
        this.consecutiveTimeouts = 0;
        this.adjustPacingOnWrite(Math.max(0, Date.now() - writeStartedAt), true);
      })
      .catch(() => {
        if (this.inFlightGen !== myGen) return;
        this.adjustPacingOnWrite(this.currentIntervalMs * 1.5, false);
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
