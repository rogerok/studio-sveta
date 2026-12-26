/**
 * Компактная панель режима «Анализ»: выбор отображения (оригинал, Ч/Б,
 * 2/3/5/7/9 тонов), граница света и тени для двух тонов, «Прищур» с
 * ползунком силы, «Зеркало» и «Сбросить».
 *
 * Панель, как и LightPanel, только сообщает о намерениях через колбэки:
 * состоянием сцены, историей и сохранением владеет main.ts. Все подписи
 * русские; дискретные действия и итог движения ползунка озвучиваются через
 * onAnnounce в общий live-регион.
 */

import {
  ANALYSIS_MODE_LABELS,
  DEFAULT_ANALYSIS,
  analysisSettingsEqual,
  isAnalysisModeId,
} from './analysis';
import {
  withAnalysisMirror,
  withAnalysisMode,
  withAnalysisReset,
  withAnalysisSquint,
  withAnalysisThreshold,
  type SceneState,
} from './state';

export type AnalysisOperationKind = 'threshold' | 'squint';

export interface AnalysisPanelCallbacks {
  /** Актуальное состояние сцены в момент действия (не устаревшая копия). */
  getState(): SceneState;
  /** Новое состояние сцены с изменёнными настройками анализа. */
  onChange(next: SceneState): void;
  /** Короткое сообщение для sr-status (role="status"). */
  onAnnounce(text: string): void;
  /** Начало перетаскивания ползунка — один шаг истории на весь жест. */
  onOperationStart(kind: AnalysisOperationKind): void;
  /** Конец перетаскивания ползунка. */
  onOperationEnd(kind: AnalysisOperationKind): void;
  /** Нажата кнопка «Готово». */
  onClose(): void;
}

interface AnalysisPanelDom {
  panel: HTMLElement;
  modes: HTMLButtonElement[];
  thresholdWrap: HTMLElement;
  threshold: HTMLInputElement;
  thresholdValue: HTMLOutputElement;
  squint: HTMLInputElement;
  squintValue: HTMLOutputElement;
  mirror: HTMLButtonElement;
  reset: HTMLButtonElement;
  done: HTMLButtonElement;
}

function need<T extends Element>(root: ParentNode, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`В панели анализа не найден элемент ${selector}`);
  return element;
}

function readDom(panel: HTMLElement): AnalysisPanelDom {
  return {
    panel,
    modes: Array.from(panel.querySelectorAll<HTMLButtonElement>('[data-analysis-mode]')),
    thresholdWrap: need<HTMLElement>(panel, '[data-analysis-control="threshold"]'),
    threshold: need<HTMLInputElement>(panel, '#analysis-threshold'),
    thresholdValue: need<HTMLOutputElement>(panel, '#analysis-threshold-value'),
    squint: need<HTMLInputElement>(panel, '#analysis-squint'),
    squintValue: need<HTMLOutputElement>(panel, '#analysis-squint-value'),
    mirror: need<HTMLButtonElement>(panel, '#analysis-mirror'),
    reset: need<HTMLButtonElement>(panel, '#analysis-reset'),
    done: need<HTMLButtonElement>(panel, '#analysis-done'),
  };
}

export class AnalysisPanel {
  private readonly dom: AnalysisPanelDom;
  private readonly callbacks: AnalysisPanelCallbacks;
  private thresholdPointerActive = false;
  private thresholdPointerId: number | null = null;
  private squintPointerActive = false;
  private squintPointerId: number | null = null;
  private readonly cleanups: Array<() => void> = [];

  constructor(panel: HTMLElement, initialState: SceneState, callbacks: AnalysisPanelCallbacks) {
    this.dom = readDom(panel);
    this.callbacks = callbacks;

    for (const button of this.dom.modes) {
      this.listen(button, 'click', () => this.onModeClick(button));
    }

    const { threshold, squint } = this.dom;
    this.listen(threshold, 'input', this.onThresholdInput);
    this.listen(threshold, 'change', this.onThresholdChange);
    this.listen(threshold, 'pointerdown', this.onThresholdPointerDown);
    this.listen(threshold, 'pointerup', this.onThresholdPointerEnd);
    this.listen(threshold, 'pointercancel', this.onThresholdPointerEnd);
    this.listen(threshold, 'lostpointercapture', this.onThresholdPointerEnd);

    this.listen(squint, 'input', this.onSquintInput);
    this.listen(squint, 'change', this.onSquintChange);
    this.listen(squint, 'pointerdown', this.onSquintPointerDown);
    this.listen(squint, 'pointerup', this.onSquintPointerEnd);
    this.listen(squint, 'pointercancel', this.onSquintPointerEnd);
    this.listen(squint, 'lostpointercapture', this.onSquintPointerEnd);

    this.listen(this.dom.mirror, 'click', this.onMirrorClick);
    this.listen(this.dom.reset, 'click', this.onResetClick);
    this.listen(this.dom.done, 'click', () => this.callbacks.onClose());
    // Отпускание указателя за пределами ползунка ловим на window в фазе захвата,
    // чтобы threshold/squint не зависали в activeSources.
    this.listen(window, 'pointerup', this.onWindowPointerEnd, { capture: true });
    this.listen(window, 'pointercancel', this.onWindowPointerEnd, { capture: true });
    this.listen(window, 'blur', this.onWindowBlur);
    this.sync(initialState);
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

  /** Завершает все незакрытые непрерывные операции ползунков панели. */
  endActiveOperations(): void {
    if (this.thresholdPointerActive) {
      this.thresholdPointerActive = false;
      this.thresholdPointerId = null;
      this.callbacks.onOperationEnd('threshold');
    }
    if (this.squintPointerActive) {
      this.squintPointerActive = false;
      this.squintPointerId = null;
      this.callbacks.onOperationEnd('squint');
    }
  }

  /** Снимает все слушатели панели и закрывает активные непрерывные операции. */
  dispose(): void {
    this.endActiveOperations();
    while (this.cleanups.length > 0) {
      this.cleanups.pop()?.();
    }
  }

  /** Приводит кнопки, ползунки, подписи и видимость границы в соответствие снимку. */
  sync(state: SceneState): void {
    const settings = state.analysis;
    for (const button of this.dom.modes) {
      const active = button.dataset.analysisMode === settings.mode;
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
      button.classList.toggle('is-active', active);
    }

    const roundedThreshold = Math.round(settings.threshold);
    this.dom.thresholdWrap.hidden = settings.mode !== 'tones2';
    if (this.dom.threshold.valueAsNumber !== roundedThreshold) {
      this.dom.threshold.value = String(roundedThreshold);
    }
    this.dom.threshold.style.setProperty('--fill', `${roundedThreshold}%`);
    this.dom.threshold.setAttribute('aria-valuetext', `${roundedThreshold}%`);
    this.dom.thresholdValue.textContent = `${roundedThreshold}%`;

    const roundedSquint = Math.round(settings.squint);
    if (this.dom.squint.valueAsNumber !== roundedSquint) {
      this.dom.squint.value = String(roundedSquint);
    }
    this.dom.squint.style.setProperty('--fill', `${roundedSquint}%`);
    this.dom.squint.setAttribute('aria-valuetext', `${roundedSquint}%`);
    this.dom.squintValue.textContent = `${roundedSquint}%`;

    this.dom.mirror.setAttribute('aria-pressed', settings.mirrored ? 'true' : 'false');
    // «Сбросить» остаётся доступной и в исходном состоянии: художник может
    // нажать её, чтобы убедиться, что все настройки анализа уже сняты.
    this.dom.panel.dataset.analysisReset = analysisSettingsEqual(settings, DEFAULT_ANALYSIS)
      ? 'already'
      : 'available';
    this.dom.panel.dataset.analysisMode = settings.mode;
  }

  private onModeClick(button: HTMLButtonElement): void {
    const mode = button.dataset.analysisMode;
    if (!isAnalysisModeId(mode)) return;
    const before = this.callbacks.getState();
    const next = withAnalysisMode(before, mode);
    if (next === before) return;
    this.callbacks.onChange(next);
    this.callbacks.onAnnounce(`Режим анализа: ${ANALYSIS_MODE_LABELS[mode]}.`);
  }

  private readonly onThresholdInput = (): void => {
    const value = this.dom.threshold.valueAsNumber;
    if (!Number.isFinite(value)) return;
    this.callbacks.onChange(withAnalysisThreshold(this.callbacks.getState(), Math.round(value)));
  };

  private readonly onThresholdChange = (): void => {
    const value = Math.round(this.callbacks.getState().analysis.threshold);
    if (this.callbacks.getState().analysis.mode === 'tones2') {
      this.callbacks.onAnnounce(`Граница света и тени: ${value}%.`);
    }
  };

  private readonly onThresholdPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const pointerId = typeof event.pointerId === 'number' ? event.pointerId : null;
    if (this.thresholdPointerActive) {
      if (
        event.isPrimary &&
        this.thresholdPointerId !== null &&
        pointerId !== null &&
        pointerId !== this.thresholdPointerId
      ) {
        this.thresholdPointerActive = false;
        this.thresholdPointerId = null;
        this.callbacks.onOperationEnd('threshold');
      } else {
        return;
      }
    }
    this.thresholdPointerActive = true;
    this.thresholdPointerId = pointerId;
    this.callbacks.onOperationStart('threshold');
  };

  private readonly onThresholdPointerEnd = (event?: PointerEvent): void => {
    if (!this.thresholdPointerActive) return;
    if (
      event &&
      this.thresholdPointerId !== null &&
      typeof event.pointerId === 'number' &&
      event.pointerId !== this.thresholdPointerId
    ) {
      return;
    }
    this.thresholdPointerActive = false;
    this.thresholdPointerId = null;
    this.callbacks.onOperationEnd('threshold');
  };

  private readonly onSquintInput = (): void => {
    const value = this.dom.squint.valueAsNumber;
    if (!Number.isFinite(value)) return;
    this.callbacks.onChange(withAnalysisSquint(this.callbacks.getState(), Math.round(value)));
  };

  private readonly onSquintChange = (): void => {
    const value = Math.round(this.callbacks.getState().analysis.squint);
    this.callbacks.onAnnounce(`Прищур: ${value}%.`);
  };

  private readonly onSquintPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const pointerId = typeof event.pointerId === 'number' ? event.pointerId : null;
    if (this.squintPointerActive) {
      if (
        event.isPrimary &&
        this.squintPointerId !== null &&
        pointerId !== null &&
        pointerId !== this.squintPointerId
      ) {
        this.squintPointerActive = false;
        this.squintPointerId = null;
        this.callbacks.onOperationEnd('squint');
      } else {
        return;
      }
    }
    this.squintPointerActive = true;
    this.squintPointerId = pointerId;
    this.callbacks.onOperationStart('squint');
  };

  private readonly onSquintPointerEnd = (event?: PointerEvent): void => {
    if (!this.squintPointerActive) return;
    if (
      event &&
      this.squintPointerId !== null &&
      typeof event.pointerId === 'number' &&
      event.pointerId !== this.squintPointerId
    ) {
      return;
    }
    this.squintPointerActive = false;
    this.squintPointerId = null;
    this.callbacks.onOperationEnd('squint');
  };

  private readonly onMirrorClick = (): void => {
    const before = this.callbacks.getState();
    const mirrored = !before.analysis.mirrored;
    const next = withAnalysisMirror(before, mirrored);
    if (next === before) return;
    this.callbacks.onChange(next);
    this.callbacks.onAnnounce(mirrored ? 'Зеркало включено.' : 'Зеркало выключено.');
  };

  private readonly onResetClick = (): void => {
    const before = this.callbacks.getState();
    const next = withAnalysisReset(before);
    if (next === before) {
      this.callbacks.onAnnounce('Анализ уже в исходном состоянии.');
      return;
    }
    this.callbacks.onChange(next);
    this.callbacks.onAnnounce('Анализ сброшен. Исходное изображение.');
  };

  /** Завершает активный жест ползунка, даже если указатель отпустили вне элемента. */
  private readonly onWindowPointerEnd = (event: PointerEvent): void => {
    if (this.thresholdPointerActive) this.onThresholdPointerEnd(event);
    if (this.squintPointerActive) this.onSquintPointerEnd(event);
  };

  /** Сворачивание окна/потеря фокуса могут оборвать жест ползунка без pointerup. */
  private readonly onWindowBlur = (): void => {
    this.endActiveOperations();
  };
}
