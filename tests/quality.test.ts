import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ANALYSIS_TARGET_DESKTOP_MAX_BYTES,
  ANALYSIS_TARGET_MAX_PIXELS,
  ANALYSIS_TARGET_TOUCH_MAX_BYTES,
  ANALYSIS_TARGET_TOUCH_MAX_PIXELS,
  DESKTOP_QUALITY,
  TOUCH_QUALITY,
  type TouchDetectionEnv,
  type WebGL2AnalysisContext,
  analysisTargetBytesPerPixel,
  analysisTargetPixelBudget,
  collectSupportedMsaaSamples,
  fitAnalysisTargetSize,
  isIPadLikeDevice,
  pickSupportedMsaaSamples,
  prefersTouchQuality,
  probeAnalysisTargetProfile,
  qualityFor,
  resolveAnalysisTargetProfile,
} from '../src/quality';

const matcherFor =
  (matched: readonly string[]) =>
  (query: string): boolean =>
    matched.includes(query);

describe('профиль качества рендера', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('на сенсорном iPad снижает плотность пикселей, отключает MSAA и уменьшает карты теней', () => {
    const quality = qualityFor(true);
    expect(quality).toBe(TOUCH_QUALITY);
    expect(quality.pixelRatioCap).toBe(1.5);
    expect(quality.antialias).toBe(false);
    expect(quality.shadowMapSize).toBe(1024);
  });

  it('на компьютере сохраняет максимальную чёткость и карты 2048²', () => {
    const quality = qualityFor(false);
    expect(quality).toBe(DESKTOP_QUALITY);
    expect(quality.pixelRatioCap).toBe(2);
    expect(quality.antialias).toBe(true);
    expect(quality.shadowMapSize).toBe(2048);
  });

  it('сенсорный профиль требует меньше памяти под тени и экранный буфер', () => {
    const screenFactor = (TOUCH_QUALITY.pixelRatioCap / DESKTOP_QUALITY.pixelRatioCap) ** 2;
    const shadowFactor = (TOUCH_QUALITY.shadowMapSize / DESKTOP_QUALITY.shadowMapSize) ** 2;
    expect(screenFactor).toBeLessThan(0.6);
    expect(shadowFactor).toBe(0.25);
  });

  it('основной сенсорный указатель включает облегчённый профиль', () => {
    const queries: string[] = [];
    expect(
      prefersTouchQuality((query) => {
        queries.push(query);
        return query === '(pointer: coarse)';
      }),
    ).toBe(true);
    expect(queries).toEqual(['(pointer: coarse)']);
    expect(prefersTouchQuality(() => false)).toBe(false);
  });

  it('ошибка или отсутствие matchMedia оставляет настольный профиль', () => {
    expect(
      prefersTouchQuality(() => {
        throw new Error('matchMedia недоступен');
      }),
    ).toBe(false);
  });

  it('iPadOS с Magic Keyboard и трекпадом (Macintosh/MacIntel + maxTouchPoints > 1) остаётся на iPad-профиле', () => {
    const ipadMagicKeyboard: TouchDetectionEnv = {
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
      platform: 'MacIntel',
      maxTouchPoints: 5,
    };
    const fineTrackpadMatcher = matcherFor(['(hover: hover)', '(any-pointer: coarse)']);

    expect(isIPadLikeDevice(ipadMagicKeyboard)).toBe(true);
    expect(prefersTouchQuality(fineTrackpadMatcher, ipadMagicKeyboard)).toBe(true);
    expect(prefersTouchQuality(() => false, ipadMagicKeyboard)).toBe(true);
  });

  it('iPadOS определяется даже если указан только Macintosh в UA или только platform MacIntel при maxTouchPoints > 1', () => {
    expect(
      isIPadLikeDevice({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
        platform: '',
        maxTouchPoints: 5,
      }),
    ).toBe(true);
    expect(
      isIPadLikeDevice({
        userAgent: '',
        platform: 'MacIntel',
        maxTouchPoints: 5,
      }),
    ).toBe(true);
    expect(
      isIPadLikeDevice({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 1,
      }),
    ).toBe(false);
  });

  it('явный iPad/iPhone/iPod UA с внешней мышью включает сенсорный профиль', () => {
    const mouseOnly = matcherFor(['(hover: hover)']);
    const ipadMobileUa: TouchDetectionEnv = {
      userAgent:
        'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      platform: 'iPad',
      maxTouchPoints: 5,
    };
    const iphoneUa: TouchDetectionEnv = {
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      maxTouchPoints: 5,
    };
    const ipodUa: TouchDetectionEnv = {
      userAgent:
        'Mozilla/5.0 (iPod touch; CPU iPhone OS 15_8 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
      platform: 'iPod',
      maxTouchPoints: 5,
    };

    expect(isIPadLikeDevice(ipadMobileUa)).toBe(true);
    expect(isIPadLikeDevice(iphoneUa)).toBe(false);
    expect(isIPadLikeDevice(ipodUa)).toBe(false);

    expect(prefersTouchQuality(mouseOnly, ipadMobileUa)).toBe(true);
    expect(prefersTouchQuality(mouseOnly, iphoneUa)).toBe(true);
    expect(prefersTouchQuality(mouseOnly, ipodUa)).toBe(true);
  });

  it('Android-планшет или телефон с Bluetooth-мышью включает сенсорный профиль', () => {
    const androidTablet: TouchDetectionEnv = {
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; Pixel Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
      platform: 'Linux armv81',
      maxTouchPoints: 5,
    };
    const androidPhoneHint: TouchDetectionEnv = {
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36',
      maxTouchPoints: 5,
      userAgentData: { mobile: true },
    };
    const btMouseMatcher = matcherFor(['(hover: hover)', '(any-pointer: coarse)']);

    expect(prefersTouchQuality(btMouseMatcher, androidTablet)).toBe(true);
    expect(prefersTouchQuality(btMouseMatcher, androidPhoneHint)).toBe(true);
  });

  it('Android без сенсорного экрана (например, Android TV) остаётся на настольном профиле', () => {
    const androidTv: TouchDetectionEnv = {
      userAgent:
        'Mozilla/5.0 (Linux; Android 12; SHIELD Android TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      maxTouchPoints: 0,
    };
    expect(prefersTouchQuality(matcherFor(['(hover: hover)']), androidTv)).toBe(false);
  });

  it('обычные настольные ОС (macOS, Windows, Linux) остаются на настольном профиле', () => {
    const desktopMatcher = matcherFor(['(hover: hover)']);
    const desktops: TouchDetectionEnv[] = [
      {
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 0,
      },
      {
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        platform: 'Win32',
        maxTouchPoints: 0,
      },
      {
        userAgent:
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        platform: 'Linux x86_64',
        maxTouchPoints: 0,
      },
    ];

    for (const env of desktops) {
      expect(isIPadLikeDevice(env)).toBe(false);
      expect(prefersTouchQuality(desktopMatcher, env)).toBe(false);
    }
  });

  it('ноутбуки Windows и Linux с сенсорным экраном и основной мышью не понижаются до сенсорного профиля', () => {
    const touchLaptopMatcher = matcherFor(['(hover: hover)', '(any-pointer: coarse)']);
    const windowsTouchLaptop: TouchDetectionEnv = {
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      platform: 'Win32',
      maxTouchPoints: 10,
      userAgentData: { mobile: false },
    };
    const linuxTouchLaptop: TouchDetectionEnv = {
      userAgent:
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      platform: 'Linux x86_64',
      maxTouchPoints: 10,
    };
    const substringFalsePositive: TouchDetectionEnv = {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) TripAdvisor/1.0',
      platform: 'Win32',
      maxTouchPoints: 10,
    };

    expect(prefersTouchQuality(touchLaptopMatcher, windowsTouchLaptop)).toBe(false);
    expect(prefersTouchQuality(touchLaptopMatcher, linuxTouchLaptop)).toBe(false);
    expect(prefersTouchQuality(touchLaptopMatcher, substringFalsePositive)).toBe(false);
  });

  it('0-аргументный вызов читает navigator (iPad + Magic Keyboard), а кастомный matcher без env детерминирован', () => {
    vi.stubGlobal('navigator', {
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
      platform: 'MacIntel',
      maxTouchPoints: 5,
    });
    vi.stubGlobal('window', {
      matchMedia: (query: string) => ({ matches: query === '(any-pointer: coarse)' }),
    });

    expect(prefersTouchQuality()).toBe(true);
    expect(prefersTouchQuality(() => false)).toBe(false);
  });

  it('отсутствующий navigator или бросающие геттеры безопасно возвращают false', () => {
    vi.stubGlobal('navigator', undefined);
    vi.stubGlobal('window', undefined);

    expect(isIPadLikeDevice()).toBe(false);
    expect(prefersTouchQuality()).toBe(false);
    expect(prefersTouchQuality(undefined, null)).toBe(false);

    const brokenEnv: TouchDetectionEnv = {
      get userAgent(): string {
        throw new Error('SecurityError');
      },
      get platform(): string {
        throw new Error('SecurityError');
      },
      get maxTouchPoints(): number {
        throw new Error('SecurityError');
      },
      get userAgentData(): { readonly mobile?: boolean } {
        throw new Error('SecurityError');
      },
    };

    expect(isIPadLikeDevice(brokenEnv)).toBe(false);
    expect(
      prefersTouchQuality(() => {
        throw new Error('matchMedia недоступен');
      }, brokenEnv),
    ).toBe(false);
  });
});

interface MockGlOptions {
  extensions?: readonly string[];
  maxSamples?: number;
  rgba16fSamples?: Int32Array | number[] | null;
  singleSampleStatus?: number;
  multisampleStatusByCount?: Record<number, number>;
  multisampleGlError?: number;
  throwOnInternalformat?: boolean;
}

function createMockWebGL2(options: MockGlOptions = {}) {
  const FRAMEBUFFER_COMPLETE = 0x8cd5;
  const FRAMEBUFFER_INCOMPLETE_MULTISAMPLE = 0x8d56;
  const NO_ERROR = 0;
  const MAX_SAMPLES = 0x8d57;
  const RENDERBUFFER = 0x8d41;
  const RGBA16F = 0x881a;
  const SAMPLES = 0x80a9;
  const FRAMEBUFFER_BINDING = 0x8ca6;
  const RENDERBUFFER_BINDING = 0x8ca7;
  const TEXTURE_BINDING_2D = 0x8069;

  const extensions = new Set(options.extensions ?? ['EXT_color_buffer_float']);
  const createdFbos = new Set<object>();
  const createdRbos = new Set<object>();
  const createdTextures = new Set<object>();
  const prevFboSentinel = { kind: 'prev-fbo' };
  const prevRboSentinel = { kind: 'prev-rbo' };
  const prevTexSentinel = { kind: 'prev-tex' };
  let boundFbo: unknown = prevFboSentinel;
  let boundRbo: unknown = prevRboSentinel;
  let boundTex: unknown = prevTexSentinel;
  let lastMultisampleCount: number | null = null;
  let pendingError = NO_ERROR;
  const queriedParameters: number[] = [];

  const gl: WebGL2AnalysisContext & { readonly MAX_SAMPLES: number } = {
    RENDERBUFFER,
    FRAMEBUFFER: 0x8d40,
    TEXTURE_2D: 0x0de1,
    RGBA: 0x1908,
    RGBA16F,
    HALF_FLOAT: 0x140b,
    DEPTH_COMPONENT24: 0x81a6,
    SAMPLES,
    MAX_SAMPLES,
    COLOR_ATTACHMENT0: 0x8ce0,
    DEPTH_ATTACHMENT: 0x8d00,
    FRAMEBUFFER_COMPLETE,
    FRAMEBUFFER_BINDING,
    RENDERBUFFER_BINDING,
    TEXTURE_BINDING_2D,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    NEAREST: 0x2600,
    NO_ERROR,
    getExtension: vi.fn((name: string) => (extensions.has(name) ? {} : null)),
    getParameter: vi.fn((pname: number) => {
      queriedParameters.push(pname);
      if (pname === MAX_SAMPLES) return options.maxSamples ?? 8;
      if (pname === FRAMEBUFFER_BINDING) return boundFbo;
      if (pname === RENDERBUFFER_BINDING) return boundRbo;
      if (pname === TEXTURE_BINDING_2D) return boundTex;
      return null;
    }),
    getInternalformatParameter: vi.fn((target: number, internalformat: number, pname: number) => {
      if (options.throwOnInternalformat) throw new Error('driver error');
      if (target === RENDERBUFFER && internalformat === RGBA16F && pname === SAMPLES) {
        return options.rgba16fSamples === undefined
          ? new Int32Array([4, 2])
          : options.rgba16fSamples;
      }
      return null;
    }),
    getError: vi.fn(() => {
      const err = pendingError;
      pendingError = NO_ERROR;
      return err;
    }),
    createFramebuffer: vi.fn(() => {
      const obj = { kind: 'fbo', id: createdFbos.size + 1 };
      createdFbos.add(obj);
      lastMultisampleCount = null;
      return obj;
    }),
    bindFramebuffer: vi.fn((_target: number, fbo: unknown) => {
      boundFbo = fbo;
    }),
    deleteFramebuffer: vi.fn((fbo: unknown) => {
      if (fbo && typeof fbo === 'object') createdFbos.delete(fbo);
    }),
    createRenderbuffer: vi.fn(() => {
      const obj = { kind: 'rbo', id: createdRbos.size + 1 };
      createdRbos.add(obj);
      return obj;
    }),
    bindRenderbuffer: vi.fn((_target: number, rbo: unknown) => {
      boundRbo = rbo;
    }),
    deleteRenderbuffer: vi.fn((rbo: unknown) => {
      if (rbo && typeof rbo === 'object') createdRbos.delete(rbo);
    }),
    renderbufferStorage: vi.fn(() => {
      lastMultisampleCount = null;
    }),
    renderbufferStorageMultisample: vi.fn((_target: number, samples: number) => {
      lastMultisampleCount = samples;
      if (options.multisampleGlError) pendingError = options.multisampleGlError;
    }),
    framebufferRenderbuffer: vi.fn(),
    createTexture: vi.fn(() => {
      const obj = { kind: 'tex', id: createdTextures.size + 1 };
      createdTextures.add(obj);
      return obj;
    }),
    bindTexture: vi.fn((_target: number, tex: unknown) => {
      boundTex = tex;
    }),
    deleteTexture: vi.fn((tex: unknown) => {
      if (tex && typeof tex === 'object') createdTextures.delete(tex);
    }),
    texImage2D: vi.fn(),
    texParameteri: vi.fn(),
    framebufferTexture2D: vi.fn(),
    checkFramebufferStatus: vi.fn(() => {
      if (lastMultisampleCount !== null) {
        return (
          options.multisampleStatusByCount?.[lastMultisampleCount] ??
          FRAMEBUFFER_COMPLETE
        );
      }
      return options.singleSampleStatus ?? FRAMEBUFFER_COMPLETE;
    }),
  };

  return {
    gl,
    FRAMEBUFFER_COMPLETE,
    FRAMEBUFFER_INCOMPLETE_MULTISAMPLE,
    MAX_SAMPLES,
    queriedParameters,
    getLeakedResources: () => createdFbos.size + createdRbos.size + createdTextures.size,
    getBindings: () => ({ fbo: boundFbo, rbo: boundRbo, tex: boundTex }),
    sentinels: { fbo: prevFboSentinel, rbo: prevRboSentinel, tex: prevTexSentinel },
  };
}

describe('выбор MSAA для RGBA16F и проба полноты FBO (#13)', () => {
  it('collectSupportedMsaaSamples и pickSupportedMsaaSamples фильтруют и сортируют сэмплы в пределах лимита', () => {
    expect(collectSupportedMsaaSamples(new Int32Array([8, 4, 2]))).toEqual([4, 2]);
    expect(pickSupportedMsaaSamples(new Int32Array([8, 4, 2]))).toBe(4);
    expect(pickSupportedMsaaSamples(new Int32Array([4, 2]))).toBe(4);
    expect(pickSupportedMsaaSamples(new Int32Array([2]))).toBe(2);
    expect(pickSupportedMsaaSamples(new Int32Array([0]))).toBe(0);
    expect(pickSupportedMsaaSamples(new Int32Array([]))).toBe(0);
    expect(pickSupportedMsaaSamples(null)).toBe(0);
    expect(pickSupportedMsaaSamples(undefined)).toBe(0);
    expect(pickSupportedMsaaSamples([8, 16])).toBe(0);
    expect(pickSupportedMsaaSamples([1, -4, Number.NaN, 2, 2])).toBe(2);
    expect(pickSupportedMsaaSamples(new Int32Array([8, 4, 2]), 0)).toBe(0);
  });

  it('resolveAnalysisTargetProfile принимает Int32Array сэмплов RGBA16F и уважает сенсорный профиль', () => {
    expect(resolveAnalysisTargetProfile(true, new Int32Array([8, 4, 2]), DESKTOP_QUALITY)).toEqual({
      halfFloat: true,
      samples: 4,
    });
    expect(resolveAnalysisTargetProfile(true, new Int32Array([2]), DESKTOP_QUALITY)).toEqual({
      halfFloat: true,
      samples: 2,
    });
    expect(resolveAnalysisTargetProfile(true, new Int32Array([0]), DESKTOP_QUALITY)).toEqual({
      halfFloat: true,
      samples: 0,
    });
    expect(resolveAnalysisTargetProfile(true, new Int32Array([]), DESKTOP_QUALITY)).toEqual({
      halfFloat: true,
      samples: 0,
    });
    expect(resolveAnalysisTargetProfile(true, null, DESKTOP_QUALITY)).toEqual({
      halfFloat: true,
      samples: 0,
    });
    expect(resolveAnalysisTargetProfile(true, new Int32Array([4, 2]), TOUCH_QUALITY)).toEqual({
      halfFloat: true,
      samples: 0,
    });
    expect(resolveAnalysisTargetProfile(false, new Int32Array([4, 2]), DESKTOP_QUALITY)).toEqual({
      halfFloat: false,
      samples: 0,
    });
  });

  it('probeAnalysisTargetProfile читает getInternalformatParameter(RGBA16F, SAMPLES), а не MAX_SAMPLES', () => {
    const cases: Array<{ label: string; rgba16fSamples: Int32Array | null; expectedSamples: number }> = [
      { label: 'MAX_SAMPLES=8, RGBA16F=[0]', rgba16fSamples: new Int32Array([0]), expectedSamples: 0 },
      { label: 'MAX_SAMPLES=8, RGBA16F=[]', rgba16fSamples: new Int32Array([]), expectedSamples: 0 },
      { label: 'MAX_SAMPLES=8, RGBA16F=null', rgba16fSamples: null, expectedSamples: 0 },
      { label: 'MAX_SAMPLES=8, RGBA16F=[2]', rgba16fSamples: new Int32Array([2]), expectedSamples: 2 },
      { label: 'MAX_SAMPLES=8, RGBA16F=[4, 2]', rgba16fSamples: new Int32Array([4, 2]), expectedSamples: 4 },
      { label: 'MAX_SAMPLES=8, RGBA16F=[8, 4, 2]', rgba16fSamples: new Int32Array([8, 4, 2]), expectedSamples: 4 },
    ];

    for (const c of cases) {
      const mock = createMockWebGL2({ maxSamples: 8, rgba16fSamples: c.rgba16fSamples });
      const profile = probeAnalysisTargetProfile(mock.gl, DESKTOP_QUALITY);
      expect(profile, c.label).toEqual({ halfFloat: true, samples: c.expectedSamples });
      expect(mock.queriedParameters, `${c.label}: не должен читать MAX_SAMPLES`).not.toContain(mock.MAX_SAMPLES);
      expect(mock.gl.getInternalformatParameter).toHaveBeenCalledWith(
        mock.gl.RENDERBUFFER,
        mock.gl.RGBA16F,
        mock.gl.SAMPLES,
      );
      expect(mock.getLeakedResources(), `${c.label}: все пробные GL-объекты удалены`).toBe(0);
      expect(mock.getBindings(), `${c.label}: прежние GL-привязки восстановлены`).toEqual(mock.sentinels);
    }
  });

  it('probeAnalysisTargetProfile откатывается к меньшему сэмплу или 0 при INCOMPLETE_MULTISAMPLE и к UnsignedByteType при неполном RGBA16F FBO', () => {
    const FRAMEBUFFER_INCOMPLETE_MULTISAMPLE = 0x8d56;
    const FRAMEBUFFER_UNSUPPORTED = 0x8cdd;

    // 4× неполный, 2× полный → безопасный откат к 2× MSAA.
    const stepDown = createMockWebGL2({
      rgba16fSamples: new Int32Array([4, 2]),
      multisampleStatusByCount: { 4: FRAMEBUFFER_INCOMPLETE_MULTISAMPLE },
    });
    expect(probeAnalysisTargetProfile(stepDown.gl, DESKTOP_QUALITY)).toEqual({ halfFloat: true, samples: 2 });
    expect(stepDown.getLeakedResources()).toBe(0);

    // Все MSAA-варианты неполные → безопасный откат к samples: 0 (без чёрного кадра).
    const noMsaa = createMockWebGL2({
      rgba16fSamples: new Int32Array([4, 2]),
      multisampleStatusByCount: {
        4: FRAMEBUFFER_INCOMPLETE_MULTISAMPLE,
        2: FRAMEBUFFER_INCOMPLETE_MULTISAMPLE,
      },
    });
    expect(probeAnalysisTargetProfile(noMsaa.gl, DESKTOP_QUALITY)).toEqual({ halfFloat: true, samples: 0 });
    expect(noMsaa.getLeakedResources()).toBe(0);

    // GL error при renderbufferStorageMultisample → откат к samples: 0.
    const glErr = createMockWebGL2({
      rgba16fSamples: new Int32Array([4]),
      multisampleGlError: 0x0502, // GL_INVALID_OPERATION
    });
    expect(probeAnalysisTargetProfile(glErr.gl, DESKTOP_QUALITY)).toEqual({ halfFloat: true, samples: 0 });
    expect(glErr.getLeakedResources()).toBe(0);

    // Даже односэмпловый RGBA16F FBO неполный → откат к UnsignedByteType (halfFloat: false, samples: 0).
    const brokenHalfFloat = createMockWebGL2({
      singleSampleStatus: FRAMEBUFFER_UNSUPPORTED,
      rgba16fSamples: new Int32Array([4, 2]),
    });
    expect(probeAnalysisTargetProfile(brokenHalfFloat.gl, DESKTOP_QUALITY)).toEqual({
      halfFloat: false,
      samples: 0,
    });
    expect(brokenHalfFloat.getLeakedResources()).toBe(0);

    // Без расширений color-buffer half-float/float → 8-битный fallback.
    const noExt = createMockWebGL2({ extensions: [] });
    expect(probeAnalysisTargetProfile(noExt.gl, DESKTOP_QUALITY)).toEqual({ halfFloat: false, samples: 0 });

    // На сенсорном профиле MSAA никогда не включается, даже если RGBA16F поддерживает 4×.
    const touch = createMockWebGL2({ rgba16fSamples: new Int32Array([4, 2]) });
    expect(probeAnalysisTargetProfile(touch.gl, TOUCH_QUALITY)).toEqual({ halfFloat: true, samples: 0 });
    expect(touch.gl.getInternalformatParameter).not.toHaveBeenCalled();
    expect(touch.getLeakedResources()).toBe(0);
  });
});

describe('VRAM-бюджет мишени «Анализа» с учётом MSAA и сенсорного профиля (#11)', () => {
  it('analysisTargetBytesPerPixel точно учитывает цвет, глубину и MSAA-рендербуферы', () => {
    expect(analysisTargetBytesPerPixel({ halfFloat: true, samples: 4 })).toBe(56);
    expect(analysisTargetBytesPerPixel({ halfFloat: true, samples: 2 })).toBe(32);
    expect(analysisTargetBytesPerPixel({ halfFloat: true, samples: 0 })).toBe(12);
    expect(analysisTargetBytesPerPixel({ halfFloat: false, samples: 0 })).toBe(8);
  });

  it('desktop 4×MSAA HalfFloat сохраняет обычные экраны и экспорт 2360², но не раздувает 4K до ~465 МБ', () => {
    const profile4x = { halfFloat: true, samples: 4 } as const;
    const budget = analysisTargetPixelBudget(profile4x, DESKTOP_QUALITY);
    expect(budget * 56).toBeLessThanOrEqual(ANALYSIS_TARGET_DESKTOP_MAX_BYTES);
    expect(budget).toBeLessThan(ANALYSIS_TARGET_MAX_PIXELS);

    // Обычные экраны и квадратный экспорт 2360×2360 / 2368×2368 не теряют разрешение.
    expect(fitAnalysisTargetSize(1920, 1080, { profile: profile4x, quality: DESKTOP_QUALITY })).toEqual({
      width: 1920,
      height: 1080,
    });
    expect(fitAnalysisTargetSize(2360, 2360, { profile: profile4x, quality: DESKTOP_QUALITY })).toEqual({
      width: 2360,
      height: 2360,
    });
    expect(fitAnalysisTargetSize(2368, 2368, { profile: profile4x, quality: DESKTOP_QUALITY })).toEqual({
      width: 2368,
      height: 2368,
    });

    // 4K (3840×2160) с 4×MSAA HalfFloat укладывается в ≤300 MiB (вместо ~465 МБ) с сохранением пропорции 16:9.
    const fitted4k = fitAnalysisTargetSize(3840, 2160, { profile: profile4x, quality: DESKTOP_QUALITY });
    expect(fitted4k.width).toBeLessThan(3840);
    expect(fitted4k.height).toBeLessThan(2160);
    expect(fitted4k.width * fitted4k.height * 56).toBeLessThanOrEqual(ANALYSIS_TARGET_DESKTOP_MAX_BYTES);
    expect(fitted4k.width / fitted4k.height).toBeCloseTo(16 / 9, 2);

    // Без MSAA (samples: 0) 4K HalfFloat весит ~95 MiB и помещается целиком.
    const profileNoMsaa = { halfFloat: true, samples: 0 } as const;
    expect(fitAnalysisTargetSize(3840, 2160, { profile: profileNoMsaa, quality: DESKTOP_QUALITY })).toEqual({
      width: 3840,
      height: 2160,
    });
  });

  it('touch/iPad профиль держит VRAM мишени в пределах 72 MiB, сохраняя нативные экраны iPad и экспорт PNG до 2360², но сжимая 4K', () => {
    const touchProfile = { halfFloat: true, samples: 0 } as const;
    const budget = analysisTargetPixelBudget(touchProfile, TOUCH_QUALITY);
    expect(budget).toBeLessThanOrEqual(ANALYSIS_TARGET_TOUCH_MAX_PIXELS);
    expect(budget).toBeLessThan(ANALYSIS_TARGET_MAX_PIXELS);
    expect(budget * 12).toBeLessThanOrEqual(ANALYSIS_TARGET_TOUCH_MAX_BYTES);

    // Нативный iPad Air (1770×1230), iPad Pro (2049×1536) и все форматы PNG (2:3 1572×2358, 1:1 2360×2360) без размытия края.
    expect(fitAnalysisTargetSize(1770, 1230, { profile: touchProfile, quality: TOUCH_QUALITY })).toEqual({
      width: 1770,
      height: 1230,
    });
    expect(fitAnalysisTargetSize(2049, 1536, { profile: touchProfile, quality: TOUCH_QUALITY })).toEqual({
      width: 2049,
      height: 1536,
    });
    expect(fitAnalysisTargetSize(1572, 2358, { profile: touchProfile, quality: TOUCH_QUALITY })).toEqual({
      width: 1572,
      height: 2358,
    });
    expect(fitAnalysisTargetSize(2360, 2360, { profile: touchProfile, quality: TOUCH_QUALITY })).toEqual({
      width: 2360,
      height: 2360,
    });

    // Внешний 4K-экран (3840×2160) на iPad сжимается в touch-бюджет ≤72 MiB.
    const fitted4kTouch = fitAnalysisTargetSize(3840, 2160, { profile: touchProfile, quality: TOUCH_QUALITY });
    expect(fitted4kTouch.width).toBeLessThan(3840);
    expect(fitted4kTouch.height).toBeLessThan(2160);
    expect(fitted4kTouch.width * fitted4kTouch.height * 12).toBeLessThanOrEqual(ANALYSIS_TARGET_TOUCH_MAX_BYTES);
    expect(fitted4kTouch.width / fitted4kTouch.height).toBeCloseTo(16 / 9, 2);
  });
});
