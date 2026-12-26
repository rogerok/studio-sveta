import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnalysisPanel, type AnalysisOperationKind } from '../src/analysisPanel';
import { SceneHistory, sceneValuesEqual } from '../src/history';
import { LightPanel, type LightOperationKind } from '../src/light';
import { ScenePanel, type ScenePickerOperationKind } from '../src/scenePanel';
import {
  createDefaultState,
  withBackdrop,
  withSurface,
  type SceneState,
} from '../src/state';

interface ListenerEntry {
  type: string;
  listener: EventListener;
  capture: boolean;
}

function captureFlag(options?: boolean | AddEventListenerOptions | EventListenerOptions): boolean {
  if (typeof options === 'boolean') return options;
  return Boolean(options?.capture);
}

class FakeEventTarget {
  readonly listeners: ListenerEntry[] = [];

  addEventListener(
    type: string,
    listener: EventListener,
    options?: boolean | AddEventListenerOptions,
  ): void {
    const capture = captureFlag(options);
    const exists = this.listeners.some(
      (entry) => entry.type === type && entry.listener === listener && entry.capture === capture,
    );
    if (!exists) this.listeners.push({ type, listener, capture });
  }

  removeEventListener(
    type: string,
    listener: EventListener,
    options?: boolean | EventListenerOptions,
  ): void {
    const capture = captureFlag(options);
    const index = this.listeners.findIndex(
      (entry) => entry.type === type && entry.listener === listener && entry.capture === capture,
    );
    if (index >= 0) this.listeners.splice(index, 1);
  }

  dispatch(type: string, payload: Record<string, unknown> = {}): void {
    const event = {
      type,
      target: this,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      ...payload,
    } as unknown as Event;
    for (const entry of [...this.listeners]) {
      if (entry.type === type) entry.listener(event);
    }
  }

  hasListener(type: string, capture?: boolean): boolean {
    return this.listeners.some(
      (entry) => entry.type === type && (capture === undefined || entry.capture === capture),
    );
  }

  listenerCount(): number {
    return this.listeners.length;
  }
}

class FakeClassList {
  private readonly classes = new Set<string>();
  toggle(name: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.classes.has(name)) {
        this.classes.delete(name);
        return false;
      }
      this.classes.add(name);
      return true;
    }
    if (force) this.classes.add(name);
    else this.classes.delete(name);
    return force;
  }
}

class FakeStyle {
  fill = '';
  opacity = '';
  readonly props = new Map<string, string>();
  setProperty(name: string, value: string): void {
    this.props.set(name, value);
  }
}

class FakeElement extends FakeEventTarget {
  id = '';
  className = '';
  type = '';
  title = '';
  hidden = false;
  tabIndex = 0;
  textContent = '';
  value = '';
  readonly dataset: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly style = new FakeStyle();
  readonly classList = new FakeClassList();
  readonly children: FakeElement[] = [];
  private readonly selectorMap = new Map<string, FakeElement>();
  private readonly selectorAllMap = new Map<string, FakeElement[]>();
  private readonly capturedPointers = new Set<number>();
  rect = { left: 0, top: 0, width: 240, height: 240 };

  get valueAsNumber(): number {
    return Number(this.value);
  }

  register(selector: string, element: FakeElement): FakeElement {
    this.selectorMap.set(selector, element);
    return element;
  }

  registerAll(selector: string, elements: FakeElement[]): void {
    this.selectorAllMap.set(selector, elements);
  }

  querySelector<T>(selector: string): T | null {
    return (this.selectorMap.get(selector) ?? null) as unknown as T | null;
  }

  querySelectorAll<T>(selector: string): T[] {
    if (this.selectorAllMap.has(selector)) {
      return (this.selectorAllMap.get(selector) ?? []) as unknown as T[];
    }
    const attrMatch = selector.match(/^button\[([a-z-]+)\]$/);
    if (attrMatch) {
      const attr = attrMatch[1];
      return this.children.filter((child) => child.attributes.has(attr)) as unknown as T[];
    }
    return [];
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name.startsWith('data-')) {
      const camel = name
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = value;
    }
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  append(...nodes: FakeElement[]): void {
    this.children.push(...nodes);
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.children.length = 0;
    this.children.push(...nodes);
  }

  closest(selector: string): FakeElement | null {
    const attrMatch = selector.match(/^button\[([a-z-]+)\]$/);
    if (attrMatch && this.attributes.has(attrMatch[1])) return this;
    return null;
  }

  focus(): void {}

  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return this.rect;
  }

  setPointerCapture(pointerId: number): void {
    this.capturedPointers.add(pointerId);
  }

  hasPointerCapture(pointerId: number): boolean {
    return this.capturedPointers.has(pointerId);
  }

  releasePointerCapture(pointerId: number): void {
    this.capturedPointers.delete(pointerId);
  }
}

function makeFakeLightPanelDom(): {
  panel: FakeElement;
  orbit: FakeElement;
  height: FakeElement;
  brightness: FakeElement;
  allElements: FakeElement[];
} {
  const allElements: FakeElement[] = [];
  const create = (): FakeElement => {
    const el = new FakeElement();
    allElements.push(el);
    return el;
  };
  const panel = create();
  const orbit = panel.register('#orbit', create());
  const height = panel.register('#light-height', create());
  const brightness = panel.register('#light-brightness', create());
  panel.register('#light-number', create());
  panel.register('#orbit-lamp', create());
  panel.register('#orbit-ray', create());
  panel.register('#light-brightness-value', create());
  panel.register('#light-add', create());
  panel.register('#light-animation', create());
  panel.register('#light-color-custom', create());
  panel.register('#light-color-value', create());
  panel.register('#light-type', create());
  panel.register('#light-modifier', create());
  panel.register('#light-character', create());
  panel.register('#light-done', create());

  for (const selector of ['#orbit-other', '#orbit-other-2']) {
    panel.register(selector, create());
    panel.register(`${selector}-dot`, create());
    panel.register(`${selector}-halo`, create());
  }

  const registerTile = (selector: string, removeSelector: string | null): void => {
    const root = panel.register(selector, create());
    root.register('.lamp-select', create());
    root.register('.lamp-toggle', create());
    root.register('.lamp-state', create());
    if (removeSelector) root.register(removeSelector, create());
  };
  registerTile('#lamp-list [data-lamp="primary"]', null);
  registerTile('#lamp-tile-2', '#light-remove');
  registerTile('#lamp-tile-3', '#light-remove-3');

  const colorButtons = ['white', 'warm', 'cool'].map((color) => {
    const btn = create();
    btn.dataset.color = color;
    return btn;
  });
  panel.registerAll('#light-colors .color-chip', colorButtons);

  return { panel, orbit, height, brightness, allElements };
}

function makeFakeAnalysisPanelDom(): {
  panel: FakeElement;
  threshold: FakeElement;
  squint: FakeElement;
  allElements: FakeElement[];
} {
  const allElements: FakeElement[] = [];
  const create = (): FakeElement => {
    const el = new FakeElement();
    allElements.push(el);
    return el;
  };
  const panel = create();
  const threshold = panel.register('#analysis-threshold', create());
  const squint = panel.register('#analysis-squint', create());
  panel.register('[data-analysis-control="threshold"]', create());
  panel.register('#analysis-threshold-value', create());
  panel.register('#analysis-squint-value', create());
  panel.register('#analysis-mirror', create());
  panel.register('#analysis-reset', create());
  panel.register('#analysis-done', create());

  const modes = ['original', 'bw', 'tones2'].map((mode) => {
    const btn = create();
    btn.dataset.analysisMode = mode;
    return btn;
  });
  panel.registerAll('[data-analysis-mode]', modes);

  return { panel, threshold, squint, allElements };
}

function makeFakeScenePanelDom(): {
  panel: FakeElement;
  backdropPicker: FakeElement;
  surfacePicker: FakeElement;
  backdropPalette: FakeElement;
  surfacePalette: FakeElement;
  allElements: FakeElement[];
} {
  const allElements: FakeElement[] = [];
  const create = (): FakeElement => {
    const el = new FakeElement();
    allElements.push(el);
    return el;
  };
  const panel = create();
  const tabs = (['model', 'backdrop', 'surface'] as const).map((name) => {
    const btn = create();
    btn.dataset.sceneTab = name;
    return btn;
  });
  panel.registerAll('[data-scene-tab]', tabs);
  panel.register('.scene-tabs', create());
  panel.register('#scene-pane-model', create());
  panel.register('#scene-pane-backdrop', create());
  panel.register('#scene-pane-surface', create());
  panel.register('#backdrop-grid', create());
  panel.register('#surface-grid-planes', create());
  panel.register('#surface-grid-pedestals', create());
  panel.register('#surface-none-row', create());
  panel.register('#backdrop-color', create());
  const backdropPalette = panel.register('#backdrop-palette', create());
  const backdropPicker = panel.register('#backdrop-color-picker', create());
  panel.register('#backdrop-current', create());
  panel.register('#surface-color', create());
  const surfacePalette = panel.register('#surface-palette', create());
  const surfacePicker = panel.register('#surface-color-picker', create());
  panel.register('#surface-current', create());
  panel.register('#model-done', create());

  return { panel, backdropPicker, surfacePicker, backdropPalette, surfacePalette, allElements };
}

type CombinedSource =
  | LightOperationKind
  | AnalysisOperationKind
  | ScenePickerOperationKind
  | 'canvas';

/** Мини-модель связки activeSources + SceneHistory из main.ts. */
function createOperationCoordinator(initial: SceneState) {
  let state = initial;
  const history = new SceneHistory();
  const activeSources = new Set<CombinedSource>();
  let operationBase: SceneState | null = null;
  const events: Array<string> = [];

  const beginContinuous = (source: CombinedSource): void => {
    events.push(`start:${source}`);
    if (activeSources.size === 0) operationBase = state;
    activeSources.add(source);
  };

  const endContinuous = (source: CombinedSource): void => {
    events.push(`end:${source}`);
    if (!activeSources.has(source)) return;
    activeSources.delete(source);
    if (activeSources.size > 0) return;
    const base = operationBase;
    operationBase = null;
    if (base) history.commit(base, state);
  };

  const applyChange = (next: SceneState): void => {
    if (sceneValuesEqual(next, state)) return;
    const before = state;
    state = next;
    if (activeSources.size === 0) history.commit(before, state);
  };

  return {
    getState: () => state,
    setState: (next: SceneState) => {
      state = next;
    },
    history,
    activeSources,
    events,
    beginContinuous,
    endContinuous,
    applyChange,
    canAcceptTabSync: () => activeSources.size === 0,
  };
}

let fakeWindow: FakeEventTarget;
let createdDocumentElements: FakeElement[];
let previousWindow: unknown;
let previousDocument: unknown;

beforeEach(() => {
  previousWindow = (globalThis as { window?: unknown }).window;
  previousDocument = (globalThis as { document?: unknown }).document;
  fakeWindow = new FakeEventTarget();
  createdDocumentElements = [];
  (globalThis as { window?: unknown }).window = fakeWindow;
  (globalThis as { document?: unknown }).document = {
    createElement: () => {
      const el = new FakeElement();
      createdDocumentElements.push(el);
      return el;
    },
    createElementNS: () => {
      const el = new FakeElement();
      createdDocumentElements.push(el);
      return el;
    },
  };
});

afterEach(() => {
  if (previousWindow === undefined) delete (globalThis as { window?: unknown }).window;
  else (globalThis as { window?: unknown }).window = previousWindow;
  if (previousDocument === undefined) delete (globalThis as { document?: unknown }).document;
  else (globalThis as { document?: unknown }).document = previousDocument;
});

describe('LightPanel: отпускание ползунков на window, endActiveOperations и dispose', () => {
  it('ползунок высоты завершается по window pointerup (в фазе захвата) при отпускании вне input', () => {
    const dom = makeFakeLightPanelDom();
    const coord = createOperationCoordinator(createDefaultState());
    const panel = new LightPanel(dom.panel as unknown as HTMLElement, 'primary', coord.getState(), {
      getState: coord.getState,
      onChange: coord.applyChange,
      onSelectLamp: vi.fn(),
      onAddLight: vi.fn(),
      onRemoveLight: vi.fn(),
      onAnimationToggle: vi.fn(),
      onOperationStart: coord.beginContinuous,
      onOperationEnd: coord.endContinuous,
      onClose: vi.fn(),
    });

    expect(fakeWindow.hasListener('pointerup', true)).toBe(true);
    expect(fakeWindow.hasListener('pointercancel', true)).toBe(true);

    dom.height.dispatch('pointerdown', { pointerType: 'mouse', button: 0, pointerId: 11, isPrimary: true });
    expect(coord.activeSources.has('height')).toBe(true);
    expect(coord.canAcceptTabSync()).toBe(false);

    dom.height.value = '20';
    dom.height.dispatch('input');
    dom.height.value = '80';
    dom.height.dispatch('input');
    expect(coord.history.size).toBe(0);

    // Чужой pointerId не должен обрывать активный жест ползунка.
    fakeWindow.dispatch('pointerup', { pointerId: 99 });
    expect(coord.activeSources.has('height')).toBe(true);

    // Указатель отпущен за пределами <input>: событие приходит на window, но не на dom.height.
    fakeWindow.dispatch('pointerup', { pointerId: 11 });
    expect(coord.activeSources.size).toBe(0);
    expect(coord.canAcceptTabSync()).toBe(true);
    expect(coord.history.size).toBe(1);

    // Повторный pointerup на самом input не дублирует onOperationEnd.
    dom.height.dispatch('pointerup', { pointerId: 11 });
    expect(coord.events).toEqual(['start:height', 'end:height']);

    panel.dispose();
  });

  it('ползунок яркости завершается по window pointercancel и не ломает последующую отмену', () => {
    const dom = makeFakeLightPanelDom();
    const coord = createOperationCoordinator(createDefaultState());
    const panel = new LightPanel(dom.panel as unknown as HTMLElement, 'primary', coord.getState(), {
      getState: coord.getState,
      onChange: coord.applyChange,
      onSelectLamp: vi.fn(),
      onAddLight: vi.fn(),
      onRemoveLight: vi.fn(),
      onAnimationToggle: vi.fn(),
      onOperationStart: coord.beginContinuous,
      onOperationEnd: coord.endContinuous,
      onClose: vi.fn(),
    });

    dom.brightness.dispatch('pointerdown', { pointerType: 'touch', pointerId: 21, isPrimary: true });
    dom.brightness.value = '55';
    dom.brightness.dispatch('input');
    expect(coord.activeSources.has('brightness')).toBe(true);

    fakeWindow.dispatch('pointercancel', { pointerId: 22 });
    expect(coord.activeSources.has('brightness')).toBe(true);

    fakeWindow.dispatch('pointercancel', { pointerId: 21 });
    expect(coord.activeSources.size).toBe(0);
    expect(coord.history.size).toBe(1);

    // После освобождения activeSources дискретное изменение снова записывается в Undo.
    dom.brightness.value = '70';
    dom.brightness.dispatch('input');
    expect(coord.history.size).toBe(2);

    panel.dispose();
  });

  it('одновременное касание высоты и яркости разводит pointerId и не мешает друг другу', () => {
    const dom = makeFakeLightPanelDom();
    const coord = createOperationCoordinator(createDefaultState());
    const panel = new LightPanel(dom.panel as unknown as HTMLElement, 'primary', coord.getState(), {
      getState: coord.getState,
      onChange: coord.applyChange,
      onSelectLamp: vi.fn(),
      onAddLight: vi.fn(),
      onRemoveLight: vi.fn(),
      onAnimationToggle: vi.fn(),
      onOperationStart: coord.beginContinuous,
      onOperationEnd: coord.endContinuous,
      onClose: vi.fn(),
    });

    dom.height.dispatch('pointerdown', { pointerType: 'touch', pointerId: 1 });
    dom.brightness.dispatch('pointerdown', { pointerType: 'touch', pointerId: 2 });
    expect([...coord.activeSources]).toEqual(['height', 'brightness']);

    fakeWindow.dispatch('pointerup', { pointerId: 1 });
    expect([...coord.activeSources]).toEqual(['brightness']);

    fakeWindow.dispatch('pointerup', { pointerId: 2 });
    expect(coord.activeSources.size).toBe(0);

    panel.dispose();
  });

  it('endActiveOperations() завершает orbit, height и brightness и сбрасывает флаги для нового жеста', () => {
    const dom = makeFakeLightPanelDom();
    const coord = createOperationCoordinator(createDefaultState());
    const panel = new LightPanel(dom.panel as unknown as HTMLElement, 'primary', coord.getState(), {
      getState: coord.getState,
      onChange: coord.applyChange,
      onSelectLamp: vi.fn(),
      onAddLight: vi.fn(),
      onRemoveLight: vi.fn(),
      onAnimationToggle: vi.fn(),
      onOperationStart: coord.beginContinuous,
      onOperationEnd: coord.endContinuous,
      onClose: vi.fn(),
    });

    dom.orbit.dispatch('pointerdown', {
      pointerType: 'mouse',
      button: 0,
      pointerId: 5,
      clientX: 200,
      clientY: 120,
    });
    dom.height.dispatch('pointerdown', { pointerType: 'touch', pointerId: 6 });
    dom.brightness.dispatch('pointerdown', { pointerType: 'touch', pointerId: 7 });
    dom.height.value = '15';
    dom.height.dispatch('input');
    expect(coord.activeSources.size).toBe(3);
    expect(dom.orbit.hasPointerCapture(5)).toBe(true);

    // Имитация closePanel(): активные операции панели закрываются, активный жест canvas не теряется.
    coord.beginContinuous('canvas');
    panel.endActiveOperations();
    expect([...coord.activeSources]).toEqual(['canvas']);
    expect(dom.orbit.hasPointerCapture(5)).toBe(false);

    // Повторный вызов идемпотентен.
    panel.endActiveOperations();
    expect(coord.events.filter((item) => item === 'end:height')).toHaveLength(1);
    expect(coord.events.filter((item) => item === 'end:brightness')).toHaveLength(1);
    expect(coord.events.filter((item) => item === 'end:orbit')).toHaveLength(1);

    coord.endContinuous('canvas');
    expect(coord.activeSources.size).toBe(0);
    expect(coord.history.size).toBe(1);

    // После endActiveOperations() новые жесты на тех же ползунках снова стартуют.
    dom.height.dispatch('pointerdown', { pointerType: 'mouse', button: 0, pointerId: 8 });
    expect(coord.activeSources.has('height')).toBe(true);
    fakeWindow.dispatch('pointerup', { pointerId: 8 });
    expect(coord.activeSources.size).toBe(0);

    panel.dispose();
  });

  it('dispose() завершает активные операции и снимает все слушатели window и элементов', () => {
    const dom = makeFakeLightPanelDom();
    const coord = createOperationCoordinator(createDefaultState());
    const panel = new LightPanel(dom.panel as unknown as HTMLElement, 'primary', coord.getState(), {
      getState: coord.getState,
      onChange: coord.applyChange,
      onSelectLamp: vi.fn(),
      onAddLight: vi.fn(),
      onRemoveLight: vi.fn(),
      onAnimationToggle: vi.fn(),
      onOperationStart: coord.beginContinuous,
      onOperationEnd: coord.endContinuous,
      onClose: vi.fn(),
    });

    dom.height.dispatch('pointerdown', { pointerType: 'mouse', button: 0, pointerId: 3 });
    expect(coord.activeSources.has('height')).toBe(true);
    expect(fakeWindow.listenerCount()).toBe(3);

    panel.dispose();
    expect(coord.activeSources.size).toBe(0);
    expect(fakeWindow.listenerCount()).toBe(0);
    for (const element of dom.allElements) {
      expect(element.listenerCount()).toBe(0);
    }

    // После dispose новые события не вызывают колбэки.
    dom.height.dispatch('pointerdown', { pointerType: 'mouse', button: 0, pointerId: 4 });
    expect(coord.activeSources.size).toBe(0);
  });
});

describe('AnalysisPanel: отпускание ползунков на window, endActiveOperations и dispose', () => {
  it('threshold и squint завершаются по window pointerup и pointercancel при отпускании вне input', () => {
    const dom = makeFakeAnalysisPanelDom();
    const coord = createOperationCoordinator(createDefaultState());
    const panel = new AnalysisPanel(dom.panel as unknown as HTMLElement, coord.getState(), {
      getState: coord.getState,
      onChange: coord.applyChange,
      onAnnounce: vi.fn(),
      onOperationStart: coord.beginContinuous,
      onOperationEnd: coord.endContinuous,
      onClose: vi.fn(),
    });

    expect(fakeWindow.hasListener('pointerup', true)).toBe(true);
    expect(fakeWindow.hasListener('pointercancel', true)).toBe(true);

    dom.threshold.dispatch('pointerdown', { pointerType: 'mouse', button: 0, pointerId: 31 });
    dom.threshold.value = '68';
    dom.threshold.dispatch('input');
    expect(coord.activeSources.has('threshold')).toBe(true);

    // Чужой pointerId игнорируется.
    fakeWindow.dispatch('pointerup', { pointerId: 999 });
    expect(coord.activeSources.has('threshold')).toBe(true);

    // Отпускание за пределами input -> window pointerup завершает threshold.
    fakeWindow.dispatch('pointerup', { pointerId: 31 });
    expect(coord.activeSources.size).toBe(0);
    expect(coord.history.size).toBe(1);
    expect(coord.canAcceptTabSync()).toBe(true);

    // Ползунок squint обрывается по window pointercancel.
    dom.squint.dispatch('pointerdown', { pointerType: 'touch', pointerId: 32 });
    dom.squint.value = '45';
    dom.squint.dispatch('input');
    expect(coord.activeSources.has('squint')).toBe(true);

    fakeWindow.dispatch('pointercancel', { pointerId: 32 });
    expect(coord.activeSources.size).toBe(0);
    expect(coord.history.size).toBe(2);

    panel.dispose();
  });

  it('endActiveOperations() закрывает активные threshold и squint и очищает состояние при закрытии панели', () => {
    const dom = makeFakeAnalysisPanelDom();
    const coord = createOperationCoordinator(createDefaultState());
    const panel = new AnalysisPanel(dom.panel as unknown as HTMLElement, coord.getState(), {
      getState: coord.getState,
      onChange: coord.applyChange,
      onAnnounce: vi.fn(),
      onOperationStart: coord.beginContinuous,
      onOperationEnd: coord.endContinuous,
      onClose: vi.fn(),
    });

    dom.threshold.dispatch('pointerdown', { pointerType: 'touch', pointerId: 41 });
    dom.squint.dispatch('pointerdown', { pointerType: 'touch', pointerId: 42 });
    dom.squint.value = '30';
    dom.squint.dispatch('input');
    expect([...coord.activeSources]).toEqual(['threshold', 'squint']);

    panel.endActiveOperations();
    expect(coord.activeSources.size).toBe(0);
    expect(coord.history.size).toBe(1);

    // Повторный вызов и последующие события pointerup не дублируют завершение.
    panel.endActiveOperations();
    fakeWindow.dispatch('pointerup', { pointerId: 41 });
    fakeWindow.dispatch('pointerup', { pointerId: 42 });
    expect(coord.events).toEqual(['start:threshold', 'start:squint', 'end:threshold', 'end:squint']);

    // Новое перетаскивание снова работает.
    dom.threshold.dispatch('pointerdown', { pointerType: 'mouse', button: 0, pointerId: 43 });
    expect(coord.activeSources.has('threshold')).toBe(true);
    fakeWindow.dispatch('blur');
    expect(coord.activeSources.size).toBe(0);

    panel.dispose();
  });

  it('dispose() закрывает активные операции и снимает все слушатели window и элементов', () => {
    const dom = makeFakeAnalysisPanelDom();
    const coord = createOperationCoordinator(createDefaultState());
    const panel = new AnalysisPanel(dom.panel as unknown as HTMLElement, coord.getState(), {
      getState: coord.getState,
      onChange: coord.applyChange,
      onAnnounce: vi.fn(),
      onOperationStart: coord.beginContinuous,
      onOperationEnd: coord.endContinuous,
      onClose: vi.fn(),
    });

    dom.squint.dispatch('pointerdown', { pointerType: 'mouse', button: 0, pointerId: 51 });
    expect(coord.activeSources.has('squint')).toBe(true);
    expect(fakeWindow.listenerCount()).toBe(3);

    panel.dispose();
    expect(coord.activeSources.size).toBe(0);
    expect(fakeWindow.listenerCount()).toBe(0);
    for (const element of dom.allElements) {
      expect(element.listenerCount()).toBe(0);
    }

    dom.squint.dispatch('pointerdown', { pointerType: 'mouse', button: 0, pointerId: 52 });
    expect(coord.activeSources.size).toBe(0);
  });
});

describe('ScenePanel: раздельные ключи пикеров, cancel/blur/endAllPickers и dispose', () => {
  function initialEnvState(): SceneState {
    return withSurface(withBackdrop(createDefaultState(), 'plaster'), 'marble');
  }

  it('пикеры backdrop и surface используют раздельные ключи и не мешают друг другу', () => {
    const dom = makeFakeScenePanelDom();
    const coord = createOperationCoordinator(initialEnvState());
    const panel = new ScenePanel(dom.panel as unknown as HTMLElement, coord.getState(), {
      getState: coord.getState,
      onChange: (next) => coord.applyChange(next),
      onOperationStart: coord.beginContinuous,
      onOperationEnd: coord.endContinuous,
      onClose: vi.fn(),
    });

    dom.backdropPicker.value = '#336699';
    dom.backdropPicker.dispatch('input');
    expect([...coord.activeSources]).toEqual(['backdrop-picker']);

    dom.surfacePicker.value = '#663344';
    dom.surfacePicker.dispatch('input');
    expect([...coord.activeSources]).toEqual(['backdrop-picker', 'surface-picker']);

    // Завершение пикера фона не должно сбрасывать активный пикер поверхности.
    dom.backdropPicker.dispatch('change');
    expect([...coord.activeSources]).toEqual(['surface-picker']);
    expect(coord.history.size).toBe(0);

    // После закрытия второго пикера операция фиксируется одним шагом и activeSources пуст.
    dom.surfacePicker.dispatch('change');
    expect(coord.activeSources.size).toBe(0);
    expect(coord.history.size).toBe(1);
    expect(coord.canAcceptTabSync()).toBe(true);

    // Повторные cancel/blur после change не вызывают лишних onOperationEnd.
    dom.backdropPicker.dispatch('blur');
    dom.surfacePicker.dispatch('cancel');
    expect(coord.events).toEqual([
      'start:backdrop-picker',
      'start:surface-picker',
      'end:backdrop-picker',
      'end:surface-picker',
    ]);

    panel.dispose();
  });

  it('закрытие пикера через cancel (Escape в Safari/Chromium) и blur освобождает activeSources', () => {
    const dom = makeFakeScenePanelDom();
    const coord = createOperationCoordinator(initialEnvState());
    const panel = new ScenePanel(dom.panel as unknown as HTMLElement, coord.getState(), {
      getState: coord.getState,
      onChange: (next) => coord.applyChange(next),
      onOperationStart: coord.beginContinuous,
      onOperationEnd: coord.endContinuous,
      onClose: vi.fn(),
    });

    // cancel/blur без предшествующего input не должны генерировать onOperationEnd.
    dom.backdropPicker.dispatch('cancel');
    dom.backdropPicker.dispatch('blur');
    expect(coord.events).toEqual([]);

    // 1. Закрытие по cancel без change.
    dom.backdropPicker.value = '#224466';
    dom.backdropPicker.dispatch('input');
    dom.backdropPicker.value = '#225577';
    dom.backdropPicker.dispatch('input');
    expect(coord.activeSources.has('backdrop-picker')).toBe(true);
    expect(coord.history.size).toBe(0);

    dom.backdropPicker.dispatch('cancel');
    expect(coord.activeSources.size).toBe(0);
    expect(coord.history.size).toBe(1);

    // 2. Закрытие по blur без change/cancel (характерно для Safari).
    dom.surfacePicker.value = '#774422';
    dom.surfacePicker.dispatch('input');
    expect(coord.activeSources.has('surface-picker')).toBe(true);

    dom.surfacePicker.dispatch('blur');
    expect(coord.activeSources.size).toBe(0);
    expect(coord.history.size).toBe(2);

    // После освобождения пикера дискретные действия и синхронизация вкладок снова работают.
    expect(coord.canAcceptTabSync()).toBe(true);

    panel.dispose();
  });

  it('endAllPickers(), window blur и переключение вкладки закрывают незавершённые пикеры', () => {
    const dom = makeFakeScenePanelDom();
    const coord = createOperationCoordinator(initialEnvState());
    const panel = new ScenePanel(dom.panel as unknown as HTMLElement, coord.getState(), {
      getState: coord.getState,
      onChange: (next) => coord.applyChange(next),
      onOperationStart: coord.beginContinuous,
      onOperationEnd: coord.endContinuous,
      onClose: vi.fn(),
    });

    // endAllPickers() закрывает оба пикера сразу.
    dom.backdropPicker.value = '#112233';
    dom.backdropPicker.dispatch('input');
    dom.surfacePicker.value = '#332211';
    dom.surfacePicker.dispatch('input');
    expect(coord.activeSources.size).toBe(2);

    panel.endAllPickers();
    expect(coord.activeSources.size).toBe(0);
    expect(coord.history.size).toBe(1);

    // window blur также завершает открытый пикер.
    dom.backdropPicker.value = '#445566';
    dom.backdropPicker.dispatch('input');
    expect(coord.activeSources.has('backdrop-picker')).toBe(true);
    fakeWindow.dispatch('blur');
    expect(coord.activeSources.size).toBe(0);
    expect(coord.history.size).toBe(2);

    // Переключение вкладки скрывает панель с пикером и закрывает его операцию.
    panel.setTab('backdrop');
    dom.backdropPicker.value = '#556677';
    dom.backdropPicker.dispatch('input');
    expect(coord.activeSources.has('backdrop-picker')).toBe(true);
    panel.setTab('surface');
    expect(coord.activeSources.size).toBe(0);
    expect(coord.history.size).toBe(3);

    panel.dispose();
  });

  it('dispose() завершает активные пикеры и снимает все слушатели window и элементов', () => {
    const dom = makeFakeScenePanelDom();
    const coord = createOperationCoordinator(initialEnvState());
    const panel = new ScenePanel(dom.panel as unknown as HTMLElement, coord.getState(), {
      getState: coord.getState,
      onChange: (next) => coord.applyChange(next),
      onOperationStart: coord.beginContinuous,
      onOperationEnd: coord.endContinuous,
      onClose: vi.fn(),
    });

    dom.backdropPicker.value = '#123456';
    dom.backdropPicker.dispatch('input');
    dom.surfacePicker.value = '#654321';
    dom.surfacePicker.dispatch('input');
    expect(coord.activeSources.size).toBe(2);
    expect(fakeWindow.listenerCount()).toBe(1);

    panel.dispose();
    expect(coord.activeSources.size).toBe(0);
    expect(fakeWindow.listenerCount()).toBe(0);
    for (const element of [...dom.allElements, ...createdDocumentElements]) {
      expect(element.listenerCount()).toBe(0);
    }

    // После dispose события пикеров не стартуют операции.
    dom.backdropPicker.value = '#abcdef';
    dom.backdropPicker.dispatch('input');
    expect(coord.activeSources.size).toBe(0);
  });
});
