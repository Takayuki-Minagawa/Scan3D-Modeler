import { decodeStoredGeometry } from '../geometry/data';
import { scaledPositions } from '../viewer/scale';
import { plyFromMesh, plyFromPoints, stlFromMesh } from './formats';
import type { GeometryExportRequest, SurfaceExportMode } from './geometryWorkerClient';
import { inpFromMesh, mshFromMesh, objFromMesh, vtkFromMesh } from './solverFormats';

type SurfaceEncoder = (positions: Float32Array, indices: Uint32Array) => Blob;

const SURFACE_ENCODERS = new Map<string, SurfaceEncoder>(Object.entries({
  stl: stlFromMesh,
  msh: mshFromMesh,
  vtk: vtkFromMesh,
  inp: inpFromMesh,
  obj: objFromMesh,
} satisfies Record<SurfaceExportMode, SurfaceEncoder>));

self.onmessage = async (event: MessageEvent<GeometryExportRequest>) => {
  try {
    const { blob, kind, mode, factor } = event.data;
    if ((kind !== 'pointcloud' && kind !== 'mesh') ||
        (mode !== 'ply' && (kind !== 'mesh' || !SURFACE_ENCODERS.has(mode)))) {
      throw new Error('形状の種類と出力形式の組み合わせが不正です');
    }
    const geometry = decodeStoredGeometry(kind, await blob.arrayBuffer());
    const positions = scaledPositions(geometry.positions, factor);
    const output = kind === 'pointcloud' ? plyFromPoints(positions)
      : mode === 'ply' ? plyFromMesh(positions, geometry.indices!)
      : SURFACE_ENCODERS.get(mode)!(positions, geometry.indices!);
    self.postMessage({ blob: output });
  } catch (cause) {
    self.postMessage({ error: cause instanceof Error ? cause.message : String(cause) });
  }
};
