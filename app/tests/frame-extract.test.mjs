import assert from 'node:assert/strict';
import test from 'node:test';

// runner.ts は読込時にBroadcastChannelを購読し、Nodeではプロセスが終了しなくなるため外す。
delete globalThis.BroadcastChannel;
const { openFramesStage } = await import('../.test-build/frameExtract.mjs');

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
