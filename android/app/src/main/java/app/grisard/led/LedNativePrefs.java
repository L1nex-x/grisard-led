package app.grisard.led;

import android.content.Context;
import android.content.SharedPreferences;
import androidx.annotation.Nullable;

/**
 * Потокобезопасное нативное хранилище Grisard LED v1.6.0 (SharedPreferences):
 * хранит последний BLE-контроллер, калибровку, состояние питания/цвета, ночной таймер и расписания,
 * чтобы LedBackgroundService, LedAlarmReceiver, LedBootReceiver и LedQuickTileService работали
 * полностью автономно даже при выгруженном WebView.
 */
public final class LedNativePrefs {

    private static final String PREFS_NAME = "grisard_led_native_v16";

    private static final String KEY_DEVICE_ID = "device_id";
    private static final String KEY_DEVICE_NAME = "device_name";
    private static final String KEY_PROTOCOL = "protocol";
    private static final String KEY_PROTOCOL_OVERRIDE = "protocol_override";
    private static final String KEY_CHANNEL_ORDER = "channel_order";
    private static final String KEY_CAL_PROFILE = "cal_profile";
    private static final String KEY_CAL_R = "cal_r";
    private static final String KEY_CAL_G = "cal_g";
    private static final String KEY_CAL_B = "cal_b";
    private static final String KEY_STREAM_SMOOTHNESS = "stream_smoothness";
    private static final String KEY_STATIC_DIMMING = "static_dimming";
    private static final String KEY_DIMMING_MIGRATED_182 = "dimming_migrated_182";
    private static final String KEY_FLOOR_MIGRATED_184 = "floor_migrated_184";
    private static final String KEY_TURN_ON_FLOOR_G = "turn_on_floor_g";
    private static final String KEY_TURN_ON_FLOOR_B = "turn_on_floor_b";
    private static final String KEY_MUSIC_BACKDROP_JSON = "music_backdrop_json";
    private static final String KEY_DYNAMIC_STATE_JSON = "dynamic_state_json";
    private static final String KEY_ACTIVE_ENGINE_MODE = "active_engine_mode";
    private static final String KEY_CUSTOM_STRIP_NAME = "custom_strip_name";
    private static final String KEY_POWER = "power";
    private static final String KEY_COLOR_R = "color_r";
    private static final String KEY_COLOR_G = "color_g";
    private static final String KEY_COLOR_B = "color_b";
    private static final String KEY_BRIGHTNESS = "brightness";

    private static final String KEY_TIMER_END_MS = "timer_end_ms";
    private static final String KEY_TIMER_SOFT_FADE = "timer_soft_fade";
    private static final String KEY_TIMER_MODE = "timer_mode";
    private static final String KEY_TIMER_CLOCK_LABEL = "timer_clock_label";

    private static final String KEY_SCHEDULES_JSON = "schedules_json";

    private LedNativePrefs() {}

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static void saveLastDevice(Context ctx, String deviceId, String name, String protocol) {
        prefs(ctx)
            .edit()
            .putString(KEY_DEVICE_ID, deviceId)
            .putString(KEY_DEVICE_NAME, name)
            .putString(KEY_PROTOCOL, protocol != null ? protocol : "elk-bledom")
            .apply();
    }

    @Nullable
    public static String getLastDeviceId(Context ctx) {
        return prefs(ctx).getString(KEY_DEVICE_ID, null);
    }

    public static String getLastDeviceName(Context ctx) {
        return prefs(ctx).getString(KEY_DEVICE_NAME, "ELK-BLEDOM");
    }

    public static String getLastProtocol(Context ctx) {
        return prefs(ctx).getString(KEY_PROTOCOL, "elk-bledom");
    }

    public static String getProtocolOverride(Context ctx) {
        return prefs(ctx).getString(KEY_PROTOCOL_OVERRIDE, "auto");
    }

    public static String getChannelOrder(Context ctx) {
        return prefs(ctx).getString(KEY_CHANNEL_ORDER, "RGB");
    }

    private static void ensureCalibrationMigration184(Context ctx) {
        SharedPreferences p = prefs(ctx);
        if (!p.getBoolean(KEY_FLOOR_MIGRATED_184, false)) {
            p.edit()
                .putBoolean(KEY_DIMMING_MIGRATED_182, true)
                .putBoolean(KEY_FLOOR_MIGRATED_184, true)
                .putString(KEY_CAL_PROFILE, "grisard-rgb")
                .putString(KEY_STATIC_DIMMING, "software")
                .putInt(KEY_TURN_ON_FLOOR_G, LedProtocolCodec.DEFAULT_TURN_ON_FLOOR_G)
                .putInt(KEY_TURN_ON_FLOOR_B, LedProtocolCodec.DEFAULT_TURN_ON_FLOOR_B)
                .apply();
        }
    }

    public static String getCalibrationProfile(Context ctx) {
        ensureCalibrationMigration184(ctx);
        return prefs(ctx).getString(KEY_CAL_PROFILE, "grisard-rgb");
    }

    public static int getCalBalR(Context ctx) {
        return prefs(ctx).getInt(KEY_CAL_R, 100);
    }

    public static int getCalBalG(Context ctx) {
        return prefs(ctx).getInt(KEY_CAL_G, 100);
    }

    public static int getCalBalB(Context ctx) {
        return prefs(ctx).getInt(KEY_CAL_B, 100);
    }

    public static String getStreamSmoothness(Context ctx) {
        return prefs(ctx).getString(KEY_STREAM_SMOOTHNESS, "ultra");
    }

    public static String getStaticDimming(Context ctx) {
        ensureCalibrationMigration184(ctx);
        return prefs(ctx).getString(KEY_STATIC_DIMMING, "software");
    }

    public static int getTurnOnFloorG(Context ctx) {
        ensureCalibrationMigration184(ctx);
        return Math.max(0, Math.min(LedProtocolCodec.MAX_TURN_ON_FLOOR, prefs(ctx).getInt(KEY_TURN_ON_FLOOR_G, LedProtocolCodec.DEFAULT_TURN_ON_FLOOR_G)));
    }

    public static int getTurnOnFloorB(Context ctx) {
        ensureCalibrationMigration184(ctx);
        return Math.max(0, Math.min(LedProtocolCodec.MAX_TURN_ON_FLOOR, prefs(ctx).getInt(KEY_TURN_ON_FLOOR_B, LedProtocolCodec.DEFAULT_TURN_ON_FLOOR_B)));
    }

    public static void saveStreamSmoothness(Context ctx, String smoothness) {
        String s = "standard".equals(smoothness) || "adaptive".equals(smoothness) ? smoothness : "ultra";
        prefs(ctx).edit().putString(KEY_STREAM_SMOOTHNESS, s).apply();
    }

    public static void saveMusicBackdropJson(Context ctx, String json) {
        prefs(ctx).edit().putString(KEY_MUSIC_BACKDROP_JSON, json != null ? json : "").apply();
    }

    public static String getMusicBackdropJson(Context ctx) {
        return prefs(ctx).getString(KEY_MUSIC_BACKDROP_JSON, "");
    }

    public static void saveDynamicStateJson(Context ctx, String json) {
        prefs(ctx).edit().putString(KEY_DYNAMIC_STATE_JSON, json != null ? json : "").apply();
    }

    public static String getDynamicStateJson(Context ctx) {
        return prefs(ctx).getString(KEY_DYNAMIC_STATE_JSON, "");
    }

    public static void saveActiveEngineMode(Context ctx, String mode) {
        prefs(ctx).edit().putString(KEY_ACTIVE_ENGINE_MODE, mode != null ? mode : "none").apply();
    }

    public static String getActiveEngineMode(Context ctx) {
        return prefs(ctx).getString(KEY_ACTIVE_ENGINE_MODE, "none");
    }

    public static void saveCustomStripName(Context ctx, @Nullable String name) {
        String clean = name != null ? name.trim() : "";
        if (clean.length() > 28) clean = clean.substring(0, 28);
        prefs(ctx).edit().putString(KEY_CUSTOM_STRIP_NAME, clean).apply();
    }

    public static String getCustomStripName(Context ctx) {
        return prefs(ctx).getString(KEY_CUSTOM_STRIP_NAME, "");
    }

    public static void saveConfig(
        Context ctx,
        String protocolOverride,
        String channelOrder,
        String calProfile,
        int balR,
        int balG,
        int balB,
        String streamSmoothness,
        String staticDimming,
        int turnOnFloorG,
        int turnOnFloorB
    ) {
        String smooth = "standard".equals(streamSmoothness) || "adaptive".equals(streamSmoothness)
            ? streamSmoothness
            : "ultra";
        String dimming = "hardware".equals(staticDimming) ? "hardware" : "software";
        prefs(ctx)
            .edit()
            .putString(KEY_PROTOCOL_OVERRIDE, protocolOverride != null ? protocolOverride : "auto")
            .putString(KEY_CHANNEL_ORDER, channelOrder != null ? channelOrder : "RGB")
            .putString(KEY_CAL_PROFILE, calProfile != null ? calProfile : "grisard-rgb")
            .putInt(KEY_CAL_R, Math.max(50, Math.min(100, balR)))
            .putInt(KEY_CAL_G, Math.max(50, Math.min(100, balG)))
            .putInt(KEY_CAL_B, Math.max(50, Math.min(100, balB)))
            .putString(KEY_STREAM_SMOOTHNESS, smooth)
            .putBoolean(KEY_DIMMING_MIGRATED_182, true)
            .putBoolean(KEY_FLOOR_MIGRATED_184, true)
            .putString(KEY_STATIC_DIMMING, dimming)
            .putInt(KEY_TURN_ON_FLOOR_G, Math.max(0, Math.min(LedProtocolCodec.MAX_TURN_ON_FLOOR, turnOnFloorG)))
            .putInt(KEY_TURN_ON_FLOOR_B, Math.max(0, Math.min(LedProtocolCodec.MAX_TURN_ON_FLOOR, turnOnFloorB)))
            .apply();
    }

    public static void savePower(Context ctx, boolean on) {
        prefs(ctx).edit().putBoolean(KEY_POWER, on).apply();
    }

    public static boolean getPower(Context ctx) {
        return prefs(ctx).getBoolean(KEY_POWER, false);
    }

    public static void saveColorAndBrightness(Context ctx, int r, int g, int b, int brightness) {
        prefs(ctx)
            .edit()
            .putInt(KEY_COLOR_R, Math.max(0, Math.min(255, r)))
            .putInt(KEY_COLOR_G, Math.max(0, Math.min(255, g)))
            .putInt(KEY_COLOR_B, Math.max(0, Math.min(255, b)))
            .putInt(KEY_BRIGHTNESS, Math.max(1, Math.min(100, brightness)))
            .apply();
    }

    public static int[] getLastColor(Context ctx) {
        SharedPreferences p = prefs(ctx);
        return new int[] {
            p.getInt(KEY_COLOR_R, 245),
            p.getInt(KEY_COLOR_G, 146),
            p.getInt(KEY_COLOR_B, 64),
        };
    }

    public static int getLastBrightness(Context ctx) {
        return prefs(ctx).getInt(KEY_BRIGHTNESS, 82);
    }

    public static void saveSleepTimer(
        Context ctx,
        long endAtMs,
        boolean softFade,
        @Nullable String mode,
        @Nullable String clockLabel
    ) {
        prefs(ctx)
            .edit()
            .putLong(KEY_TIMER_END_MS, endAtMs)
            .putBoolean(KEY_TIMER_SOFT_FADE, softFade)
            .putString(KEY_TIMER_MODE, mode != null ? mode : "duration")
            .putString(KEY_TIMER_CLOCK_LABEL, clockLabel)
            .apply();
    }

    public static void clearSleepTimer(Context ctx) {
        prefs(ctx)
            .edit()
            .remove(KEY_TIMER_END_MS)
            .remove(KEY_TIMER_CLOCK_LABEL)
            .apply();
    }

    public static long getSleepTimerEndMs(Context ctx) {
        return prefs(ctx).getLong(KEY_TIMER_END_MS, 0L);
    }

    public static boolean getSleepTimerSoftFade(Context ctx) {
        return prefs(ctx).getBoolean(KEY_TIMER_SOFT_FADE, true);
    }

    public static void saveSchedulesJson(Context ctx, String json) {
        prefs(ctx).edit().putString(KEY_SCHEDULES_JSON, json != null ? json : "[]").apply();
    }

    public static String getSchedulesJson(Context ctx) {
        return prefs(ctx).getString(KEY_SCHEDULES_JSON, "[]");
    }
}
