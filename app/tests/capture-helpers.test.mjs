import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyImportFile, sortImportFiles } from '../.test-build/importFiles.mjs';
import { classifyCameraError, cameraErrorGuidance } from '../.test-build/cameraError.mjs';
import { framesOfVideo } from '../.test-build/videoFrames.mjs';

test('classifyImportFile uses MIME first and falls back to the extension only when MIME is empty', () => {
  assert.equal(classifyImportFile({ name: 'a.jpg', type: 'image/jpeg' }), 'image');
  assert.equal(classifyImportFile({ name: 'a.mp4', type: 'video/mp4' }), 'video');
  assert.equal(classifyImportFile({ name: 'notes.txt', type: 'text/plain' }), 'skip');
  // A text file renamed .jpg still carries its real MIME and must not be treated as an image.
  assert.equal(classifyImportFile({ name: 'fake.jpg', type: 'text/plain' }), 'skip');
  assert.equal(classifyImportFile({ name: 'IMG_0001.HEIC', type: '' }), 'image');
  assert.equal(classifyImportFile({ name: 'clip.MOV', type: '' }), 'video');
  assert.equal(classifyImportFile({ name: 'README', type: '' }), 'skip');
});

test('sortImportFiles orders by relative path with numeric awareness and does not mutate input', () => {
  const input = [
    { name: 'img_10.jpg', webkitRelativePath: 'set/img_10.jpg' },
    { name: 'img_2.jpg', webkitRelativePath: 'set/img_2.jpg' },
    { name: 'img_1.jpg' },
  ];
  const sorted = sortImportFiles(input);
  assert.deepEqual(sorted.map((f) => f.name), ['img_1.jpg', 'img_2.jpg', 'img_10.jpg']);
  assert.equal(input[0].name, 'img_10.jpg');
});

test('classifyCameraError separates permission denial from insecure context and device problems', () => {
  const secure = { secureContext: true, mediaDevices: true };
  const named = (name) => Object.assign(new Error(name), { name });
  assert.equal(classifyCameraError(named('NotAllowedError'), secure), 'denied');
  assert.equal(classifyCameraError(named('NotFoundError'), secure), 'notFound');
  assert.equal(classifyCameraError(named('NotReadableError'), secure), 'inUse');
  assert.equal(classifyCameraError(named('OverconstrainedError'), secure), 'constraints');
  assert.equal(classifyCameraError(named('TypeError'), secure), 'unknown');
  assert.equal(classifyCameraError(named('NotAllowedError'), { secureContext: false, mediaDevices: true }), 'insecure');
  assert.equal(classifyCameraError(undefined, { secureContext: true, mediaDevices: false }), 'unsupported');
  assert.match(cameraErrorGuidance('denied').ja, /許可/);
  assert.doesNotMatch(cameraErrorGuidance('denied').ja, /HTTPS/);
  assert.match(cameraErrorGuidance('insecure').en, /HTTPS/);
});

test('framesOfVideo matches by sourceAssetId, and by name only when the name is unambiguous', () => {
  const video = { id: 'v1', kind: 'video', name: 'clip.webm' };
  const assets = [
    video,
    { id: 'f1', kind: 'frame', name: 'frame_1.jpg', sourceAssetId: 'v1' },
    { id: 'f2', kind: 'frame', name: 'frame_2.jpg', meta: { video: 'clip.webm' } },
    { id: 'f3', kind: 'frame', name: 'frame_3.jpg', sourceAssetId: 'v2' },
    { id: 'i1', kind: 'image', name: 'clip.webm' },
  ];
  assert.deepEqual(framesOfVideo(video, assets).map((a) => a.id), ['f1', 'f2']);
  const duplicate = { id: 'v9', kind: 'video', name: 'clip.webm' };
  assert.deepEqual(framesOfVideo(video, [...assets, duplicate]).map((a) => a.id), ['f1']);
});

// runner.ts は読込時にBroadcastChannelを購読し、Nodeではプロセスが終了しなくなるため外す。
delete globalThis.BroadcastChannel;
const { advanceFrame, unrecordedFrames } = await import('../.test-build/frameExtract.mjs');

const STEP = 250;
const newCheckpoint = () => ({
  stageId: 's', nextMs: 0, kept: 0, scanned: 0, lastThumb: null, lastBlurThumb: null,
});
// 鮮明 → 重複 → ブレ → ブレ重複 → 同じ構図の鮮明 → 別構図の鮮明 → ブレ
const clip = [[10, true], [11, true], [50, false], [51, false], [50, true], [90, true], [120, false]]
  .map(([value, sharp]) => ({ sharp, thumb: new Float32Array(4).fill(value) }));

/** エンジンのループと同じ順序で処理し、crashAt のコマは保存後・checkpoint前に落とす。 */
async function runClip(store, checkpoint, { crashAt = -1, frames = clip } = {}) {
  let persisted = structuredClone(checkpoint);
  const cp = structuredClone(checkpoint);
  const savedFrames = unrecordedFrames(cp, store);
  for (let t = cp.nextMs; t < frames.length * STEP; t += STEP) {
    const { sharp, thumb } = frames[t / STEP];
    await advanceFrame(cp, { t, stepMs: STEP, sharp, thumb }, savedFrames.get(Math.round(t)), async () => {
      store.push({ id: `a${store.length}`, kind: 'frame', stageId: 's', quality: { sharp }, meta: { timeMs: t } });
    });
    if (t / STEP === crashAt) return { persisted, crashed: true };
    persisted = structuredClone(cp);
  }
  return { persisted, crashed: false };
}

test('frame extraction resumed after a crash between frame save and checkpoint equals an uninterrupted run', async () => {
  const expectedStore = [];
  const { persisted: expected } = await runClip(expectedStore, newCheckpoint());
  assert.deepEqual(expectedStore.map((a) => a.meta.timeMs), [0, 500, 1000, 1250, 1500]);
  assert.equal(expected.kept, 3);
  assert.equal(expected.scanned, clip.length);

  for (let crashAt = 0; crashAt < clip.length; crashAt++) {
    const store = [];
    // 同じコマで2回続けて落ちても増えない。
    const first = await runClip(store, newCheckpoint(), { crashAt });
    const second = await runClip(store, first.persisted, { crashAt });
    assert.equal(second.crashed, true);
    const { persisted } = await runClip(store, second.persisted);
    assert.deepEqual(store, expectedStore, `crash at frame ${crashAt}`);
    assert.deepEqual(persisted, expected, `crash at frame ${crashAt}`);
  }
});

test('an already saved frame keeps its stored verdict, and old checkpoints without lastBlurThumb resume', async () => {
  const never = async () => assert.fail('must not save again');
  const { lastBlurThumb: _absent, ...oldCheckpoint } = newCheckpoint();
  const thumb = new Float32Array(4).fill(7);
  const cp = { ...oldCheckpoint };
  await advanceFrame(cp, { t: 0, stepMs: STEP, sharp: true, thumb }, { quality: { sharp: false } }, never);
  assert.deepEqual(cp, { ...newCheckpoint(), nextMs: STEP, scanned: 1, lastBlurThumb: thumb });

  let saves = 0;
  const old = { ...oldCheckpoint };
  await advanceFrame(old, { t: 0, stepMs: STEP, sharp: false, thumb }, undefined, async () => { saves++; });
  await advanceFrame(old, { t: STEP, stepMs: STEP, sharp: false, thumb }, undefined, async () => { saves++; });
  assert.equal(saves, 1);
  assert.deepEqual([old.kept, old.scanned, old.nextMs], [0, 2, STEP * 2]);
});

test('unrecordedFrames ignores other stages, thumbnails, recorded frames and frames without a time', () => {
  const frame = (id, extra) => ({ id, kind: 'frame', stageId: 's', meta: { timeMs: 500 }, ...extra });
  const found = unrecordedFrames({ stageId: 's', nextMs: 499.6 }, [
    frame('hit'),
    frame('otherStage', { stageId: 'x', meta: { timeMs: 750 } }),
    frame('thumb', { kind: 'thumbnail', meta: { timeMs: 750 } }),
    frame('recorded', { meta: { timeMs: 250 } }),
    frame('noTime', { meta: undefined }),
  ]);
  assert.deepEqual([...found].map(([t, a]) => [t, a.id]), [[500, 'hit']]);
});
