package app.grisard.led;

/**
 * Чистый нативный кодек BLE-протоколов, «жидкой» калибровки диодов Grisard RGB v1.7.0,
 * замкнутого OKLab Catmull-Rom сплайна, всех 7 алгоритмов Динамики (2..∞ цветов) и циркадных кривых.
 * Повторяет 1 в 1 математику TS-слоя (protocols.ts, ledCalibration.ts, colorTransition.ts, dynamicEngine.ts).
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

    public static final int DEFAULT_TURN_ON_FLOOR_G = 4;
    public static final int DEFAULT_TURN_ON_FLOOR_B = 5;
    public static final int MAX_TURN_ON_FLOOR = 15;

    private static double[] computeAdjustedNormalized(
        double rIn,
        double gIn,
        double bIn,
        String profile,
        int balR,
        int balG,
        int balB
    ) {
        double br = Math.max(0.5, Math.min(1.0, balR / 100.0));
        double bg = Math.max(0.5, Math.min(1.0, balG / 100.0));
        double bb = Math.max(0.5, Math.min(1.0, balB / 100.0));

        double rn = Math.max(0.0, Math.min(255.0, rIn)) / 255.0;
        double gn = Math.max(0.0, Math.min(255.0, gIn)) / 255.0;
        double bn = Math.max(0.0, Math.min(255.0, bIn)) / 255.0;

        if ("raw".equals(profile)) {
            return new double[] { rn * br, gn * bg, bn * bb, 0.0 };
        }

        boolean isDiscrete = "discrete-2835".equals(profile);
        double gainR = 1.0;
        double gainG = isDiscrete ? 0.66 : 0.72;
        double gainB = isDiscrete ? 0.62 : 0.68;

        // Деликатная компенсация красно-розово-малиновой дуги (300°..360°) без перебора синего
        double roseWeight = (rn > 0.35 && rn > gn)
            ? Math.max(0.0, Math.min(1.0, ((rn - gn) / Math.max(0.01, rn)) * Math.min(1.0, (rn - 0.35) / 0.35)))
            : 0.0;

        double warmthFactor = (rn > 0.45 && gn > 0.12 && rn >= gn)
            ? Math.min(1.0, (rn - bn) * 1.15)
            : 0.0;
        if (warmthFactor > 0.0) {
            gainG *= 1.0 - warmthFactor * (isDiscrete ? 0.18 : 0.14);
            gainB *= 1.0 - warmthFactor * 0.12;
        }

        double rAdj = rn;
        double gAdj = gn;
        double bAdj = bn;
        if (isDiscrete) {
            double maxC = Math.max(rAdj, Math.max(gAdj, bAdj));
            double minC = Math.min(rAdj, Math.min(gAdj, bAdj));
            double sat = maxC > 0.0 ? (maxC - minC) / maxC : 0.0;
            if (sat > 0.55) {
                if (rAdj < maxC * 0.14) rAdj = 0.0;
                if (gAdj < maxC * 0.14) gAdj = 0.0;
                if (bAdj < maxC * 0.14) bAdj = 0.0;
            }
        }

        double maxIn = Math.max(rIn, Math.max(gIn, bIn));
        if (maxIn > 0.5) {
            double strongThreshold = maxIn * 0.18;
            int strongCount = (rIn >= strongThreshold ? 1 : 0)
                + (gIn >= strongThreshold ? 1 : 0)
                + (bIn >= strongThreshold ? 1 : 0);
            if (strongCount >= 2) {
                double weakCutoff = maxIn * 0.07;
                if (rIn < weakCutoff) rAdj = 0.0;
                if (gIn < weakCutoff) gAdj = 0.0;
                if (bIn < weakCutoff) bAdj = 0.0;
            }
        }

        return new double[] { rAdj * gainR * br, gAdj * gainG * bg, bAdj * gainB * bb, roseWeight };
    }

    /** Идеальный откалиброванный дробный вектор на 100% яркости (1-к-1 с ledCalibration.ts v1.8.3) */
    public static double[] computeCalibratedBaseFloat(
        double rFloat,
        double gFloat,
        double bFloat,
        String profile,
        int balR,
        int balG,
        int balB
    ) {
        double[] adj = computeAdjustedNormalized(rFloat, gFloat, bFloat, profile, balR, balG, balB);
        if ("raw".equals(profile)) {
            return new double[] {
                Math.max(0.0, Math.min(255.0, adj[0] * 255.0)),
                Math.max(0.0, Math.min(255.0, adj[1] * 255.0)),
                Math.max(0.0, Math.min(255.0, adj[2] * 255.0)),
            };
        }
        boolean isDiscrete = "discrete-2835".equals(profile);
        double baseGamma = isDiscrete ? 2.25 : 2.15;
        double gammaB = baseGamma - 0.55 * adj[3];
        return new double[] {
            adj[0] > 0.002 ? Math.pow(Math.max(0.0, Math.min(1.0, adj[0])), baseGamma) * 255.0 : 0.0,
            adj[1] > 0.002 ? Math.pow(Math.max(0.0, Math.min(1.0, adj[1])), baseGamma) * 255.0 : 0.0,
            adj[2] > 0.002 ? Math.pow(Math.max(0.0, Math.min(1.0, adj[2])), gammaB) * 255.0 : 0.0,
        };
    }

    /**
     * Гладкая нижняя кривая выхода из ШИМ (обратная совместимость).
     */
    public static double applySmoothToeFloat(double linear01, double gamma, double toeKnee) {
        double clamped = Math.max(0.0, Math.min(1.0, linear01));
        if (clamped <= 0.002) return 0.0;
        double curved = Math.pow(clamped, gamma);
        if (curved <= 0.0005) return 0.0;

        double kneeX = 0.065;
        double kneeY = toeKnee + kneeX * (255.0 - toeKnee);
        if (curved < kneeX) {
            double u = (curved - 0.0005) / (kneeX - 0.0005);
            double smooth = u * u * (3.0 - 2.0 * u);
            return Math.max(1.0, kneeY * (0.55 * u + 0.45 * smooth));
        }
        return toeKnee + curved * (255.0 - toeKnee);
    }

    /** Статическая калибровка RGB на 100% яркости (с дефолтными порогами) */
    public static int[] calibrateRgb(
        int rIn,
        int gIn,
        int bIn,
        String profile,
        int balR,
        int balG,
        int balB
    ) {
        return calibrateAtomicStreamBytes(
            rIn,
            gIn,
            bIn,
            profile,
            balR,
            balG,
            balB,
            100.0,
            DEFAULT_TURN_ON_FLOOR_G,
            DEFAULT_TURN_ON_FLOOR_B
        );
    }

    public static int[] calibrateRgb(
        int rIn,
        int gIn,
        int bIn,
        String profile,
        int balR,
        int balG,
        int balB,
        int turnOnFloorG,
        int turnOnFloorB
    ) {
        return calibrateAtomicStreamBytes(
            rIn,
            gIn,
            bIn,
            profile,
            balR,
            balG,
            balB,
            100.0,
            turnOnFloorG,
            turnOnFloorB
        );
    }

    public static final double LOW_BRIGHTNESS_CHROMATIC_THRESHOLD = 28.0;

    private static final double WARP_A1_DEG = 22.0;
    private static final double WARP_A2_DEG = 5.0;
    private static final double DEG_TO_RAD = Math.PI / 180.0;

    private static double normalizeDeg(double deg) {
        double m = deg % 360.0;
        return m < 0.0 ? m + 360.0 : m;
    }

    /** Гладкая C∞-периодическая карта угла (0..360°) -> HSV Hue (1-к-1 с ledCalibration.ts) */
    public static double warpedAngleToHue(double angleDeg) {
        double a = normalizeDeg(angleDeg);
        double rad = a * DEG_TO_RAD;
        double h = a - WARP_A1_DEG * Math.sin(rad) - WARP_A2_DEG * Math.sin(2.0 * rad);
        return normalizeDeg(h);
    }

    /** Дробный HSV (0..360, 0..100, 0..100) -> RGB double (0..255) без промежуточного округления */
    public static double[] hsvToRgbFloat(double h, double s, double v) {
        double hh = normalizeDeg(h);
        double ss = Math.max(0.0, Math.min(100.0, s)) / 100.0;
        double vv = Math.max(0.0, Math.min(100.0, v)) / 100.0;
        double c = vv * ss;
        double x = c * (1.0 - Math.abs(((hh / 60.0) % 2.0) - 1.0));
        double m = vv - c;
        double r1 = 0.0;
        double g1 = 0.0;
        double b1 = 0.0;
        if (hh < 60.0) {
            r1 = c; g1 = x; b1 = 0.0;
        } else if (hh < 120.0) {
            r1 = x; g1 = c; b1 = 0.0;
        } else if (hh < 180.0) {
            r1 = 0.0; g1 = c; b1 = x;
        } else if (hh < 240.0) {
            r1 = 0.0; g1 = x; b1 = c;
        } else if (hh < 300.0) {
            r1 = x; g1 = 0.0; b1 = c;
        } else {
            r1 = c; g1 = 0.0; b1 = x;
        }
        return new double[] { (r1 + m) * 255.0, (g1 + m) * 255.0, (b1 + m) * 255.0 };
    }

    /**
     * Перегрузка обратной совместимости с дефолтными порогами зажигания 20м ленты (G=12, B=13).
     */
    public static int[] calibrateAtomicStreamBytes(
        double rFloat,
        double gFloat,
        double bFloat,
        String profile,
        int balR,
        int balG,
        int balB,
        double brightnessPct
    ) {
        return calibrateAtomicStreamBytes(
            rFloat,
            gFloat,
            bFloat,
            profile,
            balR,
            balG,
            balB,
            brightnessPct,
            DEFAULT_TURN_ON_FLOOR_G,
            DEFAULT_TURN_ON_FLOOR_B
        );
    }

    /**
     * Пропорциональная калибровка с ЖЁСТКИМ ИНВАРИАНТОМ пропорции R:G:B (v1.8.3, 1-к-1 с ledCalibration.ts):
     * — Никакой плоской добавки +floor к одному каналу;
     * — Общий скалярный lift всего вектора для значимых каналов (base >= 18 и >= 8%) + Post-Round Ratio Guard.
     */
    public static int[] calibrateAtomicStreamBytes(
        double rFloat,
        double gFloat,
        double bFloat,
        String profile,
        int balR,
        int balG,
        int balB,
        double brightnessPct,
        int turnOnFloorG,
        int turnOnFloorB
    ) {
        double brFactor = Math.max(0.0, Math.min(1.0, brightnessPct / 100.0));
        if (brFactor <= 0.0001) {
            return new int[] { 0, 0, 0 };
        }

        double[] base = computeCalibratedBaseFloat(rFloat, gFloat, bFloat, profile, balR, balG, balB);
        double baseMax = Math.max(base[0], Math.max(base[1], base[2]));
        if (baseMax <= 0.05) {
            return new int[] { 0, 0, 0 };
        }

        if ("raw".equals(profile)) {
            double rf = base[0] * brFactor;
            double gf = base[1] * brFactor;
            double bf = base[2] * brFactor;
            int outR = clampByte(rf);
            int outG = clampByte(gf);
            int outB = clampByte(bf);
            if (outR == 0 && outG == 0 && outB == 0 && brightnessPct >= 1.0) {
                double m = Math.max(rf, Math.max(gf, bf));
                return new int[] { rf == m ? 1 : 0, gf == m ? 1 : 0, bf == m ? 1 : 0 };
            }
            return new int[] { outR, outG, outB };
        }

        double floorG = Math.max(0, Math.min(MAX_TURN_ON_FLOOR, turnOnFloorG));
        double floorB = Math.max(0, Math.min(MAX_TURN_ON_FLOOR, turnOnFloorB));
        double scale = Math.pow(brFactor, 1.2);
        double rawR = base[0] * scale;
        double rawG = base[1] * scale;
        double rawB = base[2] * scale;
        double rawMax = Math.max(rawR, Math.max(rawG, rawB));

        double neededLift = 1.0;
        if (floorG > 0.0 && base[1] >= 18.0 && (base[1] / baseMax) >= 0.08 && rawG > 0.0 && rawG < floorG) {
            neededLift = Math.max(neededLift, floorG / rawG);
        }
        if (floorB > 0.0 && base[2] >= 18.0 && (base[2] / baseMax) >= 0.08 && rawB > 0.0 && rawB < floorB) {
            neededLift = Math.max(neededLift, floorB / rawB);
        }

        double lift = 1.0;
        if (neededLift > 1.0 && rawMax > 0.001) {
            double noClipMaxLift = 255.0 / rawMax;
            double softPeakCap = Math.min(255.0, Math.max(rawMax * 2.5, 18.0 + brightnessPct * 2.4));
            lift = Math.max(1.0, Math.min(neededLift, Math.min(noClipMaxLift, softPeakCap / rawMax)));
        }

        int outR = clampByte(rawR * lift);
        int outG = clampByte(rawG * lift);
        int outB = clampByte(rawB * lift);

        if (
            outR == 0 &&
            outG == 0 &&
            outB == 0 &&
            brightnessPct >= 1.0 &&
            (rFloat > 1.0 || gFloat > 1.0 || bFloat > 1.0)
        ) {
            return new int[] { base[0] == baseMax ? 1 : 0, base[1] == baseMax ? 1 : 0, base[2] == baseMax ? 1 : 0 };
        }

        // Жёсткий Post-Round Ratio Guard (1-к-1 с ledCalibration.ts)
        int outMax = Math.max(outR, Math.max(outG, outB));
        if (outMax > 0) {
            if (base[0] < baseMax && outR > 0) {
                int capR = (int) Math.floor(outMax * (base[0] / baseMax) * 1.15 + 1e-9);
                if (outR > capR) outR = Math.max(0, capR);
            }
            if (base[1] < baseMax && outG > 0) {
                int capG = (int) Math.floor(outMax * (base[1] / baseMax) * 1.15 + 1e-9);
                if (outG > capG) outG = Math.max(0, capG);
            }
            if (base[2] < baseMax && outB > 0) {
                int capB = (int) Math.floor(outMax * (base[2] / baseMax) * 1.15 + 1e-9);
                if (outB > capB) outB = Math.max(0, capB);
            }
        }

        return new int[] { outR, outG, outB };
    }

    /**
     * Предкомпенсация для аппаратного регистра ELK-BLEDOM (`7E 00 01 BR`):
     * возвращает int[4] = { sentR, sentG, sentB, hardwareBrUsed }, гарантируя
     * `floor(sent_c * hardwareBrUsed / 100) >= eff_c` без обрезки и без свала в красный!
     */
    public static int[] computeHardwarePrecompensated(
        double rFloat,
        double gFloat,
        double bFloat,
        String profile,
        int balR,
        int balG,
        int balB,
        double brightnessPct,
        int turnOnFloorG,
        int turnOnFloorB
    ) {
        int targetBr = clampPercent(brightnessPct, 1, 100);
        int[] eff = calibrateAtomicStreamBytes(
            rFloat, gFloat, bFloat, profile, balR, balG, balB, targetBr, turnOnFloorG, turnOnFloorB
        );
        int peakEff = Math.max(eff[0], Math.max(eff[1], eff[2]));
        if (peakEff == 0) {
            return new int[] { 0, 0, 0, targetBr };
        }
        int minBrNoClip = Math.min(100, Math.max(1, (int) Math.ceil((peakEff * 100.0) / 255.0)));
        int hwBr = Math.max(targetBr, minBrNoClip);
        double ratio = hwBr / 100.0;

        int sr = precompChannel(eff[0], ratio, hwBr);
        int sg = precompChannel(eff[1], ratio, hwBr);
        int sb = precompChannel(eff[2], ratio, hwBr);
        return new int[] { sr, sg, sb, hwBr };
    }

    private static int precompChannel(int effCh, double ratio, int hwBr) {
        if (effCh <= 0) return 0;
        int s = Math.min(255, (int) Math.ceil(effCh / ratio));
        while (s < 255 && ((s * hwBr) / 100) < effCh) {
            s += 1;
        }
        return s;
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

    /**
     * Атомарный RGB-пакет v1.7.0 (1 пакет за кадр для ELK-BLEDOM / Triones / Zengge):
     * принимает уже финальные предмасштабированные байты без повторного деления на brightness.
     */
    public static byte[] buildAtomicRgbPacket(
        String protocol,
        int rByte,
        int gByte,
        int bByte,
        String channelOrder
    ) {
        int[] c = reorderChannels(rByte, gByte, bByte, channelOrder);
        if ("triones".equals(protocol)) {
            return new byte[] { 0x56, (byte) c[0], (byte) c[1], (byte) c[2], 0x00, (byte) 0xf0, (byte) 0xaa };
        }
        if ("zengge".equals(protocol)) {
            return appendChecksum(0x31, c[0], c[1], c[2], 0x00, 0xf0, 0x0f);
        }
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

    // ==================== OKLAB ДРОБНАЯ ИНТЕРПОЛЯЦИЯ И CATMULL-ROM СПЛАЙН ====================

    private static double srgbToLin(double v255) {
        double s = Math.max(0.0, Math.min(255.0, v255)) / 255.0;
        return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    }

    private static double linToSrgbFloat(double lin) {
        double c = Math.max(0.0, Math.min(1.0, lin));
        double s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1.0 / 2.4) - 0.055;
        return Math.max(0.0, Math.min(255.0, s * 255.0));
    }

    private static double[] rgbToOklab(double r255, double g255, double b255) {
        double r = srgbToLin(r255);
        double g = srgbToLin(g255);
        double b = srgbToLin(b255);
        double l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
        double m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
        double s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
        return new double[] {
            0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
            1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
            0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
        };
    }

    private static double[] oklabToRgbFloat(double L, double a, double b) {
        double l_ = L + 0.3963377774 * a + 0.2158037573 * b;
        double m_ = L - 0.1055613458 * a - 0.0638541728 * b;
        double s_ = L - 0.0894841775 * a - 1.291485548 * b;
        double l = l_ * l_ * l_;
        double m = m_ * m_ * m_;
        double s = s_ * s_ * s_;
        return new double[] {
            linToSrgbFloat(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
            linToSrgbFloat(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
            linToSrgbFloat(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
        };
    }

    public static double[] interpolateOklabFloat(double[] from, double[] to, double t) {
        double u = Math.max(0.0, Math.min(1.0, t));
        if (u <= 0.0) return new double[] { from[0], from[1], from[2] };
        if (u >= 1.0) return new double[] { to[0], to[1], to[2] };
        double[] c1 = rgbToOklab(from[0], from[1], from[2]);
        double[] c2 = rgbToOklab(to[0], to[1], to[2]);
        return oklabToRgbFloat(
            c1[0] + (c2[0] - c1[0]) * u,
            c1[1] + (c2[1] - c1[1]) * u,
            c1[2] + (c2[2] - c1[2]) * u
        );
    }

    public static double[] interpolateOklabFloat(int[] from, int[] to, double t) {
        return interpolateOklabFloat(
            new double[] { from[0], from[1], from[2] },
            new double[] { to[0], to[1], to[2] },
            t
        );
    }

    private static double catmullRom1D(double p0, double p1, double p2, double p3, double t) {
        double t2 = t * t;
        double t3 = t2 * t;
        return 0.5 * (
            2.0 * p1 +
            (-p0 + p2) * t +
            (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2 +
            (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3
        );
    }

    /** Замкнутый гладкий OKLab Catmull-Rom сплайн по кольцу цветов любой длины (2..∞) */
    public static double[] sampleOklabCatmullRomFloat(int[][] colors, int activeIndex, double t) {
        int len = colors.length;
        if (len == 0) return new double[] { 245.0, 146.0, 64.0 };
        if (len == 1) return new double[] { colors[0][0], colors[0][1], colors[0][2] };

        double u = Math.max(0.0, Math.min(1.0, t));
        int i1 = ((activeIndex % len) + len) % len;
        int i2 = (i1 + 1) % len;

        if (len == 2) {
            double smooth = 0.5 - 0.5 * Math.cos(u * Math.PI);
            return interpolateOklabFloat(colors[i1], colors[i2], smooth);
        }

        int i0 = (i1 - 1 + len) % len;
        int i3 = (i2 + 1) % len;

        double[] p0 = rgbToOklab(colors[i0][0], colors[i0][1], colors[i0][2]);
        double[] p1 = rgbToOklab(colors[i1][0], colors[i1][1], colors[i1][2]);
        double[] p2 = rgbToOklab(colors[i2][0], colors[i2][1], colors[i2][2]);
        double[] p3 = rgbToOklab(colors[i3][0], colors[i3][1], colors[i3][2]);

        double L = Math.max(0.0, Math.min(1.0, catmullRom1D(p0[0], p1[0], p2[0], p3[0], u)));
        double a = catmullRom1D(p0[1], p1[1], p2[1], p3[1], u);
        double b = catmullRom1D(p0[2], p1[2], p2[2], p3[2], u);

        return oklabToRgbFloat(L, a, b);
    }

    // ==================== 7 АЛГОРИТМОВ КАСТОМНОЙ ДИНАМИКИ (2..∞ ЦВЕТОВ) ====================

    public static final class DynamicSample {
        public final int r;
        public final int g;
        public final int b;
        public final double rFloat;
        public final double gFloat;
        public final double bFloat;
        public final int brightness;
        public final double brightnessFloat;
        public final int activeIndex;

        public DynamicSample(double rf, double gf, double bf, double brFloat, int activeIndex) {
            this.rFloat = rf;
            this.gFloat = gf;
            this.bFloat = bf;
            this.r = clampByte(rf);
            this.g = clampByte(gf);
            this.b = clampByte(bf);
            this.brightnessFloat = Math.max(0.0, Math.min(100.0, brFloat));
            this.brightness = clampPercent(this.brightnessFloat, 0, 100);
            this.activeIndex = activeIndex;
        }
    }

    private static final double GAMUT_SAT_FREQ = 0.61803398875; // 1 / φ
    private static final double GAMUT_HUE_MOD_FREQ = 0.38196601125; // 1 / φ²
    private static final double GAMUT_VAL_MOD_FREQ = 0.2360679775; // 1 / φ³

    /** Перегрузка обратной совместимости (по умолчанию spectrumMode = "gamut") */
    public static DynamicSample sampleDynamicFrame(
        int[][] colors,
        String style,
        double stepSeconds,
        int depthPct,
        double elapsedMs,
        int baseBrightness
    ) {
        return sampleDynamicFrame(colors, style, stepSeconds, depthPct, elapsedMs, baseBrightness, "gamut");
    }

    /**
     * Вычисляет O(1) кадр с дробной точностью для всех 8 алгоритмов Динамики (2..∞ цветов) и «Весь RGB» v1.8.3:
     * — "spectrum" + "gamut" (по умолчанию): 3-осевая золотая спираль с мгновенно заметным «Охватом пастели» (0..100%);
     * — "spectrum" + "ring": 360°-периметр спектра с живой насыщенностью (15..100%).
     */
    public static DynamicSample sampleDynamicFrame(
        int[][] colors,
        String style,
        double stepSeconds,
        int depthPct,
        double elapsedMs,
        int baseBrightness,
        String spectrumMode
    ) {
        double safeBr = Math.max(1.0, Math.min(100.0, baseBrightness));

        // Режим «Весь RGB» v1.8.3 (1-к-1 с dynamicEngine.ts)
        if ("spectrum".equals(style)) {
            double cycleSec = Math.max(5.0, Math.min(180.0, stepSeconds));
            double t = Math.max(0.0, elapsedMs) / (cycleSec * 1000.0);
            double rawPhase = t % 1.0;
            double phase01 = rawPhase < 0.0 ? rawPhase + 1.0 : rawPhase;
            int safeDepth = clampPercent(depthPct, 0, 100);
            double p = safeDepth / 100.0;

            double[] c;
            if ("ring".equals(spectrumMode)) {
                double hue = warpedAngleToHue(phase01 * 360.0);
                double sat = 15.0 + p * 85.0;
                c = hsvToRgbFloat(hue, sat, 100.0);
            } else {
                double twoPi = 2.0 * Math.PI;
                double microHueWave = 7.5 * Math.sin(twoPi * t * GAMUT_HUE_MOD_FREQ + 0.7);
                double angleDeg = (((t * 360.0 + microHueWave) % 360.0) + 360.0) % 360.0;
                double hue = warpedAngleToHue(angleDeg);

                double sat;
                if (p <= 0.0001) {
                    sat = 100.0;
                } else {
                    double satPhase = twoPi * t * GAMUT_SAT_FREQ + 1.05 + p * 1.6;
                    double wave = 0.5 + 0.5 * Math.sin(satPhase) * (0.78 + 0.22 * Math.cos(twoPi * t * GAMUT_HUE_MOD_FREQ));
                    double minSat = 100.0 - 92.0 * p;
                    double maxSat = p <= 0.88 ? 100.0 : 100.0 - ((p - 0.88) / 0.12) * 36.0;
                    sat = Math.max(8.0, Math.min(100.0, maxSat - (maxSat - minSat) * wave));
                }

                double val = 95.0 + 5.0 * Math.cos(twoPi * t * GAMUT_VAL_MOD_FREQ);
                c = hsvToRgbFloat(hue, sat, val);
            }

            int stepIdx = ((int) Math.floor(phase01 * 12.0)) % 12;
            return new DynamicSample(c[0], c[1], c[2], safeBr, stepIdx);
        }

        if (colors == null || colors.length == 0) {
            return new DynamicSample(245.0, 146.0, 64.0, safeBr, 0);
        }
        if (colors.length == 1) {
            return new DynamicSample(colors[0][0], colors[0][1], colors[0][2], safeBr, 0);
        }

        double depth = clampPercent(depthPct, 0, 100) / 100.0;
        double clampedStepSec = Math.max(0.3, Math.min(30.0, stepSeconds));
        double stepMs = clampedStepSec * 1000.0;
        double totalSteps = Math.max(0.0, elapsedMs) / stepMs;
        int activeIndex = ((int) Math.floor(totalSteps)) % colors.length;
        int nextIndex = (activeIndex + 1) % colors.length;
        double progress = totalSteps - Math.floor(totalSteps);

        int[] from = colors[activeIndex];
        int[] to = colors[nextIndex];

        if ("breathe".equals(style)) {
            double wave = Math.sin(progress * Math.PI);
            double minFrac = 0.06 + (1.0 - depth) * 0.55;
            double floor = Math.max(2.0, safeBr * minFrac);
            double br = Math.max(1.0, Math.min(100.0, floor + (safeBr - floor) * wave));
            return new DynamicSample(from[0], from[1], from[2], br, activeIndex);
        }

        if ("pulse".equals(style)) {
            double env = progress < 0.14
                ? progress / 0.14
                : Math.exp(-(progress - 0.14) * (3.2 + depth * 3.0));
            double minFrac = Math.max(0.0, 0.55 - depth * 0.52);
            double floor = safeBr * minFrac;
            double br = Math.max(0.0, Math.min(100.0, floor + (safeBr - floor) * env));
            return new DynamicSample(from[0], from[1], from[2], br, activeIndex);
        }

        if ("fire".equals(style)) {
            double tSec = (elapsedMs / 1000.0) * (3.2 / Math.max(0.6, clampedStepSec));
            double n1 = Math.sin(tSec * 2.13) * 0.42;
            double n2 = Math.sin(tSec * 5.71 + 1.3) * 0.28;
            double n3 = Math.sin(tSec * 11.3 + 2.7) * 0.18;
            double n4 = Math.sin(tSec * 19.4 + 0.4) * 0.12;
            double flame = Math.max(0.0, Math.min(1.0, 0.52 + (n1 + n2 + n3 + n4) * 0.48));
            double[] c = interpolateOklabFloat(from, to, flame);
            double minFrac = 0.28 + (1.0 - depth) * 0.42;
            double br = Math.max(4.0, Math.min(100.0, safeBr * (minFrac + (1.0 - minFrac) * flame)));
            return new DynamicSample(c[0], c[1], c[2], br, activeIndex);
        }

        if ("sparkle".equals(style)) {
            int[] baseColor = colors[0];
            int accentIdx = colors.length > 1 ? 1 + (activeIndex % (colors.length - 1)) : 0;
            int[] sparkColor = colors[accentIdx];
            double sparkEnv = progress < 0.22
                ? Math.sin((progress / 0.22) * Math.PI)
                : 0.0;
            double[] c = interpolateOklabFloat(baseColor, sparkColor, sparkEnv * (0.55 + depth * 0.45));
            double baseFrac = 0.48 + (1.0 - depth) * 0.34;
            double br = Math.max(6.0, Math.min(100.0, safeBr * (baseFrac + (1.0 - baseFrac) * sparkEnv)));
            return new DynamicSample(c[0], c[1], c[2], br, accentIdx);
        }

        if ("strobe".equals(style)) {
            double duty = 0.18 + (1.0 - depth) * 0.28;
            boolean lit = progress < duty;
            double floor = depth > 0.7 ? 0.0 : Math.max(0.0, safeBr * (1.0 - depth) * 0.35);
            double br = lit ? safeBr : floor;
            return new DynamicSample(from[0], from[1], from[2], br, activeIndex);
        }

        if ("step".equals(style)) {
            double blendWindow = 0.04 + (1.0 - depth) * 0.22;
            double blend = progress > (1.0 - blendWindow)
                ? (progress - (1.0 - blendWindow)) / blendWindow
                : 0.0;
            double[] c = blend > 0.0
                ? interpolateOklabFloat(from, to, blend)
                : new double[] { from[0], from[1], from[2] };
            return new DynamicSample(c[0], c[1], c[2], safeBr, activeIndex);
        }

        // 'crossfade' v1.7.0: замкнутый OKLab Catmull-Rom сплайн без изломов на узлах
        double hold = Math.max(0.0, (0.7 - depth) * 0.45);
        double normP = progress <= hold ? 0.0 : (progress - hold) / Math.max(0.05, 1.0 - hold);
        double splineT = hold > 0.01 ? 0.5 - 0.5 * Math.cos(normP * Math.PI) : normP;
        double[] c = sampleOklabCatmullRomFloat(colors, activeIndex, splineT);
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
        double baseBr = Math.max(5.0, Math.min(100.0, startBrightness));
        if ("sleep".equals(kind)) {
            double[] c = p < 0.45
                ? interpolateOklabFloat(SLEEP_AMBER, SLEEP_SUNSET, p / 0.45)
                : interpolateOklabFloat(SLEEP_SUNSET, SLEEP_EMBER, (p - 0.45) / 0.55);
            double br = Math.max(1.0, Math.min(100.0, baseBr * Math.pow(1.0 - p, 1.25)));
            return new DynamicSample(c[0], c[1], c[2], br, p >= 1.0 ? 1 : 0);
        }
        double[] c = p < 0.45
            ? interpolateOklabFloat(SUNRISE_EMBER, SUNRISE_GOLD, p / 0.45)
            : interpolateOklabFloat(SUNRISE_GOLD, SUNRISE_MORNING, (p - 0.45) / 0.55);
        double targetMorning = Math.max(75.0, Math.min(92.0, baseBr));
        double br = Math.max(1.0, Math.min(100.0, 1.0 + (targetMorning - 1.0) * Math.pow(p, 1.15)));
        return new DynamicSample(c[0], c[1], c[2], br, p >= 1.0 ? 1 : 0);
    }
}
