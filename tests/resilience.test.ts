import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ThreeNamespace from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DEFAULT_ANALYSIS } from '../src/analysis';
import { SceneHistory } from '../src/history';
import { createDefaultState, withAzimuth, withRotation, withSubject, type SceneState } from '../src/state';
import type { SubjectId } from '../src/subjects';
import { EnvironmentMaterialLibrary, TEXTURE_SIZE_LOW } from '../src/environmentTextures';

interface FakeGlConfig {
  extensions: string[];
  maxSamples: number;
  rgba16fSamples: Int32Array | null;
  contextLost?: boolean;
}

const mockHarness = vi.hoisted(() => ({
  glConfig: {
    extensions: ['EXT_color_buffer_float'],
    maxSamples: 8,
    rgba16fSamples: new Int32Array([4, 2]),
    contextLost: false,
  } as FakeGlConfig,
  pmremCalls: 0,
  pmremShouldThrow: false,
  renderCalls: 0,
  setSizeCalls: [] as Array<[number, number]>,
  parseHandler: null as
    | ((
        data: ArrayBuffer,
        path: string,
        onLoad: (gltf: GLTF) => void,
        onError?: (error: unknown) => void,
      ) => void)
    | null,
}));

vi.mock('three/examples/jsm/loaders/GLTFLoader.js', async () => {
  const actual = await vi.importActual<typeof import('three/examples/jsm/loaders/GLTFLoader.js')>(
    'three/examples/jsm/loaders/GLTFLoader.js',
  );
  return {
    ...actual,
    GLTFLoader: class MockGLTFLoader {
      parse(
        data: ArrayBuffer,
        path: string,
        onLoad: (gltf: GLTF) => void,
        onError?: (error: unknown) => void,
      ): void {
        mockHarness.parseHandler?.(data, path, onLoad, onError);
      }
    },
  };
});

vi.mock('three', async () => {
  const actual = await vi.importActual<typeof ThreeNamespace>('three');

  function createFakeGl() {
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
      isContextLost: vi.fn(() => mockHarness.glConfig.contextLost === true),
      getExtension: vi.fn((name: string) =>
        mockHarness.glConfig.extensions.includes(name) ? {} : null,
      ),
      getParameter: vi.fn((pname: number) =>
        pname === MAX_SAMPLES ? mockHarness.glConfig.maxSamples : null,
      ),
      getInternalformatParameter: vi.fn((target: number, internalformat: number, pname: number) => {
        if (target === RENDERBUFFER && internalformat === RGBA16F && pname === SAMPLES) {
          return mockHarness.glConfig.rgba16fSamples;
        }
        return null;
      }),
      getError: vi.fn(() => 0),
      createFramebuffer: vi.fn(() => ({})),
      bindFramebuffer: vi.fn(),
      deleteFramebuffer: vi.fn(),
      createRenderbuffer: vi.fn(() => ({})),
      bindRenderbuffer: vi.fn(),
      deleteRenderbuffer: vi.fn(),
      renderbufferStorage: vi.fn(),
      renderbufferStorageMultisample: vi.fn(),
      framebufferRenderbuffer: vi.fn(),
      createTexture: vi.fn(() => ({})),
      bindTexture: vi.fn(),
      deleteTexture: vi.fn(),
      texImage2D: vi.fn(),
      texParameteri: vi.fn(),
      framebufferTexture2D: vi.fn(),
      checkFramebufferStatus: vi.fn(() => 0x8cd5),
      readPixels: vi.fn((_x, _y, _w, _h, _fmt, _type, dst: Uint8Array) => {
        dst[0] = 180;
        dst[1] = 175;
        dst[2] = 170;
        dst[3] = 255;
      }),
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
    private readonly gl = createFakeGl();

    constructor(options: { canvas: HTMLCanvasElement }) {
      this.domElement = options.canvas;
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
      mockHarness.setSizeCalls.push([w, h]);
    }

    getDrawingBufferSize(target: ThreeNamespace.Vector2): ThreeNamespace.Vector2 {
      return target.set(
        Math.round(this.width * this.pixelRatio),
        Math.round(this.height * this.pixelRatio),
      );
    }

    setRenderTarget(): void {}

    render(scene: ThreeNamespace.Scene): void {
      mockHarness.renderCalls += 1;
      if (this.shadowMap.enabled && this.shadowMap.needsUpdate) {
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
      mockHarness.pmremCalls += 1;
      if (mockHarness.pmremShouldThrow) {
        throw new Error('PMREM failed on restored context');
      }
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
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import {
  StudioScene,
  resolvePersistableState,
  rollbackFailedSubjectState,
} from '../src/renderer';

interface StudioSceneInternals {
  scene: THREE.Scene;
  environmentTarget: THREE.WebGLRenderTarget;
  analysisTargetProfile: { halfFloat: boolean; samples: number };
  analysisSceneTarget: THREE.WebGLRenderTarget;
  analysisBlurA: THREE.WebGLRenderTarget;
  analysisBlurB: THREE.WebGLRenderTarget;
  analysisDownTargets: THREE.WebGLRenderTarget[];
  analysisDownsampleMaterial: THREE.ShaderMaterial;
  analysisBlurMaterial: THREE.ShaderMaterial;
  analysisFinalMaterial: THREE.ShaderMaterial;
  plaster: THREE.MeshStandardMaterial;
  silhouetteMaterial: THREE.MeshBasicMaterial;
  lampMarkerMeshes: Record<string, THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>>;
  envMaterials: EnvironmentMaterialLibrary;
  backdropMesh: THREE.Mesh | null;
  surfaceMesh: THREE.Mesh | null;
  spot: THREE.SpotLight;
  pendingLoads: Map<SubjectId, AbortController>;
  activeSubject: SubjectId | null;
  requestedSubject: SubjectId | null;
  lastShadowSignature: string | null;
  contextLost: boolean;
  disposed: boolean;
  rafId: number | null;
}

function internalsOf(scene: StudioScene): StudioSceneInternals {
  return scene as unknown as StudioSceneInternals;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface PendingFetch {
  url: string;
  signal: AbortSignal | undefined;
  resolveOk: (payload?: string) => void;
  resolveStatus: (status: number) => void;
  rejectFetch: (err: unknown) => void;
}

function encodeBuffer(label: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(label);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function decodeBuffer(buffer: ArrayBuffer): string {
  return new TextDecoder().decode(buffer);
}

function makeValidGltf(label = 'mesh'): {
  gltf: GLTF;
  material: THREE.MeshStandardMaterial;
  albedo: THREE.Texture;
  normal: THREE.Texture;
} {
  const albedo = new THREE.DataTexture(new Uint8Array(16), 2, 2);
  const normal = new THREE.DataTexture(new Uint8Array(16), 2, 2);
  const material = new THREE.MeshStandardMaterial({ map: albedo, normalMap: normal });
  const geometry = new THREE.BoxGeometry(1, 2, 1);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = label;
  const group = new THREE.Group();
  group.add(mesh);
  return {
    gltf: { scene: group } as unknown as GLTF,
    material,
    albedo,
    normal,
  };
}

async function flushMicrotasks(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function setupHarness(options: { touch?: boolean } = {}) {
  const touch = options.touch ?? false;
  const rafCallbacks = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;
  const cancelRafSpy = vi.fn((id: number) => {
    rafCallbacks.delete(id);
  });
  const listeners = new Map<string, Set<EventListener>>();
  const fetches: PendingFetch[] = [];

  class FakeResizeObserver {
    observe = vi.fn();
    disconnect = vi.fn();
  }

  const canvas = {
    clientWidth: 1180,
    clientHeight: 820,
    width: 1180,
    height: 820,
    addEventListener: vi.fn((type: string, fn: EventListener) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    }),
    removeEventListener: vi.fn((type: string, fn: EventListener) => {
      listeners.get(type)?.delete(fn);
    }),
    getContext: vi.fn(() => ({ drawImage: vi.fn() })),
  } as unknown as HTMLCanvasElement;

  const dispatchCanvasEvent = (type: string) => {
    const event = {
      type,
      preventDefault: vi.fn(),
    } as unknown as Event & { preventDefault: ReturnType<typeof vi.fn> };
    for (const listener of [...(listeners.get(type) ?? [])]) {
      listener(event);
    }
    return event;
  };

  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('window', {
    innerWidth: 1180,
    innerHeight: 820,
    devicePixelRatio: 1,
    matchMedia: (query: string) => ({ matches: touch && query === '(pointer: coarse)' }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('navigator', {
    userAgent: touch
      ? 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15'
      : 'Mozilla/5.0 (X11; Linux x86_64)',
    platform: touch ? 'iPad' : 'Linux x86_64',
    maxTouchPoints: touch ? 5 : 0,
  });
  vi.stubGlobal('document', {
    createElement: vi.fn(() => ({
      width: 1,
      height: 1,
      getContext: vi.fn(() => ({ drawImage: vi.fn() })),
    })),
  });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = nextRafId;
    nextRafId += 1;
    rafCallbacks.set(id, cb);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', cancelRafSpy);

  const fetchMock = vi.fn((input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const signal = init?.signal ?? undefined;
    const req = deferred<{
      ok: boolean;
      status: number;
      body?: { cancel: () => Promise<void> };
      arrayBuffer: () => Promise<ArrayBuffer>;
    }>();
    if (signal) {
      const abort = () => req.reject(new DOMException('The operation was aborted.', 'AbortError'));
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    }
    fetches.push({
      url,
      signal,
      resolveOk: (payload = url) => {
        req.resolve({
          ok: true,
          status: 200,
          body: { cancel: async () => {} },
          arrayBuffer: async () => encodeBuffer(payload),
        });
      },
      resolveStatus: (status: number) => {
        req.resolve({
          ok: false,
          status,
          body: { cancel: async () => {} },
          arrayBuffer: async () => new ArrayBuffer(0),
        });
      },
      rejectFetch: (err: unknown) => req.reject(err),
    });
    return req.promise as unknown as Promise<Response>;
  });
  vi.stubGlobal('fetch', fetchMock);

  const callbacks = {
    onReady: vi.fn(),
    onError: vi.fn(),
    onLoadingChange: vi.fn(),
    onSubjectReady: vi.fn(),
    onSubjectLoadError: vi.fn(),
    onContextLost: vi.fn(),
    onContextRestored: vi.fn(),
  };

  const scene = new StudioScene(canvas, callbacks);
  const internals = internalsOf(scene);
  const baseState: SceneState = createDefaultState();

  return {
    scene,
    internals,
    canvas,
    listeners,
    dispatchCanvasEvent,
    callbacks,
    fetches,
    baseState,
    rafCallbacks,
    cancelRafSpy,
    flushRaf: () => {
      for (const [id, cb] of [...rafCallbacks.entries()]) {
        rafCallbacks.delete(id);
        cb(0);
      }
    },
  };
}

describe('устойчивость к сбою загрузки одной модели (#9)', () => {
  beforeEach(() => {
    mockHarness.glConfig = {
      extensions: ['EXT_color_buffer_float'],
      maxSamples: 8,
      rgba16fSamples: new Int32Array([4, 2]),
      contextLost: false,
    };
    mockHarness.pmremCalls = 0;
    mockHarness.pmremShouldThrow = false;
    mockHarness.renderCalls = 0;
    mockHarness.setSizeCalls = [];
    mockHarness.parseHandler = (data, _path, onLoad) => {
      onLoad(makeValidGltf(decodeBuffer(data)).gltf);
    };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('сбой переключения A → B (HTTP 500, сеть, ошибка parse, sync throw, prepareScanned) откатывает к A и не убивает сцену', async () => {
    const { scene, internals, baseState, callbacks, fetches, flushRaf } = setupHarness();

    // 1. Загружаем рабочую модель A (Обрубовка).
    scene.apply({ ...baseState, subject: 'head_structure' });
    fetches[0]!.resolveOk('head');
    await flushMicrotasks();
    flushRaf();
    expect(internals.activeSubject).toBe('head_structure');
    expect(callbacks.onReady).toHaveBeenCalledTimes(1);
    expect(callbacks.onSubjectReady).toHaveBeenCalledWith('head_structure');

    // 2. HTTP 500 при выборе male_anatomy: откат к head_structure, без onError и без dispose.
    scene.apply({ ...baseState, subject: 'male_anatomy' });
    expect(callbacks.onLoadingChange).toHaveBeenLastCalledWith(true);
    fetches[1]!.resolveStatus(500);
    await flushMicrotasks();

    expect(callbacks.onError).not.toHaveBeenCalled();
    expect(callbacks.onSubjectLoadError).toHaveBeenCalledTimes(1);
    expect(callbacks.onSubjectLoadError).toHaveBeenLastCalledWith('male_anatomy', 'head_structure');
    expect(callbacks.onLoadingChange).toHaveBeenLastCalledWith(false);
    expect(internals.requestedSubject).toBe('head_structure');
    expect(internals.activeSubject).toBe('head_structure');
    expect(internals.pendingLoads.size).toBe(0);
    expect(internals.disposed).toBe(false);
    expect(scene.renderNow()).toBe(true);

    // 3. Сетевой отказ при выборе david: сцена жива, откат к head_structure.
    scene.apply({ ...baseState, subject: 'david' });
    fetches[2]!.rejectFetch(new TypeError('Failed to fetch'));
    await flushMicrotasks();

    expect(callbacks.onError).not.toHaveBeenCalled();
    expect(callbacks.onSubjectLoadError).toHaveBeenCalledTimes(2);
    expect(callbacks.onSubjectLoadError).toHaveBeenLastCalledWith('david', 'head_structure');
    expect(callbacks.onLoadingChange).toHaveBeenLastCalledWith(false);
    expect(internals.requestedSubject).toBe('head_structure');
    expect(internals.activeSubject).toBe('head_structure');

    // 4. Ошибка колбэка parse при выборе skull.
    mockHarness.parseHandler = (_data, _path, _onLoad, onError) => {
      onError?.(new Error('Corrupt GLB'));
    };
    scene.apply({ ...baseState, subject: 'skull' });
    fetches[3]!.resolveOk('bad-glb');
    await flushMicrotasks();

    expect(callbacks.onError).not.toHaveBeenCalled();
    expect(callbacks.onSubjectLoadError).toHaveBeenCalledTimes(3);
    expect(callbacks.onSubjectLoadError).toHaveBeenLastCalledWith('skull', 'head_structure');
    expect(callbacks.onLoadingChange).toHaveBeenLastCalledWith(false);
    expect(internals.requestedSubject).toBe('head_structure');

    // 5. Синхронное исключение внутри loader.parse.
    mockHarness.parseHandler = () => {
      throw new SyntaxError('Broken JSON chunk');
    };
    scene.apply({ ...baseState, subject: 'lips' });
    fetches[4]!.resolveOk('bad-json');
    await flushMicrotasks();

    expect(callbacks.onError).not.toHaveBeenCalled();
    expect(callbacks.onSubjectLoadError).toHaveBeenCalledTimes(4);
    expect(callbacks.onSubjectLoadError).toHaveBeenLastCalledWith('lips', 'head_structure');
    expect(callbacks.onLoadingChange).toHaveBeenLastCalledWith(false);
    expect(internals.requestedSubject).toBe('head_structure');

    // 6. Ошибка prepareScanned (пустой GLB без мешей).
    mockHarness.parseHandler = (_data, _path, onLoad) => {
      onLoad({ scene: new THREE.Group() } as unknown as GLTF);
    };
    scene.apply({ ...baseState, subject: 'nose' });
    fetches[5]!.resolveOk('empty-glb');
    await flushMicrotasks();

    expect(callbacks.onError).not.toHaveBeenCalled();
    expect(callbacks.onSubjectLoadError).toHaveBeenCalledTimes(5);
    expect(callbacks.onSubjectLoadError).toHaveBeenLastCalledWith('nose', 'head_structure');
    expect(callbacks.onLoadingChange).toHaveBeenLastCalledWith(false);
    expect(internals.requestedSubject).toBe('head_structure');
    expect(internals.activeSubject).toBe('head_structure');

    // 7. Повторная попытка после восстановления сети успешно загружает male_anatomy.
    mockHarness.parseHandler = (data, _path, onLoad) => {
      onLoad(makeValidGltf(decodeBuffer(data)).gltf);
    };
    scene.apply({ ...baseState, subject: 'male_anatomy' });
    fetches[6]!.resolveOk('male-ok');
    await flushMicrotasks();

    expect(internals.activeSubject).toBe('male_anatomy');
    expect(callbacks.onSubjectReady).toHaveBeenLastCalledWith('male_anatomy');
    expect(callbacks.onError).not.toHaveBeenCalled();

    scene.dispose();
  });

  it('стартовый сбой без активной модели (activeSubject === null) по-прежнему вызывает onError("model")', async () => {
    const { scene, internals, baseState, callbacks, fetches } = setupHarness();

    scene.apply({ ...baseState, subject: 'head_structure' });
    fetches[0]!.resolveStatus(500);
    await flushMicrotasks();

    expect(callbacks.onError).toHaveBeenCalledTimes(1);
    expect(callbacks.onError).toHaveBeenCalledWith('model');
    expect(callbacks.onSubjectLoadError).not.toHaveBeenCalled();
    expect(callbacks.onLoadingChange.mock.calls).toEqual([[true], [false]]);
    expect(internals.activeSubject).toBeNull();
    expect(internals.pendingLoads.size).toBe(0);

    scene.dispose();
  });

  it('resolvePersistableState никогда не записывает неподтверждённый subject в localStorage', () => {
    const base = createDefaultState();

    // Стартовая загрузка до подтверждения первой модели: запись пропускается.
    expect(resolvePersistableState(base, null)).toBeNull();

    // Подтверждённая модель совпадает с выбранной: сохраняется как есть.
    expect(resolvePersistableState(base, 'head_structure')).toBe(base);

    // Новая GLB-модель ещё грузится: сохраняются свежие ракурс/свет, но subject остаётся подтверждённым.
    const pendingSwitch = withSubject(withRotation(withAzimuth(base, 140), 20, 5), 'male_anatomy');
    const safe = resolvePersistableState(pendingSwitch, 'head_structure');
    expect(safe).not.toBeNull();
    expect(safe!.subject).toBe('head_structure');
    expect(safe!.yaw).toBe(pendingSwitch.yaw);
    expect(safe!.pitch).toBe(pendingSwitch.pitch);
    expect(safe!.azimuth).toBe(140);
  });

  it('rollbackFailedSubjectState откатывает subject и снимает только фантомный шаг неудавшегося переключения из Undo', () => {
    // Кейс 1: история была пустой — после провала переключения Undo снова пуст.
    {
      const history = new SceneHistory();
      const base = createDefaultState();
      const switched = withSubject(base, 'male_anatomy');
      history.commit(base, switched);
      expect(history.size).toBe(1);

      const rolled = rollbackFailedSubjectState(switched, 'male_anatomy', 'head_structure', history);
      expect(rolled.subject).toBe('head_structure');
      expect(history.size).toBe(0);
      expect(history.canUndo).toBe(false);
    }

    // Кейс 2: до переключения был поворот — после провала поворот сохраняется,
    // а Undo откатывает именно поворот (без фантомного шага).
    {
      const history = new SceneHistory();
      const initial = createDefaultState();
      const rotated = withRotation(initial, 30, 0);
      history.commit(initial, rotated);
      const switched = withSubject(rotated, 'male_anatomy');
      history.commit(rotated, switched);
      expect(history.size).toBe(2);

      const rolled = rollbackFailedSubjectState(switched, 'male_anatomy', 'head_structure', history);
      expect(rolled.subject).toBe('head_structure');
      expect(rolled.yaw).toBe(rotated.yaw);
      expect(history.size).toBe(1);

      const afterUndo = history.undo(rolled);
      expect(afterUndo?.yaw).toBe(initial.yaw);
      expect(afterUndo?.subject).toBe('head_structure');
    }

    // Кейс 3: пока новая модель грузилась, пользователь сдвинул свет — после провала
    // свет остаётся изменённым, а шаг истории света не теряется.
    {
      const history = new SceneHistory();
      const base = createDefaultState();
      const switched = withSubject(base, 'male_anatomy');
      history.commit(base, switched);
      const lit = withAzimuth(switched, 180);
      history.commit(switched, lit);
      expect(history.size).toBe(2);

      const rolled = rollbackFailedSubjectState(lit, 'male_anatomy', 'head_structure', history);
      expect(rolled.subject).toBe('head_structure');
      expect(rolled.azimuth).toBe(180);
      expect(history.size).toBe(2);
    }
  });
});

describe('восстановление после webglcontextlost / webglcontextrestored (#12)', () => {
  beforeEach(() => {
    mockHarness.glConfig = {
      extensions: ['EXT_color_buffer_float'],
      maxSamples: 8,
      rgba16fSamples: new Int32Array([4, 2]),
      contextLost: false,
    };
    mockHarness.pmremCalls = 0;
    mockHarness.pmremShouldThrow = false;
    mockHarness.renderCalls = 0;
    mockHarness.setSizeCalls = [];
    mockHarness.parseHandler = (data, _path, onLoad) => {
      onLoad(makeValidGltf(decodeBuffer(data)).gltf);
    };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('webglcontextlost вызывает preventDefault, ставит рендер на паузу и зовёт onContextLost без onError и без dispose', () => {
    const { scene, internals, baseState, callbacks, dispatchCanvasEvent, flushRaf, cancelRafSpy, rafCallbacks } =
      setupHarness();

    scene.apply({ ...baseState, subject: 'cube' });
    flushRaf();
    expect(internals.activeSubject).toBe('cube');
    expect(internals.lastShadowSignature).not.toBeNull();

    // Планируем новый кадр, чтобы проверить отмену rafId при потере контекста.
    scene.apply({ ...baseState, subject: 'cube', azimuth: 120 });
    expect(internals.rafId).not.toBeNull();
    const pendingRafId = internals.rafId!;
    const rendersBeforeLost = mockHarness.renderCalls;

    const lostEvent = dispatchCanvasEvent('webglcontextlost');
    expect(lostEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(callbacks.onContextLost).toHaveBeenCalledTimes(1);
    expect(callbacks.onError).not.toHaveBeenCalled();
    expect(internals.disposed).toBe(false);
    expect(internals.contextLost).toBe(true);
    expect(internals.rafId).toBeNull();
    expect(cancelRafSpy).toHaveBeenCalledWith(pendingRafId);
    expect(internals.lastShadowSignature).toBeNull();

    // Повторное webglcontextlost по-прежнему вызывает preventDefault, но не дублирует onContextLost.
    const secondLost = dispatchCanvasEvent('webglcontextlost');
    expect(secondLost.preventDefault).toHaveBeenCalledTimes(1);
    expect(callbacks.onContextLost).toHaveBeenCalledTimes(1);

    // Пока контекст потерян: рендер, пипетка и фото безопасно заблокированы.
    scene.apply({ ...baseState, subject: 'cube', azimuth: 180 });
    expect(rafCallbacks.size).toBe(0);
    expect(scene.renderNow()).toBe(false);
    expect(mockHarness.renderCalls).toBe(rendersBeforeLost);
    expect(scene.sampleScreenColor(590, 410)).toBeNull();
    expect(() =>
      scene.renderPhoto(512, 512, { x: 0, y: 0, width: 1180, height: 820 }, 'off'),
    ).toThrow('Контекст WebGL временно недоступен');

    scene.dispose();
  });

  it('webglcontextrestored пересоздаёт PMREM, 9 мишеней анализа, тени, переинвалидирует текстуры и рисует живой кадр', async () => {
    const builtApple = makeValidGltf('apple');
    mockHarness.parseHandler = (_data, _path, onLoad) => {
      onLoad(builtApple.gltf);
    };

    // Сенсорный профиль ускоряет генерацию процедурных фактур окружения (256²).
    const { scene, internals, baseState, callbacks, fetches, dispatchCanvasEvent, flushRaf } =
      setupHarness({ touch: true });

    // 1. Активируем apple (оригинальные текстуры), окружение (paper + wood_light + простаивающий в LRU brick)
    //    и режим «Анализ» (Ч/Б + прищур 50).
    scene.apply({
      ...baseState,
      subject: 'apple',
      backdrop: { id: 'brick', color: '#a56e57' },
      surface: { id: 'wood_light', color: '#c8b496' },
      analysis: { ...DEFAULT_ANALYSIS, mode: 'bw', squint: 50 },
    });
    fetches[0]!.resolveOk('apple');
    await flushMicrotasks();
    flushRaf();

    // Переключаем фон brick → paper, чтобы brick остался в LRU-кэше с refs=0.
    scene.apply({
      ...baseState,
      subject: 'apple',
      backdrop: { id: 'paper', color: '#d0cbc2' },
      surface: { id: 'wood_light', color: '#c8b496' },
      analysis: { ...DEFAULT_ANALYSIS, mode: 'bw', squint: 50 },
    });
    flushRaf();

    expect(internals.activeSubject).toBe('apple');
    expect(internals.envMaterials.cachedFamilies).toBe(3); // brick (LRU), paper, wood
    expect(internals.spot.shadow.map).not.toBeNull();

    // Запоминаем старые GPU-объекты и версии до потери контекста.
    const oldEnvTarget = internals.environmentTarget;
    const oldEnvDispose = vi.spyOn(oldEnvTarget, 'dispose');
    const oldAnalysisTargets = [
      internals.analysisSceneTarget,
      internals.analysisBlurA,
      internals.analysisBlurB,
      ...internals.analysisDownTargets,
    ];
    expect(oldAnalysisTargets).toHaveLength(9);
    const oldAnalysisDisposes = oldAnalysisTargets.map((t) => vi.spyOn(t, 'dispose'));
    const oldShadowMap = internals.spot.shadow.map!;
    const oldShadowDispose = vi.spyOn(oldShadowMap, 'dispose');

    const backdropMat = internals.backdropMesh!.material as THREE.MeshPhysicalMaterial;
    const surfaceMat = internals.surfaceMesh!.material as THREE.MeshPhysicalMaterial;
    const versionsBefore = {
      appleMat: builtApple.material.version,
      appleAlbedo: builtApple.albedo.version,
      appleNormal: builtApple.normal.version,
      plaster: internals.plaster.version,
      silhouette: internals.silhouetteMaterial.version,
      downMat: internals.analysisDownsampleMaterial.version,
      blurMat: internals.analysisBlurMaterial.version,
      finalMat: internals.analysisFinalMaterial.version,
      keyMarker: internals.lampMarkerMeshes.key!.material.version,
      backdropMat: backdropMat.version,
      backdropDetail: backdropMat.map!.version,
      surfaceMat: surfaceMat.version,
      surfaceNormal: surfaceMat.normalMap!.version,
    };

    const ltcInitSpy = vi.spyOn(RectAreaLightUniformsLib, 'init');
    const pmremBefore = mockHarness.pmremCalls;

    // 2. Теряем контекст, а перед восстановлением имитируем смену capabilities GPU (без float-расширения).
    dispatchCanvasEvent('webglcontextlost');
    expect(internals.contextLost).toBe(true);
    const rendersAtLost = mockHarness.renderCalls;
    const setSizesAtLost = mockHarness.setSizeCalls.length;

    mockHarness.glConfig = {
      extensions: [],
      maxSamples: 4,
      rgba16fSamples: null,
      contextLost: false,
    };

    // 3. Восстанавливаем контекст.
    dispatchCanvasEvent('webglcontextrestored');

    expect(callbacks.onContextRestored).toHaveBeenCalledTimes(1);
    expect(callbacks.onError).not.toHaveBeenCalled();
    expect(internals.contextLost).toBe(false);
    expect(ltcInitSpy).toHaveBeenCalledTimes(1);
    ltcInitSpy.mockRestore();

    // PMREM пересоздан, старый освобождён.
    expect(oldEnvDispose).toHaveBeenCalledTimes(1);
    expect(mockHarness.pmremCalls).toBe(pmremBefore + 1);
    expect(internals.environmentTarget).not.toBe(oldEnvTarget);
    expect(internals.scene.environment).toBe(internals.environmentTarget.texture);

    // Все 9 мишеней «Анализа» освобождены и пересозданы под новый профиль GPU (8-bit fallback).
    for (const spy of oldAnalysisDisposes) expect(spy).toHaveBeenCalledTimes(1);
    const newAnalysisTargets = [
      internals.analysisSceneTarget,
      internals.analysisBlurA,
      internals.analysisBlurB,
      ...internals.analysisDownTargets,
    ];
    expect(newAnalysisTargets).toHaveLength(9);
    for (let i = 0; i < 9; i += 1) {
      expect(newAnalysisTargets[i]).not.toBe(oldAnalysisTargets[i]);
      expect(newAnalysisTargets[i]!.texture.type).toBe(THREE.UnsignedByteType);
    }
    expect(internals.analysisTargetProfile).toEqual({ halfFloat: false, samples: 0 });

    // Старая карта теней освобождена, а при свежем рендере создана новая.
    expect(oldShadowDispose).toHaveBeenCalledTimes(1);
    expect(internals.spot.shadow.map).not.toBeNull();
    expect(internals.spot.shadow.map).not.toBe(oldShadowMap);

    // Все материалы и текстуры (активной модели, окружения и общие) помечены для перезагрузки.
    expect(builtApple.material.version).toBeGreaterThan(versionsBefore.appleMat);
    expect(builtApple.albedo.version).toBeGreaterThan(versionsBefore.appleAlbedo);
    expect(builtApple.normal.version).toBeGreaterThan(versionsBefore.appleNormal);
    expect(internals.plaster.version).toBeGreaterThan(versionsBefore.plaster);
    expect(internals.silhouetteMaterial.version).toBeGreaterThan(versionsBefore.silhouette);
    expect(internals.analysisDownsampleMaterial.version).toBeGreaterThan(versionsBefore.downMat);
    expect(internals.analysisBlurMaterial.version).toBeGreaterThan(versionsBefore.blurMat);
    expect(internals.analysisFinalMaterial.version).toBeGreaterThan(versionsBefore.finalMat);
    expect(internals.lampMarkerMeshes.key!.material.version).toBeGreaterThan(versionsBefore.keyMarker);
    expect(backdropMat.version).toBeGreaterThan(versionsBefore.backdropMat);
    expect(backdropMat.map!.version).toBeGreaterThan(versionsBefore.backdropDetail);
    expect(surfaceMat.version).toBeGreaterThan(versionsBefore.surfaceMat);
    expect(surfaceMat.normalMap!.version).toBeGreaterThan(versionsBefore.surfaceNormal);

    // Холст принудительно перенастроен и кадр отрисован сразу после восстановления.
    expect(mockHarness.setSizeCalls.length).toBeGreaterThan(setSizesAtLost);
    expect(mockHarness.renderCalls).toBeGreaterThan(rendersAtLost);
    expect(internals.activeSubject).toBe('apple');
    expect(scene.renderNow()).toBe(true);
    expect(scene.sampleScreenColor(590, 410)).not.toBeNull();

    scene.dispose();
  });

  it('EnvironmentMaterialLibrary.invalidateGpuTextures помечает для перезагрузки и активные, и простаивающие LRU-текстуры', () => {
    const library = new EnvironmentMaterialLibrary(TEXTURE_SIZE_LOW, 4, 4);
    const brickMat = library.acquire('backdrop', 'brick', 'default', '#a56e57');
    const brickDetail = brickMat.map!;
    const brickNormal = brickMat.normalMap!;
    const brickRoughness = brickMat.roughnessMap!;
    const paperMat = library.acquire('backdrop', 'paper', 'default', '#d0cbc2');
    const paperDetail = paperMat.map!;

    const before = {
      brickDetail: brickDetail.version,
      brickNormal: brickNormal.version,
      brickRoughness: brickRoughness.version,
      paperDetail: paperDetail.version,
      paperMat: paperMat.version,
    };

    library.invalidateGpuTextures();

    expect(brickDetail.version).toBeGreaterThan(before.brickDetail);
    expect(brickNormal.version).toBeGreaterThan(before.brickNormal);
    expect(brickRoughness.version).toBeGreaterThan(before.brickRoughness);
    expect(paperDetail.version).toBeGreaterThan(before.paperDetail);
    expect(paperMat.version).toBeGreaterThan(before.paperMat);

    library.dispose();
  });

  it('невосстановимый сбой внутри webglcontextrestored откатывается к фатальному onError("webgl")', () => {
    // Кейс 1: исключение при пересоздании PMREM.
    {
      const { scene, internals, baseState, callbacks, dispatchCanvasEvent, flushRaf } = setupHarness();
      scene.apply({ ...baseState, subject: 'cube' });
      flushRaf();

      dispatchCanvasEvent('webglcontextlost');
      mockHarness.pmremShouldThrow = true;
      dispatchCanvasEvent('webglcontextrestored');

      expect(callbacks.onError).toHaveBeenCalledTimes(1);
      expect(callbacks.onError).toHaveBeenCalledWith('webgl');
      expect(callbacks.onContextRestored).not.toHaveBeenCalled();
      expect(internals.contextLost).toBe(true);
      scene.dispose();
    }

    // Кейс 2: gl.isContextLost() остаётся true в момент события.
    {
      mockHarness.pmremShouldThrow = false;
      const { scene, callbacks, baseState, dispatchCanvasEvent, flushRaf } = setupHarness();
      scene.apply({ ...baseState, subject: 'cube' });
      flushRaf();

      dispatchCanvasEvent('webglcontextlost');
      mockHarness.glConfig.contextLost = true;
      dispatchCanvasEvent('webglcontextrestored');

      expect(callbacks.onError).toHaveBeenCalledTimes(1);
      expect(callbacks.onError).toHaveBeenCalledWith('webgl');
      expect(callbacks.onContextRestored).not.toHaveBeenCalled();
      scene.dispose();
    }
  });

  it('dispose() снимает оба слушателя webglcontextlost и webglcontextrestored', () => {
    const { scene, canvas, listeners, callbacks, dispatchCanvasEvent } = setupHarness();

    expect(listeners.get('webglcontextlost')?.size).toBe(1);
    expect(listeners.get('webglcontextrestored')?.size).toBe(1);

    scene.dispose();

    expect(listeners.get('webglcontextlost')?.size).toBe(0);
    expect(listeners.get('webglcontextrestored')?.size).toBe(0);
    expect(canvas.removeEventListener).toHaveBeenCalledWith('webglcontextlost', expect.any(Function));
    expect(canvas.removeEventListener).toHaveBeenCalledWith(
      'webglcontextrestored',
      expect.any(Function),
    );

    dispatchCanvasEvent('webglcontextlost');
    dispatchCanvasEvent('webglcontextrestored');
    expect(callbacks.onContextLost).not.toHaveBeenCalled();
    expect(callbacks.onContextRestored).not.toHaveBeenCalled();
    expect(callbacks.onError).not.toHaveBeenCalled();
  });
});
