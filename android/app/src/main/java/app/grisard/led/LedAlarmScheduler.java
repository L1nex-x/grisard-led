package app.grisard.led;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import java.util.Calendar;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Системный планировщик ночного таймера и расписаний по дням недели (Android AlarmManager):
 * — Использует AlarmManager.setAlarmClock(...) — пробивает даже самый агрессивный Doze Mode
 *   на Xiaomi/HyperOS, Samsung OneUI и Honor MagicOS;
 * — Безопасно проверяет canScheduleExactAlarms() на API 31+ и при отсутствии права падает в
 *   setAndAllowWhileIdle без SecurityException;
 * — Автоматически вычисляет ближайшее событие среди одноразового ночного таймера и до 5 расписаний.
 */
public final class LedAlarmScheduler {

    public static final String EXTRA_ALARM_KIND = "alarmKind"; // sleep_timer | schedule_off | schedule_sunrise
    public static final String EXTRA_SOFT_FADE = "softFade";
    public static final String EXTRA_TARGET_END_MS = "targetEndMs";
    public static final String EXTRA_DURATION_MIN = "durationMin";
    public static final String EXTRA_SCHEDULE_ID = "scheduleId";

    private static final int REQUEST_CODE_ALARM = 4160;
    private static final long SOFT_FADE_LEAD_MS = 120_000L; // за 2 минуты до выключения

    private LedAlarmScheduler() {}

    public static boolean canScheduleExactAlarms(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true;
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        return am != null && am.canScheduleExactAlarms();
    }

    /** Пересчитывает и ставит ближайший системный будильник из SharedPreferences (таймер + расписания). */
    public static void rescheduleNext(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;

        long now = System.currentTimeMillis();
        long bestTriggerMs = Long.MAX_VALUE;
        String bestKind = null;
        boolean bestSoftFade = true;
        long bestTargetEndMs = 0L;
        int bestDurationMin = 20;
        String bestScheduleId = null;

        // 1. Одноразовый ночной таймер выключения
        long timerEndMs = LedNativePrefs.getSleepTimerEndMs(ctx);
        if (timerEndMs > now + 2000L) {
            boolean softFade = LedNativePrefs.getSleepTimerSoftFade(ctx);
            long lead = softFade ? SOFT_FADE_LEAD_MS : 0L;
            long trigger = Math.max(now + 2000L, timerEndMs - lead);
            bestTriggerMs = trigger;
            bestKind = "sleep_timer";
            bestSoftFade = softFade;
            bestTargetEndMs = timerEndMs;
        } else if (timerEndMs > 0L) {
            // Просроченный таймер подчищаем
            LedNativePrefs.clearSleepTimer(ctx);
        }

        // 2. Повторяющиеся расписания по дням недели (JSON)
        try {
            JSONArray arr = new JSONArray(LedNativePrefs.getSchedulesJson(ctx));
            for (int i = 0; i < arr.length(); i++) {
                JSONObject item = arr.optJSONObject(i);
                if (item == null || !item.optBoolean("enabled", false)) continue;
                int hour = Math.max(0, Math.min(23, item.optInt("hour", 0)));
                int minute = Math.max(0, Math.min(59, item.optInt("minute", 0)));
                int daysMask = item.optInt("daysMask", 0x7f); // бит 0 = Пн ... бит 6 = Вс
                if (daysMask == 0) continue;

                String action = item.optString("action", "off");
                boolean softFade = item.optBoolean("softFade", true);
                int durationMin = Math.max(5, Math.min(45, item.optInt("durationMin", 20)));
                String id = item.optString("id", "sch-" + i);

                long nextOccurMs = computeNextOccurrenceMs(now, hour, minute, daysMask);
                if (nextOccurMs <= now) continue;

                long lead = ("off".equals(action) && softFade) ? SOFT_FADE_LEAD_MS : 0L;
                long trigger = Math.max(now + 2000L, nextOccurMs - lead);
                if (trigger < bestTriggerMs) {
                    bestTriggerMs = trigger;
                    bestKind = "sunrise".equals(action) ? "schedule_sunrise" : "schedule_off";
                    bestSoftFade = softFade;
                    bestTargetEndMs = nextOccurMs;
                    bestDurationMin = durationMin;
                    bestScheduleId = id;
                }
            }
        } catch (Exception ignored) {
            // ignore broken JSON
        }

        PendingIntent existing = buildAlarmPendingIntent(ctx, null, false, 0L, 20, null, PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE);
        if (existing != null) {
            am.cancel(existing);
            existing.cancel();
        }

        if (bestKind == null || bestTriggerMs == Long.MAX_VALUE) {
            return;
        }

        PendingIntent firePi = buildAlarmPendingIntent(
            ctx,
            bestKind,
            bestSoftFade,
            bestTargetEndMs,
            bestDurationMin,
            bestScheduleId,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        try {
            if (canScheduleExactAlarms(ctx)) {
                Intent showIntent = new Intent(ctx, MainActivity.class);
                PendingIntent showPi = PendingIntent.getActivity(
                    ctx,
                    REQUEST_CODE_ALARM + 1,
                    showIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                );
                am.setAlarmClock(new AlarmManager.AlarmClockInfo(bestTriggerMs, showPi), firePi);
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, bestTriggerMs, firePi);
            } else {
                am.set(AlarmManager.RTC_WAKEUP, bestTriggerMs, firePi);
            }
        } catch (SecurityException se) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, bestTriggerMs, firePi);
            }
        }
    }

    /** Вычисляет ближайшее время срабатывания по битовой маске (бит 0 = Пн .. бит 6 = Вс) */
    public static long computeNextOccurrenceMs(long nowMs, int hour, int minute, int daysMask) {
        Calendar base = Calendar.getInstance();
        base.setTimeInMillis(nowMs);

        for (int offsetDays = 0; offsetDays < 8; offsetDays++) {
            Calendar cand = (Calendar) base.clone();
            cand.add(Calendar.DAY_OF_YEAR, offsetDays);
            cand.set(Calendar.HOUR_OF_DAY, hour);
            cand.set(Calendar.MINUTE, minute);
            cand.set(Calendar.SECOND, 0);
            cand.set(Calendar.MILLISECOND, 0);

            if (cand.getTimeInMillis() <= nowMs + 1500L) continue;

            int calDow = cand.get(Calendar.DAY_OF_WEEK); // Sun=1, Mon=2 .. Sat=7
            int bitIndex = (calDow == Calendar.SUNDAY) ? 6 : (calDow - Calendar.MONDAY);
            if ((daysMask & (1 << bitIndex)) != 0) {
                return cand.getTimeInMillis();
            }
        }
        return 0L;
    }

    private static PendingIntent buildAlarmPendingIntent(
        Context ctx,
        String kind,
        boolean softFade,
        long targetEndMs,
        int durationMin,
        String scheduleId,
        int flags
    ) {
        Intent intent = new Intent(ctx, LedAlarmReceiver.class);
        intent.setAction("app.grisard.led.action.ALARM_TRIGGER");
        if (kind != null) {
            intent.putExtra(EXTRA_ALARM_KIND, kind);
            intent.putExtra(EXTRA_SOFT_FADE, softFade);
            intent.putExtra(EXTRA_TARGET_END_MS, targetEndMs);
            intent.putExtra(EXTRA_DURATION_MIN, durationMin);
            if (scheduleId != null) {
                intent.putExtra(EXTRA_SCHEDULE_ID, scheduleId);
            }
        }
        return PendingIntent.getBroadcast(ctx, REQUEST_CODE_ALARM, intent, flags);
    }
}
