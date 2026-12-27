/**
 * История изменений сцены для кнопки «Отменить» (этапы 2 и 4).
 *
 * Здесь только чистая логика без DOM: стек состояний «до операции» и правила
 * отмены. Одна непрерывная операция (поворот, pinch/перемещение кадра, серия
 * колеса, ведение лампы, перетаскивание ползунка яркости или высоты, выбор
 * цвета, включение лампы, добавление/удаление любой лампы, смена типа/насадки) коммитится один
 * раз — когда main.ts решает, что она закончилась. Нулевые изменения в историю
 * не попадают.
 *
 * Снимок хранит все параметры сцены, кроме флага hasRotated: поворот головы,
 * масштаб и сдвиг кадра, положение, включение, яркость, цвет, тип и насадку
 * всех трёх ламп, выбранную учебную модель (этап 6), а также выбранные фон и
 * поверхность с их цветами (этап 7).
 * hasRotated не откатывается: подсказка первого поворота не должна возвращаться
 * после отмены (правило этапа 1). История живёт в памяти; после перезагрузки
 * она пуста, а сама сцена восстанавливается из localStorage как обычно.
 */

import { analysisSettingsEqual } from './analysis';
import { compositionSettingsEqual } from './composition';
import { lightSettingsEqual, type LampState, type SceneState } from './state';

/** Сколько шагов отмены хранится в памяти. Старые шаги вытесняются первыми. */
export const HISTORY_LIMIT = 50;

/** Все параметры сцены, которые умеет отменять история (без hasRotated). */
export type SceneValues = Omit<SceneState, 'hasRotated'>;

function cloneSceneValues(state: SceneValues): SceneValues {
  return {
    version: state.version,
    yaw: state.yaw,
    pitch: state.pitch,
    zoom: state.zoom,
    panX: state.panX,
    panY: state.panY,
    azimuth: state.azimuth,
    elevation: state.elevation,
    primaryLight: { ...state.primaryLight },
    secondLight: state.secondLight ? { ...state.secondLight } : null,
    thirdLight: state.thirdLight ? { ...state.thirdLight } : null,
    subject: state.subject,
    backdrop: state.backdrop ? { ...state.backdrop } : null,
    surface: state.surface ? { ...state.surface } : null,
    analysis: { ...state.analysis },
    composition: { ...state.composition },
  };
}

export function sceneValues(state: SceneState): SceneValues {
  return cloneSceneValues(state);
}

function lampsEqual(a: LampState | null, b: LampState | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return a.azimuth === b.azimuth && a.elevation === b.elevation && lightSettingsEqual(a, b);
}

function choicesEqual(
  a: { id: string; color: string } | null,
  b: { id: string; color: string } | null,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return a.id === b.id && a.color === b.color;
}

export function valuesEqual(a: SceneValues, b: SceneValues): boolean {
  if (a === b) return true;
  if (
    a.version !== b.version ||
    a.yaw !== b.yaw ||
    a.pitch !== b.pitch ||
    a.zoom !== b.zoom ||
    a.panX !== b.panX ||
    a.panY !== b.panY ||
    a.azimuth !== b.azimuth ||
    a.elevation !== b.elevation ||
    a.subject !== b.subject ||
    !choicesEqual(a.backdrop, b.backdrop) ||
    !choicesEqual(a.surface, b.surface) ||
    (a.analysis !== b.analysis && !analysisSettingsEqual(a.analysis, b.analysis)) ||
    (a.composition !== b.composition && !compositionSettingsEqual(a.composition, b.composition)) ||
    (a.primaryLight !== b.primaryLight && !lightSettingsEqual(a.primaryLight, b.primaryLight)) ||
    !lampsEqual(a.secondLight, b.secondLight) ||
    !lampsEqual(a.thirdLight, b.thirdLight)
  ) {
    return false;
  }
  return true;
}

/**
 * Совпадают ли изменяемые параметры двух состояний (флаг hasRotated не
 * сравнивается). Поля сравниваются напрямую без клонирования снимков.
 */
export function sceneValuesEqual(a: SceneState, b: SceneState): boolean {
  return valuesEqual(a, b);
}

/** Независимая копия снимка — защищает историю от внешних мутаций. */
export function copySceneState(state: SceneState): SceneState {
  return withSceneValues(state, state);
}

/** Применяет снимок значений к текущему состоянию, сохраняя hasRotated. */
export function withSceneValues(current: SceneState, values: SceneValues): SceneState {
  // analysis и composition ставятся после hasRotated, чтобы порядок ключей
  // совпадал с состоянием из createDefaultState и JSON-снимки сравнивались
  // байт в байт (v8: …hasRotated, analysis, composition).
  const { analysis, composition, ...rest } = cloneSceneValues(values);
  return {
    ...rest,
    hasRotated: current.hasRotated,
    analysis,
    composition,
  };
}

/**
 * Стек прошлых состояний. commit(before, after) кладёт снимок «до» наверх,
 * только если операция действительно изменила сцену; undo(current) снимает
 * верхний снимок и возвращает состояние, в котором сцена была до этой операции.
 */
export class SceneHistory {
  private readonly entries: SceneState[] = [];
  private readonly limit: number;

  constructor(limit: number = HISTORY_LIMIT) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError('Предел истории должен быть целым положительным числом');
    }
    this.limit = limit;
  }

  get size(): number {
    return this.entries.length;
  }

  get canUndo(): boolean {
    return this.entries.length > 0;
  }

  get capacity(): number {
    return this.limit;
  }

  /** Возвращает true, если шаг записан. Одинаковые до/после не записываются. */
  commit(before: SceneState, after: SceneState): boolean {
    if (sceneValuesEqual(before, after)) return false;
    this.entries.push(copySceneState(before));
    if (this.entries.length > this.limit) {
      this.entries.splice(0, this.entries.length - this.limit);
    }
    return true;
  }

  /**
   * Отменяет последнюю операцию. Возвращает новое состояние или null, если
   * отменять нечего. Сам снимок снимается со стека; повторный вызов отменит
   * предыдущий шаг. hasRotated берётся из current и не откатывается.
   */
  undo(current: SceneState): SceneState | null {
    const previous = this.entries.pop();
    if (!previous) return null;
    return withSceneValues(current, previous);
  }

  /** Верхний снимок без снятия со стека (копия) — для проверок и отладки. */
  peek(): SceneState | null {
    const top = this.entries[this.entries.length - 1];
    return top ? copySceneState(top) : null;
  }

  /** Полностью очищает историю (например, при аварийной остановке сцены). */
  clear(): void {
    this.entries.length = 0;
  }
}

/**
 * Стек временных шагов измерительных инструментов («Визир» и «Пипетка», #33).
 *
 * Замеры и пробы не входят в SceneState и localStorage, но когда у сцены есть
 * история отмены, стек хранит предыдущие снимки результата инструмента.
 * Благодаря этому «Отменить» сначала снимает свежие замеры/пробы, не откатывая
 * молча настройки сцены (поворот, свет, масштаб, модель). При любом новом
 * коммите сцены, переключении вкладки, закрытии панели или сбросе инструментов
 * стек очищается.
 */
export class ToolUndoStack<T> {
  private readonly entries: T[] = [];
  private readonly limit: number;

  constructor(limit: number = HISTORY_LIMIT) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError('Предел стека отмены инструмента должен быть целым положительным числом');
    }
    this.limit = limit;
  }

  get size(): number {
    return this.entries.length;
  }

  get canUndo(): boolean {
    return this.entries.length > 0;
  }

  get capacity(): number {
    return this.limit;
  }

  push(previous: T): void {
    this.entries.push(previous);
    if (this.entries.length > this.limit) {
      this.entries.splice(0, this.entries.length - this.limit);
    }
  }

  pop(): T | undefined {
    return this.entries.pop();
  }

  peek(): T | undefined {
    return this.entries[this.entries.length - 1];
  }

  clear(): void {
    this.entries.length = 0;
  }
}

export interface UndoAvailabilityInput {
  /** В стеке истории сцены есть хотя бы один шаг. */
  readonly historyCanUndo: boolean;
  /** Идёт анимация света, уже сдвинувшая сцену относительно operationBase (#34). */
  readonly hasActiveLightAnimationDelta: boolean;
}

/**
 * Доступна ли кнопка «Отменить» прямо сейчас.
 *
 * При пустой истории сцены замеры визира и пробы пипетки сами по себе не
 * включают «Отменить» (критерий #33 и инварианты E2E 23.4). Кнопка становится
 * доступной при непустом стеке сцены либо когда запущена анимация света и
 * сцена уже сдвинулась (#34) — поведение кнопки совпадает с Ctrl+Z.
 */
export function isUndoAvailable(input: UndoAvailabilityInput): boolean {
  return input.historyCanUndo || input.hasActiveLightAnimationDelta;
}
