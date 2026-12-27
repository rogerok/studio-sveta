import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ThreeNamespace from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { createDefaultState, type SceneState } from '../src/state';
import type { SubjectId } from '../src/subjects';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

interface ParseCall {
  data: ArrayBuffer;
  path: string;
  onLoad: (gltf: GLTF) => void;
  onError?: (error: unknown) => void;
}

const mockHarness = vi.hoisted(() => ({
  meshoptDecoders: [] as unknown[],
  loadCalls: 0,
  parseCalls: [] as ParseCall[],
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
      setMeshoptDecoder(decoder: unknown): this {
        mockHarness.meshoptDecoders.push(decoder);
        return this;
      }

      load(): void {
        mockHarness.loadCalls += 1;
        throw new Error('GLTFLoader.load не должен вызываться — используйте fetch + parse (#8)');
      }

      parse(
        data: ArrayBuffer,
        path: string,
        onLoad: (gltf: GLTF) => void,
        onError?: (error: unknown) => void,
      ): void {
        mockHarness.parseCalls.push({ data, path, onLoad, onError });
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
      getExtension: vi.fn((name: string) => (name === 'EXT_color_buffer_float' ? {} : null)),
      getParameter: vi.fn((pname: number) => (pname === MAX_SAMPLES ? 4 : null)),
      getInternalformatParameter: vi.fn((target: number, internalformat: number, pname: number) =>
        target === RENDERBUFFER && internalformat === RGBA16F && pname === SAMPLES
          ? new Int32Array([4, 2])
          : null,
      ),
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
    private readonly gl = createFakeGl();

    constructor(options: { canvas: HTMLCanvasElement }) {
      this.domElement = options.canvas;
    }

    getContext(): WebGL2RenderingContext {
      return this.gl as unknown as WebGL2RenderingContext;
    }

    setClearColor(): void {}
    setPixelRatio(): void {}
    setSize(): void {}
    getDrawingBufferSize(target: ThreeNamespace.Vector2): ThreeNamespace.Vector2 {
      return target.set(1180, 820);
    }
    setRenderTarget(): void {}
    render(): void {}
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
import { StudioScene } from '../src/renderer';

interface StudioSceneInternals {
  pendingLoads: Map<SubjectId, AbortController>;
  activeSubject: SubjectId | null;
  requestedSubject: SubjectId | null;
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

interface FakeResponse {
  ok: boolean;
  status: number;
  body?: { cancel: ReturnType<typeof vi.fn> };
  arrayBuffer: ReturnType<typeof vi.fn<() => Promise<ArrayBuffer>>>;
}

interface PendingFetch {
  url: string;
  signal: AbortSignal | undefined;
  resolveResponse: (res: FakeResponse) => void;
  rejectFetch: (err: unknown) => void;
  /** Удобный помощник: отдаёт успешный HTTP 200 с буфером и ждёт arrayBuffer. */
  resolveOk: (payload?: string) => {
    bodyCancel: ReturnType<typeof vi.fn>;
    arrayBuffer: ReturnType<typeof vi.fn<() => Promise<ArrayBuffer>>>;
  };
}

function makeAbortError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError');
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
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
  texture: THREE.Texture;
  bitmap: { width: number; height: number; close: ReturnType<typeof vi.fn> };
} {
  const bitmap = { width: 64, height: 64, close: vi.fn() };
  const texture = new THREE.Texture(bitmap as unknown as TexImageSource);
  const material = new THREE.MeshStandardMaterial({ map: texture });
  const geometry = new THREE.BoxGeometry(1, 2, 1);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = label;
  const group = new THREE.Group();
  group.add(mesh);
  return {
    gltf: { scene: group } as unknown as GLTF,
    geometry,
    material,
    texture,
    bitmap,
  };
}

async function flushMicrotasks(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function setupSceneHarness(options: { autoAbortOnSignal?: boolean } = {}) {
  const autoAbortOnSignal = options.autoAbortOnSignal ?? true;
  const rafCallbacks: FrameRequestCallback[] = [];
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
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getContext: vi.fn(() => ({ drawImage: vi.fn() })),
  } as unknown as HTMLCanvasElement;

  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('window', {
    innerWidth: 1180,
    innerHeight: 820,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('navigator', {
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
    platform: 'Linux x86_64',
    maxTouchPoints: 0,
  });
  vi.stubGlobal('document', {
    createElement: vi.fn(() => canvas),
  });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    rafCallbacks.push(cb);
    return rafCallbacks.length;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());

  const fetchMock = vi.fn((input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const signal = init?.signal ?? undefined;
    const req = deferred<FakeResponse>();

    if (autoAbortOnSignal && signal) {
      if (signal.aborted) {
        req.reject(makeAbortError());
      } else {
        signal.addEventListener(
          'abort',
          () => {
            req.reject(makeAbortError());
          },
          { once: true },
        );
      }
    }

    const entry: PendingFetch = {
      url,
      signal,
      resolveResponse: (res) => req.resolve(res),
      rejectFetch: (err) => req.reject(err),
      resolveOk: (payload = url) => {
        const bodyCancel = vi.fn(async () => {});
        const arrayBuffer = vi.fn(async () => {
          if (autoAbortOnSignal && signal?.aborted) throw makeAbortError();
          return encodeBuffer(payload);
        });
        req.resolve({
          ok: true,
          status: 200,
          body: { cancel: bodyCancel },
          arrayBuffer,
        });
        return { bodyCancel, arrayBuffer };
      },
    };
    fetches.push(entry);
    return req.promise as unknown as Promise<Response>;
  });

  vi.stubGlobal('fetch', fetchMock);

  const callbacks = {
    onReady: vi.fn(),
    onError: vi.fn(),
    onLoadingChange: vi.fn(),
  };

  const scene = new StudioScene(canvas, callbacks);
  const internals = internalsOf(scene);
  const baseState: SceneState = createDefaultState();

  return {
    scene,
    internals,
    baseState,
    callbacks,
    fetchMock,
    fetches,
    flushRaf: () => {
      while (rafCallbacks.length > 0) {
        rafCallbacks.shift()!(0);
      }
    },
  };
}

describe('отмена незавершённой загрузки GLB через AbortController (#8)', () => {
  beforeEach(() => {
    mockHarness.meshoptDecoders = [];
    mockHarness.loadCalls = 0;
    mockHarness.parseCalls = [];
    mockHarness.parseHandler = (data, _path, onLoad) => {
      onLoad(makeValidGltf(decodeBuffer(data)).gltf);
    };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('быстрое переключение A → B → C отменяет A и B до loader.parse, не вызывает onError и чисто загружает C', async () => {
    const { scene, internals, baseState, callbacks, fetches, flushRaf } = setupSceneHarness();

    scene.apply({ ...baseState, subject: 'head_structure' });
    expect(fetches).toHaveLength(1);
    const reqA = fetches[0]!;
    expect(reqA.url).toContain('models/head_structure.glb');
    expect(reqA.signal?.aborted).toBe(false);
    expect(callbacks.onLoadingChange).toHaveBeenLastCalledWith(true);

    // Переключаемся на B (Давид) — A немедленно прерывается.
    scene.apply({ ...baseState, subject: 'david' });
    expect(reqA.signal?.aborted).toBe(true);
    expect(internals.pendingLoads.has('head_structure')).toBe(false);
    expect(internals.pendingLoads.has('david')).toBe(true);
    expect(fetches).toHaveLength(2);
    const reqB = fetches[1]!;
    expect(reqB.url).toContain('models/david_head.glb');
    expect(reqB.signal?.aborted).toBe(false);

    // Переключаемся на C (Череп) — B немедленно прерывается.
    scene.apply({ ...baseState, subject: 'skull' });
    expect(reqB.signal?.aborted).toBe(true);
    expect(internals.pendingLoads.has('david')).toBe(false);
    expect(internals.pendingLoads.has('skull')).toBe(true);
    expect(fetches).toHaveLength(3);
    const reqC = fetches[2]!;
    expect(reqC.url).toContain('models/skull.glb');
    expect(reqC.signal?.aborted).toBe(false);

    // Даём отменённым промисам A и B отработать AbortError.
    await flushMicrotasks();
    expect(mockHarness.parseCalls).toHaveLength(0);
    expect(callbacks.onError).not.toHaveBeenCalled();
    // Между A → B → C индикатор загрузки не мигал в false.
    expect(callbacks.onLoadingChange.mock.calls).toEqual([[true]]);

    // Завершаем загрузку C.
    reqC.resolveOk('skull-bytes');
    await flushMicrotasks();

    expect(mockHarness.loadCalls).toBe(0);
    expect(mockHarness.parseCalls).toHaveLength(1);
    expect(decodeBuffer(mockHarness.parseCalls[0]!.data)).toBe('skull-bytes');
    expect(mockHarness.parseCalls[0]!.path).toBe(THREE.LoaderUtils.extractUrlBase(reqC.url));
    expect(internals.activeSubject).toBe('skull');
    expect(internals.pendingLoads.size).toBe(0);
    expect(callbacks.onError).not.toHaveBeenCalled();
    expect(callbacks.onLoadingChange.mock.calls).toEqual([[true], [false]]);

    flushRaf();
    expect(callbacks.onReady).toHaveBeenCalledTimes(1);

    scene.dispose();
  });

  it('переключение с загружающегося GLB на примитив (cube/sphere) немедленно отменяет fetch и снимает загрузку', async () => {
    const { scene, internals, baseState, callbacks, fetches } = setupSceneHarness();

    scene.apply({ ...baseState, subject: 'david' });
    const reqDavid = fetches[0]!;
    expect(reqDavid.signal?.aborted).toBe(false);
    expect(callbacks.onLoadingChange).toHaveBeenLastCalledWith(true);

    // Переключаемся на процедурный куб во время загрузки Давида.
    scene.apply({ ...baseState, subject: 'cube' });
    expect(reqDavid.signal?.aborted).toBe(true);
    expect(internals.pendingLoads.size).toBe(0);
    expect(internals.activeSubject).toBe('cube');
    expect(callbacks.onLoadingChange.mock.calls).toEqual([[true], [false]]);

    await flushMicrotasks();
    expect(mockHarness.parseCalls).toHaveLength(0);
    expect(callbacks.onError).not.toHaveBeenCalled();

    scene.dispose();
  });

  it('возврат с загружающегося GLB на уже активную (кэшированную) модель немедленно отменяет новый fetch и снимает загрузку', async () => {
    const { scene, internals, baseState, callbacks, fetches } = setupSceneHarness();

    // Загружаем базовую модель «Обрубовка».
    scene.apply({ ...baseState, subject: 'head_structure' });
    fetches[0]!.resolveOk('head');
    await flushMicrotasks();
    expect(internals.activeSubject).toBe('head_structure');
    expect(callbacks.onLoadingChange.mock.calls).toEqual([[true], [false]]);

    // Начинаем загрузку черепа, затем отменяем выбор (возвращаемся на активную «Обрубовку»).
    scene.apply({ ...baseState, subject: 'skull' });
    const reqSkull = fetches[1]!;
    expect(reqSkull.signal?.aborted).toBe(false);
    expect(callbacks.onLoadingChange).toHaveBeenLastCalledWith(true);

    scene.apply({ ...baseState, subject: 'head_structure' });
    expect(reqSkull.signal?.aborted).toBe(true);
    expect(internals.pendingLoads.size).toBe(0);
    expect(internals.activeSubject).toBe('head_structure');
    expect(callbacks.onLoadingChange.mock.calls).toEqual([[true], [false], [true], [false]]);
    expect(fetches).toHaveLength(2);

    await flushMicrotasks();
    expect(mockHarness.parseCalls).toHaveLength(1);
    expect(callbacks.onError).not.toHaveBeenCalled();

    scene.dispose();
  });

  it('переключение A → B → A чисто перезапускает загрузку A после отмены первой попытки', async () => {
    const { scene, internals, baseState, callbacks, fetches } = setupSceneHarness();

    // Первая попытка A.
    scene.apply({ ...baseState, subject: 'david' });
    const reqA1 = fetches[0]!;
    expect(reqA1.signal?.aborted).toBe(false);

    // Переключение на B отменяет A1 и удаляет 'david' из pendingLoads.
    scene.apply({ ...baseState, subject: 'skull' });
    const reqB = fetches[1]!;
    expect(reqA1.signal?.aborted).toBe(true);
    expect(internals.pendingLoads.has('david')).toBe(false);

    // Возврат на A сразу запускает свежий fetch A2, отменяя B.
    scene.apply({ ...baseState, subject: 'david' });
    const reqA2 = fetches[2]!;
    expect(reqB.signal?.aborted).toBe(true);
    expect(reqA2.url).toContain('models/david_head.glb');
    expect(reqA2.signal?.aborted).toBe(false);
    expect(internals.pendingLoads.get('david')?.signal).toBe(reqA2.signal);

    // Старые отмены A1 и B не должны удалить A2 из pendingLoads.
    await flushMicrotasks();
    expect(internals.pendingLoads.get('david')?.signal).toBe(reqA2.signal);
    expect(callbacks.onError).not.toHaveBeenCalled();

    // Свежий A2 завершается и активируется.
    reqA2.resolveOk('david-fresh');
    await flushMicrotasks();
    expect(mockHarness.parseCalls).toHaveLength(1);
    expect(decodeBuffer(mockHarness.parseCalls[0]!.data)).toBe('david-fresh');
    expect(internals.activeSubject).toBe('david');
    expect(internals.pendingLoads.size).toBe(0);
    expect(callbacks.onError).not.toHaveBeenCalled();
    expect(callbacks.onLoadingChange.mock.calls).toEqual([[true], [false]]);

    scene.dispose();
  });

  it('повторный вызов apply с той же моделью A во время скачивания и во время парсинга не отменяет и не дублирует fetch', async () => {
    let finishParse!: () => void;
    mockHarness.parseHandler = (data, _path, onLoad) => {
      finishParse = () => onLoad(makeValidGltf(decodeBuffer(data)).gltf);
    };

    const { scene, internals, baseState, callbacks, fetches } = setupSceneHarness();

    scene.apply({ ...baseState, subject: 'david' });
    const reqA = fetches[0]!;
    expect(fetches).toHaveLength(1);
    expect(reqA.signal?.aborted).toBe(false);

    // Повторный apply с той же моделью (например, сдвиг света) во время fetch.
    scene.apply({ ...baseState, subject: 'david', azimuth: 55 });
    expect(fetches).toHaveLength(1);
    expect(reqA.signal?.aborted).toBe(false);

    // Завершаем fetch → попадаем в асинхронный loader.parse.
    reqA.resolveOk('david-payload');
    await flushMicrotasks();
    expect(mockHarness.parseCalls).toHaveLength(1);
    expect(internals.pendingLoads.has('david')).toBe(true);

    // Повторный apply во время парсинга тоже не стартует второй fetch и не прерывает текущий.
    scene.apply({ ...baseState, subject: 'david', azimuth: 75 });
    expect(fetches).toHaveLength(1);
    expect(reqA.signal?.aborted).toBe(false);

    finishParse();
    expect(internals.activeSubject).toBe('david');
    expect(internals.pendingLoads.size).toBe(0);
    expect(callbacks.onError).not.toHaveBeenCalled();
    expect(callbacks.onLoadingChange.mock.calls).toEqual([[true], [false]]);

    scene.dispose();
  });

  it('отмена во время чтения arrayBuffer или после получения заголовков не передаёт буфер в loader.parse', async () => {
    // Отключаем авто-отмену в моке fetch, чтобы смоделировать гонку:
    // заголовки или arrayBuffer успели разрешиться уже после controller.abort().
    const { scene, internals, baseState, callbacks, fetches } = setupSceneHarness({
      autoAbortOnSignal: false,
    });

    // Кейс 1: отмена во время await response.arrayBuffer().
    scene.apply({ ...baseState, subject: 'david' });
    const req1 = fetches[0]!;
    const pendingArrayBuf = deferred<ArrayBuffer>();
    req1.resolveResponse({
      ok: true,
      status: 200,
      arrayBuffer: vi.fn(() => pendingArrayBuf.promise),
    });
    await flushMicrotasks();

    // Переключаемся на куб, пока arrayBuffer ещё читается.
    scene.apply({ ...baseState, subject: 'cube' });
    expect(req1.signal?.aborted).toBe(true);
    // Даже если arrayBuffer всё же вернул байты — parse не вызывается.
    pendingArrayBuf.resolve(encodeBuffer('stale-david'));
    await flushMicrotasks();
    expect(mockHarness.parseCalls).toHaveLength(0);
    expect(internals.activeSubject).toBe('cube');
    expect(callbacks.onError).not.toHaveBeenCalled();

    // Кейс 2: отмена до разрешения fetch(), но мок всё равно разрешил response —
    // поток response.body отменяется, arrayBuffer() и loader.parse() не вызываются.
    scene.apply({ ...baseState, subject: 'skull' });
    const req2 = fetches[1]!;
    scene.apply({ ...baseState, subject: 'sphere' });
    expect(req2.signal?.aborted).toBe(true);

    const { bodyCancel, arrayBuffer } = req2.resolveOk('stale-skull');
    await flushMicrotasks();
    expect(bodyCancel).toHaveBeenCalledTimes(1);
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(mockHarness.parseCalls).toHaveLength(0);
    expect(internals.activeSubject).toBe('sphere');
    expect(callbacks.onError).not.toHaveBeenCalled();

    scene.dispose();
  });

  it('если смена модели произошла во время асинхронного loader.parse (в т.ч. A → B → A), устаревший GLTF освобождается с ImageBitmap.close()', async () => {
    const parseResolvers: Array<() => void> = [];
    const builtAssets: Array<ReturnType<typeof makeValidGltf>> = [];
    mockHarness.parseHandler = (data, _path, onLoad) => {
      const asset = makeValidGltf(decodeBuffer(data));
      builtAssets.push(asset);
      parseResolvers.push(() => onLoad(asset.gltf));
    };

    const { scene, internals, baseState, callbacks, fetches } = setupSceneHarness();

    // A1 начинает загрузку и доходит до асинхронного parse().
    scene.apply({ ...baseState, subject: 'apple' });
    fetches[0]!.resolveOk('apple-1');
    await flushMicrotasks();
    expect(parseResolvers).toHaveLength(1);
    const staleAsset = builtAssets[0]!;
    const staleGeomDispose = vi.spyOn(staleAsset.geometry, 'dispose');
    const staleMatDispose = vi.spyOn(staleAsset.material, 'dispose');
    const staleTexDispose = vi.spyOn(staleAsset.texture, 'dispose');

    // Переключаемся A → B → A: A1 отменён, запущена свежая попытка A2.
    scene.apply({ ...baseState, subject: 'skull' });
    scene.apply({ ...baseState, subject: 'apple' });
    expect(fetches[0]!.signal?.aborted).toBe(true);
    expect(fetches[1]!.signal?.aborted).toBe(true);
    expect(fetches[2]!.signal?.aborted).toBe(false);

    // Старый парсер A1 завершается, хотя requestedSubject снова 'apple' — он обязан
    // увидеть controller.signal.aborted, освободить геометрию/текстуры/ImageBitmap и не трогать A2.
    parseResolvers[0]!();
    expect(staleGeomDispose).toHaveBeenCalledTimes(1);
    expect(staleMatDispose).toHaveBeenCalledTimes(1);
    expect(staleTexDispose).toHaveBeenCalledTimes(1);
    expect(staleAsset.bitmap.close).toHaveBeenCalledTimes(1);
    expect(internals.activeSubject).toBeNull();
    expect(internals.pendingLoads.get('apple')?.signal).toBe(fetches[2]!.signal);

    // Свежий A2 завершается и становится активной моделью.
    fetches[2]!.resolveOk('apple-2');
    await flushMicrotasks();
    expect(parseResolvers).toHaveLength(2);
    parseResolvers[1]!();
    expect(internals.activeSubject).toBe('apple');
    expect(callbacks.onError).not.toHaveBeenCalled();

    scene.dispose();
  });

  it('dispose() немедленно отменяет активный fetch и не вызывает onError, onReady или loader.parse', async () => {
    const { scene, internals, baseState, callbacks, fetches } = setupSceneHarness();

    scene.apply({ ...baseState, subject: 'david' });
    const req = fetches[0]!;
    expect(req.signal?.aborted).toBe(false);
    const loadingCallsBeforeDispose = callbacks.onLoadingChange.mock.calls.length;

    scene.dispose();
    expect(req.signal?.aborted).toBe(true);
    expect(internals.pendingLoads.size).toBe(0);

    await flushMicrotasks();
    expect(mockHarness.parseCalls).toHaveLength(0);
    expect(callbacks.onError).not.toHaveBeenCalled();
    expect(callbacks.onReady).not.toHaveBeenCalled();
    expect(callbacks.onLoadingChange.mock.calls.length).toBe(loadingCallsBeforeDispose);
  });

  it('реальные ошибки (HTTP 404, сетевой отказ, ошибка parse) для текущей модели по-прежнему вызывают onError("model")', async () => {
    // 1. HTTP 404.
    {
      const { scene, internals, baseState, callbacks, fetches } = setupSceneHarness();
      scene.apply({ ...baseState, subject: 'david' });
      fetches[0]!.resolveResponse({
        ok: false,
        status: 404,
        arrayBuffer: vi.fn(async () => new ArrayBuffer(0)),
      });
      await flushMicrotasks();

      expect(callbacks.onError).toHaveBeenCalledTimes(1);
      expect(callbacks.onError).toHaveBeenCalledWith('model');
      expect(callbacks.onLoadingChange.mock.calls).toEqual([[true], [false]]);
      expect(internals.pendingLoads.size).toBe(0);
      expect(mockHarness.parseCalls).toHaveLength(0);
      scene.dispose();
    }

    // 2. Сетевой отказ (не AbortError).
    {
      const { scene, internals, baseState, callbacks, fetches } = setupSceneHarness();
      scene.apply({ ...baseState, subject: 'skull' });
      fetches[0]!.rejectFetch(new TypeError('Failed to fetch'));
      await flushMicrotasks();

      expect(callbacks.onError).toHaveBeenCalledTimes(1);
      expect(callbacks.onError).toHaveBeenCalledWith('model');
      expect(callbacks.onLoadingChange.mock.calls).toEqual([[true], [false]]);
      expect(internals.pendingLoads.size).toBe(0);
      scene.dispose();
    }

    // 3. Ошибка парсинга GLB (колбэк onError из loader.parse).
    {
      mockHarness.parseHandler = (_data, _path, _onLoad, onError) => {
        onError?.(new Error('Invalid GLB'));
      };
      const { scene, internals, baseState, callbacks, fetches } = setupSceneHarness();
      scene.apply({ ...baseState, subject: 'lips' });
      fetches[0]!.resolveOk('corrupt');
      await flushMicrotasks();

      expect(callbacks.onError).toHaveBeenCalledTimes(1);
      expect(callbacks.onError).toHaveBeenCalledWith('model');
      expect(callbacks.onLoadingChange.mock.calls).toEqual([[true], [false]]);
      expect(internals.pendingLoads.size).toBe(0);
      scene.dispose();
    }

    // 4. Синхронное исключение внутри loader.parse (например, сломанный JSON в GLB).
    {
      mockHarness.parseHandler = () => {
        throw new SyntaxError('Unexpected token');
      };
      const { scene, internals, baseState, callbacks, fetches } = setupSceneHarness();
      scene.apply({ ...baseState, subject: 'nose' });
      fetches[0]!.resolveOk('corrupt-json');
      await flushMicrotasks();

      expect(callbacks.onError).toHaveBeenCalledTimes(1);
      expect(callbacks.onError).toHaveBeenCalledWith('model');
      expect(callbacks.onLoadingChange.mock.calls).toEqual([[true], [false]]);
      expect(internals.pendingLoads.size).toBe(0);
      scene.dispose();
    }
  });

  it('сохраняет MeshoptDecoder на GLTFLoader и реальный GLTFLoader.parse декодирует сжатый Meshopt GLB', async () => {
    const { scene } = setupSceneHarness();
    expect(mockHarness.meshoptDecoders).toContain(MeshoptDecoder);
    scene.dispose();

    // Проверяем реальный GLTFLoader.parse с MeshoptDecoder на сжатом head_structure.glb.
    const { GLTFLoader: RealGLTFLoader } = await vi.importActual<
      typeof import('three/examples/jsm/loaders/GLTFLoader.js')
    >('three/examples/jsm/loaders/GLTFLoader.js');
    const loader = new RealGLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);

    const fileBytes = readFileSync(resolve(ROOT_DIR, 'public/models/head_structure.glb'));
    const buffer = fileBytes.buffer.slice(fileBytes.byteOffset, fileBytes.byteOffset + fileBytes.byteLength);
    const resourcePath = THREE.LoaderUtils.extractUrlBase('/models/head_structure.glb');
    expect(resourcePath).toBe('/models/');

    const gltf = await new Promise<GLTF>((resolveGltf, rejectGltf) => {
      loader.parse(buffer, resourcePath, resolveGltf, rejectGltf);
    });

    let meshCount = 0;
    let triangleCount = 0;
    gltf.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      meshCount += 1;
      const geom = mesh.geometry as THREE.BufferGeometry;
      const count = geom.index ? geom.index.count : geom.attributes.position.count;
      triangleCount += Math.round(count / 3);
      geom.dispose();
    });
    expect(meshCount).toBeGreaterThan(0);
    expect(triangleCount).toBeGreaterThan(1000);
  });
});
