import { describe, expect, it, vi } from 'vitest';
import {
  COMPOSITION_READOUT_IDLE,
  COMPOSITION_READOUT_PICKER,
  COMPOSITION_READOUT_SIGHTING,
  CompositionPanel,
  shouldForwardOverlayWheel,
  type CompositionTab,
  type CompositionTool,
} from '../src/compositionPanel';
import { attachSceneGestures } from '../src/gestures';
import { SceneHistory, ToolUndoStack, isUndoAvailable, sceneValuesEqual } from '../src/history';
import { nextAzimuth } from '../src/lightAnimation';
import {
  createDefaultState,
  withAzimuth,
  withCompositionFrame,
  withCompositionGuide,
  withCompositionSilhouette,
  withLightIntensity,
  withRotation,
  withSubject,
  withZoomFactor,
  type SceneState,
} from '../src/state';

/* ------------------------------------------------------------------ */
/* #33: Политика временной отмены замеров визира и проб пипетки        */
/* ------------------------------------------------------------------ */

interface FakeSighting {
  readonly id: string;
  readonly label: string;
}

interface FakePicker {
  readonly id: string;
  readonly hex: string;
}

interface ToolSnapshot {
  readonly sighting: FakeSighting | null;
  readonly picker: FakePicker | null;
}

/**
 * Точная модель протокола `history` + `toolUndoStack` + `undoLast` + `onTabChange` из main.ts.
 * Проверяет все сценарии #33, #34 и #35 без зависимости от WebGL.
 */
function createUndoCoordinator(initial: SceneState = createDefaultState()) {
  let state = initial;
  const history = new SceneHistory();
  const toolUndoStack = new ToolUndoStack<ToolSnapshot>();
  let activeTool: CompositionTool = null;
  let sighting: FakeSighting | null = null;
  let picker: FakePicker | null = null;
  let readout = COMPOSITION_READOUT_IDLE;
  let lightAnimation: { moved: boolean } | null = null;
  let operationBase: SceneState | null = null;
  let undoButtonDisabled = true;
  let uiSyncCalls = 0;

  const hasActiveLightAnimationDelta = (): boolean =>
    lightAnimation !== null &&
    lightAnimation.moved &&
    operationBase !== null &&
    !sceneValuesEqual(state, operationBase);

  const canUndoNow = (): boolean =>
    isUndoAvailable({
      historyCanUndo: history.canUndo,
      hasActiveLightAnimationDelta: hasActiveLightAnimationDelta(),
    });

  const syncUndoUi = (): void => {
    undoButtonDisabled = !canUndoNow();
    uiSyncCalls += 1;
  };

  const setPrompt = (tool: CompositionTool): void => {
    readout =
      tool === 'sighting'
        ? COMPOSITION_READOUT_SIGHTING
        : tool === 'picker'
          ? COMPOSITION_READOUT_PICKER
          : COMPOSITION_READOUT_IDLE;
  };

  const clearTransients = (): void => {
    sighting = null;
    picker = null;
    toolUndoStack.clear();
    readout = COMPOSITION_READOUT_IDLE;
  };

  const commitScene = (next: SceneState): boolean => {
    const before = state;
    state = next;
    const added = history.commit(before, state);
    if (added) {
      toolUndoStack.clear();
      syncUndoUi();
    }
    return added;
  };

  const setTool = (tool: CompositionTool): void => {
    const previous = activeTool;
    activeTool = tool;
    if (tool !== previous && tool !== null) {
      sighting = null;
      picker = null;
      toolUndoStack.clear();
      setPrompt(tool);
    }
  };

  const completeSighting = (next: FakeSighting | null): void => {
    if (!next) return; // незавершённый/слишком короткий жест — 0 шагов
    if (history.canUndo) {
      toolUndoStack.push({ sighting, picker });
    }
    sighting = next;
    readout = next.label;
  };

  const completePicker = (next: FakePicker): void => {
    if (history.canUndo) {
      toolUndoStack.push({ sighting, picker });
    }
    picker = next;
    readout = next.hex;
  };

  const startLightAnimation = (): void => {
    if (lightAnimation) return;
    operationBase = state;
    lightAnimation = { moved: false };
  };

  const tickLightAnimation = (dtMs: number): void => {
    if (!lightAnimation) return;
    const next = withAzimuth(state, nextAzimuth(state.azimuth, dtMs), 'primary');
    if (next === state) return;
    state = next;
    lightAnimation.moved = true;
    if (undoButtonDisabled && canUndoNow()) {
      syncUndoUi();
    }
  };

  const stopLightAnimation = (): void => {
    if (!lightAnimation) return;
    lightAnimation = null;
    const base = operationBase;
    operationBase = null;
    if (base && history.commit(base, state)) {
      toolUndoStack.clear();
    }
    syncUndoUi();
  };

  const switchTab = (tab: CompositionTab): void => {
    if (tab !== 'composition') {
      activeTool = null;
      clearTransients();
    }
  };

  const undo = (): 'tool' | 'scene' | 'noop' => {
    if (lightAnimation) stopLightAnimation();
    if (history.canUndo && toolUndoStack.canUndo) {
      const snap = toolUndoStack.pop();
      if (snap) {
        sighting = snap.sighting;
        picker = snap.picker;
        if (sighting) readout = sighting.label;
        else if (picker) readout = picker.hex;
        else setPrompt(activeTool);
        syncUndoUi();
        return 'tool';
      }
    }
    const previous = history.undo(state);
    if (!previous) {
      syncUndoUi();
      return 'noop';
    }
    state = previous;
    clearTransients();
    if (activeTool !== null) setPrompt(activeTool);
    syncUndoUi();
    return 'scene';
  };

  return {
    getState: () => state,
    getTool: () => activeTool,
    getSighting: () => sighting,
    getPicker: () => picker,
    getReadout: () => readout,
    isUndoDisabled: () => undoButtonDisabled,
    isAnimating: () => lightAnimation !== null,
    getUiSyncCalls: () => uiSyncCalls,
    history,
    toolUndoStack,
    commitScene,
    setTool,
    completeSighting,
    completePicker,
    startLightAnimation,
    tickLightAnimation,
    stopLightAnimation,
    switchTab,
    undo,
  };
}

describe('ToolUndoStack и isUndoAvailable (#33, #34)', () => {
  it('ToolUndoStack хранит снимки в порядке LIFO, соблюдает предел и валидирует ёмкость', () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => new ToolUndoStack(bad)).toThrow(RangeError);
    }
    const stack = new ToolUndoStack<number>(2);
    expect(stack.size).toBe(0);
    expect(stack.canUndo).toBe(false);
    expect(stack.peek()).toBeUndefined();
    expect(stack.capacity).toBe(2);

    stack.push(1);
    stack.push(2);
    stack.push(3);
    expect(stack.size).toBe(2);
    expect(stack.canUndo).toBe(true);
    expect(stack.peek()).toBe(3);
    expect(stack.pop()).toBe(3);
    expect(stack.pop()).toBe(2);
    expect(stack.pop()).toBeUndefined();
    expect(stack.canUndo).toBe(false);

    stack.push(42);
    stack.clear();
    expect(stack.size).toBe(0);
  });

  it('isUndoAvailable: пустая история и нет сдвига анимации → false; сдвиг анимации → true (#34)', () => {
    expect(isUndoAvailable({ historyCanUndo: false, hasActiveLightAnimationDelta: false })).toBe(false);
    expect(isUndoAvailable({ historyCanUndo: false, hasActiveLightAnimationDelta: true })).toBe(true);
    expect(isUndoAvailable({ historyCanUndo: true, hasActiveLightAnimationDelta: false })).toBe(true);
    expect(isUndoAvailable({ historyCanUndo: true, hasActiveLightAnimationDelta: true })).toBe(true);
  });
});

describe('#33: Отмена после «Визира»/«Пипетки» не откатывает сцену, а отмена сцены чистит оверлей', () => {
  it('сценарий #33: поворот → свет → зум → визир ×2 → Отменить ×3 снимает замеры, не трогая сцену, затем откатывает зум', () => {
    const c = createUndoCoordinator();
    const start = c.getState();

    // Поворот, яркость, два масштабирования
    c.commitScene(withRotation(c.getState(), 57.6, 6));
    const afterRotate = c.getState();
    c.commitScene(withLightIntensity(c.getState(), 'primary', 55));
    const afterLight = c.getState();
    c.commitScene(withZoomFactor(c.getState(), 1.4));
    const afterZoom1 = c.getState();
    c.commitScene(withZoomFactor(c.getState(), 1.9 / 1.4));
    const afterZoom2 = c.getState();
    expect(c.history.size).toBe(4);
    expect(c.isUndoDisabled()).toBe(false);

    // Включаем «Визир» и делаем два последовательных замера
    c.setTool('sighting');
    c.completeSighting({ id: 'm1', label: '51° к вертикали · 51% высоты · 1,23:1' });
    c.completeSighting({ id: 'm2', label: '31° к вертикали · 40% высоты · 0,61:1' });
    expect(c.toolUndoStack.size).toBe(2);
    expect(c.history.size).toBe(4);

    // Отмена #1: откатывает только замер #2 обратно к замеру #1; сцена не тронута!
    expect(c.undo()).toBe('tool');
    expect(c.getSighting()?.id).toBe('m1');
    expect(c.getReadout()).toBe('51° к вертикали · 51% высоты · 1,23:1');
    expect(sceneValuesEqual(c.getState(), afterZoom2)).toBe(true);
    expect(c.history.size).toBe(4);

    // Отмена #2: убирает замер #1 и возвращает подсказку визира; сцена по-прежнему цела!
    expect(c.undo()).toBe('tool');
    expect(c.getSighting()).toBeNull();
    expect(c.getReadout()).toBe(COMPOSITION_READOUT_SIGHTING);
    expect(sceneValuesEqual(c.getState(), afterZoom2)).toBe(true);
    expect(c.history.size).toBe(4);

    // Отмена #3: теперь откатывает последний шаг сцены (zoom2 → zoom1), без устаревшей линии!
    expect(c.undo()).toBe('scene');
    expect(sceneValuesEqual(c.getState(), afterZoom1)).toBe(true);
    expect(c.getSighting()).toBeNull();
    expect(c.getReadout()).toBe(COMPOSITION_READOUT_SIGHTING);

    // Дальнейшие отмены возвращают zoom1, яркость и поворот
    expect(c.undo()).toBe('scene');
    expect(sceneValuesEqual(c.getState(), afterLight)).toBe(true);
    expect(c.undo()).toBe('scene');
    expect(sceneValuesEqual(c.getState(), afterRotate)).toBe(true);
    expect(c.undo()).toBe('scene');
    expect(sceneValuesEqual(c.getState(), start)).toBe(true);
    expect(c.isUndoDisabled()).toBe(true);
  });

  it('пипетка: поворот → проба #1 → проба #2 → Отменить откатывает пробы, сохраняя поворот', () => {
    const c = createUndoCoordinator();
    c.commitScene(withRotation(c.getState(), 35, 0));
    const rotated = c.getState();

    c.setTool('picker');
    c.completePicker({ id: 'p1', hex: '#5f5b54' });
    c.completePicker({ id: 'p2', hex: '#9c9ea0' });

    expect(c.undo()).toBe('tool');
    expect(c.getPicker()?.hex).toBe('#5f5b54');
    expect(c.getReadout()).toBe('#5f5b54');
    expect(sceneValuesEqual(c.getState(), rotated)).toBe(true);

    expect(c.undo()).toBe('tool');
    expect(c.getPicker()).toBeNull();
    expect(c.getReadout()).toBe(COMPOSITION_READOUT_PICKER);
    expect(sceneValuesEqual(c.getState(), rotated)).toBe(true);

    expect(c.undo()).toBe('scene');
    expect(c.getState().yaw).toBe(createDefaultState().yaw);
    expect(c.getPicker()).toBeNull();
  });

  it('чистая страница без истории: визир и пипетка оставляют кнопку disabled и не создают шагов (#33 / E2E 23.4)', () => {
    const c = createUndoCoordinator();
    expect(c.isUndoDisabled()).toBe(true);

    c.setTool('sighting');
    c.completeSighting({ id: 'm1', label: '45°' });
    expect(c.isUndoDisabled()).toBe(true);
    expect(c.history.size).toBe(0);
    expect(c.toolUndoStack.size).toBe(0);
    expect(c.undo()).toBe('noop');
  });

  it('переключение инструментов без замеров и незавершённый жест создают 0 шагов (E2E 23.7)', () => {
    const c = createUndoCoordinator();
    c.commitScene(withCompositionGuide(c.getState(), 'thirds'));
    c.commitScene(withCompositionFrame(c.getState(), '2:3'));
    c.commitScene(withCompositionSilhouette(c.getState(), true));

    c.switchTab('tone');
    c.switchTab('composition');
    c.setTool('sighting');
    c.completeSighting(null); // незавершённый жест
    c.setTool('picker');
    c.setTool(null);

    expect(c.toolUndoStack.size).toBe(0);
    expect(c.undo()).toBe('scene');
    expect(c.getState().composition).toEqual({ guide: 'thirds', frame: '2:3', silhouette: false });
  });

  it('новое изменение сцены после замера сбрасывает стек инструмента, а его Undo очищает устаревший оверлей (E2E 24.2)', () => {
    const c = createUndoCoordinator();
    c.commitScene(withSubject(c.getState(), 'david'));
    c.setTool('sighting');
    c.completeSighting({ id: 'm1', label: '48°' });
    expect(c.toolUndoStack.size).toBe(1);

    // Например, двухпальцевый сдвиг кадра или выбор направляющих поверх визира
    c.commitScene(withZoomFactor(c.getState(), 1.5));
    expect(c.toolUndoStack.size).toBe(0);

    // Одно Undo откатывает именно зум (не замер) и очищает устаревшую линию поверх изменившегося кадра
    expect(c.undo()).toBe('scene');
    expect(c.getState().zoom).toBe(1);
    expect(c.getState().subject).toBe('david');
    expect(c.getSighting()).toBeNull();
    expect(c.getReadout()).toBe(COMPOSITION_READOUT_SIGHTING);
  });

  it('выключение «Визира» сохраняет замер на экране, и «Отменить» убирает замер без отката сцены', () => {
    const c = createUndoCoordinator();
    c.commitScene(withRotation(c.getState(), 40, 0));
    const rotated = c.getState();

    c.setTool('sighting');
    c.completeSighting({ id: 'm1', label: '42°' });
    c.setTool(null); // кнопка «Визир» отжата, замер остаётся на экране
    expect(c.getSighting()?.id).toBe('m1');

    expect(c.undo()).toBe('tool');
    expect(c.getSighting()).toBeNull();
    expect(c.getReadout()).toBe(COMPOSITION_READOUT_IDLE);
    expect(sceneValuesEqual(c.getState(), rotated)).toBe(true);
  });
});

describe('#34: Кнопка «Отменить» во время анимации света при пустой и непустой истории', () => {
  it('при пустой истории первый тик анимации включает «Отменить» один раз, а нажатие возвращает 322° и отключает кнопку', () => {
    const c = createUndoCoordinator();
    expect(c.isUndoDisabled()).toBe(true);
    expect(c.getState().azimuth).toBe(322);

    c.startLightAnimation();
    // До первого тика сцена ещё не изменилась
    expect(c.isUndoDisabled()).toBe(true);

    // Первый тик сдвигает азимут и один раз обновляет кнопку
    c.tickLightAnimation(100);
    expect(c.getState().azimuth).not.toBe(322);
    expect(c.isUndoDisabled()).toBe(false);
    const syncsAfterFirstTick = c.getUiSyncCalls();

    // Следующие 60 тиков не делают лишних записей в DOM кнопки
    for (let i = 0; i < 60; i += 1) c.tickLightAnimation(16.67);
    expect(c.getUiSyncCalls()).toBe(syncsAfterFirstTick);
    expect(c.isUndoDisabled()).toBe(false);

    // Нажатие «Отменить» останавливает анимацию, возвращает 322° и снова отключает кнопку
    expect(c.undo()).toBe('scene');
    expect(c.isAnimating()).toBe(false);
    expect(c.getState().azimuth).toBe(322);
    expect(c.isUndoDisabled()).toBe(true);
  });

  it('при непустой истории отмена во время анимации возвращает только азимут, сохраняя предыдущий шаг', () => {
    const c = createUndoCoordinator();
    c.commitScene(withRotation(c.getState(), 25, 0));
    const rotated = c.getState();

    c.startLightAnimation();
    c.tickLightAnimation(200);
    expect(c.getState().azimuth).not.toBe(322);

    expect(c.undo()).toBe('scene');
    expect(c.isAnimating()).toBe(false);
    expect(c.getState().azimuth).toBe(322);
    expect(c.getState().yaw).toBe(rotated.yaw);
    expect(c.isUndoDisabled()).toBe(false);
    expect(c.history.size).toBe(1);
  });
});

/* ------------------------------------------------------------------ */
/* #35: Переключение вкладки «Композиция» → «Тон» → «Композиция»       */
/* ------------------------------------------------------------------ */

class FakeElement {
  hidden = false;
  disabled = false;
  tabIndex = 0;
  textContent = '';
  readonly dataset: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly classes = new Set<string>();
  readonly listeners = new Map<string, Array<(event: unknown) => void>>();
  readonly styleProps = new Map<string, string>();
  readonly style = {
    setProperty: (name: string, value: string) => {
      this.styleProps.set(name, value);
    },
    removeProperty: (name: string) => {
      this.styleProps.delete(name);
    },
  };
  readonly classList = {
    toggle: (name: string, force?: boolean) => {
      const next = force ?? !this.classes.has(name);
      if (next) this.classes.add(name);
      else this.classes.delete(name);
      return next;
    },
    contains: (name: string) => this.classes.has(name),
  };
  private readonly selectorMap = new Map<string, FakeElement>();
  private readonly selectorAllMap = new Map<string, FakeElement[]>();

  register(selector: string, el: FakeElement): FakeElement {
    this.selectorMap.set(selector, el);
    return el;
  }

  registerAll(selector: string, els: FakeElement[]): void {
    this.selectorAllMap.set(selector, els);
  }

  querySelector<T>(selector: string): T | null {
    return (this.selectorMap.get(selector) ?? null) as unknown as T | null;
  }

  querySelectorAll<T>(selector: string): T[] {
    return (this.selectorAllMap.get(selector) ?? []) as unknown as T[];
  }

  addEventListener(type: string, handler: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(handler);
    this.listeners.set(type, list);
  }

  click(): void {
    for (const handler of this.listeners.get('click') ?? []) handler({});
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  focus(): void {}
}

function makeCompositionPanelFixture() {
  const root = new FakeElement();
  const tabTone = new FakeElement();
  tabTone.dataset.analysisTab = 'tone';
  const tabComp = new FakeElement();
  tabComp.dataset.analysisTab = 'composition';
  root.registerAll('[data-analysis-tab]', [tabTone, tabComp]);

  const panelTone = root.register('#analysis-tabpanel-tone', new FakeElement());
  const panelComp = root.register('#analysis-tabpanel-composition', new FakeElement());

  const guides = ['none', 'thirds', 'golden', 'diagonals', 'grid'].map((id) => {
    const btn = new FakeElement();
    btn.dataset.compositionGuide = id;
    return btn;
  });
  root.registerAll('[data-composition-guide]', guides);

  const frames = ['free', '1:1', '4:5', '2:3', '3:4', '16:9'].map((id) => {
    const btn = new FakeElement();
    btn.dataset.compositionFrame = id;
    return btn;
  });
  root.registerAll('[data-composition-frame]', frames);

  const sighting = root.register('#composition-sighting', new FakeElement());
  const snap = root.register('#composition-snap', new FakeElement());
  const picker = root.register('#composition-picker', new FakeElement());
  const silhouette = root.register('#composition-silhouette', new FakeElement());
  const reset = root.register('#composition-reset', new FakeElement());
  const center = root.register('#composition-center', new FakeElement());
  const zoomReset = root.register('#composition-zoom-reset', new FakeElement());
  const readout = root.register('#composition-readout', new FakeElement());

  return {
    root,
    tabTone,
    tabComp,
    panelTone,
    panelComp,
    sighting,
    snap,
    picker,
    silhouette,
    reset,
    center,
    zoomReset,
    readout,
  };
}

describe('#35: Переключение вкладок «Композиция» → «Тон» → «Композиция» очищает следы инструментов', () => {
  it('снимает активный «Визир» и «Пипетку», очищает замер/пробу/readout/--sample-color и не трогает state.composition/историю', () => {
    const dom = makeCompositionPanelFixture();
    const history = new SceneHistory();
    let state = withCompositionGuide(withCompositionFrame(createDefaultState(), '4:5'), 'thirds');
    let activeTool: CompositionTool = null;
    let sightingResult: string | null = null;
    let pickerSample: string | null = null;
    const onChangeSpy = vi.fn((next: SceneState) => {
      history.commit(state, next);
      state = next;
    });

    const panel = new CompositionPanel(dom.root as unknown as HTMLElement, state, {
      getState: () => state,
      onChange: onChangeSpy,
      onAnnounce: vi.fn(),
      onToolChange: (tool) => {
        activeTool = tool;
      },
      onResetTools: vi.fn(),
      onTabChange: (tab) => {
        if (tab !== 'composition') {
          sightingResult = null;
          pickerSample = null;
          panel.setReadout(COMPOSITION_READOUT_IDLE, { kind: 'idle' });
        }
      },
    });

    // Сценарий 1: «Визир» с магнитом + завершённый замер → «Тон» → «Композиция»
    dom.tabComp.click();
    dom.snap.click();
    dom.sighting.click();
    expect(activeTool).toBe('sighting');
    expect(dom.sighting.getAttribute('aria-pressed')).toBe('true');

    sightingResult = '46° к вертикали · 41% высоты · 1,05:1';
    panel.setReadout(sightingResult, {
      kind: 'sighting',
      snap: 'true',
      snapSource: 'magnet',
      axis: 'horizontal',
    });

    dom.tabTone.click();
    expect(activeTool).toBeNull();
    expect(sightingResult).toBeNull();
    expect(dom.root.dataset.compositionTool).toBe('none');
    expect(dom.sighting.getAttribute('aria-pressed')).toBe('false');
    expect(dom.readout.textContent).toBe(COMPOSITION_READOUT_IDLE);
    expect(dom.readout.dataset).toEqual({ kind: 'idle' });

    dom.tabComp.click();
    expect(activeTool).toBeNull();
    expect(dom.root.dataset.compositionTool).toBe('none');
    expect(dom.sighting.getAttribute('aria-pressed')).toBe('false');
    expect(dom.readout.textContent).toBe(COMPOSITION_READOUT_IDLE);
    expect(dom.readout.dataset).toEqual({ kind: 'idle' });

    // Сценарий 2: «Пипетка» + проба (с CSS-переменной --sample-color) → «Тон» → «Композиция»
    dom.picker.click();
    expect(activeTool).toBe('picker');
    pickerSample = '#9c9ea0';
    panel.setReadout('#9c9ea0 · светлота 62%', {
      kind: 'picker',
      hex: '#9c9ea0',
      color: '#9c9ea0',
    });
    expect(dom.readout.styleProps.get('--sample-color')).toBe('#9c9ea0');

    dom.tabTone.click();
    dom.tabComp.click();
    expect(activeTool).toBeNull();
    expect(pickerSample).toBeNull();
    expect(dom.picker.getAttribute('aria-pressed')).toBe('false');
    expect(dom.readout.textContent).toBe(COMPOSITION_READOUT_IDLE);
    expect(dom.readout.styleProps.has('--sample-color')).toBe(false);

    // Переключение вкладок не создало ни одного шага истории и не изменило state.composition
    expect(onChangeSpy).not.toHaveBeenCalled();
    expect(history.size).toBe(0);
    expect(state.composition).toEqual({ guide: 'thirds', frame: '4:5', silhouette: false });
  });
});

/* ------------------------------------------------------------------ */
/* #23: Колесо над оверлеем и edge-case 3-го пальца в sightingHandoff  */
/* ------------------------------------------------------------------ */

describe('#23: колесо над оверлеем и 3-й палец в sightingHandoff', () => {
  it('shouldForwardOverlayWheel пропускает колесо для «Визира»/«Пипетки», кроме активного черновика и заблокированных режимов', () => {
    const base = {
      activeTool: 'sighting' as CompositionTool,
      ready: true,
      fatalShown: false,
      drawingActive: false,
      modalOpen: false,
      hasSightingDraft: false,
    };
    expect(shouldForwardOverlayWheel(base)).toBe(true);
    expect(shouldForwardOverlayWheel({ ...base, activeTool: 'picker' })).toBe(true);
    expect(shouldForwardOverlayWheel({ ...base, hasSightingDraft: true })).toBe(false);
    expect(shouldForwardOverlayWheel({ ...base, activeTool: null })).toBe(false);
    expect(shouldForwardOverlayWheel({ ...base, ready: false })).toBe(false);
    expect(shouldForwardOverlayWheel({ ...base, fatalShown: true })).toBe(false);
    expect(shouldForwardOverlayWheel({ ...base, drawingActive: true })).toBe(false);
    expect(shouldForwardOverlayWheel({ ...base, modalOpen: true })).toBe(false);
  });

  it('3-й палец во время sightingHandoff удерживает хендоф до полного onGestureEnd (пока не подняты все 3 пальца)', () => {
    const canvasListeners = new Map<string, Array<(event: unknown) => void>>();
    const windowListeners = new Map<string, Array<(event: unknown) => void>>();
    const docListeners = new Map<string, Array<(event: unknown) => void>>();

    const register = (
      map: Map<string, Array<(event: unknown) => void>>,
      type: string,
      fn: (event: unknown) => void,
    ) => {
      const list = map.get(type) ?? [];
      list.push(fn);
      map.set(type, list);
    };
    const remove = (
      map: Map<string, Array<(event: unknown) => void>>,
      type: string,
      fn: (event: unknown) => void,
    ) => {
      const list = map.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    };
    const emit = (
      map: Map<string, Array<(event: unknown) => void>>,
      type: string,
      event: unknown,
    ) => {
      for (const fn of [...(map.get(type) ?? [])]) fn(event);
    };

    const captured = new Set<number>();
    const fakeCanvas = {
      addEventListener: (type: string, fn: (event: unknown) => void) => register(canvasListeners, type, fn),
      removeEventListener: (type: string, fn: (event: unknown) => void) => remove(canvasListeners, type, fn),
      setPointerCapture: (id: number) => captured.add(id),
      hasPointerCapture: (id: number) => captured.has(id),
      releasePointerCapture: (id: number) => captured.delete(id),
    };

    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevDocument = (globalThis as { document?: unknown }).document;
    const prevRaf = (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
    const prevCancelRaf = (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;

    (globalThis as { window?: unknown }).window = {
      addEventListener: (type: string, fn: (event: unknown) => void) => register(windowListeners, type, fn),
      removeEventListener: (type: string, fn: (event: unknown) => void) => remove(windowListeners, type, fn),
    };
    (globalThis as { document?: unknown }).document = {
      visibilityState: 'visible',
      addEventListener: (type: string, fn: (event: unknown) => void) => register(docListeners, type, fn),
      removeEventListener: (type: string, fn: (event: unknown) => void) => remove(docListeners, type, fn),
    };
    (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = () => 1;
    (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame = () => {};

    try {
      let sightingHandoff = false;
      let gestureStarts = 0;
      let gestureEnds = 0;

      const gestures = attachSceneGestures(fakeCanvas as unknown as HTMLCanvasElement, {
        onRotate: vi.fn(),
        onPinch: vi.fn(),
        onPan: vi.fn(),
        onWheelZoom: vi.fn(),
        onGestureStart: () => {
          gestureStarts += 1;
        },
        onGestureEnd: () => {
          gestureEnds += 1;
          sightingHandoff = false;
        },
      });

      // Хендоф 2 пальцев (id 1 и id 2) в GestureTracker
      expect(gestures.adoptPointer(1, 100, 120)).toBe(true);
      expect(gestures.adoptPointer(2, 220, 120)).toBe(true);
      sightingHandoff = true;
      expect(gestureStarts).toBe(1);
      expect(gestureEnds).toBe(0);

      // Во время хендофа касается 3-й палец (id 3) прямо на canvas
      emit(canvasListeners, 'pointerdown', {
        pointerId: 3,
        pointerType: 'touch',
        button: 0,
        clientX: 300,
        clientY: 200,
        isPrimary: false,
        target: fakeCanvas,
        preventDefault: vi.fn(),
      });

      // Первые два пальца отпущены — но 3-й ещё на экране: хендоф НЕ должен завершиться!
      emit(canvasListeners, 'pointerup', {
        pointerId: 1,
        clientX: 100,
        clientY: 120,
        target: fakeCanvas,
      });
      emit(canvasListeners, 'pointerup', {
        pointerId: 2,
        clientX: 220,
        clientY: 120,
        target: fakeCanvas,
      });
      expect(sightingHandoff).toBe(true);
      expect(gestureEnds).toBe(0);

      // Отпускаем 3-й палец — только теперь onGestureEnd завершает жест и снимает хендоф!
      emit(canvasListeners, 'pointerup', {
        pointerId: 3,
        clientX: 300,
        clientY: 200,
        target: fakeCanvas,
      });
      expect(sightingHandoff).toBe(false);
      expect(gestureEnds).toBe(1);

      gestures.dispose();
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
      (globalThis as { document?: unknown }).document = prevDocument;
      (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = prevRaf;
      (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame = prevCancelRaf;
    }
  });
});
