/**
 * Отслеживание изменений сцены, влияющих на карты теней прожекторов.
 *
 * Чистый модуль без зависимостей от DOM и Three.js: `StudioScene` снимает
 * легковесный снимок теневого состояния прямо перед освещённым вызовом
 * `renderer.render(scene, camera)` и выставляет `renderer.shadowMap.needsUpdate`
 * только при изменении модели, её позы, отбрасывающих тень ламп или
 * отбрасывающей тень геометрии окружения.
 *
 * Изменения камеры (zoom, pan, resize, crop «В Фото»), параметров «Анализа»
 * (порог, прищур, зеркало), видимости учебных маркеров (`studyAidsVisible`),
 * цвета и ненулевой яркости ламп, а также цвета фона/поверхности не меняют
 * теневую сигнатуру и не запускают повторный рендер карт глубин.
 */

export interface Vec3Like {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface ShadowMapSizeLike {
  readonly x: number;
  readonly y: number;
}

export interface SpotShadowCameraLike {
  readonly near: number;
  readonly far: number;
}

export interface SpotShadowLike {
  readonly focus: number;
  readonly aspect: number;
  readonly bias: number;
  readonly normalBias: number;
  readonly radius: number;
  readonly mapSize: ShadowMapSizeLike;
  readonly camera: SpotShadowCameraLike;
  readonly map: unknown;
}

export interface SpotLightLike {
  readonly visible: boolean;
  readonly castShadow: boolean;
  readonly position: Vec3Like;
  readonly target: { readonly position: Vec3Like };
  readonly angle: number;
  readonly distance: number;
  readonly shadow: SpotShadowLike;
}

/** Положение и ориентация корневого узла модели (`pivot`), включая подъём `lift`. */
export interface ShadowPoseSnapshot {
  readonly positionX: number;
  readonly positionY: number;
  readonly positionZ: number;
  readonly rotationX: number;
  readonly rotationY: number;
  readonly rotationZ: number;
}

/** Параметры одного прожектора, от которых зависит его карта теней. */
export interface ShadowLampSnapshot {
  /** Лампа включена и реально участвует в проходе карт теней (`visible && castShadow`). */
  readonly castsShadow: boolean;
  readonly positionX: number;
  readonly positionY: number;
  readonly positionZ: number;
  readonly targetX: number;
  readonly targetY: number;
  readonly targetZ: number;
  readonly angle: number;
  readonly focus: number;
  readonly aspect: number;
  readonly near: number;
  readonly far: number;
  readonly bias: number;
  readonly normalBias: number;
  readonly radius: number;
  readonly mapWidth: number;
  readonly mapHeight: number;
}

/**
 * Состояние окружения с точки зрения отбрасывания теней.
 *
 * Меши с `castShadow === false` не попадают в `WebGLShadowMap` (PCFShadowMap),
 * поэтому смена их цвета или скрытие `envGroup` в тональном анализе (D-03)
 * не инвалидирует карты теней. Если же какой-либо меш окружения отбрасывает
 * тень (`castShadow === true`), изменение его геометрии или видимости
 * `envGroup` немедленно меняет сигнатуру.
 */
export interface ShadowEnvironmentSnapshot {
  readonly visible: boolean;
  readonly backdropCastsShadow: boolean;
  readonly backdropKey: string | null;
  readonly surfaceCastsShadow: boolean;
  readonly surfaceKey: string | null;
}

/** Полный снимок состояния сцены, определяющий содержимое карт теней. */
export interface ShadowSceneSnapshot {
  /** Монотонно растущая ревизия активной модели (увеличивается в `activateSubject`). */
  readonly subjectRevision: number;
  readonly pose: ShadowPoseSnapshot;
  readonly lamps: readonly ShadowLampSnapshot[];
  readonly environment: ShadowEnvironmentSnapshot;
}

/** Результат проверки необходимости перерисовки карт теней перед lit-проходом. */
export interface ShadowUpdateDecision {
  /** Каноническая сигнатура текущего снимка; сохраняется только после успешного lit-рендера. */
  readonly signature: string;
  /** Отличается ли текущее теневое состояние от последнего отрисованного lit-кадра. */
  readonly dirty: boolean;
  /** Нужно ли выставить `renderer.shadowMap.needsUpdate = true` на этот lit-проход. */
  readonly needsUpdate: boolean;
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return 'NaN';
  return String(value === 0 ? 0 : value);
}

function encodePart(value: string | null): string {
  if (value === null) return 'null';
  return `${value.length}:${value}`;
}

/**
 * Снимает теневые параметры с прожектора.
 *
 * `camera.fov` намеренно не читается напрямую: `SpotLightShadow.updateMatrices`
 * пересчитывает `fov` из `light.angle` и `shadow.focus` только во время рендера
 * карты теней, поэтому чтение производного `fov` до рендера давало бы ложное
 * несовпадение на следующем кадре. По той же причине `far` вычисляется по
 * правилу Three.js (`light.distance || shadow.camera.far`).
 */
export function snapshotSpotLightShadow(light: SpotLightLike): ShadowLampSnapshot {
  const castsShadow = Boolean(light.visible && light.castShadow);
  return {
    castsShadow,
    positionX: light.position.x,
    positionY: light.position.y,
    positionZ: light.position.z,
    targetX: light.target.position.x,
    targetY: light.target.position.y,
    targetZ: light.target.position.z,
    angle: light.angle,
    focus: light.shadow.focus,
    aspect: light.shadow.aspect,
    near: light.shadow.camera.near,
    far: light.distance || light.shadow.camera.far,
    bias: light.shadow.bias,
    normalBias: light.shadow.normalBias,
    radius: light.shadow.radius,
    mapWidth: light.shadow.mapSize.x,
    mapHeight: light.shadow.mapSize.y,
  };
}

/** Есть ли хотя бы один активный источник света, отбрасывающий тень. */
export function hasShadowCastingLight(snapshot: ShadowSceneSnapshot): boolean {
  for (const lamp of snapshot.lamps) {
    if (lamp.castsShadow) return true;
  }
  return false;
}

/**
 * Отсутствует ли GPU-карта теней (`shadow.map === null`) хотя бы у одной
 * активной отбрасывающей тень лампы (например, на первом кадре или после сброса).
 */
export function hasMissingShadowMap(lights: readonly SpotLightLike[]): boolean {
  for (const light of lights) {
    if (light.visible && light.castShadow && light.shadow.map === null) {
      return true;
    }
  }
  return false;
}

function formatLamp(lamp: ShadowLampSnapshot): string {
  if (!lamp.castsShadow) return 'off';
  return (
    'on:' +
    formatNumber(lamp.positionX) +
    ',' +
    formatNumber(lamp.positionY) +
    ',' +
    formatNumber(lamp.positionZ) +
    ',' +
    formatNumber(lamp.targetX) +
    ',' +
    formatNumber(lamp.targetY) +
    ',' +
    formatNumber(lamp.targetZ) +
    ',' +
    formatNumber(lamp.angle) +
    ',' +
    formatNumber(lamp.focus) +
    ',' +
    formatNumber(lamp.aspect) +
    ',' +
    formatNumber(lamp.near) +
    ',' +
    formatNumber(lamp.far) +
    ',' +
    formatNumber(lamp.bias) +
    ',' +
    formatNumber(lamp.normalBias) +
    ',' +
    formatNumber(lamp.radius) +
    ',' +
    formatNumber(lamp.mapWidth) +
    ',' +
    formatNumber(lamp.mapHeight)
  );
}

/** Строит детерминированную строковую сигнатуру теневого состояния сцены. */
export function buildShadowSignature(snapshot: ShadowSceneSnapshot): string {
  const { pose, environment } = snapshot;
  const posePart =
    formatNumber(pose.positionX) +
    ',' +
    formatNumber(pose.positionY) +
    ',' +
    formatNumber(pose.positionZ) +
    ',' +
    formatNumber(pose.rotationX) +
    ',' +
    formatNumber(pose.rotationY) +
    ',' +
    formatNumber(pose.rotationZ);

  let lampsPart = '';
  for (let i = 0; i < snapshot.lamps.length; i += 1) {
    if (i > 0) lampsPart += ';';
    lampsPart += formatLamp(snapshot.lamps[i]!);
  }

  const backdropCaster =
    environment.visible && environment.backdropCastsShadow ? environment.backdropKey : null;
  const surfaceCaster =
    environment.visible && environment.surfaceCastsShadow ? environment.surfaceKey : null;

  return (
    formatNumber(snapshot.subjectRevision) +
    '|' +
    posePart +
    '|' +
    lampsPart +
    '|' +
    encodePart(backdropCaster) +
    '|' +
    encodePart(surfaceCaster)
  );
}

/**
 * Сравнивает текущий теневой снимок с сигнатурой последнего lit-прохода.
 *
 * Возвращает `needsUpdate = true` только если есть активные источники с тенью
 * и либо теневая сигнатура изменилась (включая первый lit-кадр, когда
 * `lastRenderedSignature === null`), либо у активной лампы ещё нет `shadow.map`.
 */
export function evaluateShadowUpdate(
  lastRenderedSignature: string | null,
  snapshot: ShadowSceneSnapshot,
  missingShadowMap = false,
): ShadowUpdateDecision {
  const signature = buildShadowSignature(snapshot);
  const dirty = lastRenderedSignature === null || lastRenderedSignature !== signature;
  const hasCasters = hasShadowCastingLight(snapshot);
  return {
    signature,
    dirty,
    needsUpdate: hasCasters && (dirty || missingShadowMap),
  };
}
