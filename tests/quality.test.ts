import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DESKTOP_QUALITY,
  TOUCH_QUALITY,
  type TouchDetectionEnv,
  isIPadLikeDevice,
  prefersTouchQuality,
  qualityFor,
} from '../src/quality';

const matcherFor =
  (matched: readonly string[]) =>
  (query: string): boolean =>
    matched.includes(query);

describe('профиль качества рендера', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('на сенсорном iPad снижает плотность пикселей, отключает MSAA и уменьшает карты теней', () => {
    const quality = qualityFor(true);
    expect(quality).toBe(TOUCH_QUALITY);
    expect(quality.pixelRatioCap).toBe(1.5);
    expect(quality.antialias).toBe(false);
    expect(quality.shadowMapSize).toBe(1024);
  });

  it('на компьютере сохраняет максимальную чёткость и карты 2048²', () => {
    const quality = qualityFor(false);
    expect(quality).toBe(DESKTOP_QUALITY);
    expect(quality.pixelRatioCap).toBe(2);
    expect(quality.antialias).toBe(true);
    expect(quality.shadowMapSize).toBe(2048);
  });

  it('сенсорный профиль требует меньше памяти под тени и экранный буфер', () => {
    const screenFactor = (TOUCH_QUALITY.pixelRatioCap / DESKTOP_QUALITY.pixelRatioCap) ** 2;
    const shadowFactor = (TOUCH_QUALITY.shadowMapSize / DESKTOP_QUALITY.shadowMapSize) ** 2;
    expect(screenFactor).toBeLessThan(0.6);
    expect(shadowFactor).toBe(0.25);
  });

  it('основной сенсорный указатель включает облегчённый профиль', () => {
    const queries: string[] = [];
    expect(
      prefersTouchQuality((query) => {
        queries.push(query);
        return query === '(pointer: coarse)';
      }),
    ).toBe(true);
    expect(queries).toEqual(['(pointer: coarse)']);
    expect(prefersTouchQuality(() => false)).toBe(false);
  });

  it('ошибка или отсутствие matchMedia оставляет настольный профиль', () => {
    expect(
      prefersTouchQuality(() => {
        throw new Error('matchMedia недоступен');
      }),
    ).toBe(false);
  });

  it('iPadOS с Magic Keyboard и трекпадом (Macintosh/MacIntel + maxTouchPoints > 1) остаётся на iPad-профиле', () => {
    const ipadMagicKeyboard: TouchDetectionEnv = {
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
      platform: 'MacIntel',
      maxTouchPoints: 5,
    };
    const fineTrackpadMatcher = matcherFor(['(hover: hover)', '(any-pointer: coarse)']);

    expect(isIPadLikeDevice(ipadMagicKeyboard)).toBe(true);
    expect(prefersTouchQuality(fineTrackpadMatcher, ipadMagicKeyboard)).toBe(true);
    expect(prefersTouchQuality(() => false, ipadMagicKeyboard)).toBe(true);
  });

  it('iPadOS определяется даже если указан только Macintosh в UA или только platform MacIntel при maxTouchPoints > 1', () => {
    expect(
      isIPadLikeDevice({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
        platform: '',
        maxTouchPoints: 5,
      }),
    ).toBe(true);
    expect(
      isIPadLikeDevice({
        userAgent: '',
        platform: 'MacIntel',
        maxTouchPoints: 5,
      }),
    ).toBe(true);
    expect(
      isIPadLikeDevice({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 1,
      }),
    ).toBe(false);
  });

  it('явный iPad/iPhone/iPod UA с внешней мышью включает сенсорный профиль', () => {
    const mouseOnly = matcherFor(['(hover: hover)']);
    const ipadMobileUa: TouchDetectionEnv = {
      userAgent:
        'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      platform: 'iPad',
      maxTouchPoints: 5,
    };
    const iphoneUa: TouchDetectionEnv = {
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      maxTouchPoints: 5,
    };
    const ipodUa: TouchDetectionEnv = {
      userAgent:
        'Mozilla/5.0 (iPod touch; CPU iPhone OS 15_8 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
      platform: 'iPod',
      maxTouchPoints: 5,
    };

    expect(isIPadLikeDevice(ipadMobileUa)).toBe(true);
    expect(isIPadLikeDevice(iphoneUa)).toBe(false);
    expect(isIPadLikeDevice(ipodUa)).toBe(false);

    expect(prefersTouchQuality(mouseOnly, ipadMobileUa)).toBe(true);
    expect(prefersTouchQuality(mouseOnly, iphoneUa)).toBe(true);
    expect(prefersTouchQuality(mouseOnly, ipodUa)).toBe(true);
  });

  it('Android-планшет или телефон с Bluetooth-мышью включает сенсорный профиль', () => {
    const androidTablet: TouchDetectionEnv = {
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; Pixel Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
      platform: 'Linux armv81',
      maxTouchPoints: 5,
    };
    const androidPhoneHint: TouchDetectionEnv = {
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36',
      maxTouchPoints: 5,
      userAgentData: { mobile: true },
    };
    const btMouseMatcher = matcherFor(['(hover: hover)', '(any-pointer: coarse)']);

    expect(prefersTouchQuality(btMouseMatcher, androidTablet)).toBe(true);
    expect(prefersTouchQuality(btMouseMatcher, androidPhoneHint)).toBe(true);
  });

  it('Android без сенсорного экрана (например, Android TV) остаётся на настольном профиле', () => {
    const androidTv: TouchDetectionEnv = {
      userAgent:
        'Mozilla/5.0 (Linux; Android 12; SHIELD Android TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      maxTouchPoints: 0,
    };
    expect(prefersTouchQuality(matcherFor(['(hover: hover)']), androidTv)).toBe(false);
  });

  it('обычные настольные ОС (macOS, Windows, Linux) остаются на настольном профиле', () => {
    const desktopMatcher = matcherFor(['(hover: hover)']);
    const desktops: TouchDetectionEnv[] = [
      {
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 0,
      },
      {
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        platform: 'Win32',
        maxTouchPoints: 0,
      },
      {
        userAgent:
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        platform: 'Linux x86_64',
        maxTouchPoints: 0,
      },
    ];

    for (const env of desktops) {
      expect(isIPadLikeDevice(env)).toBe(false);
      expect(prefersTouchQuality(desktopMatcher, env)).toBe(false);
    }
  });

  it('ноутбуки Windows и Linux с сенсорным экраном и основной мышью не понижаются до сенсорного профиля', () => {
    const touchLaptopMatcher = matcherFor(['(hover: hover)', '(any-pointer: coarse)']);
    const windowsTouchLaptop: TouchDetectionEnv = {
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      platform: 'Win32',
      maxTouchPoints: 10,
      userAgentData: { mobile: false },
    };
    const linuxTouchLaptop: TouchDetectionEnv = {
      userAgent:
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      platform: 'Linux x86_64',
      maxTouchPoints: 10,
    };
    const substringFalsePositive: TouchDetectionEnv = {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) TripAdvisor/1.0',
      platform: 'Win32',
      maxTouchPoints: 10,
    };

    expect(prefersTouchQuality(touchLaptopMatcher, windowsTouchLaptop)).toBe(false);
    expect(prefersTouchQuality(touchLaptopMatcher, linuxTouchLaptop)).toBe(false);
    expect(prefersTouchQuality(touchLaptopMatcher, substringFalsePositive)).toBe(false);
  });

  it('0-аргументный вызов читает navigator (iPad + Magic Keyboard), а кастомный matcher без env детерминирован', () => {
    vi.stubGlobal('navigator', {
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
      platform: 'MacIntel',
      maxTouchPoints: 5,
    });
    vi.stubGlobal('window', {
      matchMedia: (query: string) => ({ matches: query === '(any-pointer: coarse)' }),
    });

    expect(prefersTouchQuality()).toBe(true);
    expect(prefersTouchQuality(() => false)).toBe(false);
  });

  it('отсутствующий navigator или бросающие геттеры безопасно возвращают false', () => {
    vi.stubGlobal('navigator', undefined);
    vi.stubGlobal('window', undefined);

    expect(isIPadLikeDevice()).toBe(false);
    expect(prefersTouchQuality()).toBe(false);
    expect(prefersTouchQuality(undefined, null)).toBe(false);

    const brokenEnv: TouchDetectionEnv = {
      get userAgent(): string {
        throw new Error('SecurityError');
      },
      get platform(): string {
        throw new Error('SecurityError');
      },
      get maxTouchPoints(): number {
        throw new Error('SecurityError');
      },
      get userAgentData(): { readonly mobile?: boolean } {
        throw new Error('SecurityError');
      },
    };

    expect(isIPadLikeDevice(brokenEnv)).toBe(false);
    expect(
      prefersTouchQuality(() => {
        throw new Error('matchMedia недоступен');
      }, brokenEnv),
    ).toBe(false);
  });
});
