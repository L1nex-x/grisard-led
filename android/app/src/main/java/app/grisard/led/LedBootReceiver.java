package app.grisard.led;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Восстанавливает активные расписания и ночной таймер после перезагрузки телефона,
 * обновления приложения или выдачи пользователем права SCHEDULE_EXACT_ALARM.
 */
public class LedBootReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null) return;
        LedAlarmScheduler.rescheduleNext(context);
    }
}
