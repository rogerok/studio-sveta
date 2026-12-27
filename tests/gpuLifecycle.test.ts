import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ThreeNamespace from 'three';
import type { BackdropId, SurfaceId } from '../src/environment';
import { DEFAULT_ANALYSIS } from '../src/analysis';
import {
  ANALYSIS_TARGET_DESKTOP_MAX_BYTES,
  ANALYSIS_TARGET_TOUCH_MAX_BYTES,
  type WebGL2AnalysisContext,
} from '../src/quality';
import {
  SECOND_LIGHT_DEFAULTS,
  THIRD_LIGHT_DEFAULTS,
  createDefaultState,
  type SceneState,
} from '../src/state';

interface FakeGlConfig {
  extensions: string[];
  maxSamples: number;
  rgba16fSamples: Int32Array | null;
  singleSampleStatus?: number;
  multisampleStatusByCount?: Record<number, number>;
}

const FRAMEBUFFER_INCOMPLETE_MULTISAMPLE = 0x8d56;
const FRAMEBUFFER_UNSUPPORTED = 0x8cdd;

const mockHarness = vi.hoisted(() => ({
  glConfig: {
    extensions: ['EXT_color_buffer_float'],
    maxSamples: 8,
    rgba16fSamples: new Int32Array([4, 2]),
  } as FakeGlConfig,
  renderCalls: 0,
  shadowUpdateCalls: 0,
  failSnapshot2dContext: false,
  gltfHandler: null as ((url: string, onLoad: (gltf: { scene: ThreeNamespace.Group }) => void) => void) | null,
}));

vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class MockGLTFLoader {
    setMeshoptDecoder(): this {
      return this;
    }

    parse(
      data: ArrayBuffer,
      _path: string,
      onLoad: (gltf: { scene: ThreeNamespace.Group }) => void,
    ): void {
      const url = new TextDecoder().decode(data);
      mockHarness.gltfHandler?.(url, onLoad);
    }
  },
}));

vi.mock('three', async () => {
  const actual = await vi.importActual<typeof ThreeNamespace>('three');

  function createFakeGl(config: FakeGlConfig): WebGL2AnalysisContext & {
    MAX_SAMPLES: number;
    UNSIGNED_BYTE: number;
    readPixels: ReturnType<typeof vi.fn>;
  } {
    const extensions = new Set(config.extensions);
    let lastMultisample: number | null = null;
    const RENDERBUFFER = 0x8d41;
    const RGBA16F = 0x881a;
    const SAMPLES = 0x80a9;
    const MAX_SAMPLES = 0x8d57;
    return {
      RENDERBUFFER,
      FRAMEBUFFER: 0x8d40,
      TEXTURE_2D: 0x0de1,
      RGBA: 0x1908,
      RGBA16F,
      HALF_FLOAT: 0x140b,
      DEPTH_COMPONENT24: 0x81a6,
      SAMPLES,
      MAX_SAMPLES,
      UNSIGNED_BYTE: 0x1401,
      COLOR_ATTACHMENT0: 0x8ce0,
      DEPTH_ATTACHMENT: 0x8d00,
      FRAMEBUFFER_COMPLETE: 0x8cd5,
      FRAMEBUFFER_BINDING: 0x8ca6,
      RENDERBUFFER_BINDING: 0x8ca7,
      TEXTURE_BINDING_2D: 0x8069,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      NEAREST: 0x2600,
      NO_ERROR: 0,
      getExtension: vi.fn((name: string) => (extensions.has(name) ? {} : null)),
      getParameter: vi.fn((pname: number) => (pname === MAX_SAMPLES ? config.maxSamples : null)),
      getInternalformatParameter: vi.fn((target: number, internalformat: number, pname: number) => {
        if (target === RENDERBUFFER && internalformat === RGBA16F && pname === SAMPLES) {
          return config.rgba16fSamples;
        }
        return null;
      }),
      getError: vi.fn(() => 0),
      createFramebuffer: vi.fn(() => {
        lastMultisample = null;
        return {};
      }),
      bindFramebuffer: vi.fn(),
      deleteFramebuffer: vi.fn(),
      createRenderbuffer: vi.fn(() => ({})),
      bindRenderbuffer: vi.fn(),
      deleteRenderbuffer: vi.fn(),
      renderbufferStorage: vi.fn(() => {
        lastMultisample = null;
      }),
      renderbufferStorageMultisample: vi.fn((_target: number, samples: number) => {
        lastMultisample = samples;
      }),
      framebufferRenderbuffer: vi.fn(),
      createTexture: vi.fn(() => ({})),
      bindTexture: vi.fn(),
      deleteTexture: vi.fn(),
      texImage2D: vi.fn(),
      texParameteri: vi.fn(),
      framebufferTexture2D: vi.fn(),
      checkFramebufferStatus: vi.fn(() => {
        if (lastMultisample !== null) {
          return config.multisampleStatusByCount?.[lastMultisample] ?? 0x8cd5;
        }
        return config.singleSampleStatus ?? 0x8cd5;
      }),
      readPixels: vi.fn(),
    };
  }

  class MockWebGLRenderer {
    readonly domElement: HTMLCanvasElement;
    readonly shadowMap = {
      enabled: false,
      autoUpdate: true,
      needsUpdate: false,
      type: 0,
    };
    readonly capabilities = {
      getMaxAnisotropy: () => 8,
    };
    outputColorSpace = '';
    toneMapping = 0;
    toneMappingExposure = 1;
    private width = 1;
    private height = 1;
    private pixelRatio = 1;
    private currentTarget: ThreeNamespace.WebGLRenderTarget | null = null;
    private readonly gl: ReturnType<typeof createFakeGl>;

    constructor(options: { canvas: HTMLCanvasElement }) {
      this.domElement = options.canvas;
      this.gl = createFakeGl(mockHarness.glConfig);
    }

    getContext(): WebGL2RenderingContext {
      return this.gl as unknown as WebGL2RenderingContext;
    }

    setClearColor(): void {}

    setPixelRatio(dpr: number): void {
      this.pixelRatio = dpr;
    }

    setSize(w: number, h: number): void {
      this.width = w;
      this.height = h;
    }

    getDrawingBufferSize(target: ThreeNamespace.Vector2): ThreeNamespace.Vector2 {
      return target.set(Math.round(this.width * this.pixelRatio), Math.round(this.height * this.pixelRatio));
    }

    setRenderTarget(target: ThreeNamespace.WebGLRenderTarget | null): void {
      this.currentTarget = target;
    }

    getRenderTarget(): ThreeNamespace.WebGLRenderTarget | null {
      return this.currentTarget;
    }

    render(scene: ThreeNamespace.Scene): void {
      mockHarness.renderCalls += 1;
      if (this.shadowMap.enabled && this.shadowMap.needsUpdate) {
        mockHarness.shadowUpdateCalls += 1;
        scene.traverse((obj) => {
          const spot = obj as ThreeNamespace.SpotLight;
          if (spot.isSpotLight && spot.visible && spot.castShadow && spot.shadow.map === null) {
            const map = new actual.WebGLRenderTarget(spot.shadow.mapSize.x, spot.shadow.mapSize.y);
            map.depthTexture = new actual.DepthTexture(spot.shadow.mapSize.x, spot.shadow.mapSize.y);
            spot.shadow.map = map;
          }
        });
      }
    }

    dispose(): void {}
  }

  class MockPMREMGenerator {
    fromScene(): ThreeNamespace.WebGLRenderTarget {
      return new actual.WebGLRenderTarget(1, 1);
    }
    dispose(): void {}
  }

  return {
    ...actual,
    WebGLRenderer: MockWebGLRenderer,
    PMREMGenerator: MockPMREMGenerator,
  };
});

import * as THREE from 'three';
import { StudioScene, disposeMaterialWithTextures } from '../src/renderer';

interface StudioSceneInternals {
  suppressedDithering: Map<THREE.Material, boolean>;
  analysisSceneTarget: THREE.WebGLRenderTarget;
  analysisBlurA: THREE.WebGLRenderTarget;
  analysisBlurB: THREE.WebGLRenderTarget;
  analysisDownTargets: THREE.WebGLRenderTarget[];
  analysisTargetProfile: { halfFloat: boolean; samples: number };
  spot: THREE.SpotLight;
  secondSpot: THREE.SpotLight;
  thirdSpot: THREE.SpotLight;
  plaster: THREE.MeshStandardMaterial;
  backdropMesh: THREE.Mesh | null;
  surfaceMesh: THREE.Mesh | null;
  disposeMaterial(material: THREE.Material): void;
  restoreSceneDithering(): void;
}

function internalsOf(scene: StudioScene): StudioSceneInternals {
  return scene as unknown as StudioSceneInternals;
}

function createFakeCanvas(width: number, height: number): HTMLCanvasElement {
  return {
    clientWidth: width,
    clientHeight: height,
    width,
    height,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getContext: vi.fn(() =>
      mockHarness.failSnapshot2dContext
        ? null
        : {
            drawImage: vi.fn(),
          },
    ),
  } as unknown as HTMLCanvasElement;
}

function setupBrowserGlobals(options: { width?: number; height?: number; dpr?: number; touch?: boolean } = {}) {
  const width = options.width ?? 1180;
  const height = options.height ?? 820;
  const dpr = options.dpr ?? 2;
  const touch = options.touch ?? false;
  const rafCallbacks: FrameRequestCallback[] = [];

  class FakeResizeObserver {
    observe = vi.fn();
    disconnect = vi.fn();
  }

  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('window', {
    innerWidth: width,
    innerHeight: height,
    devicePixelRatio: dpr,
    matchMedia: (query: string) => ({ matches: touch && query === '(pointer: coarse)' }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('navigator', {
    userAgent: touch
      ? 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15'
      : 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0',
    platform: touch ? 'iPad' : 'Linux x86_64',
    maxTouchPoints: touch ? 5 : 0,
  });
  vi.stubGlobal('document', {
    createElement: vi.fn((tag: string) => {
      if (tag === 'canvas') return createFakeCanvas(1, 1);
      return {};
    }),
  });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    rafCallbacks.push(cb);
    return rafCallbacks.length;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      const url = String(input);
      const bytes = new TextEncoder().encode(url);
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      };
    }),
  );

  return {
    canvas: createFakeCanvas(width, height),
    flushRaf: () => {
      while (rafCallbacks.length > 0) {
        const cb = rafCallbacks.shift()!;
        cb(0);
      }
    },
  };
}

function createSolidScene(options: { width?: number; height?: number; dpr?: number; touch?: boolean } = {}) {
  const env = setupBrowserGlobals(options);
  const callbacks = {
    onReady: vi.fn(),
    onError: vi.fn(),
    onLoadingChange: vi.fn(),
  };
  const scene = new StudioScene(env.canvas, callbacks);
  const baseState: SceneState = {
    ...createDefaultState(),
    subject: 'cube',
  };
  scene.apply(baseState);
  env.flushRaf();
  return { scene, internals: internalsOf(scene), baseState, env, callbacks };
}

describe('жизненный цикл GPU и JS-памяти StudioScene (#10, #11, #13)', () => {
  beforeEach(() => {
    mockHarness.glConfig = {
      extensions: ['EXT_color_buffer_float'],
      maxSamples: 8,
      rgba16fSamples: new Int32Array([4, 2]),
    };
    mockHarness.renderCalls = 0;
    mockHarness.shadowUpdateCalls = 0;
    mockHarness.failSnapshot2dContext = false;
    mockHarness.gltfHandler = null;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('#10: suppressedDithering не накапливает удалённые материалы за 36 переключений фона/поверхности в «Анализе» и не мутирует их при восстановлении', () => {
    // Используем сенсорный профиль (256² карты), чтобы генерация реальных
    // процедурных фактур в тесте не превышала бюджет времени Vitest.
    const { scene, internals, baseState } = createSolidScene({ touch: true });
    // Первые 6 шагов перебирают 6 разных семейств (проверяют вытеснение LRU > 4),
    // остальные 30 шагов быстро переключают фоны/поверхности из кэша, создавая и
    // удаляя новый MeshPhysicalMaterial на каждом шаге.
    const backdrops: BackdropId[] = ['paper', 'plaster', 'concrete', 'stone', 'linen', 'velvet'];
    const surfaces: SurfaceId[] = ['plaster', 'wood_light', 'wood_dark', 'marble', 'concrete', 'pedestal_plaster'];

    const disposedEnvMaterials: THREE.Material[] = [];
    const analysisOn = { ...DEFAULT_ANALYSIS, mode: 'bw' as const };

    for (let i = 0; i < 36; i += 1) {
      const prevBackdropMat = internals.backdropMesh?.material as THREE.Material | undefined;
      const prevSurfaceMat = internals.surfaceMesh?.material as THREE.Material | undefined;
      const backdropId = i < 6 ? backdrops[i]! : backdrops[i % 2]!;
      const surfaceId = i < 6 ? surfaces[i]! : surfaces[1 + (i % 2)]!; // wood_light <-> wood_dark

      scene.apply({
        ...baseState,
        analysis: analysisOn,
        backdrop: { id: backdropId, color: '#c8c2b8' },
        surface: { id: surfaceId, color: '#b5ada0' },
      });
      scene.renderNow();

      if (prevBackdropMat && prevBackdropMat !== internals.backdropMesh?.material) {
        disposedEnvMaterials.push(prevBackdropMat);
        expect(internals.suppressedDithering.has(prevBackdropMat)).toBe(false);
      }
      if (prevSurfaceMat && prevSurfaceMat !== internals.surfaceMesh?.material) {
        disposedEnvMaterials.push(prevSurfaceMat);
        expect(internals.suppressedDithering.has(prevSurfaceMat)).toBe(false);
      }
      // В suppressedDithering находятся только живые материалы сцены (гипс + фон + поверхность <= 3).
      expect(internals.suppressedDithering.size).toBeLessThanOrEqual(3);
    }

    expect(disposedEnvMaterials.length).toBeGreaterThanOrEqual(65);
    // Запоминаем версии удалённых материалов перед выходом из анализа.
    const versionsBeforeRestore = disposedEnvMaterials.map((m) => ({
      dithering: m.dithering,
      version: m.version,
    }));

    // Выключаем анализ: restoreSceneDithering восстанавливает только живые материалы.
    scene.apply({
      ...baseState,
      analysis: { ...DEFAULT_ANALYSIS },
      backdrop: { id: backdrops[35 % 2]!, color: '#c8c2b8' },
      surface: { id: surfaces[1 + (35 % 2)]!, color: '#b5ada0' },
    });
    scene.renderNow();

    expect(internals.suppressedDithering.size).toBe(0);
    expect(internals.plaster.dithering).toBe(true);
    expect((internals.backdropMesh!.material as THREE.Material).dithering).toBe(true);
    expect((internals.surfaceMesh!.material as THREE.Material).dithering).toBe(true);

    // Ни один удалённый материал не был тронут restoreSceneDithering().
    for (let i = 0; i < disposedEnvMaterials.length; i += 1) {
      expect(disposedEnvMaterials[i]!.dithering).toBe(versionsBeforeRestore[i]!.dithering);
      expect(disposedEnvMaterials[i]!.version).toBe(versionsBeforeRestore[i]!.version);
    }

    // disposeMaterial (оригинальный материал GLB) тоже синхронно удаляет запись из suppressedDithering.
    const glbMat = new THREE.MeshStandardMaterial({ dithering: true });
    internals.suppressedDithering.set(glbMat, true);
    glbMat.dithering = false;
    const glbVersion = glbMat.version;
    internals.disposeMaterial(glbMat);
    expect(internals.suppressedDithering.has(glbMat)).toBe(false);
    internals.restoreSceneDithering();
    expect(glbMat.dithering).toBe(false);
    expect(glbMat.version).toBe(glbVersion);

    scene.dispose();
  });

  it('#11.1: все 9 мишеней «Анализа» сжимаются до 1×1 при выключении, squint=0, уменьшении уровней каскада и после renderPhoto', () => {
    const { scene, internals, baseState } = createSolidScene({ width: 1000, height: 800, dpr: 1 });
    const allTargets = () => [
      internals.analysisSceneTarget,
      internals.analysisBlurA,
      internals.analysisBlurB,
      ...internals.analysisDownTargets,
    ];
    const expectAll1x1 = () => {
      for (const target of allTargets()) {
        expect({ name: target.texture.name, w: target.width, h: target.height }).toEqual({
          name: target.texture.name,
          w: 1,
          h: 1,
        });
      }
    };

    // Изначально (анализ выключен) все 9 мишеней 1×1.
    expectAll1x1();

    // Включаем «Ч/Б» без прищура: растёт только analysisSceneTarget, blur/down остаются 1×1.
    scene.apply({ ...baseState, analysis: { ...DEFAULT_ANALYSIS, mode: 'bw', squint: 0 } });
    scene.renderNow();
    expect(internals.analysisSceneTarget.width).toBe(1000);
    expect(internals.analysisSceneTarget.height).toBe(800);
    expect(internals.analysisBlurA.width).toBe(1);
    expect(internals.analysisBlurB.width).toBe(1);
    for (const down of internals.analysisDownTargets) {
      expect(down.width).toBe(1);
      expect(down.height).toBe(1);
    }

    // Сильный прищур (100): используются blur и несколько ступеней каскада 2×2.
    scene.apply({ ...baseState, analysis: { ...DEFAULT_ANALYSIS, mode: 'bw', squint: 100 } });
    scene.renderNow();
    expect(internals.analysisBlurA.width).toBeGreaterThan(1);
    expect(internals.analysisBlurB.width).toBeGreaterThan(1);
    const activeLevelsAt100 = internals.analysisDownTargets.filter((t) => t.width > 1 || t.height > 1).length;
    expect(activeLevelsAt100).toBeGreaterThanOrEqual(3);

    // Снижаем прищур до слабого (10): лишние верхние ступени каскада сразу сжимаются до 1×1.
    scene.apply({ ...baseState, analysis: { ...DEFAULT_ANALYSIS, mode: 'bw', squint: 10 } });
    scene.renderNow();
    const activeLevelsAt10 = internals.analysisDownTargets.filter((t) => t.width > 1 || t.height > 1).length;
    expect(activeLevelsAt10).toBeLessThan(activeLevelsAt100);
    for (let i = activeLevelsAt10; i < internals.analysisDownTargets.length; i += 1) {
      expect(internals.analysisDownTargets[i]!.width).toBe(1);
      expect(internals.analysisDownTargets[i]!.height).toBe(1);
    }

    // Обнуляем прищур при активном «Ч/Б»: blur A/B и все 6 downsample-мишеней сжимаются до 1×1.
    scene.apply({ ...baseState, analysis: { ...DEFAULT_ANALYSIS, mode: 'bw', squint: 0 } });
    expect(internals.analysisBlurA.width).toBe(1);
    expect(internals.analysisBlurB.width).toBe(1);
    for (const down of internals.analysisDownTargets) {
      expect(down.width).toBe(1);
      expect(down.height).toBe(1);
    }

    // Экспорт «В Фото» (2360×2360) при активном анализе на экране: после завершения мишень возвращается
    // к экранным размерам 1000×800 и не остаётся на 2360×2360.
    const crop = { x: 0, y: 0, width: 1000, height: 800 };
    scene.renderPhoto(2360, 2360, crop, 'on');
    expect(internals.analysisSceneTarget.width).toBe(1000);
    expect(internals.analysisSceneTarget.height).toBe(800);
    expect(internals.analysisBlurA.width).toBe(1);
    expect(internals.analysisBlurB.width).toBe(1);
    for (const down of internals.analysisDownTargets) {
      expect(down.width).toBe(1);
      expect(down.height).toBe(1);
    }

    // Экспорт «В Фото» с прищуром 80: после завершения все мишени не больше экранного размера,
    // а лишние ступени каскада, нужные только для 2360², сжаты до 1×1.
    scene.apply({ ...baseState, analysis: { ...DEFAULT_ANALYSIS, mode: 'bw', squint: 80 } });
    scene.renderNow();
    const screenDownBeforePhoto = internals.analysisDownTargets.map((t) => [t.width, t.height]);
    const screenBlurBeforePhoto = [internals.analysisBlurA.width, internals.analysisBlurA.height];
    scene.renderPhoto(2360, 2360, crop, 'on');
    expect(internals.analysisSceneTarget.width).toBe(1000);
    expect(internals.analysisSceneTarget.height).toBe(800);
    expect([internals.analysisBlurA.width, internals.analysisBlurA.height]).toEqual(screenBlurBeforePhoto);
    expect([internals.analysisBlurB.width, internals.analysisBlurB.height]).toEqual(screenBlurBeforePhoto);
    expect(internals.analysisDownTargets.map((t) => [t.width, t.height])).toEqual(screenDownBeforePhoto);

    // Если при экспорте возникла ошибка (нет 2D-контекста), finally всё равно возвращает мишени к экранным размерам.
    mockHarness.failSnapshot2dContext = true;
    expect(() => scene.renderPhoto(2360, 2360, crop, 'on')).toThrow('Браузер не дал скопировать снимок');
    mockHarness.failSnapshot2dContext = false;
    expect(internals.analysisSceneTarget.width).toBe(1000);
    expect(internals.analysisSceneTarget.height).toBe(800);

    // Выключаем анализ полностью: все 9 мишеней сжимаются до 1×1.
    scene.apply({ ...baseState, analysis: { ...DEFAULT_ANALYSIS } });
    expectAll1x1();

    scene.dispose();
  });

  it('#11.2: renderPhoto с tone="on" в режиме «Оригинал» идёт прямым путём и не выделяет HalfFloat-мишени', () => {
    const { scene, internals, baseState } = createSolidScene({ width: 1000, height: 800, dpr: 1 });
    scene.apply({ ...baseState, analysis: { ...DEFAULT_ANALYSIS } });
    scene.renderNow();

    const sceneSetSizeSpy = vi.spyOn(internals.analysisSceneTarget, 'setSize');
    const blurASetSizeSpy = vi.spyOn(internals.analysisBlurA, 'setSize');
    const blurBSetSizeSpy = vi.spyOn(internals.analysisBlurB, 'setSize');

    const crop = { x: 0, y: 0, width: 1000, height: 800 };
    scene.renderPhoto(2360, 2360, crop, 'on');

    expect(sceneSetSizeSpy).not.toHaveBeenCalled();
    expect(blurASetSizeSpy).not.toHaveBeenCalled();
    expect(blurBSetSizeSpy).not.toHaveBeenCalled();
    expect(internals.analysisSceneTarget.width).toBe(1);
    expect(internals.analysisSceneTarget.height).toBe(1);

    scene.dispose();
  });

  it('#11.3: StudioScene применяет VRAM-бюджет мишени анализа для 4K desktop (4×MSAA) и touch/iPad', () => {
    // 4K desktop буфер (1920×1080 × DPR 2 = 3840×2160) с 4×MSAA HalfFloat: сжимается в лимит ≤300 MiB.
    const desktop4k = createSolidScene({ width: 1920, height: 1080, dpr: 2, touch: false });
    desktop4k.scene.apply({ ...desktop4k.baseState, analysis: { ...DEFAULT_ANALYSIS, mode: 'bw' } });
    desktop4k.scene.renderNow();
    const dw = desktop4k.internals.analysisSceneTarget.width;
    const dh = desktop4k.internals.analysisSceneTarget.height;
    expect(dw).toBeLessThan(3840);
    expect(dw * dh * 56).toBeLessThanOrEqual(ANALYSIS_TARGET_DESKTOP_MAX_BYTES);
    desktop4k.scene.dispose();

    // Touch / iPad: 4K буфер (2560×1440 × 1.5 = 3840×2160) сжимается в лимит ≤72 MiB (0×MSAA HalfFloat = 12 Б/пикс),
    // а обычный iPad Air (1180×820 × 1.5 = 1770×1230) и экспорт 2360×2360 работают в нативном разрешении
    // с немедленным сжатием обратно к экранному размеру после renderPhoto.
    const ipad4k = createSolidScene({ width: 2560, height: 1440, dpr: 2, touch: true });
    ipad4k.scene.apply({ ...ipad4k.baseState, analysis: { ...DEFAULT_ANALYSIS, mode: 'bw' } });
    ipad4k.scene.renderNow();
    expect(ipad4k.internals.analysisTargetProfile).toEqual({ halfFloat: true, samples: 0 });
    expect(ipad4k.internals.analysisSceneTarget.width).toBeLessThan(3840);
    expect(
      ipad4k.internals.analysisSceneTarget.width * ipad4k.internals.analysisSceneTarget.height * 12,
    ).toBeLessThanOrEqual(ANALYSIS_TARGET_TOUCH_MAX_BYTES);
    ipad4k.scene.dispose();

    const ipad = createSolidScene({ width: 1180, height: 820, dpr: 2, touch: true });
    ipad.scene.apply({ ...ipad.baseState, analysis: { ...DEFAULT_ANALYSIS, mode: 'bw' } });
    ipad.scene.renderNow();
    expect(ipad.internals.analysisTargetProfile).toEqual({ halfFloat: true, samples: 0 });
    expect(ipad.internals.analysisSceneTarget.width).toBe(1770);
    expect(ipad.internals.analysisSceneTarget.height).toBe(1230);

    const observedSizes: Array<[number, number]> = [];
    const origSetSize = ipad.internals.analysisSceneTarget.setSize.bind(ipad.internals.analysisSceneTarget);
    vi.spyOn(ipad.internals.analysisSceneTarget, 'setSize').mockImplementation((w, h, d) => {
      observedSizes.push([w, h]);
      origSetSize(w, h, d);
    });
    ipad.scene.renderPhoto(2360, 2360, { x: 0, y: 0, width: 1180, height: 820 }, 'on');
    expect(observedSizes.length).toBeGreaterThanOrEqual(2);
    const [photoW, photoH] = observedSizes[0]!;
    expect([photoW, photoH]).toEqual([2360, 2360]);
    expect(photoW * photoH * 12).toBeLessThanOrEqual(ANALYSIS_TARGET_TOUCH_MAX_BYTES);
    // После снимка вернулись к нативным размерам экрана iPad Air.
    expect(ipad.internals.analysisSceneTarget.width).toBe(1770);
    expect(ipad.internals.analysisSceneTarget.height).toBe(1230);
    ipad.scene.dispose();
  });

  it('#11.4: удаление или выключение ламп 02/03 освобождает shadow.map и mapPass, а повторное добавление пересоздаёт тени', () => {
    const { scene, internals, baseState } = createSolidScene();
    expect(internals.spot.shadow.map).not.toBeNull();
    expect(internals.secondSpot.shadow.map).toBeNull();
    expect(internals.thirdSpot.shadow.map).toBeNull();

    // Добавляем вторую и третью лампы: после рендера обе имеют shadow.map.
    const withThree: SceneState = {
      ...baseState,
      secondLight: { ...SECOND_LIGHT_DEFAULTS },
      thirdLight: { ...THIRD_LIGHT_DEFAULTS },
    };
    scene.apply(withThree);
    scene.renderNow();

    const map2 = internals.secondSpot.shadow.map!;
    const depth2 = map2.depthTexture!;
    const map3 = internals.thirdSpot.shadow.map!;
    const depth3 = map3.depthTexture!;
    const fakePass2 = new THREE.WebGLRenderTarget(1024, 1024);
    internals.secondSpot.shadow.mapPass = fakePass2;

    expect(map2).not.toBeNull();
    expect(map3).not.toBeNull();
    const map2Dispose = vi.spyOn(map2, 'dispose');
    const depth2Dispose = vi.spyOn(depth2, 'dispose');
    const pass2Dispose = vi.spyOn(fakePass2, 'dispose');
    const map3Dispose = vi.spyOn(map3, 'dispose');
    const depth3Dispose = vi.spyOn(depth3, 'dispose');

    // Удаляем вторую (null) и выключаем третью (enabled: false).
    scene.apply({
      ...withThree,
      secondLight: null,
      thirdLight: { ...THIRD_LIGHT_DEFAULTS, enabled: false },
    });

    expect(map2Dispose).toHaveBeenCalledTimes(1);
    expect(depth2Dispose).toHaveBeenCalledTimes(1);
    expect(pass2Dispose).toHaveBeenCalledTimes(1);
    expect(internals.secondSpot.shadow.map).toBeNull();
    expect(internals.secondSpot.shadow.mapPass).toBeNull();

    expect(map3Dispose).toHaveBeenCalledTimes(1);
    expect(depth3Dispose).toHaveBeenCalledTimes(1);
    expect(internals.thirdSpot.shadow.map).toBeNull();

    // Снова добавляем вторую и включаем третью: hasMissingShadowMap форсирует shadow pass,
    // и Three.js пересоздаёт свежие карты теней.
    const updatesBefore = mockHarness.shadowUpdateCalls;
    scene.apply(withThree);
    scene.renderNow();

    expect(mockHarness.shadowUpdateCalls).toBe(updatesBefore + 1);
    expect(internals.secondSpot.shadow.map).not.toBeNull();
    expect(internals.secondSpot.shadow.map).not.toBe(map2);
    expect(internals.thirdSpot.shadow.map).not.toBeNull();
    expect(internals.thirdSpot.shadow.map).not.toBe(map3);

    scene.dispose();
    expect(internals.spot.shadow.map).toBeNull();
    expect(internals.secondSpot.shadow.map).toBeNull();
    expect(internals.thirdSpot.shadow.map).toBeNull();
  });

  it('#11.5: disposeMaterialWithTextures вызывает ImageBitmap.close() без двойного закрытия на ORM-картах и общих текстурах', () => {
    const sharedOrmBitmap = { width: 1024, height: 1024, close: vi.fn() };
    const albedoBitmap = { width: 1024, height: 1024, close: vi.fn() };
    const sharedBitmapTwoTextures = { width: 512, height: 512, close: vi.fn() };

    const ormTex = new THREE.Texture(sharedOrmBitmap as unknown as TexImageSource);
    const albedoTex = new THREE.Texture(albedoBitmap as unknown as TexImageSource);
    const normalTexA = new THREE.Texture(sharedBitmapTwoTextures as unknown as TexImageSource);
    const normalTexB = new THREE.Texture(sharedBitmapTwoTextures as unknown as TexImageSource);
    const dataTex = new THREE.DataTexture(new Uint8Array(16), 2, 2);

    const ormDispose = vi.spyOn(ormTex, 'dispose');
    const albedoDispose = vi.spyOn(albedoTex, 'dispose');
    const normalADispose = vi.spyOn(normalTexA, 'dispose');
    const normalBDispose = vi.spyOn(normalTexB, 'dispose');
    const dataDispose = vi.spyOn(dataTex, 'dispose');

    // Один ORM-атлас назначен в roughnessMap и metalnessMap (типичный GLB вроде apple/lemon).
    const mat1 = new THREE.MeshStandardMaterial({
      map: albedoTex,
      roughnessMap: ormTex,
      metalnessMap: ormTex,
      normalMap: normalTexA,
      aoMap: dataTex,
    });
    // Второй материал той же модели делит ormTex и тот же ImageBitmap в другой обёртке Texture.
    const mat2 = new THREE.MeshStandardMaterial({
      roughnessMap: ormTex,
      normalMap: normalTexB,
    });
    const mat1Dispose = vi.spyOn(mat1, 'dispose');
    const mat2Dispose = vi.spyOn(mat2, 'dispose');

    const tracker = { textures: new Set<THREE.Texture>(), images: new Set<object>() };
    disposeMaterialWithTextures(mat1, tracker);
    disposeMaterialWithTextures(mat2, tracker);

    expect(albedoDispose).toHaveBeenCalledTimes(1);
    expect(ormDispose).toHaveBeenCalledTimes(1);
    expect(normalADispose).toHaveBeenCalledTimes(1);
    expect(normalBDispose).toHaveBeenCalledTimes(1);
    expect(dataDispose).toHaveBeenCalledTimes(1);
    expect(albedoBitmap.close).toHaveBeenCalledTimes(1);
    expect(sharedOrmBitmap.close).toHaveBeenCalledTimes(1);
    expect(sharedBitmapTwoTextures.close).toHaveBeenCalledTimes(1);
    expect(mat1Dispose).toHaveBeenCalledTimes(1);
    expect(mat2Dispose).toHaveBeenCalledTimes(1);
  });

  it('#10 + #11.5: переключение GLB-модели apple с оригинальными текстурами ImageBitmap в «Анализе» закрывает битмапы и чистит suppressedDithering', async () => {
    const appleBitmap = { width: 1024, height: 1024, close: vi.fn() };
    const ormBitmap = { width: 1024, height: 1024, close: vi.fn() };
    const colorTex = new THREE.Texture(appleBitmap as unknown as TexImageSource);
    const ormTex = new THREE.Texture(ormBitmap as unknown as TexImageSource);
    const appleMat = new THREE.MeshStandardMaterial({
      dithering: true,
      map: colorTex,
      roughnessMap: ormTex,
      metalnessMap: ormTex,
    });
    const appleGeom = new THREE.SphereGeometry(1, 8, 8);
    const appleMesh = new THREE.Mesh(appleGeom, appleMat);
    const appleRoot = new THREE.Group();
    appleRoot.add(appleMesh);

    const colorDispose = vi.spyOn(colorTex, 'dispose');
    const ormDispose = vi.spyOn(ormTex, 'dispose');
    const matDispose = vi.spyOn(appleMat, 'dispose');
    const geomDispose = vi.spyOn(appleGeom, 'dispose');

    let appleLoaded!: () => void;
    const appleReady = new Promise<void>((resolve) => {
      appleLoaded = resolve;
    });
    mockHarness.gltfHandler = (url, onLoad) => {
      if (url.includes('apple')) {
        onLoad({ scene: appleRoot });
        appleLoaded();
      }
    };

    const { scene, internals, baseState } = createSolidScene();
    // Загружаем «Яблоко» при активном «Анализе» (Ч/Б).
    scene.apply({
      ...baseState,
      subject: 'apple',
      analysis: { ...DEFAULT_ANALYSIS, mode: 'bw' },
    });
    await appleReady;
    scene.renderNow();

    expect(internals.suppressedDithering.has(appleMat)).toBe(true);
    expect(appleMat.dithering).toBe(false);
    const versionBeforeDispose = appleMat.version;

    // Переключаемся на куб: оригинальный материал и текстуры/ImageBitmap яблока освобождаются,
    // а ссылка удаляется из suppressedDithering.
    scene.apply({
      ...baseState,
      subject: 'cube',
      analysis: { ...DEFAULT_ANALYSIS, mode: 'bw' },
    });
    scene.renderNow();

    expect(geomDispose).toHaveBeenCalledTimes(1);
    expect(matDispose).toHaveBeenCalledTimes(1);
    expect(colorDispose).toHaveBeenCalledTimes(1);
    expect(ormDispose).toHaveBeenCalledTimes(1);
    expect(appleBitmap.close).toHaveBeenCalledTimes(1);
    expect(ormBitmap.close).toHaveBeenCalledTimes(1);
    expect(internals.suppressedDithering.has(appleMat)).toBe(false);

    // При выключении «Анализа» удалённый материал яблока не мутируется.
    scene.apply({ ...baseState, subject: 'cube', analysis: { ...DEFAULT_ANALYSIS } });
    scene.renderNow();
    expect(appleMat.dithering).toBe(false);
    expect(appleMat.version).toBe(versionBeforeDispose);

    scene.dispose();
  });

  it('#13: StudioScene настраивает analysisSceneTarget по RGBA16F getInternalformatParameter и безопасно откатывается при неполном FBO', () => {
    // 1. MAX_SAMPLES = 8, но RGBA16F поддерживает только [2] → samples = 2, HalfFloatType.
    mockHarness.glConfig = {
      extensions: ['EXT_color_buffer_float'],
      maxSamples: 8,
      rgba16fSamples: new Int32Array([2]),
    };
    const scene2x = createSolidScene();
    expect(scene2x.internals.analysisTargetProfile).toEqual({ halfFloat: true, samples: 2 });
    expect(scene2x.internals.analysisSceneTarget.samples).toBe(2);
    expect(scene2x.internals.analysisSceneTarget.texture.type).toBe(THREE.HalfFloatType);
    scene2x.scene.dispose();

    // 2. MAX_SAMPLES = 8, но RGBA16F возвращает [] → samples = 0, HalfFloatType.
    mockHarness.glConfig = {
      extensions: ['EXT_color_buffer_float'],
      maxSamples: 8,
      rgba16fSamples: new Int32Array([]),
    };
    const scene0x = createSolidScene();
    expect(scene0x.internals.analysisTargetProfile).toEqual({ halfFloat: true, samples: 0 });
    expect(scene0x.internals.analysisSceneTarget.samples).toBe(0);
    expect(scene0x.internals.analysisSceneTarget.texture.type).toBe(THREE.HalfFloatType);
    scene0x.scene.dispose();

    // 3. RGBA16F MSAA даёт FRAMEBUFFER_INCOMPLETE_MULTISAMPLE → откат к samples = 0, HalfFloatType.
    mockHarness.glConfig = {
      extensions: ['EXT_color_buffer_float'],
      maxSamples: 8,
      rgba16fSamples: new Int32Array([4]),
      multisampleStatusByCount: { 4: FRAMEBUFFER_INCOMPLETE_MULTISAMPLE },
    };
    const sceneIncompleteMsaa = createSolidScene();
    expect(sceneIncompleteMsaa.internals.analysisTargetProfile).toEqual({ halfFloat: true, samples: 0 });
    expect(sceneIncompleteMsaa.internals.analysisSceneTarget.samples).toBe(0);
    expect(sceneIncompleteMsaa.internals.analysisSceneTarget.texture.type).toBe(THREE.HalfFloatType);
    sceneIncompleteMsaa.scene.dispose();

    // 4. Односэмпловый RGBA16F FBO неполный → откат к UnsignedByteType, samples = 0.
    mockHarness.glConfig = {
      extensions: ['EXT_color_buffer_float'],
      maxSamples: 8,
      rgba16fSamples: new Int32Array([4, 2]),
      singleSampleStatus: FRAMEBUFFER_UNSUPPORTED,
    };
    const sceneFallback8 = createSolidScene();
    expect(sceneFallback8.internals.analysisTargetProfile).toEqual({ halfFloat: false, samples: 0 });
    expect(sceneFallback8.internals.analysisSceneTarget.samples).toBe(0);
    expect(sceneFallback8.internals.analysisSceneTarget.texture.type).toBe(THREE.UnsignedByteType);
    expect(sceneFallback8.internals.analysisBlurA.texture.type).toBe(THREE.UnsignedByteType);
    sceneFallback8.scene.dispose();
  });
});
