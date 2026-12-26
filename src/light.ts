/**
 * Компактная панель света: список ламп с выключателями, выбор активной лампы,
 * круговая схема сверху, высота, яркость, цвет (три пресета и свой RGB),
 * тип источника и насадка. До трёх независимых источников: лампа 01 включена
 * по умолчанию, 02 и 03 появляются по «Добавить свет»; у второй и третьей есть
 * удаление.
 *
 * Панель только сообщает о намерениях пользователя через колбэки; состоянием
 * сцены владеет main.ts. Панель не управляет камерой и не меняет кадр. Все её
 * элементы находятся вне холста сцены, поэтому жесты по панели не поворачивают
 * голову. Выбранная для настройки лампа — временное состояние интерфейса: в
 * историю, localStorage и снимок он не попадает.
 */

import {
  azimuthFromSchemePoint,
  describeElevation,
  describeLight,
  elevationToSlider,
  schemeLampPoint,
  sliderToElevation,
} from './lightMath';
import { MODIFIER_CHARACTER, isLightTypeId, isModifierId } from './lightTypes';
import {
  LAMP_SLOTS,
  LIGHT_LIMITS,
  getLamp,
  isLightColorId,
  isLightColorValue,
  lightColorCss,
  withAzimuth,
  withElevation,
  withLightColor,
  withLightEnabled,
  withLightIntensity,
  withLightModifier,
  withLightType,
  type LampSlot,
  type SceneState,
} from './state';

/** Координаты внутри viewBox="0 0 240 240" схемы сверху. */
export const SCHEME_VIEW = 240;
export const SCHEME_CENTER = SCHEME_VIEW / 2;
export const SCHEME_ORBIT_RADIUS = 78;
/** Куда упирается пунктирный луч от лампы: к контуру головы сверху, не заходя на неё. */
export const SCHEME_RAY_END_RADIUS = 57;
export const SCHEME_KEY_STEP_DEG = 5;
export const SCHEME_KEY_LARGE_STEP_DEG = 15;

/** Вид непрерывной операции панели: ведение лампы, высота или яркость. */
export type LightOperationKind = 'orbit' | 'height' | 'brightness';

export interface LightPanelCallbacks {
  /**
   * Актуальное состояние сцены прямо сейчас. Панель не хранит собственную
   * копию для вычислений: пока она открыта, сцену можно вращать и приближать
   * колесом/pinch, и изменение света не должно откатывать эти параметры.
   */
  getState(): SceneState;
  /** Новое состояние сцены (например, положение, яркость, цвет, тип или насадка лампы). */
  onChange(next: SceneState): void;
  /** Художник выбрал лампу для настройки (только интерфейс, не шаг истории). */
  onSelectLamp(slot: LampSlot): void;
  /** Нажата «Добавить свет» — main.ts добавляет следующую свободную лампу (02, затем 03). */
  onAddLight(): void;
  /** Нажато удаление конкретной лампы (вторая или третья). */
  onRemoveLight(slot: LampSlot): void;
  /** Нажата «Анимация»: main.ts запускает или останавливает бег активной лампы. */
  onAnimationToggle(): void;
  /**
   * Начало непрерывной операции пальцем/мышью. Панель сообщает о границах
   * жеста, а main.ts делает из всего жеста один шаг истории.
   */
  onOperationStart(kind: LightOperationKind): void;
  /** Конец непрерывной операции (последний указатель отпущен или потерян). */
  onOperationEnd(kind: LightOperationKind): void;
  /** Нажата кнопка «Готово». */
  onClose(): void;
}

interface LampTileDom {
  tile: HTMLElement;
  select: HTMLButtonElement;
  toggle: HTMLButtonElement;
  state: HTMLElement;
  remove: HTMLButtonElement | null;
}

interface OtherLampDom {
  group: SVGGElement;
  dot: SVGCircleElement;
  halo: SVGCircleElement;
}

interface LightPanelDom {
  panel: HTMLElement;
  number: HTMLElement;
  orbit: SVGSVGElement;
  others: OtherLampDom[];
  lamp: SVGGElement;
  ray: SVGLineElement;
  height: HTMLInputElement;
  brightness: HTMLInputElement;
  brightnessValue: HTMLOutputElement;
  tiles: Record<LampSlot, LampTileDom>;
  add: HTMLButtonElement;
  animation: HTMLButtonElement;
  colorButtons: HTMLButtonElement[];
  customColor: HTMLInputElement;
  colorValue: HTMLOutputElement;
  typeSelect: HTMLSelectElement;
  modifierSelect: HTMLSelectElement;
  character: HTMLElement;
}

const SLOT_NUMBER: Readonly<Record<LampSlot, string>> = {
  primary: '01',
  second: '02',
  third: '03',
};

function need<T extends Element>(root: ParentNode, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`В панели света не найден элемент ${selector}`);
  return element;
}

function readDom(panel: HTMLElement): LightPanelDom {
  const tile = (selector: string, removeSelector: string | null): LampTileDom => {
    const root = need<HTMLElement>(panel, selector);
    return {
      tile: root,
      select: need<HTMLButtonElement>(root, '.lamp-select'),
      toggle: need<HTMLButtonElement>(root, '.lamp-toggle'),
      state: need<HTMLElement>(root, '.lamp-state'),
      remove: removeSelector ? need<HTMLButtonElement>(root, removeSelector) : null,
    };
  };
  const other = (selector: string): OtherLampDom => ({
    group: need<SVGGElement>(panel, selector),
    dot: need<SVGCircleElement>(panel, `${selector}-dot`),
    halo: need<SVGCircleElement>(panel, `${selector}-halo`),
  });
  return {
    panel,
    number: need<HTMLElement>(panel, '#light-number'),
    orbit: need<SVGSVGElement>(panel, '#orbit'),
    others: [other('#orbit-other'), other('#orbit-other-2')],
    lamp: need<SVGGElement>(panel, '#orbit-lamp'),
    ray: need<SVGLineElement>(panel, '#orbit-ray'),
    height: need<HTMLInputElement>(panel, '#light-height'),
    brightness: need<HTMLInputElement>(panel, '#light-brightness'),
    brightnessValue: need<HTMLOutputElement>(panel, '#light-brightness-value'),
    tiles: {
      primary: tile('#lamp-list [data-lamp="primary"]', null),
      second: tile('#lamp-tile-2', '#light-remove'),
      third: tile('#lamp-tile-3', '#light-remove-3'),
    },
    add: need<HTMLButtonElement>(panel, '#light-add'),
    animation: need<HTMLButtonElement>(panel, '#light-animation'),
    colorButtons: Array.from(panel.querySelectorAll<HTMLButtonElement>('#light-colors .color-chip')),
    customColor: need<HTMLInputElement>(panel, '#light-color-custom'),
    colorValue: need<HTMLOutputElement>(panel, '#light-color-value'),
    typeSelect: need<HTMLSelectElement>(panel, '#light-type'),
    modifierSelect: need<HTMLSelectElement>(panel, '#light-modifier'),
    character: need<HTMLElement>(panel, '#light-character'),
  };
}

export class LightPanel {
  private readonly dom: LightPanelDom;
  private readonly callbacks: LightPanelCallbacks;
  private activeLamp: LampSlot;
  private activePointer: number | null = null;
  private heightPointerActive = false;
  private heightPointerId: number | null = null;
  private brightnessPointerActive = false;
  private brightnessPointerId: number | null = null;
  private lastOrbitValueNow: string | null = null;
  private lastOrbitValueText: string | null = null;
  private readonly cleanups: Array<() => void> = [];

  constructor(
    panel: HTMLElement,
    activeLamp: LampSlot,
    initialState: SceneState,
    callbacks: LightPanelCallbacks,
  ) {
    this.dom = readDom(panel);
    this.callbacks = callbacks;
    this.activeLamp = activeLamp;

    const { orbit, height, brightness } = this.dom;
    this.listen(orbit, 'pointerdown', this.onOrbitPointerDown);
    this.listen(orbit, 'pointermove', this.onOrbitPointerMove);
    this.listen(orbit, 'pointerup', this.onOrbitPointerEnd);
    this.listen(orbit, 'pointercancel', this.onOrbitPointerEnd);
    this.listen(orbit, 'lostpointercapture', this.onOrbitLostCapture);
    this.listen(orbit, 'keydown', this.onOrbitKeyDown);

    this.listen(height, 'input', this.onHeightInput);
    this.listen(height, 'pointerdown', this.onHeightPointerDown);
    this.listen(height, 'pointerup', this.onHeightPointerEnd);
    this.listen(height, 'pointercancel', this.onHeightPointerEnd);
    this.listen(height, 'lostpointercapture', this.onHeightPointerEnd);

    this.listen(brightness, 'input', this.onBrightnessInput);
    this.listen(brightness, 'pointerdown', this.onBrightnessPointerDown);
    this.listen(brightness, 'pointerup', this.onBrightnessPointerEnd);
    this.listen(brightness, 'pointercancel', this.onBrightnessPointerEnd);
    this.listen(brightness, 'lostpointercapture', this.onBrightnessPointerEnd);

    for (const slot of LAMP_SLOTS) {
      const tile = this.dom.tiles[slot];
      this.listen(tile.select, 'click', () => this.onSelectLamp(slot));
      this.listen(tile.toggle, 'click', () => this.onToggleLamp(slot));
      if (tile.remove) this.listen(tile.remove, 'click', () => this.onRemoveLamp(slot));
    }
    this.listen(this.dom.add, 'click', () => {
      this.callbacks.onAddLight();
      // Кнопка «Добавить свет» после третьей лампы скрывается — переводим фокус
      // на только что выбранную лампу, чтобы он не потерялся.
      this.focusActiveTile();
    });
    for (const button of this.dom.colorButtons) {
      this.listen(button, 'click', () => this.onColorClick(button));
    }
    // Системный выбор цвета может присылать много input-событий, пока художник
    // ведёт указатель в палитре. Слушаем только change: закрытие палитры — один
    // дискретный шаг истории и одна запись сцены.
    this.listen(this.dom.customColor, 'change', this.onCustomColorChange);
    this.listen(this.dom.typeSelect, 'change', this.onTypeChange);
    this.listen(this.dom.modifierSelect, 'change', this.onModifierChange);
    this.listen(this.dom.animation, 'click', () => this.callbacks.onAnimationToggle());
    // Отпускание указателя за пределами <input type="range"> (особенно в Safari/Firefox)
    // ловим на window в фазе захвата, чтобы источник не залипал в activeSources.
    this.listen(window, 'pointerup', this.onWindowPointerEnd, { capture: true });
    this.listen(window, 'pointercancel', this.onWindowPointerEnd, { capture: true });
    this.listen(window, 'blur', this.onWindowBlur);
    this.listen(need<HTMLButtonElement>(panel, '#light-done'), 'click', this.onDoneClick);
    this.sync(initialState, activeLamp);
  }

  private listen<K extends keyof WindowEventMap>(
    target: Window,
    type: K,
    listener: (event: WindowEventMap[K]) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  private listen<K extends keyof HTMLElementEventMap>(
    target: HTMLElement,
    type: K,
    listener: (event: HTMLElementEventMap[K]) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  private listen<K extends keyof SVGElementEventMap>(
    target: SVGElement,
    type: K,
    listener: (event: SVGElementEventMap[K]) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  private listen(
    target: EventTarget,
    type: string,
    listener: EventListener,
    options?: boolean | AddEventListenerOptions,
  ): void;
  private listen(
    target: EventTarget,
    type: string,
    listener: (...args: never[]) => void,
    options?: boolean | AddEventListenerOptions,
  ): void {
    const fn = listener as EventListener;
    if (options === undefined) {
      target.addEventListener(type, fn);
      this.cleanups.push(() => target.removeEventListener(type, fn));
    } else {
      target.addEventListener(type, fn, options);
      this.cleanups.push(() => target.removeEventListener(type, fn, options));
    }
  }

  /** Завершает все незакрытые непрерывные операции панели (схема, ползунки). */
  endActiveOperations(): void {
    if (this.activePointer !== null) {
      const pointerId = this.activePointer;
      this.activePointer = null;
      try {
        if (this.dom.orbit.hasPointerCapture?.(pointerId)) {
          this.dom.orbit.releasePointerCapture?.(pointerId);
        }
      } catch {
        // Указатель уже отпущен браузером.
      }
      this.callbacks.onOperationEnd('orbit');
    }
    if (this.heightPointerActive) {
      this.heightPointerActive = false;
      this.heightPointerId = null;
      this.callbacks.onOperationEnd('height');
    }
    if (this.brightnessPointerActive) {
      this.brightnessPointerActive = false;
      this.brightnessPointerId = null;
      this.callbacks.onOperationEnd('brightness');
    }
  }

  /** Снимает все слушатели панели и закрывает активные непрерывные операции. */
  dispose(): void {
    this.endActiveOperations();
    while (this.cleanups.length > 0) {
      this.cleanups.pop()?.();
    }
  }

  /**
   * Отмечает кнопку «Анимация» нажатой (бег лампы идёт) или отпущенной.
   * Состояние анимации живёт в main.ts, поэтому sync() эту кнопку не трогает:
   * её меняет только этот метод, когда анимация запускается или останавливается.
   */
  setAnimationActive(active: boolean): void {
    this.dom.animation.setAttribute('aria-pressed', active ? 'true' : 'false');
  }

  /**
   * Лёгкая синхронизация только положения активной лампы на круговой схеме
   * (горячий путь анимации света и ведения лампы по кругу): не трогает плитки,
   * ползунки, цвета, селекты и остальные лампы.
   */
  syncOrbit(state: SceneState, slot: LampSlot = this.activeLamp): void {
    if (slot !== this.activeLamp) {
      this.sync(state, this.activeLamp);
      return;
    }
    let azimuth: number;
    let elevation: number;
    if (slot === 'primary') {
      azimuth = state.azimuth;
      elevation = state.elevation;
    } else {
      const lamp = slot === 'second' ? state.secondLight : state.thirdLight;
      if (!lamp) return;
      azimuth = lamp.azimuth;
      elevation = lamp.elevation;
    }
    this.updateActiveOrbitDom(azimuth, elevation);
  }

  /** Обновляет список ламп, схему, подписи, ползунки, цвета, тип и насадку под состояние. */
  sync(state: SceneState, activeLamp: LampSlot = this.activeLamp): void {
    // Активной может оказаться только существующая лампа. Если после отмены
    // выбранного слота больше нет — откатываемся на первую.
    const chosen: LampSlot = getLamp(state, activeLamp) ? activeLamp : 'primary';
    this.activeLamp = chosen;
    const active = getLamp(state, chosen);
    if (!active) return;
    const number = SLOT_NUMBER[chosen];

    this.dom.panel.dataset.activeLamp = chosen;
    this.dom.panel.dataset.activeEnabled = String(active.enabled);
    this.dom.number.textContent = number;

    this.dom.orbit.setAttribute('aria-label', `Лампа ${number} вокруг головы, вид сверху`);
    this.updateActiveOrbitDom(active.azimuth, active.elevation);

    // Две «другие» лампы на схеме: в фиксированном порядке primary, second, third.
    const others = LAMP_SLOTS.filter((slot) => slot !== chosen)
      .map((slot) => getLamp(state, slot))
      .filter((value): value is NonNullable<typeof value> => value !== null);
    this.dom.others.forEach((dom, index) => {
      const other = others[index];
      if (!other) {
        dom.group.setAttribute('hidden', '');
        return;
      }
      const otherPoint = schemeLampPoint(other.azimuth, SCHEME_ORBIT_RADIUS, SCHEME_CENTER);
      dom.group.setAttribute('transform', `translate(${otherPoint.x.toFixed(2)} ${otherPoint.y.toFixed(2)})`);
      const css = lightColorCss(other.color);
      dom.dot.style.fill = css;
      dom.halo.style.fill = css;
      dom.group.removeAttribute('hidden');
      dom.group.style.opacity = other.enabled ? '1' : '0.32';
    });

    const slider = elevationToSlider(active.elevation);
    const height = this.dom.height;
    if (height.valueAsNumber !== slider) height.value = String(slider);
    height.style.setProperty('--fill', `${slider}%`);
    height.setAttribute('aria-valuetext', describeElevation(active.elevation));

    const brightness = Math.round(active.intensity);
    const brightnessSlider =
      ((brightness - LIGHT_LIMITS.intensityMin) /
        (LIGHT_LIMITS.intensityMax - LIGHT_LIMITS.intensityMin)) *
      100;
    if (this.dom.brightness.valueAsNumber !== brightness) this.dom.brightness.value = String(brightness);
    this.dom.brightness.style.setProperty('--fill', `${Math.max(0, Math.min(100, brightnessSlider))}%`);
    this.dom.brightness.setAttribute('aria-valuetext', `${brightness}%`);
    this.dom.brightnessValue.textContent = `${brightness}%`;

    for (const button of this.dom.colorButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.color === active.color));
    }

    const cssColor = lightColorCss(active.color);
    if (this.dom.customColor.value.toLowerCase() !== cssColor) this.dom.customColor.value = cssColor;
    this.dom.colorValue.textContent = cssColor.toUpperCase();
    if (this.dom.typeSelect.value !== active.type) this.dom.typeSelect.value = active.type;
    if (this.dom.modifierSelect.value !== active.modifier) {
      this.dom.modifierSelect.value = active.modifier;
    }
    // Короткая и понятная подсказка о характере насадки: мягкий рассеянный
    // октобокс, мягкий софтбокс или жёсткая портретная тарелка.
    const character = MODIFIER_CHARACTER[active.modifier];
    this.dom.character.dataset.modifier = active.modifier;
    this.dom.character.textContent = character.hint;
    this.dom.modifierSelect.setAttribute('aria-description', character.hint);

    for (const slot of LAMP_SLOTS) this.syncTile(slot, state, chosen);
    // «Добавить свет» доступна, пока нет хотя бы одной из ламп 02/03.
    this.dom.add.hidden = Boolean(state.secondLight && state.thirdLight);
  }

  private updateActiveOrbitDom(azimuth: number, elevation: number): void {
    const rad = (azimuth * Math.PI) / 180;
    const unitX = Math.sin(rad);
    const unitY = Math.cos(rad);
    const lampX = (SCHEME_CENTER + unitX * SCHEME_ORBIT_RADIUS).toFixed(2);
    const lampY = (SCHEME_CENTER + unitY * SCHEME_ORBIT_RADIUS).toFixed(2);
    const rayEndX = (SCHEME_CENTER + unitX * SCHEME_RAY_END_RADIUS).toFixed(2);
    const rayEndY = (SCHEME_CENTER + unitY * SCHEME_RAY_END_RADIUS).toFixed(2);
    this.dom.lamp.setAttribute('transform', `translate(${lampX} ${lampY})`);
    this.dom.ray.setAttribute('x1', lampX);
    this.dom.ray.setAttribute('y1', lampY);
    this.dom.ray.setAttribute('x2', rayEndX);
    this.dom.ray.setAttribute('y2', rayEndY);

    const valueNow = String(Math.floor(azimuth) % 360);
    if (this.lastOrbitValueNow !== valueNow) {
      this.lastOrbitValueNow = valueNow;
      this.dom.orbit.setAttribute('aria-valuenow', valueNow);
    }
    const valueText = describeLight(azimuth, elevation);
    if (this.lastOrbitValueText !== valueText) {
      this.lastOrbitValueText = valueText;
      this.dom.orbit.setAttribute('aria-valuetext', valueText);
    }
  }

  private syncTile(slot: LampSlot, state: SceneState, active: LampSlot): void {
    const lamp = getLamp(state, slot);
    const tile = this.dom.tiles[slot];
    if (!lamp) {
      tile.tile.hidden = true;
      if (tile.remove) tile.remove.hidden = true;
      return;
    }
    tile.tile.hidden = false;
    if (tile.remove) tile.remove.hidden = false;
    tile.tile.dataset.active = String(slot === active);
    tile.tile.dataset.enabled = String(lamp.enabled);
    tile.select.setAttribute('aria-pressed', String(slot === active));
    tile.toggle.setAttribute('aria-checked', String(lamp.enabled));
    tile.state.textContent = lamp.enabled ? 'вкл' : 'выкл';
  }

  /** Переводит фокус на выбранную (существующую) плитку; запасной вариант — первая лампа. */
  private focusActiveTile(): void {
    const active = this.dom.tiles[this.activeLamp];
    const target = active && !active.tile.hidden ? active : this.dom.tiles.primary;
    target.select.focus({ preventScroll: true });
  }

  private isActivePointerSlot(slot: LampSlot): boolean {
    return getLamp(this.callbacks.getState(), slot) !== null;
  }

  /** Текущий азимут из координат указателя (клиентские CSS-пиксели). */
  private azimuthFromPointer(clientX: number, clientY: number): number | null {
    const rect = this.dom.orbit.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const offsetX = clientX - (rect.left + rect.width / 2);
    const offsetY = clientY - (rect.top + rect.height / 2);
    // Самая середина — это сама голова на схеме; угол там неустойчив.
    if (Math.hypot(offsetX, offsetY) < 10) return null;
    return azimuthFromSchemePoint(offsetX, offsetY);
  }

  private readonly onOrbitPointerDown = (event: PointerEvent): void => {
    if (this.activePointer !== null) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (!this.isActivePointerSlot(this.activeLamp)) return;
    this.activePointer = event.pointerId;
    try {
      this.dom.orbit.setPointerCapture(event.pointerId);
    } catch {
      // Без захвата события всё равно приходят, пока указатель над схемой.
    }
    event.preventDefault();
    this.callbacks.onOperationStart('orbit');
    this.moveOrbitTo(event);
  };

  private readonly onOrbitPointerMove = (event: PointerEvent): void => {
    if (event.pointerId !== this.activePointer) return;
    event.preventDefault();
    this.moveOrbitTo(event);
  };

  private readonly onOrbitPointerEnd = (event: PointerEvent): void => {
    if (event.pointerId !== this.activePointer) return;
    this.activePointer = null;
    this.callbacks.onOperationEnd('orbit');
    try {
      if (this.dom.orbit.hasPointerCapture(event.pointerId)) {
        this.dom.orbit.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Указатель уже отпущен браузером.
    }
  };

  private readonly onOrbitLostCapture = (event: PointerEvent): void => {
    if (event.pointerId !== this.activePointer) return;
    this.activePointer = null;
    this.callbacks.onOperationEnd('orbit');
  };

  /* --- Ползунок высоты: весь жест от касания до отпускания — одна операция. --- */

  private readonly onHeightPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const pointerId = typeof event.pointerId === 'number' ? event.pointerId : null;
    if (this.heightPointerActive) {
      if (event.isPrimary && this.heightPointerId !== null && pointerId !== null && pointerId !== this.heightPointerId) {
        this.heightPointerActive = false;
        this.heightPointerId = null;
        this.callbacks.onOperationEnd('height');
      } else {
        return;
      }
    }
    this.heightPointerActive = true;
    this.heightPointerId = pointerId;
    this.callbacks.onOperationStart('height');
  };

  private readonly onHeightPointerEnd = (event?: PointerEvent): void => {
    if (!this.heightPointerActive) return;
    if (
      event &&
      this.heightPointerId !== null &&
      typeof event.pointerId === 'number' &&
      event.pointerId !== this.heightPointerId
    ) {
      return;
    }
    this.heightPointerActive = false;
    this.heightPointerId = null;
    this.callbacks.onOperationEnd('height');
  };

  /* --- Ползунок яркости: такой же непрерывный шаг истории. --- */

  private readonly onBrightnessPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const pointerId = typeof event.pointerId === 'number' ? event.pointerId : null;
    if (this.brightnessPointerActive) {
      if (
        event.isPrimary &&
        this.brightnessPointerId !== null &&
        pointerId !== null &&
        pointerId !== this.brightnessPointerId
      ) {
        this.brightnessPointerActive = false;
        this.brightnessPointerId = null;
        this.callbacks.onOperationEnd('brightness');
      } else {
        return;
      }
    }
    this.brightnessPointerActive = true;
    this.brightnessPointerId = pointerId;
    this.callbacks.onOperationStart('brightness');
  };

  private readonly onBrightnessPointerEnd = (event?: PointerEvent): void => {
    if (!this.brightnessPointerActive) return;
    if (
      event &&
      this.brightnessPointerId !== null &&
      typeof event.pointerId === 'number' &&
      event.pointerId !== this.brightnessPointerId
    ) {
      return;
    }
    this.brightnessPointerActive = false;
    this.brightnessPointerId = null;
    this.callbacks.onOperationEnd('brightness');
  };

  /** Завершает активный жест ползунка/схемы, даже если указатель отпустили вне элемента. */
  private readonly onWindowPointerEnd = (event: PointerEvent): void => {
    if (this.activePointer !== null && event.pointerId === this.activePointer) {
      this.onOrbitPointerEnd(event);
    }
    if (this.heightPointerActive) {
      this.onHeightPointerEnd(event);
    }
    if (this.brightnessPointerActive) {
      this.onBrightnessPointerEnd(event);
    }
  };

  /** Сворачивание окна/потеря фокуса могут оборвать жест без pointerup. */
  private readonly onWindowBlur = (): void => {
    this.endActiveOperations();
  };

  private moveOrbitTo(event: PointerEvent): void {
    const azimuth = this.azimuthFromPointer(event.clientX, event.clientY);
    if (azimuth === null) return;
    this.callbacks.onChange(withAzimuth(this.callbacks.getState(), azimuth, this.activeLamp));
  }

  private readonly onOrbitKeyDown = (event: KeyboardEvent): void => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const large = event.shiftKey ? SCHEME_KEY_LARGE_STEP_DEG : SCHEME_KEY_STEP_DEG;
    let delta: number | null = null;
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowDown':
        delta = -large;
        break;
      case 'ArrowRight':
      case 'ArrowUp':
        delta = large;
        break;
      case 'PageDown':
        delta = -SCHEME_KEY_LARGE_STEP_DEG;
        break;
      case 'PageUp':
        delta = SCHEME_KEY_LARGE_STEP_DEG;
        break;
      default:
        break;
    }
    if (delta === null) return;
    event.preventDefault();
    const current = this.callbacks.getState();
    const active = getLamp(current, this.activeLamp);
    if (!active) return;
    this.callbacks.onChange(withAzimuth(current, active.azimuth + delta, this.activeLamp));
  };

  private readonly onHeightInput = (): void => {
    const value = this.dom.height.valueAsNumber;
    if (!Number.isFinite(value)) return;
    this.callbacks.onChange(
      withElevation(this.callbacks.getState(), sliderToElevation(value), this.activeLamp),
    );
  };

  private readonly onBrightnessInput = (): void => {
    const value = this.dom.brightness.valueAsNumber;
    if (!Number.isFinite(value)) return;
    this.callbacks.onChange(
      withLightIntensity(this.callbacks.getState(), this.activeLamp, Math.round(value)),
    );
  };

  private readonly onColorClick = (button: HTMLButtonElement): void => {
    const color = button.dataset.color;
    if (!isLightColorId(color)) return;
    this.callbacks.onChange(withLightColor(this.callbacks.getState(), this.activeLamp, color));
  };

  private readonly onCustomColorChange = (): void => {
    const color = this.dom.customColor.value;
    if (!isLightColorValue(color)) return;
    this.callbacks.onChange(withLightColor(this.callbacks.getState(), this.activeLamp, color));
  };

  private readonly onTypeChange = (): void => {
    const type = this.dom.typeSelect.value;
    if (!isLightTypeId(type)) return;
    this.callbacks.onChange(withLightType(this.callbacks.getState(), this.activeLamp, type));
  };

  private readonly onModifierChange = (): void => {
    const modifier = this.dom.modifierSelect.value;
    if (!isModifierId(modifier)) return;
    this.callbacks.onChange(withLightModifier(this.callbacks.getState(), this.activeLamp, modifier));
  };

  private onSelectLamp(slot: LampSlot): void {
    if (!this.isActivePointerSlot(slot)) return;
    this.callbacks.onSelectLamp(slot);
  }

  private onToggleLamp(slot: LampSlot): void {
    const state = this.callbacks.getState();
    const lamp = getLamp(state, slot);
    if (!lamp) return;
    this.callbacks.onChange(withLightEnabled(state, slot, !lamp.enabled));
  }

  private onRemoveLamp(slot: LampSlot): void {
    if (slot === 'primary') return;
    this.callbacks.onRemoveLight(slot);
    // После удаления активной лампы main.ts сделал активной первую, а после
    // удаления неактивной — оставил прежнюю. Фокус — на получившейся активной
    // плите (она точно существует); если её почему-то нет, на первую.
    this.focusActiveTile();
  }

  private readonly onDoneClick = (): void => {
    this.callbacks.onClose();
  };
}
