import { Capacitor } from '@capacitor/core';
import { CapacitorUpdater } from '@capgo/capacitor-updater';

export const APP_VERSION = '1.9.1';
/**
 * Нативная схема Android v1.9.1 («Ореол» — «масляный» 50 Гц PWM-Space Morpher с квадратичной Безье-дугой
 * и постоянным CONNECTION_PRIORITY_HIGH 11.25–15 мс без скачков 0->8/9 на пороге зажигания,
 * автономный аппаратный режим «Без BT (чип)» внутри «Весь RGB» с управлением скоростью/яркостью
 * и непрерывный ход фазы RGB-круга после выключения Bluetooth).
 * Для обновления с 1.9.0 -> 1.9.1 требуется установка подписанного APK; веб-релизы 1.9.1+ придут по OTA.
 */
export const NATIVE_SCHEMA_VERSION = '1.9.1';

/** Прямой канал OTA на GitHub Pages (HTTP 200 без 302-редиректов и без rate-limit GitHub API) */
export const OTA_MANIFEST_URL = 'https://l1nex-x.github.io/grisard-led/ota/manifest.json';
export const GITHUB_RELEASES_API =
  'https://api.github.com/repos/L1nex-x/grisard-led/releases/latest';
export const GITHUB_LATEST_RELEASE_URL = 'https://github.com/L1nex-x/grisard-led/releases/latest';

const CACHE_KEY = 'grisard_update_check_v2';
const CHECK_TTL_MS = 10 * 60 * 1000; // Тихая автопроверка не чаще раза в 10 минут

export type OtaInstallStage = 'downloading' | 'extracting' | 'applying';

export interface AppUpdateInfo {
  version: string;
  tagName: string;
  title: string;
  notes: string;
  releaseUrl: string;
  apkUrl: string | null;
  otaZipUrl: string | null;
  /** 64-символьный hex SHA-256 архива — обязателен для @capgo/capacitor-updater v9 */
  otaSha256: string | null;
  /** true только если релиз требует новой нативной оболочки (minNativeVersion > NATIVE_SCHEMA_VERSION) */
  requiresApkUpdate: boolean;
  source: 'pages' | 'github-release';
  publishedAt: string | null;
}

interface CachedCheck {
  checkedAtMs: number;
  latest: AppUpdateInfo | null;
}

export interface PagesOtaManifest {
  version?: string;
  url?: string;
  bundleUrl?: string;
  sha256?: string;
  minNativeVersion?: string;
  notes?: string;
  apkUrl?: string;
  releaseUrl?: string;
  publishedAt?: string;
}

interface GitHubAsset {
  name?: string;
  browser_download_url?: string;
  digest?: string;
}

interface GitHubReleaseResponse {
  tag_name?: string;
  name?: string;
  body?: string;
  html_url?: string;
  published_at?: string;
  assets?: GitHubAsset[];
}

export function cleanVersion(tag: string): string {
  return tag.trim().replace(/^v/i, '').split('-')[0];
}

export function normalizeSha256(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/^sha256:/i, '')
    .toLowerCase();
  return /^[a-f0-9]{64}$/.test(cleaned) ? cleaned : null;
}

export function isNewerVersion(remote: string, current: string): boolean {
  const rParts = cleanVersion(remote)
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  const cParts = cleanVersion(current)
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(rParts.length, cParts.length, 3);
  for (let i = 0; i < len; i += 1) {
    const r = rParts[i] ?? 0;
    const c = cParts[i] ?? 0;
    if (r > c) return true;
    if (r < c) return false;
  }
  return false;
}

/** Проверяет, может ли обновление быть установлено бесшовно внутри приложения через OTA */
export function canInstallOtaUpdate(
  update: AppUpdateInfo | null,
  isNative = Capacitor.isNativePlatform(),
): boolean {
  return Boolean(isNative && update?.otaZipUrl && update?.otaSha256 && !update?.requiresApkUpdate);
}

/** Обязательно вызывается при старте, чтобы Capgo подтвердил исправность текущего OTA-бандла */
export async function notifyNativeAppReady(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await CapacitorUpdater.notifyAppReady();
  } catch {
    // Безопасно игнорируем вне поддерживаемой среды
  }
}

/** Возвращает текущую активную версию с учётом применённого OTA-бандла */
export async function getRunningAppVersion(): Promise<string> {
  if (!Capacitor.isNativePlatform()) return APP_VERSION;
  try {
    const res = await CapacitorUpdater.current();
    if (res.bundle?.version && res.bundle.version !== 'builtin') {
      const bundleVer = cleanVersion(res.bundle.version);
      return isNewerVersion(bundleVer, APP_VERSION) ? bundleVer : APP_VERSION;
    }
  } catch {
    // fallback
  }
  return APP_VERSION;
}

function readCache(): CachedCheck | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedCheck;
    if (typeof parsed?.checkedAtMs !== 'number') return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(data: CachedCheck): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(data));
  } catch {
    // ignore
  }
}

async function fetchJsonWithTimeout<T>(
  url: string,
  headers?: Record<string, string>,
  timeoutMs = 7000,
): Promise<{ ok: boolean; status: number; data?: T }> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      cache: 'no-store',
      headers,
      signal: controller.signal,
    });
    if (!resp.ok) return { ok: false, status: resp.status };
    const data = (await resp.json()) as T;
    return { ok: true, status: resp.status, data };
  } finally {
    window.clearTimeout(timer);
  }
}

export function parsePagesManifest(
  data: PagesOtaManifest,
  currentNativeSchema = NATIVE_SCHEMA_VERSION,
): AppUpdateInfo | null {
  if (!data?.version) return null;
  const version = cleanVersion(data.version);
  if (!version) return null;

  const sha256 = normalizeSha256(data.sha256);
  const rawUrl = data.url ?? data.bundleUrl;
  const url = typeof rawUrl === 'string' && rawUrl.startsWith('https://') ? rawUrl : null;
  const requiresApkUpdate = Boolean(
    data.minNativeVersion && isNewerVersion(data.minNativeVersion, currentNativeSchema),
  );

  return {
    version,
    tagName: `v${version}`,
    title: `Ореол v${version}`,
    notes: (data.notes || 'Обновление интерфейса, контроллера света и стабильности.').trim(),
    releaseUrl:
      data.releaseUrl || `https://github.com/L1nex-x/grisard-led/releases/tag/v${version}`,
    apkUrl:
      data.apkUrl ||
      `https://github.com/L1nex-x/grisard-led/releases/download/v${version}/Oreol-v${version}.apk`,
    otaZipUrl: url,
    otaSha256: sha256,
    requiresApkUpdate,
    source: 'pages',
    publishedAt: data.publishedAt ?? null,
  };
}

async function fetchFromPagesManifest(): Promise<AppUpdateInfo | null> {
  const res = await fetchJsonWithTimeout<PagesOtaManifest>(
    `${OTA_MANIFEST_URL}?t=${Date.now()}`,
    { Accept: 'application/json' },
    6500,
  );
  if (!res.ok || !res.data) return null;
  return parsePagesManifest(res.data);
}

async function fetchFromGitHubReleases(): Promise<{ info: AppUpdateInfo | null; status?: number }> {
  const res = await fetchJsonWithTimeout<GitHubReleaseResponse>(
    GITHUB_RELEASES_API,
    { Accept: 'application/vnd.github+json' },
    7000,
  );
  if (!res.ok || !res.data) return { info: null, status: res.status };

  const json = res.data;
  const tag = json.tag_name ?? '';
  const version = cleanVersion(tag);
  if (!version) return { info: null };

  const assets = Array.isArray(json.assets) ? json.assets : [];
  const apkAsset = assets.find((a) => a.name?.toLowerCase().endsWith('.apk'));
  const zipAsset = assets.find(
    (a) => a.name?.toLowerCase().endsWith('.zip') && a.name?.toLowerCase().includes('grisard-web'),
  );

  return {
    info: {
      version,
      tagName: tag,
      title: json.name || `Ореол v${version}`,
      notes: (json.body || 'Обновление интерфейса, BLE-движка и стабильности.').trim(),
      releaseUrl: json.html_url || GITHUB_LATEST_RELEASE_URL,
      apkUrl: apkAsset?.browser_download_url ?? null,
      otaZipUrl: zipAsset?.browser_download_url ?? null,
      otaSha256: normalizeSha256(zipAsset?.digest),
      requiresApkUpdate: false,
      source: 'github-release',
      publishedAt: json.published_at ?? null,
    },
  };
}

/**
 * Проверяет наличие свежего обновления (1 в 1 со схемой «Формы»):
 * 1) прямой манифест GitHub Pages (ota/manifest.json с SHA-256 и cache-busting);
 * 2) резервно — GitHub Releases API.
 */
export async function checkForAppUpdate(force = false): Promise<{
  update: AppUpdateInfo | null;
  currentVersion: string;
  fromCache: boolean;
  error?: string;
}> {
  const currentVersion = await getRunningAppVersion();

  if (!force) {
    const cached = readCache();
    if (cached && Date.now() - cached.checkedAtMs < CHECK_TTL_MS) {
      const stillNewer =
        cached.latest && isNewerVersion(cached.latest.version, currentVersion)
          ? cached.latest
          : null;
      return { update: stillNewer, currentVersion, fromCache: true };
    }
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      update: null,
      currentVersion,
      fromCache: false,
      error: force ? 'Нет подключения к интернету.' : undefined,
    };
  }

  try {
    let latest: AppUpdateInfo | null = null;
    try {
      latest = await fetchFromPagesManifest();
    } catch {
      latest = null;
    }

    if (!latest) {
      const gh = await fetchFromGitHubReleases();
      if (gh.info) {
        latest = gh.info;
      } else if (force && gh.status) {
        return {
          update: null,
          currentVersion,
          fromCache: false,
          error: `Сервер обновлений ответил кодом ${gh.status}.`,
        };
      }
    }

    if (!latest) {
      return {
        update: null,
        currentVersion,
        fromCache: false,
        error: force ? 'Не удалось получить манифест обновлений.' : undefined,
      };
    }

    writeCache({ checkedAtMs: Date.now(), latest });

    const update = isNewerVersion(latest.version, currentVersion) ? latest : null;
    return { update, currentVersion, fromCache: false };
  } catch (err) {
    const details = err instanceof Error ? err.message : String(err);
    return {
      update: null,
      currentVersion,
      fromCache: false,
      error: force ? `Не удалось проверить обновления (${details}).` : undefined,
    };
  }
}

function extractErrorDetails(err: unknown): string {
  if (!err) return 'Неизвестная ошибка';
  if (typeof err === 'string') return err;
  if (err instanceof Error) {
    const extra = err as Error & { code?: string };
    const codePart = extra.code ? `[${extra.code}] ` : '';
    return `${codePart}${err.message}`;
  }
  if (typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    const code = typeof obj.code === 'string' ? `[${obj.code}] ` : '';
    const msg =
      typeof obj.message === 'string'
        ? obj.message
        : typeof obj.errorMessage === 'string'
          ? obj.errorMessage
          : JSON.stringify(obj);
    return `${code}${msg}`;
  }
  return String(err);
}

/**
 * Скачивает веб-бандл через @capgo/capacitor-updater@9 с обязательной проверкой SHA-256
 * и применяет обновление прямо внутри приложения без переустановки APK.
 */
export async function installOtaUpdate(
  update: AppUpdateInfo,
  onProgress?: (percent: number, stage: OtaInstallStage) => void,
): Promise<{ ok: boolean; error?: string; technicalDetails?: string }> {
  if (!Capacitor.isNativePlatform()) {
    return { ok: false, error: 'Мгновенное OTA-обновление доступно только в Android-приложении.' };
  }
  if (update.requiresApkUpdate) {
    return {
      ok: false,
      error: 'Обновление затрагивает нативную часть Android. Установите свежий APK ниже.',
    };
  }
  if (!update.otaZipUrl || !update.otaSha256) {
    return {
      ok: false,
      error: 'В манифесте нет OTA-пакета с SHA-256. Можно установить APK напрямую.',
    };
  }

  let listener: { remove: () => Promise<void> } | null = null;
  let lastNativeFailure: string | null = null;

  try {
    listener = await CapacitorUpdater.addListener('updaterEvent', (event) => {
      if (event.type === 'download') {
        const pct = Math.max(0, Math.min(100, Math.round(event.data.percent)));
        const stage: OtaInstallStage =
          pct < 71 ? 'downloading' : pct < 96 ? 'extracting' : 'applying';
        onProgress?.(pct, stage);
      } else if (event.type === 'downloadFailed') {
        lastNativeFailure = `downloadFailed (v${event.data?.version ?? update.version})`;
      }
    });

    onProgress?.(5, 'downloading');

    const bundle = await CapacitorUpdater.download({
      url: update.otaZipUrl,
      version: update.version,
      checksum: update.otaSha256,
    });

    onProgress?.(98, 'applying');

    if (listener) {
      await listener.remove();
      listener = null;
    }

    // Применяем бандл — Capgo v9 сразу перезагружает WebView на новую версию
    await CapacitorUpdater.set({ id: bundle.id });
    return { ok: true };
  } catch (err) {
    if (listener) {
      try {
        await listener.remove();
      } catch {
        // ignore
      }
    }
    const details = extractErrorDetails(err);
    const fullDetails = [
      details,
      lastNativeFailure ? `Event: ${lastNativeFailure}` : null,
      `Source: ${update.source} (${update.otaZipUrl})`,
      `Version: ${update.version}`,
    ]
      .filter(Boolean)
      .join('\n');

    return {
      ok: false,
      error: 'Не удалось применить OTA-обновление. Можно скачать APK напрямую ниже.',
      technicalDetails: fullDetails,
    };
  }
}
