package app.grisard.led;

/**
 * Чистый нативный кодек BLE-протоколов, калибровки диодов Grisard RGB и всех 7 алгоритмов
 * кастомной Динамики + циркадных кривых.
 * Повторяет 1 в 1 математику TS-слоя (protocols.ts, ledCalibration.ts, dynamicEngine.ts, circadianEngine.ts),
 * чтобы фоновая работа в Java не отличалась от UI ни на один оттенок.
 */
public final class LedProtocolCodec {

    private LedProtocolCodec() {}

    public static int clampByte(double v) {
        if (!Double.isFinite(v)) return 0;
        return Math.max(0, Math.min(255, (int) Math.round(v)));
    }

    public static int clampPercent(double v, int min, int max) {
        if (!Double.isFinite(v)) return min;
        return Math.max(min, Math.min(max, (int) Math.round(v)));
    }

    public static int[] parseHexRgb(String hex) {
        if (hex == null) return new int[] { 245, 146, 64 };
        String clean = hex.trim().replace("#", "");
        if (clean.length() != 6) return new int[] { 245, 146, 64 };
        try {
            int n = Integer.parseInt(clean, 16);
            return new int[] { (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff };
        } catch (Exception ignored) {
            return new int[] { 245, 146, 64 };
        }
    }

    /** Калибровка RGB под физические особенности 20м ленты Grisard Electric (5050/2835 + 8-бит ШИМ) */
    public static int[] calibrateRgb(
        int rIn,
        int gIn,
        int bIn,
        String profile,
        int balR,
        int balG,
        int balB
    ) {
        double r = clampByte(rIn) / 255.0;
        double g = clampByte(gIn) / 255.0;
        double b = clampByte(bIn) / 255.0;

        if ("raw".equals(profile)) {
            return new int[] {
                clampByte(r * 255.0 * (balR / 100.0)),
                clampByte(g * 255.0 * (balG / 100.0)),
                clampByte(b * 255.0 * (balB / 100.0)),
            };
        }

        double gamma = "discrete-2835".equals(profile) ? 2.15 : 2.30;
        double gainR = 1.0 * (balR / 100.0);
        double gainG = ("discrete-2835".equals(profile) ? 0.78 : 0.74) * (balG / 100.0);
        double gainB = ("discrete-2835".equals(profile) ? 0.86 : 0.84) * (balB / 100.0);

        double outR = applyChannelCurve(r, gamma, gainR);
        double outG = applyChannelCurve(g, gamma, gainG);
        double outB = applyChannelCurve(b, gamma, gainB);

        return new int[] { clampByte(outR), clampByte(outG), clampByte(outB) };
    }

    private static double applyChannelCurve(double norm, double gamma, double gain) {
        if (norm <= 0.012) return 0.0;
        double curved = Math.pow(norm, gamma) * gain * 255.0;
        if (curved > 0.5 && curved < 14.0) {
            return 14.0;
        }
        return curved;
    }

    public static int[] reorderChannels(int r, int g, int b, String order) {
        if ("RBG".equals(order)) return new int[] { r, b, g };
        if ("GRB".equals(order)) return new int[] { g, r, b };
        if ("GBR".equals(order)) return new int[] { g, b, r };
        if ("BRG".equals(order)) return new int[] { b, r, g };
        if ("BGR".equals(order)) return new int[] { b, g, r };
        return new int[] { r, g, b };
    }

    private static int[] scaleRgbByBrightness(int r, int g, int b, int brightnessPct) {
        double factor = clampPercent(brightnessPct, 0, 100) / 100.0;
        if (factor <= 0.0) return new int[] { 0, 0, 0 };
        int sr = clampByte(r * factor);
        int sg = clampByte(g * factor);
        int sb = clampByte(b * factor);
        if (sr == 0 && sg == 0 && sb == 0 && (r > 0 || g > 0 || b > 0)) {
            int maxCh = Math.max(r, Math.max(g, b));
            return new int[] { r == maxCh ? 1 : 0, g == maxCh ? 1 : 0, b == maxCh ? 1 : 0 };
        }
        return new int[] { sr, sg, sb };
    }

    private static byte[] appendChecksum(int... vals) {
        byte[] out = new byte[vals.length + 1];
        int sum = 0;
        for (int i = 0; i < vals.length; i++) {
            int v = vals[i] & 0xff;
            out[i] = (byte) v;
            sum = (sum + v) & 0xff;
        }
        out[vals.length] = (byte) sum;
        return out;
    }

    public static byte[] buildPowerPacket(String protocol, boolean on) {
        if ("triones".equals(protocol)) {
            return on
                ? new byte[] { (byte) 0xcc, 0x23, 0x33 }
                : new byte[] { (byte) 0xcc, 0x24, 0x33 };
        }
        if ("zengge".equals(protocol)) {
            return on ? appendChecksum(0x71, 0x23, 0x0f) : appendChecksum(0x71, 0x24, 0x0f);
        }
        return on
            ? new byte[] { 0x7e, 0x00, 0x04, (byte) 0xf0, 0x00, 0x01, (byte) 0xff, 0x00, (byte) 0xef }
            : new byte[] { 0x7e, 0x00, 0x04, 0x00, 0x00, 0x00, (byte) 0xff, 0x00, (byte) 0xef };
    }

    public static byte[] buildColorPacket(
        String protocol,
        int r,
        int g,
        int b,
        int brightnessPct,
        String channelOrder
    ) {
        if ("triones".equals(protocol)) {
            int[] sc = scaleRgbByBrightness(r, g, b, brightnessPct);
            int[] c = reorderChannels(sc[0], sc[1], sc[2], channelOrder);
            return new byte[] { 0x56, (byte) c[0], (byte) c[1], (byte) c[2], 0x00, (byte) 0xf0, (byte) 0xaa };
        }
        if ("zengge".equals(protocol)) {
            int[] sc = scaleRgbByBrightness(r, g, b, brightnessPct);
            int[] c = reorderChannels(sc[0], sc[1], sc[2], channelOrder);
            return appendChecksum(0x31, c[0], c[1], c[2], 0x00, 0xf0, 0x0f);
        }
        int[] c = reorderChannels(r, g, b, channelOrder);
        return new byte[] { 0x7e, 0x00, 0x05, 0x03, (byte) c[0], (byte) c[1], (byte) c[2], 0x00, (byte) 0xef };
    }

    public static byte[] buildBrightnessPacket(
        String protocol,
        int r,
        int g,
        int b,
        int brightnessPct,
        String channelOrder
    ) {
        int br = clampPercent(brightnessPct, 0, 100);
        if ("elk-bledom".equals(protocol) || protocol == null) {
            return new byte[] { 0x7e, 0x00, 0x01, (byte) br, 0x00, 0x00, 0x00, 0x00, (byte) 0xef };
        }
        return buildColorPacket(protocol, r, g, b, br, channelOrder);
    }

    public static byte[] buildHardwareModePacket(
        String protocol,
        String mode,
        int speedPct,
        int r,
        int g,
        int b,
        int brightnessPct,
        String channelOrder
    ) {
        int invSpeed = Math.max(1, Math.min(31, (int) Math.round(32.0 - (clampPercent(speedPct, 1, 100) / 100.0) * 31.0)));
        if ("triones".equals(protocol) || "zengge".equals(protocol)) {
            int mb = 0x25;
            if ("pulse".equals(mode)) mb = 0x26;
            else if ("strobe".equals(mode)) mb = 0x30;
            else if ("cozy".equals(mode)) mb = 0x29;
            if ("zengge".equals(protocol)) {
                return appendChecksum(0x61, mb, invSpeed, 0x0f);
            }
            return new byte[] { (byte) 0xbb, (byte) mb, (byte) invSpeed, 0x44 };
        }
        int mb = 0x8c;
        if ("pulse".equals(mode)) mb = 0x8e;
        else if ("strobe".equals(mode)) mb = 0x95;
        else if ("cozy".equals(mode)) mb = 0x89;
        return new byte[] { 0x7e, 0x00, 0x03, (byte) mb, 0x03, 0x00, 0x00, 0x00, (byte) 0xef };
    }

    public static byte[] buildHardwareSpeedPacket(String protocol, String mode, int speedPct) {
        if ("elk-bledom".equals(protocol)) {
            int sp = clampPercent(speedPct, 1, 100);
            return new byte[] { 0x7e, 0x00, 0x02, (byte) sp, 0x00, 0x00, 0x00, 0x00, (byte) 0xef };
        }
        return buildHardwareModePacket(protocol, mode, speedPct, 255, 255, 255, 100, "RGB");
    }

    // ==================== OKLAB ИНТЕРПОЛЯЦИЯ ====================

    private static double srgbToLin(int v255) {
        double s = Math.max(0.0, Math.min(255.0, v255)) / 255.0;
        return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    }

    private static int linToSrgb(double lin) {
        double c = Math.max(0.0, Math.min(1.0, lin));
        double s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1.0 / 2.4) - 0.055;
        return clampByte(s * 255.0);
    }

    private static double[] rgbToOklab(int[] rgb) {
        double r = srgbToLin(rgb[0]);
        double g = srgbToLin(rgb[1]);
        double b = srgbToLin(rgb[2]);
        double l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
        double m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
        double s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
        return new double[] {
            0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
            1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
            0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
        };
    }

    public static int[] interpolateOklabRgb(int[] from, int[] to, double t) {
        double u = Math.max(0.0, Math.min(1.0, t));
        if (u <= 0.0) return new int[] { from[0], from[1], from[2] };
        if (u >= 1.0) return new int[] { to[0], to[1], to[2] };
        double[] c1 = rgbToOklab(from);
        double[] c2 = rgbToOklab(to);
        double L = c1[0] + (c2[0] - c1[0]) * u;
        double a = c1[1] + (c2[1] - c1[1]) * u;
        double b = c1[2] + (c2[2] - c1[2]) * u;

        double l_ = L + 0.3963377774 * a + 0.2158037573 * b;
        double m_ = L - 0.1055613458 * a - 0.0638541728 * b;
        double s_ = L - 0.0894841775 * a - 1.291485548 * b;
        double l = l_ * l_ * l_;
        double m = m_ * m_ * m_;
        double s = s_ * s_ * s_;
        return new int[] {
            linToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
            linToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
            linToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
        };
    }

    // ==================== 7 АЛГОРИТМОВ КАСТОМНОЙ ДИНАМИКИ ====================

    public static final class DynamicSample {
        public final int r;
        public final int g;
        public final int b;
        public final int brightness;
        public final int activeIndex;

        public DynamicSample(int r, int g, int b, int brightness, int activeIndex) {
            this.r = r;
            this.g = g;
            this.b = b;
            this.brightness = brightness;
            this.activeIndex = activeIndex;
        }
    }

    /**
     * Вычисляет кадр для любого из 7 алгоритмов кастомной Динамики:
     * crossfade | breathe | pulse | fire | sparkle | step | strobe.
     */
    public static DynamicSample sampleDynamicFrame(
        int[][] colors,
        String style,
        double stepSeconds,
        int depthPct,
        long elapsedMs,
        int baseBrightness
    ) {
        int safeBr = clampPercent(baseBrightness, 1, 100);
        if (colors == null || colors.length == 0) {
            return new DynamicSample(245, 146, 64, safeBr, 0);
        }
        if (colors.length == 1) {
            return new DynamicSample(colors[0][0], colors[0][1], colors[0][2], safeBr, 0);
        }

        double depth = clampPercent(depthPct, 0, 100) / 100.0;
        double stepMs = Math.max(250.0, Math.min(15000.0, stepSeconds * 1000.0));
        double totalSteps = Math.max(0.0, (double) elapsedMs) / stepMs;
        int activeIndex = ((int) Math.floor(totalSteps)) % colors.length;
        int nextIndex = (activeIndex + 1) % colors.length;
        double progress = totalSteps - Math.floor(totalSteps);

        int[] from = colors[activeIndex];
        int[] to = colors[nextIndex];

        if ("breathe".equals(style)) {
            double wave = Math.sin(progress * Math.PI);
            double minFrac = 0.08 + (1.0 - depth) * 0.55;
            int floor = Math.max(4, (int) Math.round(safeBr * minFrac));
            int br = clampPercent(floor + (safeBr - floor) * wave, 1, 100);
            return new DynamicSample(from[0], from[1], from[2], br, activeIndex);
        }

        if ("pulse".equals(style)) {
            // Энергичная атака (0..14% шага) + экспоненциальный спад
            double env = progress < 0.14
                ? progress / 0.14
                : Math.exp(-(progress - 0.14) * (3.2 + depth * 3.0));
            double minFrac = Math.max(0.0, 0.55 - depth * 0.52);
            int floor = (int) Math.round(safeBr * minFrac);
            int br = clampPercent(floor + (safeBr - floor) * env, 0, 100);
            return new DynamicSample(from[0], from[1], from[2], br, activeIndex);
        }

        if ("fire".equals(style)) {
            // Органичный многогармонический шум пламени свечи/камина без дёрганого рандома
            double tSec = (elapsedMs / 1000.0) * (3.2 / Math.max(0.6, stepSeconds));
            double n1 = Math.sin(tSec * 2.13) * 0.42;
            double n2 = Math.sin(tSec * 5.71 + 1.3) * 0.28;
            double n3 = Math.sin(tSec * 11.3 + 2.7) * 0.18;
            double n4 = Math.sin(tSec * 19.4 + 0.4) * 0.12;
            double flame = Math.max(0.0, Math.min(1.0, 0.52 + (n1 + n2 + n3 + n4) * 0.48));
            int[] c = interpolateOklabRgb(from, to, flame);
            double minFrac = 0.28 + (1.0 - depth) * 0.42;
            int br = clampPercent(safeBr * (minFrac + (1.0 - minFrac) * flame), 6, 100);
            return new DynamicSample(c[0], c[1], c[2], br, activeIndex);
        }

        if ("sparkle".equals(style)) {
            // Спокойная база на цвете[0] + короткие световые акценты остальных цветов палитры
            int[] baseColor = colors[0];
            int accentIdx = colors.length > 1 ? 1 + (activeIndex % (colors.length - 1)) : 0;
            int[] sparkColor = colors[accentIdx];
            double sparkEnv = progress < 0.22
                ? Math.sin((progress / 0.22) * Math.PI)
                : 0.0;
            int[] c = interpolateOklabRgb(baseColor, sparkColor, sparkEnv * (0.55 + depth * 0.45));
            double baseFrac = 0.48 + (1.0 - depth) * 0.34;
            int br = clampPercent(safeBr * (baseFrac + (1.0 - baseFrac) * sparkEnv), 8, 100);
            return new DynamicSample(c[0], c[1], c[2], br, accentIdx);
        }

        if ("strobe".equals(style)) {
            double duty = 0.18 + (1.0 - depth) * 0.28;
            boolean lit = progress < duty;
            int floor = depth > 0.7 ? 0 : Math.max(0, (int) Math.round(safeBr * (1.0 - depth) * 0.35));
            int br = lit ? safeBr : floor;
            return new DynamicSample(from[0], from[1], from[2], br, activeIndex);
        }

        if ("step".equals(style)) {
            double blendWindow = 0.04 + (1.0 - depth) * 0.22;
            double blend = progress > (1.0 - blendWindow)
                ? (progress - (1.0 - blendWindow)) / blendWindow
                : 0.0;
            int[] c = blend > 0.0 ? interpolateOklabRgb(from, to, blend) : from;
            return new DynamicSample(c[0], c[1], c[2], safeBr, activeIndex);
        }

        // 'crossfade' по умолчанию: плавный OKLab перелив с регулируемой глубиной удержания оттенка
        double hold = (1.0 - depth) * 0.35;
        double normP = progress <= hold ? 0.0 : (progress - hold) / Math.max(0.05, 1.0 - hold);
        double smoothT = 0.5 - 0.5 * Math.cos(normP * Math.PI);
        int[] c = interpolateOklabRgb(from, to, smoothT);
        return new DynamicSample(c[0], c[1], c[2], safeBr, activeIndex);
    }

    // ==================== ЦИРКАДНЫЕ КРИВЫЕ (ЗАСЫПАНИЕ / РАССВЕТ) ====================

    private static final int[] SLEEP_AMBER = new int[] { 255, 170, 82 };
    private static final int[] SLEEP_SUNSET = new int[] { 255, 108, 28 };
    private static final int[] SLEEP_EMBER = new int[] { 255, 46, 6 };

    private static final int[] SUNRISE_EMBER = new int[] { 255, 56, 12 };
    private static final int[] SUNRISE_GOLD = new int[] { 255, 178, 92 };
    private static final int[] SUNRISE_MORNING = new int[] { 255, 224, 184 };

    public static DynamicSample sampleCircadianFrame(String kind, double progress01, int startBrightness) {
        double p = Math.max(0.0, Math.min(1.0, progress01));
        int baseBr = clampPercent(startBrightness, 5, 100);
        if ("sleep".equals(kind)) {
            int[] c = p < 0.45
                ? interpolateOklabRgb(SLEEP_AMBER, SLEEP_SUNSET, p / 0.45)
                : interpolateOklabRgb(SLEEP_SUNSET, SLEEP_EMBER, (p - 0.45) / 0.55);
            int br = clampPercent(Math.round(baseBr * Math.pow(1.0 - p, 1.25)), 1, 100);
            return new DynamicSample(c[0], c[1], c[2], br, p >= 1.0 ? 1 : 0);
        }
        int[] c = p < 0.45
            ? interpolateOklabRgb(SUNRISE_EMBER, SUNRISE_GOLD, p / 0.45)
            : interpolateOklabRgb(SUNRISE_GOLD, SUNRISE_MORNING, (p - 0.45) / 0.55);
        int targetMorning = Math.max(75, Math.min(92, baseBr));
        int br = clampPercent(Math.round(1.0 + (targetMorning - 1.0) * Math.pow(p, 1.15)), 1, 100);
        return new DynamicSample(c[0], c[1], c[2], br, p >= 1.0 ? 1 : 0);
    }
}
