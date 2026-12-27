import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ANIMATION_SPEED_DEG_PER_SEC,
  MAX_TICK_MS,
  nextAzimuth,
} from '../src/lightAnimation';
import { SceneHistory, isUndoAvailable, sceneValuesEqual } from '../src/history';
import { LightPanel } from '../src/light';
import {
  createDefaultState,
  withAddedSecondLight,
  withAddedThirdLight,
  withAzimuth,
  withRotation,
  withZoomFactor,
  type LampSlot,
  type SceneState,
} from '../src/state';

describe('анимация света: шаг азимута', () => {
  it('скорость — 15°/с: полный круг за 24 секунды, шаг кадра ограничен 250 мс', () => {
    expect(ANIMATION_SPEED_DEG_PER_SEC).toBe(15);
    expect(MAX_TICK_MS).toBe(250);
    expect(360 / ANIMATION_SPEED_DEG_PER_SEC).toBe(24);
  });

  it('кадр 250 мс даёт +3,75°, а секунда и десять секунд упираются в тот же предел', () => {
    expect(nextAzimuth(10, 250)).toBeCloseTo(13.75, 9);
    expect(nextAzimuth(10, 1000)).toBeCloseTo(13.75, 9);
    expect(nextAzimuth(10, 10_000)).toBeCloseTo(13.75, 9);
    expect(nextAzimuth(10, 10_000)).toBe(nextAzimuth(10, MAX_TICK_MS));
    expect(nextAzimuth(322, 250)).toBeCloseTo(325.75, 9);
  });

  it('за 1000 мс мелкими кадрами (60 fps) набегает 15°', () => {
    let azimuth = 322;
    for (let i = 0; i < 60; i += 1) azimuth = nextAzimuth(azimuth, 1000 / 60);
    expect(azimuth).toBeCloseTo(337, 9);
    // обычный кадр 60 fps — +0,25°.
    expect(nextAzimuth(100, 1000 / 60) - 100).toBeCloseTo(0.25, 9);
  });

  it('350° и 250 мс дают 353,75°, а 357° и 250 мс заворачиваются в 0,75°', () => {
    expect(nextAzimuth(350, 250)).toBeCloseTo(353.75, 9);
    expect(nextAzimuth(357, 250)).toBeCloseTo(0.75, 9);
    expect(nextAzimuth(359, 250)).toBeCloseTo(2.75, 9);
  });

  it('нулевой, отрицательный и нечисловой dt не двигают лампу', () => {
    for (const dt of [0, -16, -1e9, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(nextAzimuth(322, dt)).toBe(322);
    }
  });

  it('120 кадров по 200 мс (24 с) проходят полный круг и возвращают исходный азимут', () => {
    let azimuth = 0;
    for (let i = 0; i < 120; i += 1) azimuth = nextAzimuth(azimuth, 200);
    expect(azimuth).toBeCloseTo(0, 6);
    // 60 fps в течение 24 секунд — тоже полный круг из характерной точки 322°.
    let second = 322;
    for (let i = 0; i < 24 * 60; i += 1) second = nextAzimuth(second, 1000 / 60);
    expect(second).toBeCloseTo(322, 6);
  });

  it('результат всегда в [0, 360), даже если исходный азимут вне диапазона', () => {
    expect(nextAzimuth(-5, 1000)).toBeCloseTo(358.75, 9);
    expect(nextAzimuth(725, 1000)).toBeCloseTo(8.75, 9);
    expect(nextAzimuth(360, 0)).toBe(0);
  });
});

class FakeDomElement {
  hidden = false;
  textContent = '';
  value = '';
  readonly dataset: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly style = {
    fill: '',
    opacity: '',
    props: new Map<string, string>(),
    setProperty(name: string, value: string) {
      this.props.set(name, value);
    },
  };
  private readonly selectorMap = new Map<string, FakeDomElement>();
  private readonly selectorAllMap = new Map<string, FakeDomElement[]>();

  get valueAsNumber(): number {
    return Number(this.value);
  }

  register(selector: string, el: FakeDomElement): FakeDomElement {
    this.selectorMap.set(selector, el);
    return el;
  }

  registerAll(selector: string, list: FakeDomElement[]): void {
    this.selectorAllMap.set(selector, list);
  }

  querySelector<T>(selector: string): T | null {
    return (this.selectorMap.get(selector) ?? null) as unknown as T | null;
  }

  querySelectorAll<T>(selector: string): T[] {
    return (this.selectorAllMap.get(selector) ?? []) as unknown as T[];
  }

  addEventListener(): void {}
  removeEventListener(): void {}
  focus(): void {}

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
}

function makeLightPanelFixture() {
  const panel = new FakeDomElement();
  const orbit = panel.register('#orbit', new FakeDomElement());
  const lamp = panel.register('#orbit-lamp', new FakeDomElement());
  const ray = panel.register('#orbit-ray', new FakeDomElement());
  const height = panel.register('#light-height', new FakeDomElement());
  const brightness = panel.register('#light-brightness', new FakeDomElement());
  const brightnessValue = panel.register('#light-brightness-value', new FakeDomElement());
  const number = panel.register('#light-number', new FakeDomElement());
  const add = panel.register('#light-add', new FakeDomElement());
  const animation = panel.register('#light-animation', new FakeDomElement());
  const customColor = panel.register('#light-color-custom', new FakeDomElement());
  const colorValue = panel.register('#light-color-value', new FakeDomElement());
  const typeSelect = panel.register('#light-type', new FakeDomElement());
  const modifierSelect = panel.register('#light-modifier', new FakeDomElement());
  const character = panel.register('#light-character', new FakeDomElement());
  panel.register('#light-done', new FakeDomElement());

  const otherGroup = panel.register('#orbit-other', new FakeDomElement());
  panel.register('#orbit-other-dot', new FakeDomElement());
  panel.register('#orbit-other-halo', new FakeDomElement());
  panel.register('#orbit-other-2', new FakeDomElement());
  panel.register('#orbit-other-2-dot', new FakeDomElement());
  panel.register('#orbit-other-2-halo', new FakeDomElement());

  const tile1 = panel.register('#lamp-list [data-lamp="primary"]', new FakeDomElement());
  const tile1Select = tile1.register('.lamp-select', new FakeDomElement());
  tile1.register('.lamp-toggle', new FakeDomElement());
  tile1.register('.lamp-state', new FakeDomElement());

  const tile2 = panel.register('#lamp-tile-2', new FakeDomElement());
  tile2.register('.lamp-select', new FakeDomElement());
  tile2.register('.lamp-toggle', new FakeDomElement());
  tile2.register('.lamp-state', new FakeDomElement());
  tile2.register('#light-remove', new FakeDomElement());

  const tile3 = panel.register('#lamp-tile-3', new FakeDomElement());
  tile3.register('.lamp-select', new FakeDomElement());
  tile3.register('.lamp-toggle', new FakeDomElement());
  tile3.register('.lamp-state', new FakeDomElement());
  tile3.register('#light-remove-3', new FakeDomElement());

  const colorButtons = ['white', 'warm', 'cool'].map((color) => {
    const btn = new FakeDomElement();
    btn.dataset.color = color;
    return btn;
  });
  panel.registerAll('#light-colors .color-chip', colorButtons);

  return {
    panel,
    orbit,
    lamp,
    ray,
    height,
    brightness,
    brightnessValue,
    number,
    add,
    animation,
    customColor,
    colorValue,
    typeSelect,
    modifierSelect,
    character,
    otherGroup,
    tile1Select,
    colorButtons,
  };
}

describe('LightPanel.syncOrbit: лёгкое обновление схемы в горячем пути анимации', () => {
  let previousWindow: unknown;

  beforeEach(() => {
    previousWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = new FakeDomElement();
  });

  afterEach(() => {
    (globalThis as { window?: unknown }).window = previousWindow;
  });

  it('обновляет только маркер лампы, луч и aria-атрибуты (без лишних записей), не трогая плитки, ползунки и цвета', () => {
    const dom = makeLightPanelFixture();
    let state = withAddedSecondLight(createDefaultState());
    const lightPanel = new LightPanel(dom.panel as unknown as HTMLElement, 'primary', state, {
      getState: () => state,
      onChange: vi.fn(),
      onSelectLamp: vi.fn(),
      onAddLight: vi.fn(),
      onRemoveLight: vi.fn(),
      onAnimationToggle: vi.fn(),
      onOperationStart: vi.fn(),
      onOperationEnd: vi.fn(),
      onClose: vi.fn(),
    });

    const lampSetAttr = vi.spyOn(dom.lamp, 'setAttribute');
    const raySetAttr = vi.spyOn(dom.ray, 'setAttribute');
    const orbitSetAttr = vi.spyOn(dom.orbit, 'setAttribute');
    const heightSetAttr = vi.spyOn(dom.height, 'setAttribute');
    const brightnessSetAttr = vi.spyOn(dom.brightness, 'setAttribute');
    const tile1SetAttr = vi.spyOn(dom.tile1Select, 'setAttribute');
    const colorSetAttr = vi.spyOn(dom.colorButtons[0]!, 'setAttribute');
    const otherSetAttr = vi.spyOn(dom.otherGroup, 'setAttribute');

    // Сдвиг на 0,25° внутри того же целого градуса (322 -> 322,25): aria-valuenow и aria-valuetext не переписываются.
    state = withAzimuth(state, 322.25, 'primary');
    lightPanel.syncOrbit(state, 'primary');

    expect(lampSetAttr).toHaveBeenCalledTimes(1);
    expect(raySetAttr).toHaveBeenCalledTimes(4);
    expect(orbitSetAttr).not.toHaveBeenCalled();
    expect(heightSetAttr).not.toHaveBeenCalled();
    expect(brightnessSetAttr).not.toHaveBeenCalled();
    expect(tile1SetAttr).not.toHaveBeenCalled();
    expect(colorSetAttr).not.toHaveBeenCalled();
    expect(otherSetAttr).not.toHaveBeenCalled();

    // Переход через целый градус (322,25 -> 323,1): обновляется aria-valuenow, но сектор тот же.
    state = withAzimuth(state, 323.1, 'primary');
    lightPanel.syncOrbit(state, 'primary');
    expect(dom.orbit.getAttribute('aria-valuenow')).toBe('323');
    expect(orbitSetAttr).toHaveBeenCalledTimes(1);

    // Смена сектора (323,1 -> 90,0): обновляются и aria-valuenow, и aria-valuetext.
    state = withAzimuth(state, 90, 'primary');
    lightPanel.syncOrbit(state, 'primary');
    expect(dom.orbit.getAttribute('aria-valuenow')).toBe('90');
    expect(dom.orbit.getAttribute('aria-valuetext')).toContain('справа');
    expect(dom.lamp.getAttribute('transform')).toBe('translate(198.00 120.00)');
    expect(heightSetAttr).not.toHaveBeenCalled();
    expect(tile1SetAttr).not.toHaveBeenCalled();
    expect(colorSetAttr).not.toHaveBeenCalled();

    lightPanel.dispose();
  });

  it('корректно синхронизирует активную вторую и третью лампу и падает на полный sync при чужом слоте', () => {
    const dom = makeLightPanelFixture();
    let state = withAddedThirdLight(withAddedSecondLight(createDefaultState()));
    const lightPanel = new LightPanel(dom.panel as unknown as HTMLElement, 'second', state, {
      getState: () => state,
      onChange: vi.fn(),
      onSelectLamp: vi.fn(),
      onAddLight: vi.fn(),
      onRemoveLight: vi.fn(),
      onAnimationToggle: vi.fn(),
      onOperationStart: vi.fn(),
      onOperationEnd: vi.fn(),
      onClose: vi.fn(),
    });

    // Активна вторая лампа: syncOrbit обновляет её положение на схеме.
    state = withAzimuth(state, 180, 'second');
    lightPanel.syncOrbit(state, 'second');
    expect(dom.orbit.getAttribute('aria-valuenow')).toBe('180');
    expect(dom.lamp.getAttribute('transform')).toBe('translate(120.00 42.00)');

    // Переключаемся на третью лампу и проверяем syncOrbit('third').
    lightPanel.sync(state, 'third');
    state = withAzimuth(state, 270, 'third');
    lightPanel.syncOrbit(state, 'third');
    expect(dom.orbit.getAttribute('aria-valuenow')).toBe('270');
    expect(dom.lamp.getAttribute('transform')).toBe('translate(42.00 120.00)');

    // Вызов syncOrbit для неактивного слота обновляет соседнюю точку через полный sync.
    const otherTransformBefore = dom.otherGroup.getAttribute('transform');
    state = withAzimuth(state, 45, 'primary');
    lightPanel.syncOrbit(state, 'primary');
    expect(dom.otherGroup.getAttribute('transform')).not.toBe(otherTransformBefore);

    lightPanel.dispose();
  });
});

describe('порядок истории Undo при остановке анимации жестом и колесом', () => {
  type Source = 'animation' | 'canvas' | 'orbit';

  /** Точная модель протокола beginContinuous / stopLightAnimation / onWheelZoom из main.ts. */
  function createAnimationCoordinator(initial: SceneState) {
    let state = initial;
    const history = new SceneHistory();
    const activeSources = new Set<Source>();
    let operationBase: SceneState | null = null;
    let wheelBase: SceneState | null = null;
    let animating: { slot: LampSlot; moved: boolean } | null = null;
    let animationSavePending = false;
    let normalSaveCount = 0;
    let animationSaveCount = 0;

    const flushWheelGroup = () => {
      if (wheelBase === null) return;
      const base = wheelBase;
      wheelBase = null;
      history.commit(base, state);
    };

    const endContinuous = (source: Source) => {
      if (!activeSources.has(source)) return;
      activeSources.delete(source);
      if (activeSources.size > 0) return;
      const base = operationBase;
      operationBase = null;
      if (base) history.commit(base, state);
    };

    const stopLightAnimation = () => {
      if (!animating) return;
      const moved = animating.moved;
      animating = null;
      animationSavePending = false;
      endContinuous('animation');
      if (moved) normalSaveCount += 1;
    };

    const beginContinuous = (source: Source) => {
      if (animating && source !== 'animation') stopLightAnimation();
      if (activeSources.size === 0) {
        flushWheelGroup();
        operationBase = state;
      }
      activeSources.add(source);
    };

    const startLightAnimation = (slot: LampSlot = 'primary') => {
      if (animating) return;
      beginContinuous('animation');
      animating = { slot, moved: false };
    };

    const tickAnimation = (dtMs: number) => {
      if (!animating) return;
      const currentAz =
        animating.slot === 'primary'
          ? state.azimuth
          : (animating.slot === 'second' ? state.secondLight : state.thirdLight)!.azimuth;
      const next = withAzimuth(state, nextAzimuth(currentAz, dtMs), animating.slot);
      if (next === state) return;
      state = next;
      animating.moved = true;
      if (!animationSavePending) {
        animationSavePending = true;
        animationSaveCount += 1;
      }
    };

    const onWheelZoom = (factor: number) => {
      if (animating) stopLightAnimation();
      const next = withZoomFactor(state, factor);
      if (next === state) return;
      if (wheelBase === null) wheelBase = state;
      state = next;
    };

    const canvasRotateGesture = (deltaYaw: number) => {
      beginContinuous('canvas');
      if (animating) stopLightAnimation();
      state = withRotation(state, deltaYaw, 0);
      endContinuous('canvas');
    };

    const undo = () => {
      flushWheelGroup();
      if (animating) stopLightAnimation();
      const prev = history.undo(state);
      if (prev) state = prev;
      return prev;
    };

    return {
      getState: () => state,
      isAnimating: () => animating !== null,
      history,
      activeSources,
      getNormalSaveCount: () => normalSaveCount,
      getAnimationSaveCount: () => animationSaveCount,
      startLightAnimation,
      tickAnimation,
      stopLightAnimation,
      onWheelZoom,
      flushWheelGroup,
      canvasRotateGesture,
      undo,
    };
  }

  it('колесо во время анимации останавливает её до захвата wheelBase: Undo откатывает сначала колесо, потом анимацию', () => {
    const start = createDefaultState();
    const coord = createAnimationCoordinator(start);

    coord.startLightAnimation();
    coord.tickAnimation(200); // +3°
    coord.tickAnimation(200); // +3°
    const afterAnimation = coord.getState();
    expect(afterAnimation.azimuth).not.toBe(start.azimuth);

    // Колесо останавливает анимацию и фиксирует её шаг ДО захвата wheelBase.
    coord.onWheelZoom(1.25);
    expect(coord.isAnimating()).toBe(false);
    expect(coord.history.size).toBe(1);

    // Завершаем паузу колеса — второй шаг ложится поверх анимации.
    coord.flushWheelGroup();
    expect(coord.history.size).toBe(2);

    const afterWheel = coord.getState();
    expect(afterWheel.zoom).toBeCloseTo(1.25, 6);
    expect(afterWheel.azimuth).toBe(afterAnimation.azimuth);

    // Первая отмена снимает колесо, сохраняя азимут анимации.
    const firstUndo = coord.undo()!;
    expect(sceneValuesEqual(firstUndo, afterAnimation)).toBe(true);
    expect(firstUndo.zoom).toBe(1);
    expect(firstUndo.azimuth).toBe(afterAnimation.azimuth);

    // Вторая отмена снимает анимацию и возвращает исходное состояние.
    const secondUndo = coord.undo()!;
    expect(sceneValuesEqual(secondUndo, start)).toBe(true);
    expect(secondUndo.azimuth).toBe(start.azimuth);
    expect(coord.history.canUndo).toBe(false);
  });

  it('жест на холсте во время анимации не склеивает её с поворотом и сохраняет два раздельных шага Undo', () => {
    const start = createDefaultState();
    const coord = createAnimationCoordinator(start);

    coord.startLightAnimation();
    for (let i = 0; i < 30; i += 1) coord.tickAnimation(16.67);
    // Троттлинг сохранения: за 30 тиков запланирован один таймер, без сброса на каждый кадр.
    expect(coord.getAnimationSaveCount()).toBe(1);
    const afterAnimation = coord.getState();

    coord.canvasRotateGesture(25);
    expect(coord.isAnimating()).toBe(false);
    expect(coord.activeSources.size).toBe(0);
    expect(coord.getNormalSaveCount()).toBe(1);
    expect(coord.history.size).toBe(2);

    const firstUndo = coord.undo()!;
    expect(sceneValuesEqual(firstUndo, afterAnimation)).toBe(true);
    const secondUndo = coord.undo()!;
    expect(sceneValuesEqual(secondUndo, start)).toBe(true);
  });

  it('при пустой истории кнопка «Отменить» становится доступной с первым сдвигом анимации и возвращает 322° (#34)', () => {
    const start = createDefaultState();
    const coord = createAnimationCoordinator(start);
    expect(coord.history.canUndo).toBe(false);
    expect(
      isUndoAvailable({ historyCanUndo: coord.history.canUndo, hasActiveLightAnimationDelta: false }),
    ).toBe(false);

    coord.startLightAnimation();
    coord.tickAnimation(120);
    expect(coord.getState().azimuth).not.toBe(start.azimuth);
    const canUndoDuringAnimation = isUndoAvailable({
      historyCanUndo: coord.history.canUndo,
      hasActiveLightAnimationDelta:
        coord.isAnimating() && !sceneValuesEqual(coord.getState(), start),
    });
    expect(canUndoDuringAnimation).toBe(true);

    const restored = coord.undo()!;
    expect(coord.isAnimating()).toBe(false);
    expect(restored.azimuth).toBe(start.azimuth);
    expect(coord.history.canUndo).toBe(false);
    expect(
      isUndoAvailable({ historyCanUndo: coord.history.canUndo, hasActiveLightAnimationDelta: false }),
    ).toBe(false);
  });
});
