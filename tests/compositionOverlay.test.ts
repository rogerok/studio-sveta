import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  drawCompositionOverlay,
  type CompositionOverlayInput,
} from '../src/compositionPanel';

class FakeSvgNode {
  readonly tag: string;
  readonly attributes = new Map<string, string>();
  readonly childNodes: FakeSvgNode[] = [];
  textContent = '';

  constructor(tag: string) {
    this.tag = tag;
  }

  get children(): FakeSvgNode[] {
    return this.childNodes;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  appendChild(child: FakeSvgNode): FakeSvgNode {
    this.childNodes.push(child);
    return child;
  }

  replaceChildren(...nodes: FakeSvgNode[]): void {
    this.childNodes.length = 0;
    this.childNodes.push(...nodes);
  }
}

function makeFakeSvg(): {
  svg: SVGSVGElement;
  node: FakeSvgNode;
  replaceChildrenSpy: ReturnType<typeof vi.spyOn>;
  setAttributeSpy: ReturnType<typeof vi.spyOn>;
} {
  const node = new FakeSvgNode('svg');
  const replaceChildrenSpy = vi.spyOn(node, 'replaceChildren');
  const setAttributeSpy = vi.spyOn(node, 'setAttribute');
  return {
    svg: node as unknown as SVGSVGElement,
    node,
    replaceChildrenSpy,
    setAttributeSpy,
  };
}

function baseInput(overrides: Partial<CompositionOverlayInput> = {}): CompositionOverlayInput {
  return {
    width: 800,
    height: 600,
    guide: 'thirds',
    frame: '4:5',
    sighting: null,
    sample: null,
    interactive: false,
    ...overrides,
  };
}

let previousDocument: unknown;
let createElementNSSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  previousDocument = (globalThis as { document?: unknown }).document;
  createElementNSSpy = vi.fn((_ns: string, tag: string) => new FakeSvgNode(tag));
  (globalThis as { document?: unknown }).document = {
    createElementNS: createElementNSSpy,
  };
});

afterEach(() => {
  (globalThis as { document?: unknown }).document = previousDocument;
});

describe('drawCompositionOverlay: кэширование без лишних replaceChildren', () => {
  it('повторный вызов с теми же параметрами не пересоздаёт SVG-дерево и не вызывает replaceChildren', () => {
    const { svg, node, replaceChildrenSpy, setAttributeSpy } = makeFakeSvg();

    drawCompositionOverlay(
      svg,
      baseInput({
        sighting: {
          a: { x: 100, y: 120 },
          b: { x: 240, y: 310 },
          measure: null,
          draft: false,
          snapped: true,
          axisLabel: 'Горизонталь',
        },
        sample: { x: 300, y: 200, hex: '#8899aa' },
        interactive: true,
      }),
    );

    expect(replaceChildrenSpy).toHaveBeenCalledTimes(1);
    expect(setAttributeSpy).toHaveBeenCalledTimes(1);
    expect(node.childNodes.length).toBeGreaterThan(0);
    const createdInitially = createElementNSSpy.mock.calls.length;
    expect(createdInitially).toBeGreaterThan(0);

    // Повторные вызовы с новыми экземплярами объектов, но теми же значениями (горячий путь 60–120 FPS).
    for (let i = 0; i < 10; i += 1) {
      drawCompositionOverlay(
        svg,
        baseInput({
          sighting: {
            a: { x: 100, y: 120 },
            b: { x: 240, y: 310 },
            measure: null,
            draft: false,
            snapped: true,
            axisLabel: 'Горизонталь',
          },
          sample: { x: 300, y: 200, hex: '#8899aa' },
          interactive: true,
        }),
      );
    }

    expect(replaceChildrenSpy).toHaveBeenCalledTimes(1);
    expect(setAttributeSpy).toHaveBeenCalledTimes(1);
    expect(createElementNSSpy).toHaveBeenCalledTimes(createdInitially);
  });

  it('перерисовывает сразу при изменении любого поля: width, height, interactive, frame, guide, sighting, sample', () => {
    const { svg, replaceChildrenSpy } = makeFakeSvg();
    const initialSighting = {
      a: { x: 50, y: 60 },
      b: { x: 180, y: 220 },
      measure: null,
      draft: true,
      snapped: true,
      axisLabel: 'Горизонталь' as const,
    };
    const initialSample = { x: 140, y: 190, hex: '#abcdef' };

    const sequence: Array<[string, CompositionOverlayInput]> = [
      ['initial', baseInput({ sighting: initialSighting, sample: initialSample, interactive: false })],
      ['width', baseInput({ width: 820, sighting: initialSighting, sample: initialSample, interactive: false })],
      ['height', baseInput({ width: 820, height: 640, sighting: initialSighting, sample: initialSample, interactive: false })],
      ['interactive', baseInput({ width: 820, height: 640, sighting: initialSighting, sample: initialSample, interactive: true })],
      ['frame', baseInput({ width: 820, height: 640, frame: '1:1', sighting: initialSighting, sample: initialSample, interactive: true })],
      ['guide', baseInput({ width: 820, height: 640, frame: '1:1', guide: 'golden', sighting: initialSighting, sample: initialSample, interactive: true })],
      [
        'sighting a.x',
        baseInput({
          width: 820,
          height: 640,
          frame: '1:1',
          guide: 'golden',
          sighting: { ...initialSighting, a: { x: 55, y: 60 } },
          sample: initialSample,
          interactive: true,
        }),
      ],
      [
        'sighting b.y',
        baseInput({
          width: 820,
          height: 640,
          frame: '1:1',
          guide: 'golden',
          sighting: { ...initialSighting, a: { x: 55, y: 60 }, b: { x: 180, y: 240 } },
          sample: initialSample,
          interactive: true,
        }),
      ],
      [
        'sighting draft',
        baseInput({
          width: 820,
          height: 640,
          frame: '1:1',
          guide: 'golden',
          sighting: { ...initialSighting, a: { x: 55, y: 60 }, b: { x: 180, y: 240 }, draft: false },
          sample: initialSample,
          interactive: true,
        }),
      ],
      [
        'sighting axisLabel',
        baseInput({
          width: 820,
          height: 640,
          frame: '1:1',
          guide: 'golden',
          sighting: {
            ...initialSighting,
            a: { x: 55, y: 60 },
            b: { x: 180, y: 240 },
            draft: false,
            axisLabel: 'Вертикаль',
          },
          sample: initialSample,
          interactive: true,
        }),
      ],
      [
        'sighting snapped',
        baseInput({
          width: 820,
          height: 640,
          frame: '1:1',
          guide: 'golden',
          sighting: {
            ...initialSighting,
            a: { x: 55, y: 60 },
            b: { x: 180, y: 240 },
            draft: false,
            snapped: false,
            axisLabel: 'Вертикаль',
          },
          sample: initialSample,
          interactive: true,
        }),
      ],
      [
        'sighting null',
        baseInput({
          width: 820,
          height: 640,
          frame: '1:1',
          guide: 'golden',
          sighting: null,
          sample: initialSample,
          interactive: true,
        }),
      ],
      [
        'sample x',
        baseInput({
          width: 820,
          height: 640,
          frame: '1:1',
          guide: 'golden',
          sighting: null,
          sample: { x: 145, y: 190, hex: '#abcdef' },
          interactive: true,
        }),
      ],
      [
        'sample hex',
        baseInput({
          width: 820,
          height: 640,
          frame: '1:1',
          guide: 'golden',
          sighting: null,
          sample: { x: 145, y: 190, hex: '#112233' },
          interactive: true,
        }),
      ],
      [
        'sample null',
        baseInput({
          width: 820,
          height: 640,
          frame: '1:1',
          guide: 'golden',
          sighting: null,
          sample: null,
          interactive: true,
        }),
      ],
    ];

    let expectedCalls = 0;
    for (const [label, input] of sequence) {
      drawCompositionOverlay(svg, input);
      expectedCalls += 1;
      expect(replaceChildrenSpy, label).toHaveBeenCalledTimes(expectedCalls);
      // Повтор с тем же входом не добавляет вызов.
      drawCompositionOverlay(svg, input);
      expect(replaceChildrenSpy, `${label} (repeat)`).toHaveBeenCalledTimes(expectedCalls);
    }
  });

  it('замечает мутацию вложенных объектов sighting/sample по месту и внешнюю очистку SVG', () => {
    const { svg, node, replaceChildrenSpy } = makeFakeSvg();
    const mutableSighting = {
      a: { x: 10, y: 20 },
      b: { x: 100, y: 120 },
      measure: null,
      draft: true,
    };
    const mutableSample = { x: 50, y: 60, hex: '#445566' };
    const input = baseInput({ sighting: mutableSighting, sample: mutableSample });

    drawCompositionOverlay(svg, input);
    expect(replaceChildrenSpy).toHaveBeenCalledTimes(1);

    // Мутация координат на том же объекте sighting должна вызвать перерисовку.
    mutableSighting.b.x = 130;
    drawCompositionOverlay(svg, input);
    expect(replaceChildrenSpy).toHaveBeenCalledTimes(2);

    // Мутация цвета на том же объекте sample должна вызвать перерисовку.
    mutableSample.hex = '#778899';
    drawCompositionOverlay(svg, input);
    expect(replaceChildrenSpy).toHaveBeenCalledTimes(3);

    // Внешняя очистка SVG (как при входе в «Для рисования») должна сбросить попадание в кэш.
    node.replaceChildren();
    expect(node.childNodes.length).toBe(0);
    replaceChildrenSpy.mockClear();

    drawCompositionOverlay(svg, input);
    expect(replaceChildrenSpy).toHaveBeenCalledTimes(1);
    expect(node.childNodes.length).toBeGreaterThan(0);

    // Внешняя смена viewBox также должна вызвать перерисовку.
    node.setAttribute('viewBox', '0 0 1 1');
    drawCompositionOverlay(svg, input);
    expect(replaceChildrenSpy).toHaveBeenCalledTimes(2);
    expect(node.getAttribute('viewBox')).toBe('0 0 800 600');
  });

  it('кэширует независимо для разных SVG-элементов', () => {
    const first = makeFakeSvg();
    const second = makeFakeSvg();
    const input = baseInput();

    drawCompositionOverlay(first.svg, input);
    drawCompositionOverlay(second.svg, input);

    expect(first.replaceChildrenSpy).toHaveBeenCalledTimes(1);
    expect(second.replaceChildrenSpy).toHaveBeenCalledTimes(1);
    expect(first.node.childNodes.length).toBeGreaterThan(0);
    expect(second.node.childNodes.length).toBeGreaterThan(0);

    drawCompositionOverlay(first.svg, input);
    drawCompositionOverlay(second.svg, input);

    expect(first.replaceChildrenSpy).toHaveBeenCalledTimes(1);
    expect(second.replaceChildrenSpy).toHaveBeenCalledTimes(1);
  });
});
