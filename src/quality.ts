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
 * Базовый пиксельный бюджет мишеней «Анализа» (D-08): 3840×2160 ≈ 8,3 млн пикселей.
 * Используется как верхняя граница по площади на настольном профиле (и по умолчанию
 * для прямого вызова `fitAnalysisTargetSize(w, h)` без профиля); фактический бюджет
 * дополнительно ограничивается по VRAM с учётом MSAA и сенсорного профиля.
 */
export const ANALYSIS_TARGET_MAX_PIXELS = 3840 * 2160;

/**
 * Верхний предел площади мишени «Анализа» на сенсорном iPad/мобильном профиле:
 * вмещает нативные экраны iPad (1770×1230, 2049×1536) и все форматы экспорта
 * PNG вплоть до 2360×2360 / 2368×2368 без билинейного размытия краёв силуэта,
 * ограничивая 4K/внешние дисплеи (3840×2160) и сверхкрупные буферы.
 */
export const ANALYSIS_TARGET_TOUCH_MAX_PIXELS = 2368 * 2368;

/**
 * Бюджет GPU-памяти основной мишени «Анализа» (`analysisSceneTarget`):
 *  - desktop (300 MiB): при 4×MSAA HalfFloat (56 Б/пикс) вмещает обычные экраны
 *    и экспорт 2360×2360 / 2368×2368 без потери резкости, но сжимает 4K 3840×2160
 *    (который иначе раздувался бы до ~465 МБ);
 *  - touch/iPad (72 MiB): при 0×MSAA HalfFloat (12 Б/пикс) вмещает нативный iPad
 *    (25–36 MiB) и временный экспорт 2360×2360 (64 MiB, сразу сжимается обратно
 *    в finally), удерживая память с запасом внутри лимита WebKit 300–500 МБ.
 */
export const ANALYSIS_TARGET_DESKTOP_MAX_BYTES = 300 * 1024 * 1024;
export const ANALYSIS_TARGET_TOUCH_MAX_BYTES = 72 * 1024 * 1024;

/** Желаемый потолок MSAA-выборок для мишени «Анализа» на настольном профиле. */
export const ANALYSIS_MSAA_DESIRED_SAMPLES = 4;

/** Выбранный формат мишеней «Анализа»: half-float + MSAA или 8-битный fallback. */
export interface AnalysisTargetProfile {
  /** Можно ли рендерить в half-float RGBA (иначе UnsignedByteType). */
  readonly halfFloat: boolean;
  /** Число выборок MSAA сцены анализа (0 — без сглаживания). */
  readonly samples: number;
}

/** Минимальный набор полей/методов WebGL2 для проверки RGBA16F и MSAA. */
export interface WebGL2AnalysisContext {
  readonly RENDERBUFFER: number;
  readonly FRAMEBUFFER: number;
  readonly TEXTURE_2D: number;
  readonly RGBA: number;
  readonly RGBA16F?: number;
  readonly HALF_FLOAT?: number;
  readonly DEPTH_COMPONENT24?: number;
  readonly SAMPLES?: number;
  readonly COLOR_ATTACHMENT0: number;
  readonly DEPTH_ATTACHMENT: number;
  readonly FRAMEBUFFER_COMPLETE: number;
  readonly FRAMEBUFFER_BINDING?: number;
  readonly RENDERBUFFER_BINDING?: number;
  readonly TEXTURE_BINDING_2D?: number;
  readonly TEXTURE_MIN_FILTER?: number;
  readonly TEXTURE_MAG_FILTER?: number;
  readonly NEAREST?: number;
  readonly NO_ERROR?: number;
  getExtension(name: string): unknown;
  getInternalformatParameter?(target: number, internalformat: number, pname: number): unknown;
  getParameter?(pname: number): unknown;
  getError?(): number;
  createFramebuffer?(): unknown;
  bindFramebuffer?(target: number, framebuffer: unknown): void;
  deleteFramebuffer?(framebuffer: unknown): void;
  checkFramebufferStatus?(target: number): number;
  createRenderbuffer?(): unknown;
  bindRenderbuffer?(target: number, renderbuffer: unknown): void;
  deleteRenderbuffer?(renderbuffer: unknown): void;
  renderbufferStorage?(target: number, internalformat: number, width: number, height: number): void;
  renderbufferStorageMultisample?(
    target: number,
    samples: number,
    internalformat: number,
    width: number,
    height: number,
  ): void;
  framebufferRenderbuffer?(
    target: number,
    attachment: number,
    renderbuffertarget: number,
    renderbuffer: unknown,
  ): void;
  createTexture?(): unknown;
  bindTexture?(target: number, texture: unknown): void;
  deleteTexture?(texture: unknown): void;
  texImage2D?(
    target: number,
    level: number,
    internalformat: number,
    width: number,
    height: number,
    border: number,
    format: number,
    type: number,
    pixels: ArrayBufferView | null,
  ): void;
  texParameteri?(target: number, pname: number, param: number): void;
  framebufferTexture2D?(
    target: number,
    attachment: number,
    textarget: number,
    texture: unknown,
    level: number,
  ): void;
}

/**
 * Извлекает уникальные поддерживаемые драйвером числа MSAA-выборок из ответа
 * `gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES)`
 * в диапазоне `[2, desiredCap]`, отсортированные по убыванию.
 */
export function collectSupportedMsaaSamples(
  supportedSamples: ArrayLike<number> | Iterable<number> | null | undefined,
  desiredCap: number = ANALYSIS_MSAA_DESIRED_SAMPLES,
): number[] {
  const cap = Number.isFinite(desiredCap) ? Math.floor(desiredCap) : 0;
  if (cap < 2 || !supportedSamples) return [];
  let values: number[];
  try {
    values =
      typeof (supportedSamples as Iterable<number>)[Symbol.iterator] === 'function'
        ? Array.from(supportedSamples as Iterable<number>)
        : Array.from(supportedSamples as ArrayLike<number>);
  } catch {
    return [];
  }
  const unique = new Set<number>();
  for (const raw of values) {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
    const count = Math.floor(raw);
    if (count >= 2 && count <= cap) unique.add(count);
  }
  return Array.from(unique).sort((a, b) => b - a);
}

/**
 * Выбирает наибольшее поддерживаемое драйвером число выборок MSAA ≤ `desiredCap`
 * (по умолчанию 4) из списка сэмплов `RGBA16F`; при отсутствии — `0`.
 */
export function pickSupportedMsaaSamples(
  supportedSamples: ArrayLike<number> | Iterable<number> | null | undefined,
  desiredCap: number = ANALYSIS_MSAA_DESIRED_SAMPLES,
): number {
  return collectSupportedMsaaSamples(supportedSamples, desiredCap)[0] ?? 0;
}

/**
 * D-08 / #13: без расширения color-buffer half-float (или float) мишень
 * HalfFloatType даёт чёрный кадр «Анализа». Поэтому half-float включается
 * только при подтверждённой поддержке, а число выборок MSAA выбирается по
 * фактическому списку для `RGBA16F` (из `getInternalformatParameter`), либо
 * по числовому порогу `≥ 4` для обратной совместимости. На сенсорном профиле
 * MSAA всегда выключен (`samples: 0`).
 */
export function resolveAnalysisTargetProfile(
  halfFloatSupported: boolean,
  supportedSamples: number | ArrayLike<number> | Iterable<number> | null | undefined,
  quality: SceneQuality,
): AnalysisTargetProfile {
  if (!halfFloatSupported) return { halfFloat: false, samples: 0 };
  if (!quality.antialias) return { halfFloat: true, samples: 0 };
  if (typeof supportedSamples === 'number') {
    const samples = Number.isFinite(supportedSamples) ? Math.max(0, Math.floor(supportedSamples)) : 0;
    return {
      halfFloat: true,
      samples: samples >= ANALYSIS_MSAA_DESIRED_SAMPLES ? ANALYSIS_MSAA_DESIRED_SAMPLES : 0,
    };
  }
  return {
    halfFloat: true,
    samples: pickSupportedMsaaSamples(supportedSamples, ANALYSIS_MSAA_DESIRED_SAMPLES),
  };
}

function safeGetGlBinding(gl: WebGL2AnalysisContext, pname: number | undefined): unknown {
  if (pname === undefined || typeof gl.getParameter !== 'function') return null;
  try {
    return gl.getParameter(pname) ?? null;
  } catch {
    return null;
  }
}

function drainGlErrors(gl: WebGL2AnalysisContext): boolean {
  if (typeof gl.getError !== 'function' || typeof gl.NO_ERROR !== 'number') return true;
  let clean = true;
  for (let i = 0; i < 8; i += 1) {
    let err: number;
    try {
      err = gl.getError();
    } catch {
      return false;
    }
    if (err === gl.NO_ERROR) break;
    clean = false;
  }
  return clean;
}

/**
 * Проверяет полноту 1×1 FBO с односэмпловой текстурой `RGBA16F` + глубиной `DEPTH_COMPONENT24`.
 * Это соответствует resolved-мишени `analysisSceneTarget` и проходам размытия.
 */
function probeSingleSampleHalfFloatFbo(gl: WebGL2AnalysisContext): boolean {
  if (
    typeof gl.RGBA16F !== 'number' ||
    typeof gl.HALF_FLOAT !== 'number' ||
    typeof gl.DEPTH_COMPONENT24 !== 'number' ||
    typeof gl.createFramebuffer !== 'function' ||
    typeof gl.bindFramebuffer !== 'function' ||
    typeof gl.deleteFramebuffer !== 'function' ||
    typeof gl.checkFramebufferStatus !== 'function' ||
    typeof gl.createTexture !== 'function' ||
    typeof gl.bindTexture !== 'function' ||
    typeof gl.deleteTexture !== 'function' ||
    typeof gl.texImage2D !== 'function' ||
    typeof gl.framebufferTexture2D !== 'function' ||
    typeof gl.createRenderbuffer !== 'function' ||
    typeof gl.bindRenderbuffer !== 'function' ||
    typeof gl.deleteRenderbuffer !== 'function' ||
    typeof gl.renderbufferStorage !== 'function' ||
    typeof gl.framebufferRenderbuffer !== 'function'
  ) {
    return false;
  }

  const prevFbo = safeGetGlBinding(gl, gl.FRAMEBUFFER_BINDING);
  const prevRbo = safeGetGlBinding(gl, gl.RENDERBUFFER_BINDING);
  const prevTex = safeGetGlBinding(gl, gl.TEXTURE_BINDING_2D);
  let fbo: unknown = null;
  let tex: unknown = null;
  let depthRbo: unknown = null;
  try {
    drainGlErrors(gl);
    fbo = gl.createFramebuffer();
    tex = gl.createTexture();
    depthRbo = gl.createRenderbuffer();
    if (!fbo || !tex || !depthRbo) return false;

    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (
      typeof gl.texParameteri === 'function' &&
      typeof gl.TEXTURE_MIN_FILTER === 'number' &&
      typeof gl.TEXTURE_MAG_FILTER === 'number' &&
      typeof gl.NEAREST === 'number'
    ) {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 1, 1, 0, gl.RGBA, gl.HALF_FLOAT, null);

    gl.bindRenderbuffer(gl.RENDERBUFFER, depthRbo);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, 1, 1);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthRbo);

    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    const clean = drainGlErrors(gl);
    return status === gl.FRAMEBUFFER_COMPLETE && clean;
  } catch {
    drainGlErrors(gl);
    return false;
  } finally {
    try {
      gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
      gl.bindRenderbuffer(gl.RENDERBUFFER, prevRbo);
      gl.bindTexture(gl.TEXTURE_2D, prevTex);
      if (fbo) gl.deleteFramebuffer(fbo);
      if (tex) gl.deleteTexture(tex);
      if (depthRbo) gl.deleteRenderbuffer(depthRbo);
    } catch {
      /* игнорируем сбой очистки при потерянном контексте */
    }
  }
}

/**
 * Проверяет полноту 1×1 MSAA FBO с цветным рендербуфером `RGBA16F` и
 * рендербуфером глубины `DEPTH_COMPONENT24` на заданном числе выборок.
 */
function probeMultisampledHalfFloatFbo(gl: WebGL2AnalysisContext, samples: number): boolean {
  if (
    samples < 2 ||
    typeof gl.RGBA16F !== 'number' ||
    typeof gl.DEPTH_COMPONENT24 !== 'number' ||
    typeof gl.createFramebuffer !== 'function' ||
    typeof gl.bindFramebuffer !== 'function' ||
    typeof gl.deleteFramebuffer !== 'function' ||
    typeof gl.checkFramebufferStatus !== 'function' ||
    typeof gl.createRenderbuffer !== 'function' ||
    typeof gl.bindRenderbuffer !== 'function' ||
    typeof gl.deleteRenderbuffer !== 'function' ||
    typeof gl.renderbufferStorageMultisample !== 'function' ||
    typeof gl.framebufferRenderbuffer !== 'function'
  ) {
    return false;
  }

  const prevFbo = safeGetGlBinding(gl, gl.FRAMEBUFFER_BINDING);
  const prevRbo = safeGetGlBinding(gl, gl.RENDERBUFFER_BINDING);
  let fbo: unknown = null;
  let colorRbo: unknown = null;
  let depthRbo: unknown = null;
  try {
    drainGlErrors(gl);
    fbo = gl.createFramebuffer();
    colorRbo = gl.createRenderbuffer();
    depthRbo = gl.createRenderbuffer();
    if (!fbo || !colorRbo || !depthRbo) return false;

    gl.bindRenderbuffer(gl.RENDERBUFFER, colorRbo);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA16F, 1, 1);

    gl.bindRenderbuffer(gl.RENDERBUFFER, depthRbo);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, 1, 1);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, colorRbo);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthRbo);

    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    const clean = drainGlErrors(gl);
    return status === gl.FRAMEBUFFER_COMPLETE && clean;
  } catch {
    drainGlErrors(gl);
    return false;
  } finally {
    try {
      gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
      gl.bindRenderbuffer(gl.RENDERBUFFER, prevRbo);
      if (fbo) gl.deleteFramebuffer(fbo);
      if (colorRbo) gl.deleteRenderbuffer(colorRbo);
      if (depthRbo) gl.deleteRenderbuffer(depthRbo);
    } catch {
      /* игнорируем сбой очистки при потерянном контексте */
    }
  }
}

/**
 * Определяет безопасный профиль мишеней «Анализа» для живого WebGL2-контекста (#13):
 *  1. Включает `EXT_color_buffer_half_float` / `EXT_color_buffer_float`.
 *  2. Проверяет полноту односэмплового `RGBA16F` FBO; при отказе откатывается к `UnsignedByteType`.
 *  3. При `quality.antialias === true` читает фактические сэмплы именно для `RGBA16F`
 *     через `gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES)`
 *     (а не общий `MAX_SAMPLES`, который относится к `RGBA8`) и подтверждает полноту
 *     мультисэмпл-FBO через `checkFramebufferStatus`, откатываясь к меньшему сэмплу или `0`.
 */
export function probeAnalysisTargetProfile(
  gl: WebGL2AnalysisContext | null | undefined,
  quality: SceneQuality,
): AnalysisTargetProfile {
  if (!gl) return { halfFloat: false, samples: 0 };

  let halfFloatSupported = false;
  try {
    const hasHalfFloat = Boolean(gl.getExtension('EXT_color_buffer_half_float'));
    const hasFloat = Boolean(gl.getExtension('EXT_color_buffer_float'));
    halfFloatSupported = hasHalfFloat || hasFloat;
  } catch {
    return { halfFloat: false, samples: 0 };
  }
  if (!halfFloatSupported) return { halfFloat: false, samples: 0 };

  if (!probeSingleSampleHalfFloatFbo(gl)) {
    return { halfFloat: false, samples: 0 };
  }

  if (
    !quality.antialias ||
    typeof gl.getInternalformatParameter !== 'function' ||
    typeof gl.RGBA16F !== 'number' ||
    typeof gl.SAMPLES !== 'number'
  ) {
    return { halfFloat: true, samples: 0 };
  }

  let rawSamples: unknown = null;
  try {
    rawSamples = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES);
    drainGlErrors(gl);
  } catch {
    drainGlErrors(gl);
    return { halfFloat: true, samples: 0 };
  }

  const candidates = collectSupportedMsaaSamples(
    rawSamples as ArrayLike<number> | Iterable<number> | null | undefined,
    ANALYSIS_MSAA_DESIRED_SAMPLES,
  );
  for (const samples of candidates) {
    if (probeMultisampledHalfFloatFbo(gl, samples)) {
      return { halfFloat: true, samples };
    }
  }
  return { halfFloat: true, samples: 0 };
}

/** Параметры расчёта бюджета пикселей мишени «Анализа» с учётом MSAA и профиля качества. */
export interface AnalysisTargetBudgetOptions {
  readonly profile: AnalysisTargetProfile;
  readonly quality: SceneQuality;
}

/**
 * Расход GPU-памяти (байт на пиксель) основной мишени `analysisSceneTarget`:
 * цвет (RGBA16F = 8 Б или RGBA8 = 4 Б), глубина (D24 ≈ 4 Б), а при MSAA —
 * мультисэмпл-рендербуферы цвета и глубины плюс resolved-текстура цвета.
 */
export function analysisTargetBytesPerPixel(profile: AnalysisTargetProfile): number {
  const colorBytes = profile.halfFloat ? 8 : 4;
  const depthBytes = 4;
  const samples = Number.isFinite(profile.samples) ? Math.max(0, Math.floor(profile.samples)) : 0;
  if (samples > 0) {
    return colorBytes * (samples + 1) + depthBytes * samples;
  }
  return colorBytes + depthBytes;
}

/**
 * Вычисляет максимальное число пикселей основной мишени «Анализа» с учётом
 * формата (RGBA16F / RGBA8), числа сэмплов MSAA и профиля устройства (iPad / desktop).
 */
export function analysisTargetPixelBudget(
  profile: AnalysisTargetProfile,
  quality: SceneQuality,
): number {
  const isTouch = !quality.antialias;
  const maxPixels = isTouch ? ANALYSIS_TARGET_TOUCH_MAX_PIXELS : ANALYSIS_TARGET_MAX_PIXELS;
  const maxBytes = isTouch ? ANALYSIS_TARGET_TOUCH_MAX_BYTES : ANALYSIS_TARGET_DESKTOP_MAX_BYTES;
  const bytesPerPixel = analysisTargetBytesPerPixel(profile);
  return Math.max(1, Math.min(maxPixels, Math.floor(maxBytes / bytesPerPixel)));
}

/**
 * Вписывает размер мишени анализа в пиксельный бюджет с сохранением
 * пропорций. Принимает либо явный числовой бюджет пикселей, либо профиль
 * `{ profile, quality }`, учитывающий множитель MSAA и лимит iPad Safari.
 * Возвращает целые ширину и высоту ≥ 1; если площадь уже в бюджете — исходные
 * значения без изменений.
 */
export function fitAnalysisTargetSize(
  width: number,
  height: number,
  maxPixelsOrOptions: number | AnalysisTargetBudgetOptions = ANALYSIS_TARGET_MAX_PIXELS,
): { width: number; height: number } {
  const w = Math.max(1, Math.round(Number.isFinite(width) ? width : 1));
  const h = Math.max(1, Math.round(Number.isFinite(height) ? height : 1));
  const maxPixels =
    typeof maxPixelsOrOptions === 'number'
      ? maxPixelsOrOptions
      : analysisTargetPixelBudget(maxPixelsOrOptions.profile, maxPixelsOrOptions.quality);
  const budget = Number.isFinite(maxPixels) && maxPixels > 0 ? Math.floor(maxPixels) : 1;
  if (w * h <= budget) return { width: w, height: h };
  const scale = Math.sqrt(budget / (w * h));
  return {
    width: Math.max(1, Math.min(w, Math.floor(w * scale))),
    height: Math.max(1, Math.min(h, Math.floor(h * scale))),
  };
}
