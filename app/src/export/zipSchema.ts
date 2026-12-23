import type { AssetMeta, Project, Stage } from '../types';

/** project.json のruntimeスキーマ検証。ZIPの読み書きやDBには依存しない。 */

const UNITS = new Set(['mm', 'cm', 'm']);
const CAPTURE_METHODS = new Set(['video', 'photos', 'mixed']);
const SCALE_METHODS = new Set(['marker', 'knownDimension', 'twoPoint', 'later']);
const STAGE_KINDS = new Set([
  'frames',
  'sparse',
  'dense',
  'surface',
  'cleaned',
  'femShape',
  'mesh',
]);
const STAGE_STATUSES = new Set(['running', 'ready', 'failed']);
const ASSET_KINDS = new Set([
  'image',
  'video',
  'frame',
  'thumbnail',
  'pointcloud',
  'mesh',
  'json',
]);
const FOCAL_PX_SOURCES = new Set(['exifFocalPlaneResolution', 'exif35mmEquivalent', 'user']);
const STAGE_ORIGINS = new Set(['demo', 'capture', 'external']);
const MIN_SCALE_FACTOR = 1e-9;
const MAX_SCALE_FACTOR = 1e9;
const MIN_MODEL_DISTANCE = 1e-9;

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function schemaError(path: string): never {
  throw new Error(`project.json の「${path}」が不正です`);
}

export function expectRecord(value: unknown, path: string): UnknownRecord {
  if (!isRecord(value)) schemaError(path);
  return value;
}

export function expectOnlyKeys(record: UnknownRecord, allowed: readonly string[], path: string): void {
  const allowedKeys = new Set(allowed);
  const unexpected = Object.keys(record).find((key) => !allowedKeys.has(key));
  if (unexpected !== undefined) schemaError(`${path}.${unexpected}`);
}

function expectString(value: unknown, path: string, nonEmpty = false): string {
  if (typeof value !== 'string' || (nonEmpty && value.length === 0)) schemaError(path);
  return value;
}

export function expectFiniteNumber(
  value: unknown,
  path: string,
  options: { min?: number; integer?: boolean; exclusiveMin?: boolean } = {},
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) schemaError(path);
  if (options.integer && !Number.isSafeInteger(value)) schemaError(path);
  if (
    options.min !== undefined &&
    (options.exclusiveMin ? value <= options.min : value < options.min)
  ) {
    schemaError(path);
  }
  return value;
}

function expectEnum(value: unknown, values: ReadonlySet<string>, path: string): string {
  if (typeof value !== 'string' || !values.has(value)) schemaError(path);
  return value;
}

function validateOptionalString(value: unknown, path: string): void {
  if (value !== undefined && typeof value !== 'string') schemaError(path);
}

function validateOptionalId(value: unknown, path: string): void {
  if (value !== undefined && (typeof value !== 'string' || value.length === 0)) schemaError(path);
}

function validateNullableId(value: unknown, path: string, optional = false): void {
  if (optional && value === undefined) return;
  if (value !== null && (typeof value !== 'string' || value.length === 0)) schemaError(path);
}

function validateOptionalBoolean(value: unknown, path: string): void {
  if (value !== undefined && typeof value !== 'boolean') schemaError(path);
}

function validateOptionalPositiveNumber(value: unknown, path: string): void {
  if (value !== undefined) expectFiniteNumber(value, path, { min: 0, exclusiveMin: true });
}

/** Record<string, unknown> 内にも 1e400 由来の Infinity 等を残さない。 */
function validateJsonData(value: unknown, path: string): void {
  const pending: Array<{ value: unknown; path: string }> = [{ value, path }];
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (
      current.value === null ||
      typeof current.value === 'string' ||
      typeof current.value === 'boolean'
    ) {
      continue;
    }
    if (typeof current.value === 'number') {
      expectFiniteNumber(current.value, current.path);
      continue;
    }
    if (Array.isArray(current.value)) {
      current.value.forEach((item, index) => {
        pending.push({ value: item, path: `${current.path}[${index}]` });
      });
      continue;
    }
    if (isRecord(current.value)) {
      for (const [key, item] of Object.entries(current.value)) {
        pending.push({ value: item, path: `${current.path}.${key}` });
      }
      continue;
    }
    schemaError(current.path);
  }
}

function validatePoint(value: unknown, path: string): void {
  if (!Array.isArray(value) || value.length !== 3) schemaError(path);
  value.forEach((coordinate, index) => expectFiniteNumber(coordinate, `${path}[${index}]`));
}

function validateScaleCalibration(value: unknown, path: string): void {
  const calibration = expectRecord(value, path);
  expectOnlyKeys(
    calibration,
    [
      'factor',
      'modelDistance',
      'measuredDistance',
      'unit',
      'pointA',
      'pointB',
      'sourceStageId',
      'sourceAssetId',
      'updatedAt',
    ],
    path,
  );
  const factor = expectFiniteNumber(calibration.factor, `${path}.factor`, {
    min: MIN_SCALE_FACTOR,
  });
  const modelDistance = expectFiniteNumber(calibration.modelDistance, `${path}.modelDistance`, {
    min: MIN_MODEL_DISTANCE,
    exclusiveMin: true,
  });
  const measuredDistance = expectFiniteNumber(
    calibration.measuredDistance,
    `${path}.measuredDistance`,
    { min: 0, exclusiveMin: true },
  );
  expectEnum(calibration.unit, UNITS, `${path}.unit`);
  validatePoint(calibration.pointA, `${path}.pointA`);
  validatePoint(calibration.pointB, `${path}.pointB`);
  expectFiniteNumber(calibration.updatedAt, `${path}.updatedAt`, { min: 0 });
  validateNullableId(calibration.sourceStageId, `${path}.sourceStageId`, true);
  validateNullableId(calibration.sourceAssetId, `${path}.sourceAssetId`, true);
  if (factor > MAX_SCALE_FACTOR) schemaError(`${path}.factor`);

  // 倍率と元の2距離が食い違うZIPを取り込むと、画面表示と保存値の説明が
  // 一致しない。浮動小数点の直列化誤差だけを許容する。
  const expectedFactor = measuredDistance / modelDistance;
  const tolerance = Math.max(1e-12, Math.abs(expectedFactor) * 1e-10);
  if (!Number.isFinite(expectedFactor) || Math.abs(factor - expectedFactor) > tolerance) {
    schemaError(`${path}.factor`);
  }
  const pointA = calibration.pointA as number[];
  const pointB = calibration.pointB as number[];
  const pointDistance = Math.hypot(
    pointB[0] - pointA[0],
    pointB[1] - pointA[1],
    pointB[2] - pointA[2],
  );
  const distanceTolerance = Math.max(1e-12, Math.abs(modelDistance) * 1e-10);
  if (
    !Number.isFinite(pointDistance) ||
    Math.abs(modelDistance - pointDistance) > distanceTolerance
  ) {
    schemaError(`${path}.modelDistance`);
  }
}

export function validateProject(value: unknown): asserts value is Project {
  const project = expectRecord(value, 'project');
  expectOnlyKeys(
    project,
    [
      'id',
      'name',
      'objectName',
      'unit',
      'approxSize',
      'captureMethod',
      'scaleMethod',
      'scaleCalibration',
      'note',
      'createdAt',
      'updatedAt',
    ],
    'project',
  );
  expectString(project.id, 'project.id', true);
  expectString(project.name, 'project.name');
  expectString(project.objectName, 'project.objectName');
  expectEnum(project.unit, UNITS, 'project.unit');
  const approxSize = expectRecord(project.approxSize, 'project.approxSize');
  expectOnlyKeys(approxSize, ['w', 'h', 'd'], 'project.approxSize');
  expectFiniteNumber(approxSize.w, 'project.approxSize.w', { min: 0 });
  expectFiniteNumber(approxSize.h, 'project.approxSize.h', { min: 0 });
  expectFiniteNumber(approxSize.d, 'project.approxSize.d', { min: 0 });
  expectEnum(project.captureMethod, CAPTURE_METHODS, 'project.captureMethod');
  expectEnum(project.scaleMethod, SCALE_METHODS, 'project.scaleMethod');
  if (project.scaleCalibration !== undefined) {
    validateScaleCalibration(project.scaleCalibration, 'project.scaleCalibration');
    const calibration = project.scaleCalibration as UnknownRecord;
    if (calibration.unit !== project.unit) schemaError('project.scaleCalibration.unit');
    if (project.scaleMethod !== 'twoPoint') schemaError('project.scaleMethod');
  }
  validateOptionalString(project.note, 'project.note');
  expectFiniteNumber(project.createdAt, 'project.createdAt', { min: 0 });
  expectFiniteNumber(project.updatedAt, 'project.updatedAt', { min: 0 });
}

export function validateStage(value: unknown, index: number): asserts value is Stage {
  const path = `stages[${index}]`;
  const stage = expectRecord(value, path);
  expectOnlyKeys(
    stage,
    [
      'id',
      'projectId',
      'kind',
      'seq',
      'status',
      'demo',
      'origin',
      'inputUnit',
      'sourceFileName',
      'params',
      'stats',
      'sourceStageId',
      'note',
      'createdAt',
    ],
    path,
  );
  expectString(stage.id, `${path}.id`, true);
  expectString(stage.projectId, `${path}.projectId`, true);
  expectEnum(stage.kind, STAGE_KINDS, `${path}.kind`);
  expectFiniteNumber(stage.seq, `${path}.seq`, { min: 1, integer: true });
  expectEnum(stage.status, STAGE_STATUSES, `${path}.status`);
  validateOptionalBoolean(stage.demo, `${path}.demo`);
  if (stage.origin !== undefined) expectEnum(stage.origin, STAGE_ORIGINS, `${path}.origin`);
  if (stage.inputUnit !== undefined) expectEnum(stage.inputUnit, UNITS, `${path}.inputUnit`);
  validateOptionalString(stage.sourceFileName, `${path}.sourceFileName`);
  if (stage.origin === 'external' && (!stage.inputUnit || !stage.sourceFileName || stage.demo)) {
    schemaError(path);
  }
  if (stage.params !== undefined) {
    expectRecord(stage.params, `${path}.params`);
    validateJsonData(stage.params, `${path}.params`);
  }
  if (stage.stats !== undefined) {
    const stats = expectRecord(stage.stats, `${path}.stats`);
    for (const [key, statistic] of Object.entries(stats)) {
      if (typeof statistic === 'number') expectFiniteNumber(statistic, `${path}.stats.${key}`);
      else if (typeof statistic !== 'string') schemaError(`${path}.stats.${key}`);
    }
  }
  validateNullableId(stage.sourceStageId, `${path}.sourceStageId`, true);
  validateOptionalString(stage.note, `${path}.note`);
  expectFiniteNumber(stage.createdAt, `${path}.createdAt`, { min: 0 });
}

function validateImageMetadata(value: unknown, path: string): void {
  const image = expectRecord(value, path);
  expectOnlyKeys(
    image,
    [
      'widthPx',
      'heightPx',
      'capturedAt',
      'cameraMake',
      'cameraModel',
      'orientation',
      'intrinsics',
    ],
    path,
  );
  if (image.widthPx !== undefined) {
    expectFiniteNumber(image.widthPx, `${path}.widthPx`, { min: 1, integer: true });
  }
  if (image.heightPx !== undefined) {
    expectFiniteNumber(image.heightPx, `${path}.heightPx`, { min: 1, integer: true });
  }
  validateOptionalString(image.capturedAt, `${path}.capturedAt`);
  validateOptionalString(image.cameraMake, `${path}.cameraMake`);
  validateOptionalString(image.cameraModel, `${path}.cameraModel`);
  if (image.orientation !== undefined) {
    expectFiniteNumber(image.orientation, `${path}.orientation`, { min: 1, integer: true });
    if ((image.orientation as number) > 8) schemaError(`${path}.orientation`);
  }
  if (image.intrinsics !== undefined) {
    const intrinsics = expectRecord(image.intrinsics, `${path}.intrinsics`);
    expectOnlyKeys(
      intrinsics,
      [
        'focalLengthMm',
        'focalLength35mm',
        'sensorWidthMm',
        'sensorHeightMm',
        'focalPx',
        'focalPxSource',
        'focalPxNote',
      ],
      `${path}.intrinsics`,
    );
    validateOptionalPositiveNumber(intrinsics.focalLengthMm, `${path}.intrinsics.focalLengthMm`);
    validateOptionalPositiveNumber(intrinsics.focalLength35mm, `${path}.intrinsics.focalLength35mm`);
    validateOptionalPositiveNumber(intrinsics.sensorWidthMm, `${path}.intrinsics.sensorWidthMm`);
    validateOptionalPositiveNumber(intrinsics.sensorHeightMm, `${path}.intrinsics.sensorHeightMm`);
    validateOptionalPositiveNumber(intrinsics.focalPx, `${path}.intrinsics.focalPx`);
    if (intrinsics.focalPxSource !== undefined) {
      expectEnum(
        intrinsics.focalPxSource,
        FOCAL_PX_SOURCES,
        `${path}.intrinsics.focalPxSource`,
      );
    }
    validateOptionalString(intrinsics.focalPxNote, `${path}.intrinsics.focalPxNote`);
    if (intrinsics.focalPxSource === 'user' &&
        (intrinsics.focalPx === undefined ||
          typeof intrinsics.focalPxNote !== 'string' ||
          !intrinsics.focalPxNote.trim())) {
      schemaError(`${path}.intrinsics.focalPxNote`);
    }
  }
}

export function validateAsset(value: unknown, index: number): asserts value is AssetMeta {
  const path = `assets[${index}]`;
  const asset = expectRecord(value, path);
  expectOnlyKeys(
    asset,
    [
      'id',
      'projectId',
      'stageId',
      'kind',
      'name',
      'mime',
      'size',
      'excluded',
      'quality',
      'thumbnailAssetId',
      'sourceAssetId',
      'image',
      'meta',
      'createdAt',
    ],
    path,
  );
  expectString(asset.id, `${path}.id`, true);
  expectString(asset.projectId, `${path}.projectId`, true);
  validateNullableId(asset.stageId, `${path}.stageId`);
  expectEnum(asset.kind, ASSET_KINDS, `${path}.kind`);
  expectString(asset.name, `${path}.name`);
  expectString(asset.mime, `${path}.mime`);
  expectFiniteNumber(asset.size, `${path}.size`, { min: 0, integer: true });
  validateOptionalBoolean(asset.excluded, `${path}.excluded`);
  if (asset.quality !== undefined) {
    const quality = expectRecord(asset.quality, `${path}.quality`);
    expectOnlyKeys(quality, ['blur', 'sharp'], `${path}.quality`);
    if (quality.blur !== undefined) {
      expectFiniteNumber(quality.blur, `${path}.quality.blur`, { min: 0 });
    }
    validateOptionalBoolean(quality.sharp, `${path}.quality.sharp`);
  }
  validateOptionalId(asset.thumbnailAssetId, `${path}.thumbnailAssetId`);
  validateOptionalId(asset.sourceAssetId, `${path}.sourceAssetId`);
  if (asset.image !== undefined) validateImageMetadata(asset.image, `${path}.image`);
  if (asset.meta !== undefined) {
    expectRecord(asset.meta, `${path}.meta`);
    validateJsonData(asset.meta, `${path}.meta`);
  }
  expectFiniteNumber(asset.createdAt, `${path}.createdAt`, { min: 0 });
}

/** 旧v1 ZIPが含み得る重複seqを、kindごとの昇順を保って一意化する。 */
export function normalizeImportedStageSequences(stages: Stage[]): void {
  const byKind = new Map<string, Stage[]>();
  for (const s of stages) {
    const g = byKind.get(s.kind);
    if (g) g.push(s);
    else byKind.set(s.kind, [s]);
  }
  for (const g of byKind.values()) {
    // ES2019以降のstable sortにより、seq/createdAt同値はmanifest記載順を保つ。
    g.sort((a, b) => a.seq - b.seq || a.createdAt - b.createdAt);
    let last = 0;
    for (const s of g) {
      if (s.seq <= last) s.seq = last + 1;
      last = s.seq;
    }
  }
}
