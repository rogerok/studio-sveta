/**
 * Профиль качества рендера для сенсорного iPad и обычного компьютера.
 *
 * На iPad Safari держит canvas, MSAA-буфер и карты теней в общей памяти
 * устройства. Две карты 2048² вместе с Retina-буфером 2× и сглаживанием
 * могут привести к остановке WebGL. Поэтому для iPad и сенсорных устройств
 * (включая iPad с Magic Keyboard или трекпадом) включается облегчённый профиль:
 * плотность 1.5 вместо 2, canvas без MSAA и карты теней 1024² вместо 2048².
 * Внешний вид, пропорции, свет, камера и экспорт PNG при этом не меняются —
 * только внутреннее разрешение экранного холста и размер карт теней.
 */

export interface SceneQuality {
  /** Максимальная плотность пикселей экранного холста. */
  readonly pixelRatioCap: number;
  /** Сглаживание краёв средствами WebGL (MSAA). */
  readonly antialias: boolean;
  /** Ширина и высота квадратной карты теней каждой включённой лампы. */
  readonly shadowMapSize: number;
}

/** Настольный браузер: максимальная чёткость. */
export const DESKTOP_QUALITY: SceneQuality = Object.freeze({
  pixelRatioCap: 2,
  antialias: true,
  shadowMapSize: 2048,
});

/** iPad и другие устройства с основным сенсорным указателем: меньше нагрузка на GPU. */
export const TOUCH_QUALITY: SceneQuality = Object.freeze({
  pixelRatioCap: 1.5,
  antialias: false,
  shadowMapSize: 1024,
});

export function qualityFor(touchFirst: boolean): SceneQuality {
  return touchFirst ? TOUCH_QUALITY : DESKTOP_QUALITY;
}

/**
 * Сведения о среде браузера для определения iPad и других мобильных/планшетных
 * сенсорных устройств. По умолчанию читаются из `navigator`; в тестах передаются явно.
 */
export interface TouchDetectionEnv {
  readonly userAgent?: string;
  readonly platform?: string;
  readonly maxTouchPoints?: number;
  readonly userAgentData?: { readonly mobile?: boolean } | null;
}

const IPAD_RE = /\biPad(?:OS)?\b/i;
const IOS_MOBILE_RE = /\b(?:iPhone|iPod)\b/i;
const MACINTOSH_RE = /\bMacintosh\b/i;
const MOBILE_TABLET_UA_RE = /\b(?:Android|Mobile|Tablet|Silk|PlayBook)\b/i;

function defaultMediaMatcher(query: string): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(query)?.matches === true
    : false;
}

function defaultTouchDetectionEnv(): TouchDetectionEnv | undefined {
  try {
    return typeof navigator !== 'undefined' ? (navigator as TouchDetectionEnv) : undefined;
  } catch {
    return undefined;
  }
}

function safeMatch(matcher: (query: string) => boolean, query: string): boolean {
  try {
    return matcher(query) === true;
  } catch {
    return false;
  }
}

function readString(getter: () => unknown): string {
  try {
    const value = getter();
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

function readTouchPoints(env: TouchDetectionEnv): number {
  try {
    const value = env.maxTouchPoints;
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

function readMobileHint(env: TouchDetectionEnv): boolean {
  try {
    return env.userAgentData?.mobile === true;
  } catch {
    return false;
  }
}

/**
 * Похоже ли устройство на iPad, включая iPadOS в настольном режиме Safari,
 * где UA притворяется `Macintosh` / `MacIntel`, но `maxTouchPoints > 1`.
 * Настольный Mac всегда сообщает `maxTouchPoints === 0`.
 */
export function isIPadLikeDevice(
  env: TouchDetectionEnv | null | undefined = defaultTouchDetectionEnv(),
): boolean {
  if (!env) return false;
  const ua = readString(() => env.userAgent);
  const platform = readString(() => env.platform);
  if (IPAD_RE.test(ua) || IPAD_RE.test(platform)) return true;
  const isMacMask = MACINTOSH_RE.test(ua) || platform === 'MacIntel';
  return isMacMask && readTouchPoints(env) > 1;
}

function isIOSMobileDevice(env: TouchDetectionEnv): boolean {
  const ua = readString(() => env.userAgent);
  const platform = readString(() => env.platform);
  return IOS_MOBILE_RE.test(ua) || IOS_MOBILE_RE.test(platform);
}

function isMobileTabletEnv(env: TouchDetectionEnv): boolean {
  if (readMobileHint(env)) return true;
  const ua = readString(() => env.userAgent);
  return MOBILE_TABLET_UA_RE.test(ua);
}

/**
 * Нужен ли устройству сенсорный/планшетный профиль?
 *
 * На iPad с Magic Keyboard, трекпадом или мышью Safari может отдавать
 * `(pointer: coarse) === false`, поэтому кроме основного грубого указателя
 * проверяются iPadOS в настольном режиме (`Macintosh` / `MacIntel` +
 * `maxTouchPoints > 1`), явные iPad/iPhone/iPod UA и мобильные/планшетные
 * UA (например, Android) при наличии сенсорного ввода (`(any-pointer: coarse)`
 * или `maxTouchPoints > 0`).
 *
 * Ноутбуки Windows/Linux с сенсорным экраном и основной мышью остаются на
 * настольном профиле. Ошибки matchMedia или отсутствие navigator не ломают
 * запуск и возвращают `false`.
 */
export function prefersTouchQuality(
  matcher?: (query: string) => boolean,
  env?: TouchDetectionEnv | null,
): boolean {
  const match = matcher ?? defaultMediaMatcher;
  if (safeMatch(match, '(pointer: coarse)')) return true;

  // Когда передан тестовый matcher без явного env, не читаем глобальный
  // navigator — так юнит-тесты остаются детерминированными на любой ОС.
  const resolvedEnv =
    env !== undefined ? env : matcher === undefined ? defaultTouchDetectionEnv() : undefined;
  if (!resolvedEnv) return false;

  if (isIPadLikeDevice(resolvedEnv) || isIOSMobileDevice(resolvedEnv)) return true;

  if (isMobileTabletEnv(resolvedEnv)) {
    return safeMatch(match, '(any-pointer: coarse)') || readTouchPoints(resolvedEnv) > 0;
  }

  return false;
}

/**
 * Пиксельный бюджет мишеней «Анализа» (D-08): 3840×2160 ≈ 8,3 млн пикселей.
 * Half-float RGBA-мишень такого размера занимает ≈ 66 МБ; на экранах с
 * большим drawing buffer (4K при DPR 2) сцена «Анализа» рендерится в
 * уменьшенную мишень и растягивается финальным проходом на весь холст.
 */
export const ANALYSIS_TARGET_MAX_PIXELS = 3840 * 2160;

/** Выбранный формат мишеней «Анализа»: half-float + MSAA или 8-битный fallback. */
export interface AnalysisTargetProfile {
  /** Можно ли рендерить в half-float RGBA (иначе UnsignedByteType). */
  readonly halfFloat: boolean;
  /** Число выборок MSAA сцены анализа (0 — без сглаживания). */
  readonly samples: number;
}

/**
 * D-08: без расширения color-buffer half-float (или float) мишень
 * HalfFloatType даёт чёрный кадр «Анализа». Поэтому half-float включается
 * только при подтверждённой поддержке, а MSAA — только если драйвер
 * сообщает MAX_SAMPLES ≥ 4. В fallback — 8-битные мишени без MSAA.
 */
export function resolveAnalysisTargetProfile(
  halfFloatSupported: boolean,
  maxSamples: number,
  quality: SceneQuality,
): AnalysisTargetProfile {
  const samples = Number.isFinite(maxSamples) ? Math.max(0, Math.floor(maxSamples)) : 0;
  if (!halfFloatSupported) return { halfFloat: false, samples: 0 };
  return { halfFloat: true, samples: quality.antialias && samples >= 4 ? 4 : 0 };
}

/**
 * Вписывает размер мишени анализа в пиксельный бюджет с сохранением
 * пропорций. Возвращает целые ширину и высоту ≥ 1; если площадь уже в
 * бюджете — исходные значения без изменений.
 */
export function fitAnalysisTargetSize(
  width: number,
  height: number,
  maxPixels: number = ANALYSIS_TARGET_MAX_PIXELS,
): { width: number; height: number } {
  const w = Math.max(1, Math.round(Number.isFinite(width) ? width : 1));
  const h = Math.max(1, Math.round(Number.isFinite(height) ? height : 1));
  const budget = Number.isFinite(maxPixels) && maxPixels > 0 ? Math.floor(maxPixels) : 1;
  if (w * h <= budget) return { width: w, height: h };
  const scale = Math.sqrt(budget / (w * h));
  return {
    width: Math.max(1, Math.min(w, Math.floor(w * scale))),
    height: Math.max(1, Math.min(h, Math.floor(h * scale))),
  };
}
