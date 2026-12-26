import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ANALYSIS, type AnalysisSettings } from '../src/analysis';
import { DEFAULT_COMPOSITION, type CompositionSettings } from '../src/composition';
import { LIGHT_RADIUS, degToRad, lightPosition } from '../src/lightMath';
import { resolveLampOptics } from '../src/lightTypes';
import {
  buildShadowSignature,
  evaluateShadowUpdate,
  hasMissingShadowMap,
  hasShadowCastingLight,
  snapshotSpotLightShadow,
  type ShadowEnvironmentSnapshot,
  type ShadowSceneSnapshot,
  type SpotLightLike,
} from '../src/shadowDirty';
import {
  SECOND_LIGHT_DEFAULTS,
  THIRD_LIGHT_DEFAULTS,
  createDefaultState,
  getLamp,
  type LampState,
  type SceneState,
} from '../src/state';

const TEST_SHADOW_CONFIG = {
  focus: 0.8,
  near: 4,
  far: 34,
  bias: -0.0002,
  normalBias: 0.025,
  mapSize: 2048,
} as const;

interface SimulatedRigOptions {
  subjectRevision?: number;
  lift?: number;
  studyAidsVisible?: boolean;
  envVisible?: boolean;
  backdropCastsShadow?: boolean;
  surfaceCastsShadow?: boolean;
  backdropKey?: string | null;
  surfaceKey?: string | null;
}

/**
 * Повторяет логику StudioScene (applyLightAndPose / applyLamp / applyEnvironment)
 * на настоящих THREE.SpotLight и THREE.Group, чтобы тестировать ровно тот же
 * путь съёма теневой сигнатуры, что работает в renderer.ts.
 */
function createSpotFromLamp(lamp: LampState | null): THREE.SpotLight {
  const spot = new THREE.SpotLight(0xffffff, 780, 0, 0.76, 0.55, 2);
  spot.shadow.mapSize.set(TEST_SHADOW_CONFIG.mapSize, TEST_SHADOW_CONFIG.mapSize);
  spot.shadow.camera.near = TEST_SHADOW_CONFIG.near;
  spot.shadow.camera.far = TEST_SHADOW_CONFIG.far;
  spot.shadow.camera.updateProjectionMatrix();
  spot.shadow.focus = TEST_SHADOW_CONFIG.focus;
  spot.shadow.bias = TEST_SHADOW_CONFIG.bias;
  spot.shadow.normalBias = TEST_SHADOW_CONFIG.normalBias;
  spot.target.position.set(0, 0, 0);

  if (!lamp) {
    spot.visible = false;
    spot.castShadow = false;
    return spot;
  }

  const on = lamp.enabled && lamp.intensity > 0;
  const optics = resolveLampOptics(lamp.type, lamp.modifier);
  const pos = lightPosition(lamp.azimuth, lamp.elevation, LIGHT_RADIUS);
  spot.visible = on;
  spot.castShadow = on;
  spot.angle = optics.angleRad;
  spot.penumbra = optics.penumbra;
  spot.shadow.radius = optics.shadowRadius;
  spot.position.set(pos.x, pos.y, pos.z);
  spot.target.position.set(0, 0, 0);
  return spot;
}

function snapshotFromSceneState(
  state: SceneState,
  options: SimulatedRigOptions = {},
): { snapshot: ShadowSceneSnapshot; spots: THREE.SpotLight[] } {
  const subjectRevision = options.subjectRevision ?? 1;
  const lift = options.lift ?? 0;
  // studyAidsVisible влияет только на lampMarkersGroup (castShadow = false) и силуэт.
  void options.studyAidsVisible;

  const pivot = new THREE.Group();
  pivot.rotation.order = 'YXZ';
  pivot.rotation.set(degToRad(state.pitch), degToRad(state.yaw), 0);
  pivot.position.set(0, lift, 0);

  const spots = [
    createSpotFromLamp(getLamp(state, 'primary')),
    createSpotFromLamp(state.secondLight),
    createSpotFromLamp(state.thirdLight),
  ];

  const backdropKey =
    options.backdropKey !== undefined
      ? options.backdropKey
      : state.backdrop
        ? `${state.backdrop.id}:${state.surface ? 'floor' : 'wall'}`
        : null;
  const surfaceKey =
    options.surfaceKey !== undefined
      ? options.surfaceKey
      : state.surface
        ? `${state.surface.id}:-4.0000:4.2000`
        : null;

  const environment: ShadowEnvironmentSnapshot = {
    visible: options.envVisible ?? true,
    backdropCastsShadow: options.backdropCastsShadow ?? false,
    backdropKey,
    surfaceCastsShadow: options.surfaceCastsShadow ?? false,
    surfaceKey,
  };

  return {
    spots,
    snapshot: {
      subjectRevision,
      pose: {
        positionX: pivot.position.x,
        positionY: pivot.position.y,
        positionZ: pivot.position.z,
        rotationX: pivot.rotation.x,
        rotationY: pivot.rotation.y,
        rotationZ: pivot.rotation.z,
      },
      lamps: spots.map((spot) => snapshotSpotLightShadow(spot)),
      environment,
    },
  };
}

describe('отслеживание актуальности карт теней (shadowDirty)', () => {
  it('первый lit-кадр всегда требует обновления карт теней, а повторный идентичный кадр — нет', () => {
    const state = createDefaultState();
    const { snapshot } = snapshotFromSceneState(state);

    const first = evaluateShadowUpdate(null, snapshot);
    expect(first.dirty).toBe(true);
    expect(first.needsUpdate).toBe(true);

    const second = evaluateShadowUpdate(first.signature, snapshot);
    expect(second.dirty).toBe(false);
    expect(second.needsUpdate).toBe(false);
    expect(second.signature).toBe(first.signature);
  });

  it('зум, панорамирование, настройки анализа, цвет фона/поверхности, цвет/ненулевая яркость ламп и studyAidsVisible не вызывают перерисовку теней', () => {
    const baseState: SceneState = {
      ...createDefaultState(),
      backdrop: { id: 'paper', color: '#d8d4cc' },
      surface: { id: 'plaster', color: '#cbc4b8' },
      secondLight: { ...SECOND_LIGHT_DEFAULTS },
    };
    const base = evaluateShadowUpdate(null, snapshotFromSceneState(baseState).snapshot);
    expect(base.needsUpdate).toBe(true);

    const nonShadowCases: Array<{
      name: string;
      state: SceneState;
      options?: SimulatedRigOptions;
    }> = [
      {
        name: 'zoom камеры',
        state: { ...baseState, zoom: 1.75 },
      },
      {
        name: 'panX и panY камеры',
        state: { ...baseState, panX: 2.4, panY: -1.6 },
      },
      {
        name: 'порог анализа (threshold)',
        state: {
          ...baseState,
          analysis: { ...DEFAULT_ANALYSIS, mode: 'tones2', threshold: 73 },
        },
      },
      {
        name: 'прищур анализа (squint)',
        state: {
          ...baseState,
          analysis: { ...DEFAULT_ANALYSIS, squint: 65 },
        },
      },
      {
        name: 'зеркало анализа (mirrored)',
        state: {
          ...baseState,
          analysis: { ...DEFAULT_ANALYSIS, mirrored: true },
        },
      },
      {
        name: 'переключение режима анализа с скрытием envGroup при castShadow=false (D-03)',
        state: {
          ...baseState,
          analysis: { ...DEFAULT_ANALYSIS, mode: 'bw' },
        },
        options: { envVisible: false },
      },
      {
        name: 'композиция: направляющие и рамка',
        state: {
          ...baseState,
          composition: { ...DEFAULT_COMPOSITION, guide: 'thirds', frame: '4:5' } as CompositionSettings,
        },
      },
      {
        name: 'смена цвета фона без смены геометрии',
        state: {
          ...baseState,
          backdrop: { id: 'paper', color: '#3b4d63' },
        },
      },
      {
        name: 'смена цвета поверхности без смены геометрии',
        state: {
          ...baseState,
          surface: { id: 'plaster', color: '#8a6b52' },
        },
      },
      {
        name: 'смена цвета и ненулевой яркости ламп',
        state: {
          ...baseState,
          primaryLight: { ...baseState.primaryLight, color: '#ff8844', intensity: 55 },
          secondLight: { ...SECOND_LIGHT_DEFAULTS, color: 'warm', intensity: 140 },
        },
      },
      {
        name: 'переключение studyAidsVisible (маркеры ламп / «Для рисования»)',
        state: baseState,
        options: { studyAidsVisible: false },
      },
      {
        name: 'комбинация всех нетеневых изменений одновременно',
        state: {
          ...baseState,
          zoom: 0.7,
          panX: -1.2,
          panY: 1.8,
          backdrop: { id: 'paper', color: '#222222' },
          surface: { id: 'plaster', color: '#eeeeee' },
          primaryLight: { ...baseState.primaryLight, color: 'cool', intensity: 180 },
          analysis: { mode: 'tones5', threshold: 38, squint: 40, mirrored: true } as AnalysisSettings,
        },
        options: { studyAidsVisible: false, envVisible: false },
      },
    ];

    for (const testCase of nonShadowCases) {
      const next = snapshotFromSceneState(testCase.state, testCase.options).snapshot;
      const decision = evaluateShadowUpdate(base.signature, next);
      expect(decision.dirty, testCase.name).toBe(false);
      expect(decision.needsUpdate, testCase.name).toBe(false);
    }
  });

  it('смена модели, позы (yaw, pitch, lift) и параметров ламп вызывают перерисовку карт теней', () => {
    const baseState: SceneState = {
      ...createDefaultState(),
      secondLight: { ...SECOND_LIGHT_DEFAULTS },
    };
    const base = evaluateShadowUpdate(
      null,
      snapshotFromSceneState(baseState, { subjectRevision: 1, lift: 0 }).snapshot,
    );

    const shadowTriggerCases: Array<{
      name: string;
      state: SceneState;
      options?: SimulatedRigOptions;
    }> = [
      {
        name: 'смена/загрузка модели (subjectRevision)',
        state: { ...baseState, subject: 'david' },
        options: { subjectRevision: 2 },
      },
      {
        name: 'поворот модели по yaw',
        state: { ...baseState, yaw: baseState.yaw + 12 },
      },
      {
        name: 'наклон модели по pitch',
        state: { ...baseState, pitch: baseState.pitch + 6 },
      },
      {
        name: 'подъём модели на поверхности (pivot.position.y / lift)',
        state: baseState,
        options: { lift: 0.42 },
      },
      {
        name: 'азимут первой лампы',
        state: { ...baseState, azimuth: (baseState.azimuth + 15) % 360 },
      },
      {
        name: 'высота первой лампы',
        state: { ...baseState, elevation: baseState.elevation - 10 },
      },
      {
        name: 'выключение первой лампы при включённой второй',
        state: {
          ...baseState,
          primaryLight: { ...baseState.primaryLight, enabled: false },
        },
      },
      {
        name: 'смена типа первой лампы (sun -> bulb)',
        state: {
          ...baseState,
          primaryLight: { ...baseState.primaryLight, type: 'bulb' },
        },
      },
      {
        name: 'смена насадки первой лампы (softbox -> octabox)',
        state: {
          ...baseState,
          primaryLight: { ...baseState.primaryLight, modifier: 'octabox' },
        },
      },
      {
        name: 'смена насадки первой лампы (softbox -> beauty)',
        state: {
          ...baseState,
          primaryLight: { ...baseState.primaryLight, modifier: 'beauty' },
        },
      },
      {
        name: 'азимут второй лампы',
        state: {
          ...baseState,
          secondLight: { ...SECOND_LIGHT_DEFAULTS, azimuth: 155 },
        },
      },
      {
        name: 'высота второй лампы',
        state: {
          ...baseState,
          secondLight: { ...SECOND_LIGHT_DEFAULTS, elevation: -12 },
        },
      },
      {
        name: 'выключение второй лампы',
        state: {
          ...baseState,
          secondLight: { ...SECOND_LIGHT_DEFAULTS, enabled: false },
        },
      },
      {
        name: 'удаление второй лампы (secondLight -> null)',
        state: {
          ...baseState,
          secondLight: null,
        },
      },
      {
        name: 'добавление третьей лампы',
        state: {
          ...baseState,
          thirdLight: { ...THIRD_LIGHT_DEFAULTS },
        },
      },
    ];

    for (const testCase of shadowTriggerCases) {
      const next = snapshotFromSceneState(testCase.state, testCase.options).snapshot;
      const decision = evaluateShadowUpdate(base.signature, next);
      expect(decision.dirty, testCase.name).toBe(true);
      expect(decision.needsUpdate, testCase.name).toBe(true);
    }
  });

  it('добавление второй и третьей лампы и последующее удаление третьей лампы обновляют тени', () => {
    const oneLamp = createDefaultState();
    const d1 = evaluateShadowUpdate(null, snapshotFromSceneState(oneLamp).snapshot);
    expect(d1.needsUpdate).toBe(true);

    const twoLamps: SceneState = { ...oneLamp, secondLight: { ...SECOND_LIGHT_DEFAULTS } };
    const d2 = evaluateShadowUpdate(d1.signature, snapshotFromSceneState(twoLamps).snapshot);
    expect(d2.needsUpdate).toBe(true);

    const threeLamps: SceneState = { ...twoLamps, thirdLight: { ...THIRD_LIGHT_DEFAULTS } };
    const d3 = evaluateShadowUpdate(d2.signature, snapshotFromSceneState(threeLamps).snapshot);
    expect(d3.needsUpdate).toBe(true);

    const removedThird: SceneState = { ...threeLamps, thirdLight: null };
    const d4 = evaluateShadowUpdate(d3.signature, snapshotFromSceneState(removedThird).snapshot);
    expect(d4.needsUpdate).toBe(true);
  });

  it('изменения выключенной лампы не запускают shadow pass, а её включение запускает сразу', () => {
    const offSecond: SceneState = {
      ...createDefaultState(),
      secondLight: { ...SECOND_LIGHT_DEFAULTS, enabled: false },
    };
    const d1 = evaluateShadowUpdate(null, snapshotFromSceneState(offSecond).snapshot);

    // Двигаем и меняем оптику выключенной второй лампы — тень не должна перерисовываться.
    const movedOffSecond: SceneState = {
      ...offSecond,
      secondLight: {
        ...SECOND_LIGHT_DEFAULTS,
        enabled: false,
        azimuth: 210,
        elevation: -20,
        type: 'spot',
        modifier: 'beauty',
      },
    };
    const d2 = evaluateShadowUpdate(d1.signature, snapshotFromSceneState(movedOffSecond).snapshot);
    expect(d2.dirty).toBe(false);
    expect(d2.needsUpdate).toBe(false);

    // Включаем вторую лампу в новом положении — карта теней обязана обновиться.
    const turnedOn: SceneState = {
      ...movedOffSecond,
      secondLight: { ...movedOffSecond.secondLight!, enabled: true },
    };
    const d3 = evaluateShadowUpdate(d2.signature, snapshotFromSceneState(turnedOn).snapshot);
    expect(d3.dirty).toBe(true);
    expect(d3.needsUpdate).toBe(true);
  });

  it('когда все лампы выключены, shadow pass не запускается; при повторном включении карта обновляется', () => {
    const onState = createDefaultState();
    const d1 = evaluateShadowUpdate(null, snapshotFromSceneState(onState).snapshot);
    expect(d1.needsUpdate).toBe(true);

    const allOff: SceneState = {
      ...onState,
      primaryLight: { ...onState.primaryLight, enabled: false },
    };
    const snapOff = snapshotFromSceneState(allOff).snapshot;
    expect(hasShadowCastingLight(snapOff)).toBe(false);
    const d2 = evaluateShadowUpdate(d1.signature, snapOff);
    expect(d2.dirty).toBe(true);
    expect(d2.needsUpdate).toBe(false);

    // Поворот модели при погашенных лампах тоже не просит shadow pass.
    const rotatedOff: SceneState = { ...allOff, yaw: 110 };
    const d3 = evaluateShadowUpdate(d2.signature, snapshotFromSceneState(rotatedOff).snapshot);
    expect(d3.needsUpdate).toBe(false);

    // Включение первой лампы после поворота модели гарантированно обновляет её карту теней.
    const backOn: SceneState = {
      ...rotatedOff,
      primaryLight: { ...rotatedOff.primaryLight, enabled: true },
    };
    const d4 = evaluateShadowUpdate(d3.signature, snapshotFromSceneState(backOn).snapshot);
    expect(d4.dirty).toBe(true);
    expect(d4.needsUpdate).toBe(true);
  });

  it('отбрасывающие тень меши окружения: смена геометрии и скрытие в D-03 анализе обновляют тени, смена цвета — нет', () => {
    const baseState: SceneState = {
      ...createDefaultState(),
      backdrop: { id: 'curtain', color: '#4c525b' },
      surface: { id: 'pedestal_plaster', color: '#c9c4ba' },
    };

    const initial = evaluateShadowUpdate(
      null,
      snapshotFromSceneState(baseState, {
        envVisible: true,
        backdropCastsShadow: true,
        surfaceCastsShadow: true,
        backdropKey: 'curtain:floor',
        surfaceKey: 'pedestal_plaster:-4.0000:0.0000',
      }).snapshot,
    );
    expect(initial.needsUpdate).toBe(true);

    // Только цвет фона и постамента изменился (ключи геометрии те же) — тени не трогаем.
    const recolored = evaluateShadowUpdate(
      initial.signature,
      snapshotFromSceneState(
        {
          ...baseState,
          backdrop: { id: 'curtain', color: '#8a7355' },
          surface: { id: 'pedestal_plaster', color: '#50555c' },
        },
        {
          envVisible: true,
          backdropCastsShadow: true,
          surfaceCastsShadow: true,
          backdropKey: 'curtain:floor',
          surfaceKey: 'pedestal_plaster:-4.0000:0.0000',
        },
      ).snapshot,
    );
    expect(recolored.dirty).toBe(false);
    expect(recolored.needsUpdate).toBe(false);

    // Геометрия поверхности изменилась (постамент -> столешница с фартуком) — нужно обновить тени.
    const surfaceChanged = evaluateShadowUpdate(
      initial.signature,
      snapshotFromSceneState(
        { ...baseState, surface: { id: 'plaster', color: '#c9c4ba' } },
        {
          envVisible: true,
          backdropCastsShadow: true,
          surfaceCastsShadow: true,
          backdropKey: 'curtain:floor',
          surfaceKey: 'plaster:-4.0000:4.2500',
        },
      ).snapshot,
    );
    expect(surfaceChanged.dirty).toBe(true);
    expect(surfaceChanged.needsUpdate).toBe(true);

    // Геометрия фона изменилась (штора -> бумага) — нужно обновить тени.
    const backdropChanged = evaluateShadowUpdate(
      initial.signature,
      snapshotFromSceneState(
        { ...baseState, backdrop: { id: 'paper', color: '#4c525b' } },
        {
          envVisible: true,
          backdropCastsShadow: true,
          surfaceCastsShadow: true,
          backdropKey: 'paper:floor',
          surfaceKey: 'pedestal_plaster:-4.0000:0.0000',
        },
      ).snapshot,
    );
    expect(backdropChanged.dirty).toBe(true);
    expect(backdropChanged.needsUpdate).toBe(true);

    // Скрытие envGroup (D-03 тональный анализ) при наличии shadow caster в окружении — обновляем тени.
    const hiddenInAnalysis = evaluateShadowUpdate(
      initial.signature,
      snapshotFromSceneState(baseState, {
        envVisible: false,
        backdropCastsShadow: true,
        surfaceCastsShadow: true,
        backdropKey: 'curtain:floor',
        surfaceKey: 'pedestal_plaster:-4.0000:0.0000',
      }).snapshot,
    );
    expect(hiddenInAnalysis.dirty).toBe(true);
    expect(hiddenInAnalysis.needsUpdate).toBe(true);

    // Возврат envGroup.visible = true («Оригинал») — снова обновляем тени.
    const restoredAfterAnalysis = evaluateShadowUpdate(
      hiddenInAnalysis.signature,
      snapshotFromSceneState(baseState, {
        envVisible: true,
        backdropCastsShadow: true,
        surfaceCastsShadow: true,
        backdropKey: 'curtain:floor',
        surfaceKey: 'pedestal_plaster:-4.0000:0.0000',
      }).snapshot,
    );
    expect(restoredAfterAnalysis.dirty).toBe(true);
    expect(restoredAfterAnalysis.needsUpdate).toBe(true);
  });

  it('изменение в режиме силуэта не теряется при возврате к обычному lit-проходу', () => {
    const beforeSilhouette = createDefaultState();
    const lit1 = evaluateShadowUpdate(null, snapshotFromSceneState(beforeSilhouette).snapshot);
    let lastLitSignature: string | null = lit1.signature;

    // В силуэте рендер не обновляет lastLitSignature — даже если пользователь повернул свет.
    const changedInSilhouette: SceneState = {
      ...beforeSilhouette,
      azimuth: 180,
      composition: { ...DEFAULT_COMPOSITION, silhouette: true },
    };
    void changedInSilhouette;

    // Выход из силуэта: следующий lit-проход сравнивает новое состояние со старой lastLitSignature.
    const afterSilhouette: SceneState = {
      ...changedInSilhouette,
      composition: { ...DEFAULT_COMPOSITION, silhouette: false },
    };
    const lit2 = evaluateShadowUpdate(lastLitSignature, snapshotFromSceneState(afterSilhouette).snapshot);
    expect(lit2.dirty).toBe(true);
    expect(lit2.needsUpdate).toBe(true);
    lastLitSignature = lit2.signature;

    // Вход и выход из силуэта БЕЗ изменений модели/света не требует повторного shadow pass.
    const lit3 = evaluateShadowUpdate(lastLitSignature, snapshotFromSceneState(afterSilhouette).snapshot);
    expect(lit3.dirty).toBe(false);
    expect(lit3.needsUpdate).toBe(false);
  });

  it('тонкие параметры SpotLightShadow (target, near/far, focus, bias, normalBias, radius, mapSize) и отсутствие shadow.map отслеживаются', () => {
    const state = createDefaultState();
    const { snapshot: baseSnap, spots } = snapshotFromSceneState(state);
    const spot = spots[0]!;
    const baseDecision = evaluateShadowUpdate(null, baseSnap);

    // Имитируем updateMatrices Three.js: camera.fov пересчитывается внутри WebGLShadowMap,
    // но это НЕ должно вызывать ложное срабатывание на следующем кадре.
    spot.updateMatrixWorld();
    spot.target.updateMatrixWorld();
    spot.shadow.updateMatrices(spot);
    const afterUpdateMatrices: ShadowSceneSnapshot = {
      ...baseSnap,
      lamps: spots.map((light) => snapshotSpotLightShadow(light)),
    };
    expect(evaluateShadowUpdate(baseDecision.signature, afterUpdateMatrices).needsUpdate).toBe(false);

    // Пока у активной лампы shadow.map === null, hasMissingShadowMap возвращает true и форсирует обновление.
    expect(hasMissingShadowMap(spots)).toBe(true);
    expect(evaluateShadowUpdate(baseDecision.signature, afterUpdateMatrices, true).needsUpdate).toBe(true);

    // Как только shadow.map создан, hasMissingShadowMap === false.
    const fakeLightWithMap: SpotLightLike = {
      ...spot,
      shadow: {
        focus: spot.shadow.focus,
        aspect: spot.shadow.aspect,
        bias: spot.shadow.bias,
        normalBias: spot.shadow.normalBias,
        radius: spot.shadow.radius,
        mapSize: spot.shadow.mapSize,
        camera: spot.shadow.camera,
        map: {},
      },
    };
    expect(hasMissingShadowMap([fakeLightWithMap, spots[1]!, spots[2]!])).toBe(false);

    // Проверяем каждое отдельное поле оптики и теневой камеры.
    const mutations: Array<{ name: string; mutate: (s: THREE.SpotLight) => void }> = [
      { name: 'target.position', mutate: (s) => s.target.position.set(0.5, 0, 0) },
      { name: 'shadow.camera.near', mutate: (s) => { s.shadow.camera.near = 6; } },
      { name: 'shadow.camera.far', mutate: (s) => { s.shadow.camera.far = 42; } },
      { name: 'light.distance (меняет effective far)', mutate: (s) => { s.distance = 25; } },
      { name: 'shadow.focus', mutate: (s) => { s.shadow.focus = 0.65; } },
      { name: 'shadow.aspect', mutate: (s) => { s.shadow.aspect = 1.25; } },
      { name: 'shadow.bias', mutate: (s) => { s.shadow.bias = -0.0005; } },
      { name: 'shadow.normalBias', mutate: (s) => { s.shadow.normalBias = 0.05; } },
      { name: 'shadow.radius', mutate: (s) => { s.shadow.radius = 8; } },
      { name: 'shadow.mapSize', mutate: (s) => { s.shadow.mapSize.set(1024, 1024); } },
    ];

    for (const { name, mutate } of mutations) {
      const fresh = snapshotFromSceneState(state);
      mutate(fresh.spots[0]!);
      const nextSnap: ShadowSceneSnapshot = {
        ...fresh.snapshot,
        lamps: fresh.spots.map((light) => snapshotSpotLightShadow(light)),
      };
      const decision = evaluateShadowUpdate(baseDecision.signature, nextSnap);
      expect(decision.dirty, name).toBe(true);
      expect(decision.needsUpdate, name).toBe(true);
    }
  });

  it('нормализует -0 и +0 и защищена от коллизий ключей окружения с разделителями', () => {
    const base = snapshotFromSceneState(createDefaultState()).snapshot;
    const negZero: ShadowSceneSnapshot = {
      ...base,
      pose: {
        positionX: -0,
        positionY: -0,
        positionZ: -0,
        rotationX: base.pose.rotationX,
        rotationY: base.pose.rotationY,
        rotationZ: -0,
      },
    };
    expect(buildShadowSignature(negZero)).toBe(buildShadowSignature(base));

    const envA: ShadowSceneSnapshot = {
      ...base,
      environment: {
        visible: true,
        backdropCastsShadow: true,
        backdropKey: 'a|b',
        surfaceCastsShadow: true,
        surfaceKey: 'c',
      },
    };
    const envB: ShadowSceneSnapshot = {
      ...base,
      environment: {
        visible: true,
        backdropCastsShadow: true,
        backdropKey: 'a',
        surfaceCastsShadow: true,
        surfaceKey: 'b|c',
      },
    };
    expect(buildShadowSignature(envA)).not.toBe(buildShadowSignature(envB));
  });
});
