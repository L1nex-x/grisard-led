package app.grisard.led;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.service.quicksettings.Tile;
import android.service.quicksettings.TileService;
import androidx.core.content.ContextCompat;

/**
 * Плитка быстрых настроек Android (Quick Settings Tile):
 * позволяет в 1 тап включить или выключить RGB-ленту прямо из верхней шторки Android,
 * не открывая само приложение.
 */
public class LedQuickTileService extends TileService {

    public static void requestTileRefresh(Context ctx) {
        try {
            requestListeningState(ctx.getApplicationContext(), new ComponentName(ctx, LedQuickTileService.class));
        } catch (Exception ignored) {
            // ignore
        }
    }

    @Override
    public void onStartListening() {
        super.onStartListening();
        syncTileUi();
    }

    @Override
    public void onClick() {
        super.onClick();
        String savedId = LedNativePrefs.getLastDeviceId(this);
        if (savedId == null || savedId.isEmpty()) {
            // Если лента ещё не привязана — открываем приложение для первого подключения
            Intent open = new Intent(this, MainActivity.class);
            open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                android.app.PendingIntent pi = android.app.PendingIntent.getActivity(
                    this,
                    4199,
                    open,
                    android.app.PendingIntent.FLAG_UPDATE_CURRENT | android.app.PendingIntent.FLAG_IMMUTABLE
                );
                startActivityAndCollapse(pi);
            } else {
                startActivityLegacy(open);
            }
            return;
        }

        boolean nextPower = !LedNativePrefs.getPower(this);
        LedNativePrefs.savePower(this, nextPower);
        syncTileUi();

        Intent toggleIntent = new Intent(this, LedBackgroundService.class);
        toggleIntent.setAction(LedBackgroundService.ACTION_QUICK_TOGGLE_POWER);
        toggleIntent.putExtra("power", nextPower);
        try {
            if (LedBackgroundService.canStartForegroundFor(this, LedBackgroundService.AUDIO_NONE, LedBackgroundService.KEEP_TIMER)) {
                ContextCompat.startForegroundService(this, toggleIntent);
            } else {
                startService(toggleIntent);
            }
        } catch (Exception ignored) {
            // ignore
        }
    }

    @SuppressWarnings("deprecation")
    private void startActivityLegacy(Intent intent) {
        startActivityAndCollapse(intent);
    }

    private void syncTileUi() {
        Tile tile = getQsTile();
        if (tile == null) return;
        String savedId = LedNativePrefs.getLastDeviceId(this);
        if (savedId == null || savedId.isEmpty()) {
            tile.setState(Tile.STATE_UNAVAILABLE);
            tile.setLabel("Grisard LED");
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                tile.setSubtitle("Подключите ленту");
            }
        } else {
            boolean isOn = LedNativePrefs.getPower(this);
            tile.setState(isOn ? Tile.STATE_ACTIVE : Tile.STATE_INACTIVE);
            tile.setLabel("Grisard LED");
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                tile.setSubtitle(isOn ? "Включена" : "Выключена");
            }
        }
        tile.updateTile();
    }
}
