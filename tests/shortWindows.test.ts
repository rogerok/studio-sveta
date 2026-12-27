import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  FRAME_INSET,
  fitFrameRect,
  freeStageRect,
  sampleStageBackground,
} from '../src/composition';
import {
  FRAME,
  SILHOUETTE_BOTTOM,
  bottomPanelHeight,
  computeFrame,
  isShortBottomLayout,
  layoutInfo,
  sceneBackgroundCenter,
} from '../src/framing';
import { PHOTO_RATIOS, cropBackgroundPlacement } from '../src/photoExport';

const HERE = path.dirname(fileURLToPath(import.meta.url));

describe('issue #1: короткие и квадратные окна (480×360, 512×384, 600×400, 500×500, 640×480)', () => {
  const SHORT_WINDOWS: Array<[number, number, boolean, number, number]> = [
    // [width, height, narrow, controlsBottom, expectedReserveBottom]
    [480, 360, true, 102, 159],
    [512, 384, true, 102, 168],
    [600, 400, true, 52, 174],
    [500, 500, true, 102, 212],
    [640, 480, false, 52, 204],
  ];

  it.each(SHORT_WINDOWS)(
    '%i×%i: резерв ниже высоты окна, свободной высоты ≥55%%, модель видна и не перекрывается',
    (width, height, narrow, controlsBottom, expectedReserveBottom) => {
      const layout = layoutInfo(width, height);
      expect(layout).toEqual({
        mode: 'bottom',
        narrow,
        phone: false,
        reserveRight: 0,
        reserveBottom: expectedReserveBottom,
      });
      expect(layout.reserveBottom).toBeLessThan(height);
      expect(height - layout.reserveBottom).toBeGreaterThanOrEqual(height * 0.55);
      expect(isShortBottomLayout(width, height)).toBe(true);

      // Кадр с верхним отступом под шапку: силуэт целиком между controlsBottom и reserveBottom.
      const reserveTop = controlsBottom + 4;
      const frame = computeFrame(width, height, 1, reserveTop);
      expect(Number.isFinite(frame.pxPerUnit)).toBe(true);
      expect(frame.pxPerUnit).toBeGreaterThan(8);
      const headTop = frame.centerY - 4 * frame.pxPerUnit;
      const silhouetteBottom = height / 2 - (SILHOUETTE_BOTTOM - frame.cameraY) * frame.pxPerUnit;
      expect(headTop).toBeGreaterThan(controlsBottom);
      expect(silhouetteBottom).toBeLessThan(height - layout.reserveBottom);

      // Высота нижней панели совпадает с резервом и остаётся ниже верхних кнопок.
      const panelH = bottomPanelHeight(layout, height, controlsBottom);
      expect(panelH).toBe(layout.reserveBottom - FRAME.bottomInset - FRAME.bottomGap);
      const panelTop = height - FRAME.bottomInset - panelH;
      expect(panelTop).toBeGreaterThanOrEqual(controlsBottom + 8);
      expect(panelTop).toBeGreaterThan(silhouetteBottom + 16);
    },
  );

  it('bottomPanelHeight не даёт панели наехать на верхние кнопки даже при высокой шапке (200% текст)', () => {
    for (const [width, height] of [
      [480, 360],
      [512, 384],
      [600, 400],
      [500, 500],
      [640, 480],
    ]) {
      const layout = layoutInfo(width, height);
      for (const controlsBottom of [102, 180, 240]) {
        const panelH = bottomPanelHeight(layout, height, controlsBottom);
        const panelTop = height - FRAME.bottomInset - panelH;
        expect(panelTop, `${width}×${height} controls=${controlsBottom}`).toBeGreaterThanOrEqual(
          controlsBottom + 8,
        );
      }
    }
  });

  it('reserveBottom растёт монотонно с высотой без скачков и сходится к 412/328', () => {
    for (const [width, fullReserve] of [
      [500, FRAME.bottomNarrowHeight + FRAME.bottomInset + FRAME.bottomGap],
      [700, FRAME.bottomHeight + FRAME.bottomInset + FRAME.bottomGap],
    ] as const) {
      let prev = 0;
      for (let height = 300; height <= 1200; height += 10) {
        const info = layoutInfo(width, height);
        if (info.mode !== 'bottom') continue;
        expect(info.reserveBottom).toBeLessThan(height);
        expect(info.reserveBottom).toBeGreaterThanOrEqual(prev);
        expect(info.reserveBottom).toBeLessThanOrEqual(fullReserve);
        prev = info.reserveBottom;
      }
      expect(layoutInfo(width, 900).reserveBottom).toBe(fullReserve);
    }
  });

  it('свободная область и все 5 форматов рамки валидны на коротких и квадратных окнах', () => {
    for (const [width, height] of [
      [480, 360],
      [512, 384],
      [600, 400],
      [500, 500],
      [640, 480],
    ]) {
      const stage = freeStageRect(width, height, 0);
      expect(stage.width).toBe(width);
      expect(stage.height).toBeGreaterThanOrEqual(height * 0.55);
      for (const ratio of PHOTO_RATIOS) {
        const crop = fitFrameRect(ratio.id, stage, FRAME_INSET);
        expect(crop, `${width}×${height} ${ratio.id}`).not.toBeNull();
        expect(crop!.width).toBeGreaterThan(50);
        expect(crop!.height).toBeGreaterThan(50);
      }
    }
  });

  it('стандартные десктоп, iPad и телефоны не меняются и не включают data-short', () => {
    const standard: Array<[number, number, ReturnType<typeof layoutInfo>]> = [
      [820, 1180, { mode: 'bottom', narrow: false, phone: false, reserveRight: 0, reserveBottom: 328 }],
      [1180, 820, { mode: 'side', narrow: false, phone: false, reserveRight: 368, reserveBottom: 0 }],
      [768, 1024, { mode: 'bottom', narrow: false, phone: false, reserveRight: 0, reserveBottom: 328 }],
      [1024, 768, { mode: 'side', narrow: false, phone: false, reserveRight: 368, reserveBottom: 0 }],
      [1920, 1080, { mode: 'side', narrow: false, phone: false, reserveRight: 368, reserveBottom: 0 }],
      [1440, 900, { mode: 'side', narrow: false, phone: false, reserveRight: 368, reserveBottom: 0 }],
      [540, 900, { mode: 'bottom', narrow: true, phone: false, reserveRight: 0, reserveBottom: 412 }],
      [481, 854, { mode: 'bottom', narrow: true, phone: false, reserveRight: 0, reserveBottom: 412 }],
      [390, 844, { mode: 'bottom', narrow: true, phone: true, reserveRight: 0, reserveBottom: 343 }],
      [320, 568, { mode: 'bottom', narrow: true, phone: true, reserveRight: 0, reserveBottom: 238 }],
      [844, 390, { mode: 'side', narrow: false, phone: true, reserveRight: 336, reserveBottom: 0 }],
      [568, 320, { mode: 'side', narrow: false, phone: true, reserveRight: 336, reserveBottom: 0 }],
    ];
    for (const [w, h, expected] of standard) {
      expect(layoutInfo(w, h), `${w}×${h}`).toEqual(expected);
      expect(isShortBottomLayout(w, h), `short ${w}×${h}`).toBe(false);
    }
  });
});

describe('issue #19: --scene-x и центр студийного фона в боковой раскладке', () => {
  it('1180×820: --scene-x = 34.407% (совпадает с centerX = 406 px слева от панели), а не 65.593%', () => {
    const frame = computeFrame(1180, 820, 1);
    const bg = sceneBackgroundCenter(1180, 820, 0);
    expect(frame.centerX).toBe(406);
    expect(bg.xPercent).toBe(34.407);
    expect(bg.yPercent).toBe(50);
    expect(bg.xPercent).toBeCloseTo((frame.centerX / 1180) * 100, 3);
  });

  it('820×1180 и другие нижние раскладки: --scene-x = 50%', () => {
    expect(sceneBackgroundCenter(820, 1180, 0)).toEqual({ xPercent: 50, yPercent: 36.102 });
    expect(sceneBackgroundCenter(540, 900, 0).xPercent).toBe(50);
    expect(sceneBackgroundCenter(480, 360, 106).xPercent).toBe(50);
  });

  it('для любой боковой раскладки xPercent = ((width - reserveRight) / 2 / width) * 100 (< 50%)', () => {
    for (const [w, h] of [
      [1180, 820],
      [1920, 1080],
      [1440, 900],
      [1024, 768],
      [844, 390],
      [568, 320],
    ]) {
      const info = layoutInfo(w, h);
      expect(info.mode).toBe('side');
      const expectedX = Number(((((w - info.reserveRight) / 2) / w) * 100).toFixed(3));
      const bg = sceneBackgroundCenter(w, h, 0);
      expect(bg.xPercent, `${w}×${h}`).toBe(expectedX);
      expect(bg.xPercent).toBeLessThan(50);
    }
  });

  it('PNG-экспорт (cropBackgroundPlacement) и пипетка (sampleStageBackground) центрированы за моделью на 1180×820', () => {
    const w = 1180;
    const h = 820;
    const bg = sceneBackgroundCenter(w, h, 0);
    const stage = freeStageRect(w, h, 0);
    // В свободном кропе боковой раскладки светлое пятно фона ложится ровно в центр PNG (50%).
    const placement = cropBackgroundPlacement(w, h, stage, 2360, 2384, bg.xPercent, bg.yPercent);
    expect(placement.centerXPercent).toBeCloseTo(50, 2);
    expect(placement.centerYPercent).toBeCloseTo(50, 2);

    // В точке центра модели (406, 410) пипетка видит самый светлый стоп #a4a6a8,
    // и он ярче, чем точка под правой панелью (1000, 410).
    const behindModel = sampleStageBackground(406, 410, w, h, bg.xPercent, bg.yPercent);
    const underRightPanel = sampleStageBackground(1000, 410, w, h, bg.xPercent, bg.yPercent);
    expect(behindModel).toEqual({ r: 164, g: 166, b: 168 });
    expect(behindModel.r).toBeGreaterThan(underRightPanel.r);
  });

  it('src/main.ts использует sceneBackgroundCenter и не содержит старой формулы с +reserveRight', () => {
    const mainSource = fs.readFileSync(path.resolve(HERE, '..', 'src', 'main.ts'), 'utf8');
    expect(mainSource).toContain('sceneBackgroundCenter(width, height, reserveTop)');
    expect(mainSource).not.toContain('layout.reserveRight + (width - layout.reserveRight) / 2');
  });
});
