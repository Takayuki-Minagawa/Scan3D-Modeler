import assert from 'node:assert/strict';
import test from 'node:test';

// runner.ts は読込時にBroadcastChannelを購読し、Nodeではプロセスが終了しなくなるため外す。
delete globalThis.BroadcastChannel;
const { extractFrames, openFramesStage } = await import('../.test-build/frameExtract.mjs');

class Crash extends Error {}

/** DBに残る状態(ジョブのcheckpoint・関連付け・段階)だけを持つ、落とせる実行環境。 */
function stageWorld() {
  const saved = { checkpoint: undefined, stageIds: [], stages: new Map() };
  /** crashAt 番目の書き込みの直前(before)または直後(after)で落とす。 */
  const open = async (crashAt = -1, when = 'after') => {
    let writes = 0;
    const write = (apply) => async (...args) => {
      const crash = writes++ === crashAt;
      if (crash && when === 'before') throw new Crash();
      const result = apply(...args);
      if (crash) throw new Crash();
      return result;
    };
    const ctx = {
      job: { projectId: 'p' },
      checkpoint: structuredClone(saved.checkpoint),
      saveCheckpoint: write((cp) => { saved.checkpoint = structuredClone(cp); }),
      bindStage: write((id) => { if (!saved.stageIds.includes(id)) saved.stageIds.push(id); }),
    };
    return openFramesStage(ctx, { params: { stepMs: 250 }, note: 'n' }, {
      getStage: async (id) => saved.stages.get(id),
      createStage: write((projectId, kind, opts) => {
        assert.equal(saved.stages.has(opts.id), false, 'must not recreate a stage');
        const stage = { ...opts, projectId, kind, status: 'running' };
        saved.stages.set(opts.id, stage);
        return stage;
      }),
    });
  };
  return { saved, open };
}

test('a crash at any point while opening the frames stage never leaves an unowned stage', async () => {
  for (const when of ['before', 'after']) {
    for (let crashAt = 0; crashAt < 3; crashAt++) {
      const { saved, open } = stageWorld();
      const label = `${when} write ${crashAt}`;
      await assert.rejects(open(crashAt, when), Crash, label);
      // この時点で中止・失敗しても、runnerは関連付け済みの段階だけを閉じられる。
      assert.ok([...saved.stages.keys()].every((id) => saved.stageIds.includes(id)), label);

      const cp = await open();
      assert.deepEqual([...saved.stages.keys()], [cp.stageId], label);
      assert.deepEqual(saved.stageIds, [cp.stageId], label);
      assert.deepEqual(saved.checkpoint, cp, label);
      assert.deepEqual(saved.stages.get(cp.stageId), {
        id: cp.stageId, projectId: 'p', kind: 'frames', status: 'running', params: { stepMs: 250 }, note: 'n',
      }, label);
    }
  }
});

test('a job paused by an earlier version resumes on its existing stage and checkpoint', async () => {
  const { saved, open } = stageWorld();
  // 旧版は段階の作成後にcheckpointを保存しており、関連付け前に落ちた可能性もある。
  const checkpoint = { stageId: 'old', nextMs: 500, kept: 1, scanned: 2, lastThumb: new Float32Array(4) };
  const stage = { id: 'old', status: 'running' };
  saved.checkpoint = checkpoint;
  saved.stages.set('old', stage);
  assert.deepEqual(await open(), checkpoint);
  assert.deepEqual(saved.checkpoint, checkpoint);
  assert.deepEqual(saved.stageIds, ['old']);
  assert.equal(saved.stages.size, 1);
  assert.equal(saved.stages.get('old'), stage);
});

const THRESHOLD = 100;
// 鮮明 → 重複 → ブレ → ブレ重複 → 同じ構図の鮮明 → 別構図の鮮明 → ブレ
const clip = [[10, true], [11, true], [50, false], [51, false], [50, true], [90, true], [120, false]]
  .map(([value, sharp]) => ({ score: sharp ? THRESHOLD : THRESHOLD - 1, thumb: new Float32Array(4).fill(value) }));

/** 抽出ジョブ1件分。run() は保存済みcheckpointから本物のループを1回実行する。 */
function extractionJob(stepMs) {
  const job = {
    store: [],
    checkpoint: undefined,
    grabbed: [],
    reports: [],
    async run({ crashAt = -1, signal = new AbortController().signal, onSave = () => {} } = {}) {
      const resumed = structuredClone(job.checkpoint);
      const cp = resumed ?? {
        stageId: 's', nextMs: 0, kept: 0, scanned: 0, lastThumb: null, lastBlurThumb: null,
      };
      const indexOf = (t) => Math.round(t / stepMs);
      await extractFrames({
        params: { videoAssetId: 'v', stepMs, blurThreshold: THRESHOLD },
        checkpoint: resumed,
        signal,
        // コマの保存は済み、checkpointは未保存の時点で落とす。
        saveCheckpoint: async (next) => {
          if (next.scanned - 1 === crashAt) throw new Crash();
          job.checkpoint = structuredClone(next);
        },
        report: (progress, text) => job.reports.push([progress, text.params ?? text]),
      }, cp, {
        // 整数間隔では末尾ちょうどのコマも含むことを確かめる。端数間隔は累積誤差の余裕を持たせる。
        durationMs: (clip.length - 1) * stepMs + (Number.isInteger(stepMs) ? 0 : stepMs / 2),
        listFrames: async () => structuredClone(job.store),
        grab: async (t) => { job.grabbed.push(indexOf(t)); return clip[indexOf(t)]; },
        save: async (frame) => {
          job.store.push({ id: `a${job.store.length}`, ...frame });
          onSave(job.grabbed.at(-1));
        },
      });
    },
  };
  return job;
}

// 端数のある間隔では、保存時刻(整数ms)とループの時刻が一致しない。
for (const stepMs of [250, 1000 / 30]) {
  test(`frame extraction resumed after a crash at any frame equals an uninterrupted run (step ${stepMs})`, async () => {
    const expected = extractionJob(stepMs);
    await expected.run();
    assert.deepEqual(expected.store.map((a) => a.meta.timeMs), [0, 2, 4, 5, 6].map((i) => Math.round(i * stepMs)));
    assert.deepEqual(expected.store.map((a) => a.quality.sharp), [true, false, true, true, false]);
    assert.deepEqual(expected.store[1], {
      id: 'a1', kind: 'frame', stageId: 's', excluded: true, quality: { blur: THRESHOLD - 1, sharp: false },
      name: `frame_${String(Math.round(2 * stepMs)).padStart(7, '0')}ms.jpg`, meta: { timeMs: Math.round(2 * stepMs) },
    });
    assert.deepEqual(expected.grabbed, clip.map((_, i) => i));
    assert.equal(expected.checkpoint.kept, 3);
    assert.equal(expected.checkpoint.scanned, clip.length);
    assert.equal(expected.reports.length, clip.length);

    // 最初のcheckpoint(段階作成時)は保存済みの状態から始める。
    for (let crashAt = 0; crashAt < clip.length; crashAt++) {
      const job = extractionJob(stepMs);
      job.checkpoint = {
        stageId: 's', nextMs: 0, kept: 0, scanned: 0, lastThumb: null, lastBlurThumb: null,
      };
      // 同じコマで2回続けて落ちても増えない。
      await assert.rejects(job.run({ crashAt }), Crash);
      await assert.rejects(job.run({ crashAt }), Crash);
      assert.equal(job.checkpoint.scanned, crashAt);
      await job.run();
      assert.deepEqual(job.store, expected.store, `crash at frame ${crashAt}`);
      assert.deepEqual(job.checkpoint, expected.checkpoint, `crash at frame ${crashAt}`);
    }
  });
}

test('a stop during any frame is observed after its checkpoint, including the last frame', async () => {
  const expected = extractionJob(250);
  await expected.run();
  for (const stopAt of [0, 4, clip.length - 1]) {
    const job = extractionJob(250);
    const controller = new AbortController();
    const reason = new Error('stop');
    const onSave = (index) => { if (index === stopAt) controller.abort(reason); };
    await assert.rejects(job.run({ signal: controller.signal, onSave }), (e) => e === reason);
    assert.equal(job.checkpoint.scanned, stopAt + 1);
    await job.run();
    assert.deepEqual(job.store, expected.store);
    assert.deepEqual(job.checkpoint, expected.checkpoint);
    assert.deepEqual(job.grabbed, expected.grabbed);
  }
});
