import { validateMesh } from '../geometry/validation';

/**
 * 保存済みサーフェスを外部ソルバ・前処理ソフトへ渡すテキスト形式(作業計画 1F-3 / 4-4)。
 * いずれも表面の三角形メッシュ(シェル)であり、四面体のソリッドメッシュではない。
 * 読込側の文字コード差を避けるため、ファイル内のコメントはASCIIだけを使う。
 */

const LINES_PER_CHUNK = 8192;
/** 固定幅20桁で数値を読むINPリーダーでも切り捨てられない長さに抑える。 */
const MAX_NUMBER_LENGTH = 20;

/** Float32へ読み戻すと同じ値になる短い十進表記(6〜9有効桁)。 */
function float32Text(value: number): string {
  let decimal = value;
  // 9有効桁あれば、有限のFloat32は必ず往復できる。
  for (let digits = 6; digits <= 9; digits++) {
    decimal = Number(value.toPrecision(digits));
    if (Math.fround(decimal) === value) break;
  }
  const text = String(decimal);
  return text.length > MAX_NUMBER_LENGTH ? decimal.toExponential() : text;
}

/** 全体を1本の文字列へ連結せず、一定行数ごとのチャンクからBlobを組み立てる。 */
class TextBlobBuilder {
  private readonly parts: string[] = [];
  private lines: string[] = [];

  line(text: string): void {
    this.lines.push(text);
    if (this.lines.length >= LINES_PER_CHUNK) this.flush();
  }

  build(type: string): Blob {
    this.flush();
    return new Blob(this.parts, { type });
  }

  private flush(): void {
    if (this.lines.length === 0) return;
    this.parts.push(this.lines.join('\n') + '\n');
    this.lines = [];
  }
}

function writeVertices(
  out: TextBlobBuilder,
  positions: Float32Array,
  format: (x: string, y: string, z: string, id: number) => string,
): void {
  for (let i = 0; i < positions.length; i += 3) {
    out.line(format(
      float32Text(positions[i]), float32Text(positions[i + 1]), float32Text(positions[i + 2]), i / 3 + 1,
    ));
  }
}

/** 頂点参照は保存データと同じ0始まりで渡す。1始まりへの変換は各形式で行う。 */
function writeTriangles(
  out: TextBlobBuilder,
  indices: Uint32Array,
  format: (a: number, b: number, c: number, id: number) => string,
): void {
  for (let i = 0; i < indices.length; i += 3) {
    out.line(format(indices[i], indices[i + 1], indices[i + 2], i / 3 + 1));
  }
}

/** 三角形メッシュ → Gmsh MSH 2.2 ASCII(要素種別2 = 3節点三角形、物理・幾何タグ1) */
export function mshFromMesh(positions: Float32Array, indices: Uint32Array): Blob {
  validateMesh(positions, indices);
  const out = new TextBlobBuilder();
  out.line('$MeshFormat\n2.2 0 8\n$EndMeshFormat');
  out.line(`$Nodes\n${positions.length / 3}`);
  writeVertices(out, positions, (x, y, z, id) => `${id} ${x} ${y} ${z}`);
  out.line(`$EndNodes\n$Elements\n${indices.length / 3}`);
  writeTriangles(out, indices, (a, b, c, id) => `${id} 2 2 1 1 ${a + 1} ${b + 1} ${c + 1}`);
  out.line('$EndElements');
  return out.build('text/plain');
}

/** 三角形メッシュ → VTK legacy ASCII PolyData(頂点参照は0始まり) */
export function vtkFromMesh(positions: Float32Array, indices: Uint32Array): Blob {
  validateMesh(positions, indices);
  const triangleCount = indices.length / 3;
  const out = new TextBlobBuilder();
  out.line('# vtk DataFile Version 3.0');
  out.line('scan2fem surface triangles (not a solid mesh)');
  out.line('ASCII\nDATASET POLYDATA');
  out.line(`POINTS ${positions.length / 3} float`);
  writeVertices(out, positions, (x, y, z) => `${x} ${y} ${z}`);
  out.line(`POLYGONS ${triangleCount} ${triangleCount * 4}`);
  writeTriangles(out, indices, (a, b, c) => `3 ${a} ${b} ${c}`);
  return out.build('text/plain');
}

/** 三角形メッシュ → Abaqus / CalculiX INP(S3要素の形状のみ。断面・材料は書かない) */
export function inpFromMesh(positions: Float32Array, indices: Uint32Array): Blob {
  validateMesh(positions, indices);
  const out = new TextBlobBuilder();
  out.line('** scan2fem surface export: triangular shell geometry only, not a solid mesh');
  out.line('** Thickness, material and shell section are NOT defined. Add them before analysis.');
  out.line('*NODE');
  writeVertices(out, positions, (x, y, z, id) => `${id}, ${x}, ${y}, ${z}`);
  out.line('*ELEMENT, TYPE=S3, ELSET=SURFACE');
  writeTriangles(out, indices, (a, b, c, id) => `${id}, ${a + 1}, ${b + 1}, ${c + 1}`);
  return out.build('text/plain');
}

/** 三角形メッシュ → Wavefront OBJ(vとfのみ) */
export function objFromMesh(positions: Float32Array, indices: Uint32Array): Blob {
  validateMesh(positions, indices);
  const out = new TextBlobBuilder();
  out.line('# scan2fem surface triangles (not a solid mesh)');
  writeVertices(out, positions, (x, y, z) => `v ${x} ${y} ${z}`);
  writeTriangles(out, indices, (a, b, c) => `f ${a + 1} ${b + 1} ${c + 1}`);
  return out.build('text/plain');
}
