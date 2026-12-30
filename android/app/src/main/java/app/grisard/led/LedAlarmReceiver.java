package app.grisard.led;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.PowerManager;
import androidx.core.content.ContextCompat;

/**
 * Системный BroadcastReceiver для ночного таймера выключения и расписаний:
 * просыпается даже из глубокого Doze Mode, берёт кратковременный PARTIAL_WAKE_LOCK (3 мин)
 * и передаёт исполнение в LedBackgroundService (подключение к BLE -> плавное затухание -> 3x power:false).
 */
public class LedAlarmReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;

        // Временный WakeLock, чтобы CPU не уснул до запуска сервиса
        try {
            PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                PowerManager.WakeLock wl = pm.newWakeLock(
                    PowerManager.PARTIAL_WAKE_LOCK,
                    "GrisardLED::AlarmReceiverWake"
                );
                wl.setReferenceCounted(false);
                wl.acquire(180_000L);
            }
        } catch (Exception ignored) {
            // ignore
        }

        String kind = intent.getStringExtra(LedAlarmScheduler.EXTRA_ALARM_KIND);
        if (kind == null) kind = "sleep_timer";

        Intent svc = new Intent(context, LedBackgroundService.class);
        svc.setAction(LedBackgroundService.ACTION_ALARM_FIRE);
        svc.putExtra(LedAlarmScheduler.EXTRA_ALARM_KIND, kind);
        svc.putExtra(
            LedAlarmScheduler.EXTRA_SOFT_FADE,
            intent.getBooleanExtra(LedAlarmScheduler.EXTRA_SOFT_FADE, true)
        );
        svc.putExtra(
            LedAlarmScheduler.EXTRA_TARGET_END_MS,
            intent.getLongExtra(LedAlarmScheduler.EXTRA_TARGET_END_MS, System.currentTimeMillis())
        );
        svc.putExtra(
            LedAlarmScheduler.EXTRA_DURATION_MIN,
            intent.getIntExtra(LedAlarmScheduler.EXTRA_DURATION_MIN, 20)
        );

        try {
            if (LedBackgroundService.canStartForegroundFor(context, LedBackgroundService.AUDIO_NONE, LedBackgroundService.KEEP_TIMER)) {
                ContextCompat.startForegroundService(context, svc);
            } else {
                context.startService(svc);
            }
        } catch (Exception ignored) {
            // Безопасно перепланируем следующее расписание даже при сбое запуска
            LedAlarmScheduler.rescheduleNext(context);
        }
    }
}
