import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeMeshBinary } from '../.test-build/formats.mjs';
import { inpFromMesh, mshFromMesh, objFromMesh, vtkFromMesh } from '../.test-build/solverFormats.mjs';

const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
const indices = new Uint32Array([0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3]);
const encoders = { msh: mshFromMesh, vtk: vtkFromMesh, inp: inpFromMesh, obj: objFromMesh };

/** Whole-file expectations for the tetrahedron surface; `s` is the nonzero coordinate. */
const expected = {
  msh: (s) => `$MeshFormat
2.2 0 8
$EndMeshFormat
$Nodes
4
1 0 0 0
2 ${s} 0 0
3 0 ${s} 0
4 0 0 ${s}
$EndNodes
$Elements
4
1 2 2 1 1 1 3 2
2 2 2 1 1 1 2 4
3 2 2 1 1 2 3 4
4 2 2 1 1 3 1 4
$EndElements
`,
  vtk: (s) => `# vtk DataFile Version 3.0
scan2fem surface triangles (not a solid mesh)
ASCII
DATASET POLYDATA
POINTS 4 float
0 0 0
${s} 0 0
0 ${s} 0
0 0 ${s}
POLYGONS 4 16
3 0 2 1
3 0 1 3
3 1 2 3
3 2 0 3
`,
  inp: (s) => `** scan2fem surface export: triangular shell geometry only, not a solid mesh
** Thickness, material and shell section are NOT defined. Add them before analysis.
*NODE
1, 0, 0, 0
2, ${s}, 0, 0
3, 0, ${s}, 0
4, 0, 0, ${s}
*ELEMENT, TYPE=S3, ELSET=SURFACE
1, 1, 3, 2
2, 1, 2, 4
3, 2, 3, 4
4, 3, 1, 4
`,
  obj: (s) => `# scan2fem surface triangles (not a solid mesh)
v 0 0 0
v ${s} 0 0
v 0 ${s} 0
v 0 0 ${s}
f 1 3 2
f 1 2 4
f 2 3 4
f 3 1 4
`,
};

for (const [mode, encode] of Object.entries(encoders)) {
  test(`${mode.toUpperCase()} writes the complete tetrahedron surface with the format's index base`, async () => {
    assert.equal(await encode(positions, indices).text(), expected[mode](1));
  });
}

test('export worker applies calibration to every solver format without modifying stored bytes', async () => {
  const previousSelf = globalThis.self;
  const messages = [];
  const scope = { postMessage: (result) => messages.push(result) };
  globalThis.self = scope;
  try {
    // The query gives this file its own handler even if another test loaded the worker.
    await import('../.test-build/geometryExportWorker.mjs?solver-formats');
    const source = new Blob([encodeMeshBinary(positions, indices)]);
    const before = new Uint8Array(await source.arrayBuffer());
    for (const mode of Object.keys(encoders)) {
      await scope.onmessage({ data: { blob: source, kind: 'mesh', mode, factor: 2.5 } });
      const result = messages.pop();
      assert.equal(result.error, undefined);
      assert.equal(await result.blob.text(), expected[mode](2.5));
    }
    assert.deepEqual(new Uint8Array(await source.arrayBuffer()), before);
  } finally {
    globalThis.self = previousSelf;
  }
});

test('solver formats refuse invalid coordinates and indices', () => {
  for (const encode of Object.values(encoders)) {
    assert.throws(() => encode(new Float32Array([NaN, 0, 0]), new Uint32Array([0, 0, 0])), /座標/);
    assert.throws(() => encode(positions, new Uint32Array()), /3頂点/);
    assert.throws(() => encode(positions, new Uint32Array([0, 1])), /3頂点/);
    assert.throws(() => encode(positions, new Uint32Array([0, 1, 4])), /頂点参照/);
  }
});

/** Extract vertex coordinate tokens from each format. */
const vertexTokens = {
  msh: (text) => text.split('$Nodes\n')[1].split('\n$EndNodes')[0].split('\n').slice(1).map((line) => line.split(' ').slice(1)),
  vtk: (text) => text.split(' float\n')[1].split('\nPOLYGONS')[0].split('\n').map((line) => line.split(' ')),
  inp: (text) => text.split('*NODE\n')[1].split('\n*ELEMENT')[0].split('\n').map((line) => line.split(', ').slice(1)),
  obj: (text) => text.split('\n').filter((line) => line.startsWith('v ')).map((line) => line.split(' ').slice(1)),
};

test('coordinates round-trip as Float32 across chunk boundaries and fit fixed-width readers', async () => {
  const special = [0.1, -1 / 3, 16777216, 16777217, 1e-45, 1.17549435e-38, 3.4028234e38, -3.4e20, -1e19, 1e-7, 123.456, -0.000123456789];
  const values = new Float32Array(3 * 20_000);
  values.set(special);
  // Deterministic arbitrary bit patterns cover the full exponent range.
  const bits = new Uint32Array(values.buffer);
  let state = 1;
  for (let i = special.length; i < bits.length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    bits[i] = state;
    if (!Number.isFinite(values[i])) values[i] = i;
  }
  for (const [mode, encode] of Object.entries(encoders)) {
    const tokens = vertexTokens[mode](await encode(values, new Uint32Array([0, 1, 19_999])).text()).flat();
    assert.equal(tokens.length, values.length);
    const mismatch = tokens.findIndex((token, i) => Math.fround(Number(token)) !== values[i] || token.length > 20);
    assert.equal(mismatch, -1, `${mode}: ${tokens[mismatch]} != ${values[mismatch]}`);
  }
});
