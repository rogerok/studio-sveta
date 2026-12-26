import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const cssSource = readFileSync(resolve(rootDir, 'src/style.css'), 'utf8');

interface CssRule {
  media: string | null;
  selectors: string[];
  declarations: Record<string, string>;
  index: number;
}

const OVERLAY_CLASSES = [
  '.hint',
  '.pill-button',
  '.light-trigger',
  '.toast',
  '.save-notice',
  '.light-panel',
  '.model-panel',
  '.analysis-panel',
] as const;

const SOLID_OVERLAY_CLASSES = [
  '.hint',
  '.pill-button',
  '.light-trigger',
  '.toast',
  '.save-notice',
] as const;

const PANEL_CLASSES = ['.light-panel', '.model-panel', '.analysis-panel'] as const;

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function parseDeclarations(block: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const part of block.split(';')) {
    const colon = part.indexOf(':');
    if (colon === -1) continue;
    const prop = part.slice(0, colon).trim().toLowerCase();
    const value = part.slice(colon + 1).trim();
    if (prop && value) {
      result[prop] = value;
    }
  }
  return result;
}

function splitSelectors(raw: string): string[] {
  const selectors: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of raw) {
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      const trimmed = current.trim().replace(/\s+/g, ' ');
      if (trimmed) selectors.push(trimmed);
      current = '';
    } else {
      current += ch;
    }
  }
  const trimmed = current.trim().replace(/\s+/g, ' ');
  if (trimmed) selectors.push(trimmed);
  return selectors;
}

function parseCssRules(css: string, media: string | null = null, offset = 0): CssRule[] {
  const clean = stripComments(css);
  const rules: CssRule[] = [];
  let i = 0;

  while (i < clean.length) {
    const open = clean.indexOf('{', i);
    if (open === -1) break;
    const header = clean.slice(i, open).trim();

    let depth = 1;
    let j = open + 1;
    while (j < clean.length && depth > 0) {
      if (clean[j] === '{') depth += 1;
      else if (clean[j] === '}') depth -= 1;
      j += 1;
    }
    const body = clean.slice(open + 1, j - 1);

    if (header.startsWith('@media')) {
      const mediaQuery = header.replace(/^@media\s+/, '').replace(/\s+/g, ' ').trim();
      rules.push(...parseCssRules(body, mediaQuery, offset + open));
    } else if (!header.startsWith('@')) {
      rules.push({
        media,
        selectors: splitSelectors(header),
        declarations: parseDeclarations(body),
        index: offset + open,
      });
    }
    i = j;
  }

  return rules;
}

function extractRgbaAlphas(value: string): number[] {
  const alphas: number[] = [];
  const regex = /rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(value)) !== null) {
    alphas.push(Number(match[1]));
  }
  return alphas;
}

function selectorSpecificity(selector: string): [number, number, number] {
  // :where(...) всегда имеет нулевую специфичность (0, 0, 0).
  const withoutWhere = selector.replace(/:where\([^()]*\)/g, '');
  const withoutNot = withoutWhere.replace(/:not\(([^()]*)\)/g, '$1');
  const ids = (withoutNot.match(/#[a-zA-Z0-9_-]+/g) ?? []).length;
  const classes = (withoutNot.match(/\.[a-zA-Z0-9_-]+/g) ?? []).length;
  const attrs = (withoutNot.match(/\[[^\]]+\]/g) ?? []).length;
  const pseudoClasses = (withoutNot.match(/(?<!:):[a-zA-Z-]+/g) ?? []).length;
  return [ids, classes + attrs + pseudoClasses, 0];
}

function isTouchMedia(media: string | null): boolean {
  if (!media) return false;
  return media.includes('(any-pointer: coarse)') && media.includes('(hover: none)');
}

function isPhoneOverrideSelector(selector: string, className: string): boolean {
  return selector.includes('[data-phone="true"]') && selector.endsWith(` ${className}`);
}

const allRules = parseCssRules(cssSource);

describe('отключение тяжёлого backdrop-filter на iPad и мобильных (issue #24)', () => {
  it('сохраняет desktop-размытие для всех восьми оверлеев и панелей и не оставляет неучтённых blur-слоёв', () => {
    const blurredSelectors = new Set<string>();

    for (const rule of allRules) {
      const bf = rule.declarations['backdrop-filter'] ?? '';
      const wbf = rule.declarations['-webkit-backdrop-filter'] ?? '';
      if (!/blur\(/i.test(bf) && !/blur\(/i.test(wbf)) continue;

      expect(rule.media).toBeNull();
      expect(bf).toMatch(/blur\(/i);
      expect(wbf).toMatch(/blur\(/i);
      for (const selector of rule.selectors) {
        blurredSelectors.add(selector);
      }
    }

    expect([...blurredSelectors].sort()).toEqual([...OVERLAY_CLASSES].sort());
  });

  it('отключает backdrop-filter и -webkit-backdrop-filter в @media (any-pointer: coarse), (hover: none) для всех слоёв поверх WebGL', () => {
    const touchRules = allRules.filter((rule) => isTouchMedia(rule.media));
    expect(touchRules.length).toBeGreaterThan(0);

    const lastDesktopBlurIndex = Math.max(
      ...allRules
        .filter((rule) => rule.media === null && /blur\(/i.test(rule.declarations['backdrop-filter'] ?? ''))
        .map((rule) => rule.index),
    );

    for (const className of OVERLAY_CLASSES) {
      const matching = touchRules.filter((rule) => rule.selectors.includes(className));
      expect(matching.length, `нет правила для ${className} в @media (any-pointer: coarse), (hover: none)`).toBeGreaterThan(0);

      const disablesBlur = matching.some(
        (rule) =>
          rule.index > lastDesktopBlurIndex &&
          rule.declarations['backdrop-filter'] === 'none' &&
          rule.declarations['-webkit-backdrop-filter'] === 'none',
      );
      expect(disablesBlur, `${className} не отключает backdrop-filter и -webkit-backdrop-filter`).toBe(true);
    }
  });

  it('подменяет фон на плотный графит в @media (any-pointer: coarse), (hover: none)', () => {
    const touchRules = allRules.filter((rule) => isTouchMedia(rule.media));

    for (const className of SOLID_OVERLAY_CLASSES) {
      const bgRule = touchRules.find(
        (rule) => rule.selectors.includes(className) && Boolean(rule.declarations.background),
      );
      expect(bgRule, `нет плотного фона для ${className}`).toBeDefined();
      const alphas = extractRgbaAlphas(bgRule!.declarations.background);
      expect(alphas.length).toBeGreaterThan(0);
      expect(Math.min(...alphas)).toBeGreaterThanOrEqual(0.94);
    }

    for (const className of PANEL_CLASSES) {
      const bgRule = touchRules.find(
        (rule) => rule.selectors.includes(className) && Boolean(rule.declarations.background),
      );
      expect(bgRule, `нет плотного градиента для ${className}`).toBeDefined();
      expect(bgRule!.declarations.background).toMatch(/linear-gradient/i);
      const alphas = extractRgbaAlphas(bgRule!.declarations.background);
      expect(alphas.length).toBeGreaterThanOrEqual(2);
      expect(Math.min(...alphas)).toBeGreaterThanOrEqual(0.98);
    }
  });

  it('отключает backdrop-filter и уплотняет графитовый фон для телефонной раскладки [data-phone="true"]', () => {
    const lastDesktopBlurIndex = Math.max(
      ...allRules
        .filter((rule) => rule.media === null && /blur\(/i.test(rule.declarations['backdrop-filter'] ?? ''))
        .map((rule) => rule.index),
    );

    for (const className of OVERLAY_CLASSES) {
      const phoneRules = allRules.filter(
        (rule) => rule.media === null && rule.selectors.some((sel) => isPhoneOverrideSelector(sel, className)),
      );
      const disablesBlur = phoneRules.some(
        (rule) =>
          rule.index > lastDesktopBlurIndex &&
          rule.declarations['backdrop-filter'] === 'none' &&
          rule.declarations['-webkit-backdrop-filter'] === 'none',
      );
      expect(disablesBlur, `[data-phone="true"] не отключает backdrop-filter для ${className}`).toBe(true);

      const bgRule = phoneRules.find((rule) => Boolean(rule.declarations.background));
      expect(bgRule, `[data-phone="true"] не задаёт плотный фон для ${className}`).toBeDefined();
      const alphas = extractRgbaAlphas(bgRule!.declarations.background);
      expect(alphas.length).toBeGreaterThan(0);

      if ((PANEL_CLASSES as readonly string[]).includes(className)) {
        expect(bgRule!.declarations.background).toMatch(/linear-gradient/i);
        expect(Math.min(...alphas)).toBeGreaterThanOrEqual(0.98);
      } else {
        expect(Math.min(...alphas)).toBeGreaterThanOrEqual(0.94);
      }
    }
  });

  it('не перебивает по специфичности состояния .undo-button:disabled, .analysis-trigger[aria-expanded="true"] и :hover', () => {
    const higherStateRules = [
      { selector: '.undo-button:disabled', minSpecificity: 2 },
      { selector: '.analysis-trigger[aria-expanded="true"]', minSpecificity: 2 },
      { selector: '.light-trigger:hover', minSpecificity: 2 },
      { selector: '.pill-button:hover:not(:disabled)', minSpecificity: 3 },
    ];

    for (const state of higherStateRules) {
      const exists = allRules.some((rule) => rule.selectors.includes(state.selector) && Boolean(rule.declarations.background));
      expect(exists, `исходное правило ${state.selector} не найдено`).toBe(true);
      expect(selectorSpecificity(state.selector)[1]).toBeGreaterThanOrEqual(state.minSpecificity);
    }

    const mobilePillOverrides = allRules.filter((rule) => {
      if (!rule.declarations.background && !rule.declarations['border-color']) return false;
      const isTouch = isTouchMedia(rule.media);
      return rule.selectors.some(
        (sel) =>
          (isTouch && (sel === '.pill-button' || sel === '.light-trigger')) ||
          isPhoneOverrideSelector(sel, '.pill-button') ||
          isPhoneOverrideSelector(sel, '.light-trigger'),
      );
    });

    expect(mobilePillOverrides.length).toBeGreaterThan(0);
    for (const rule of mobilePillOverrides) {
      for (const selector of rule.selectors) {
        const [ids, classLevel] = selectorSpecificity(selector);
        expect(ids, `неожиданный ID в селекторе ${selector}`).toBe(0);
        expect(classLevel, `селектор ${selector} имеет слишком высокую специфичность и перебьёт состояния кнопок`).toBe(1);
      }
    }
  });
});
