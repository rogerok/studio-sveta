import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { SUBJECTS } from '../src/subjects';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = resolve(ROOT_DIR, 'public');
const MODELS_DIR = resolve(PUBLIC_DIR, 'models');

const GLB_MAGIC = 0x46546c67; // 'glTF'
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a; // 'JSON'
const CHUNK_BIN = 0x004e4942; // 'BIN\0'

const MAX_MODEL_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 25 * 1024 * 1024;
const MAX_MODEL_TRIANGLES = 100_000;
const MAX_DEFAULT_PLANAR_TRIANGLES = 30_000;

interface MeshoptBufferViewExtension {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride: number;
  count: number;
  mode: 'ATTRIBUTES' | 'TRIANGLES' | 'INDICES';
  filter?: 'NONE' | 'OCTAHEDRAL' | 'QUATERNION' | 'EXPONENTIAL';
}

interface ParsedGlb {
  bytes: Buffer;
  json: {
    asset?: { version?: string };
    extensionsUsed?: string[];
    extensionsRequired?: string[];
    meshes: Array<{
      primitives: Array<{
        mode?: number;
        indices: number;
        attributes: Record<string, number>;
        extensions?: Record<string, unknown>;
      }>;
    }>;
    accessors: Array<{ count: number; componentType: number }>;
    bufferViews?: Array<{
      extensions?: {
        EXT_meshopt_compression?: MeshoptBufferViewExtension;
      };
    }>;
    materials?: Array<{
      pbrMetallicRoughness?: {
        baseColorTexture?: unknown;
        metallicRoughnessTexture?: unknown;
      };
      normalTexture?: unknown;
    }>;
    textures?: unknown[];
    images?: unknown[];
  };
  bin: Uint8Array;
}

function parseGlb(filePath: string): ParsedGlb {
  const bytes = readFileSync(filePath);
  expect(bytes.byteLength).toBeGreaterThanOrEqual(28);
  expect(bytes.readUInt32LE(0)).toBe(GLB_MAGIC);
  expect(bytes.readUInt32LE(4)).toBe(GLB_VERSION);
  expect(bytes.readUInt32LE(8)).toBe(bytes.byteLength);

  const jsonLen = bytes.readUInt32LE(12);
  expect(bytes.readUInt32LE(16)).toBe(CHUNK_JSON);
  const json = JSON.parse(bytes.subarray(20, 20 + jsonLen).toString('utf8')) as ParsedGlb['json'];

  const binHeaderOffset = 20 + jsonLen;
  expect(binHeaderOffset + 8).toBeLessThanOrEqual(bytes.byteLength);
  const binLen = bytes.readUInt32LE(binHeaderOffset);
  expect(bytes.readUInt32LE(binHeaderOffset + 4)).toBe(CHUNK_BIN);
  const bin = new Uint8Array(
    bytes.buffer,
    bytes.byteOffset + binHeaderOffset + 8,
    binLen,
  );
  return { bytes, json, bin };
}

const GLB_SUBJECTS = SUBJECTS.filter(
  (subject): subject is typeof subject & { file: string } => subject.file !== null,
);

describe('GLB model budget & Meshopt compression (#7)', () => {
  it('каждая GLB-модель из каталога subjects.ts существует и в public/models нет лишних .glb', () => {
    const diskFiles = readdirSync(MODELS_DIR)
      .filter((name) => name.endsWith('.glb'))
      .map((name) => `models/${name}`)
      .sort();
    const catalogFiles = GLB_SUBJECTS.map((subject) => subject.file).sort();

    expect(diskFiles).toEqual(catalogFiles);
    for (const subject of GLB_SUBJECTS) {
      expect(existsSync(resolve(PUBLIC_DIR, subject.file))).toBe(true);
    }
  });

  it('суммарный вес всех GLB-моделей укладывается в бюджет ≤ 25 МБ (iPad Safari)', () => {
    let totalBytes = 0;
    for (const subject of GLB_SUBJECTS) {
      const { bytes } = parseGlb(resolve(PUBLIC_DIR, subject.file));
      expect(bytes.byteLength, `${subject.file} превышает 5 МБ`).toBeLessThanOrEqual(MAX_MODEL_BYTES);
      totalBytes += bytes.byteLength;
    }
    expect(totalBytes).toBeLessThanOrEqual(MAX_TOTAL_BYTES);
  });

  it.each(GLB_SUBJECTS.map((s) => [s.id, s]))(
    '%s: валидный GLB v2, ≤ 5 МБ, ≤ 100k треугольников, Meshopt без Draco',
    async (_id, subject) => {
      const fullPath = resolve(PUBLIC_DIR, subject.file);
      const { bytes, json, bin } = parseGlb(fullPath);

      expect(bytes.byteLength).toBeLessThanOrEqual(MAX_MODEL_BYTES);
      expect(json.asset?.version).toBe('2.0');
      expect(json.meshes).toHaveLength(1);
      expect(json.meshes[0].primitives).toHaveLength(1);

      const prim = json.meshes[0].primitives[0];
      expect(prim.mode ?? 4).toBe(4);
      expect(prim.extensions).toBeUndefined();

      const indexAccessor = json.accessors[prim.indices];
      const posAccessor = json.accessors[prim.attributes.POSITION];
      const triangles = Math.round(indexAccessor.count / 3);
      const vertices = posAccessor.count;

      expect(triangles).toBeGreaterThan(0);
      expect(triangles).toBeLessThanOrEqual(MAX_MODEL_TRIANGLES);
      if (subject.id === 'head_structure') {
        expect(triangles).toBeLessThanOrEqual(MAX_DEFAULT_PLANAR_TRIANGLES);
      }
      expect(vertices).toBeGreaterThan(0);
      expect(indexAccessor.componentType).toBe(vertices > 65535 ? 5125 : 5123);

      const extUsed = json.extensionsUsed ?? [];
      const extReq = json.extensionsRequired ?? [];
      expect(extUsed).toContain('EXT_meshopt_compression');
      expect(extReq).toContain('EXT_meshopt_compression');
      expect(extUsed).not.toContain('KHR_draco_mesh_compression');
      expect(extReq).not.toContain('KHR_draco_mesh_compression');

      const attrs = Object.keys(prim.attributes).sort();
      if (subject.material === 'original') {
        expect(attrs).toContain('POSITION');
        expect(attrs).toContain('NORMAL');
        expect(attrs).toContain('TEXCOORD_0');
        expect(json.materials).toHaveLength(1);
        expect(json.materials?.[0].pbrMetallicRoughness?.baseColorTexture).toBeTruthy();
        expect(json.materials?.[0].pbrMetallicRoughness?.metallicRoughnessTexture).toBeTruthy();
        expect(json.materials?.[0].normalTexture).toBeTruthy();
        expect(json.textures).toHaveLength(3);
        expect(json.images).toHaveLength(3);
      } else {
        expect(attrs).toEqual(['NORMAL', 'POSITION']);
        expect(json.materials ?? []).toHaveLength(0);
        expect(json.textures ?? []).toHaveLength(0);
        expect(json.images ?? []).toHaveLength(0);
      }

      // Проверяем реальную распаковку каждого Meshopt bufferView тем же декодером,
      // который подключён к GLTFLoader в src/renderer.ts.
      await MeshoptDecoder.ready;
      const compressedViews = (json.bufferViews ?? [])
        .map((bv) => bv.extensions?.EXT_meshopt_compression)
        .filter((ext): ext is MeshoptBufferViewExtension => Boolean(ext));
      expect(compressedViews.length).toBeGreaterThan(0);

      for (const ext of compressedViews) {
        const offset = ext.byteOffset ?? 0;
        const source = bin.subarray(offset, offset + ext.byteLength);
        const decoded = await MeshoptDecoder.decodeGltfBufferAsync(
          ext.count,
          ext.byteStride,
          source,
          ext.mode,
          ext.filter,
        );
        expect(decoded.byteLength).toBe(ext.count * ext.byteStride);
      }
    },
  );

  it('src/renderer.ts подключает встроенный MeshoptDecoder к GLTFLoader', () => {
    const rendererSource = readFileSync(resolve(ROOT_DIR, 'src/renderer.ts'), 'utf8');
    expect(rendererSource).toContain("from 'three/examples/jsm/libs/meshopt_decoder.module.js'");
    expect(rendererSource).toContain('this.loader.setMeshoptDecoder(MeshoptDecoder)');
  });
});
