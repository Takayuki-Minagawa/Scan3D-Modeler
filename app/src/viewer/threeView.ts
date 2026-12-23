import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { CutPlane } from '../geometry/planeCut';
import { EDGE_OVERLAY_COLORS, type EdgeOverlay } from './edgeOverlay';

type ViewerTheme = 'light' | 'dark';

export type MeasurementPoint = readonly [number, number, number];
export type MeasurementListener = (points: MeasurementPoint[]) => void;
export type Projection = 'perspective' | 'orthographic';
export type ViewPreset = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | 'isometric';
/** 正射影での1 CSS px当たりの表示長(校正倍率適用済み)。透視や表示対象なしではnull。 */
export type PixelScaleListener = (unitsPerPixel: number | null) => void;

export interface SnapshotFrame {
  /** CSS px */
  width: number;
  height: number;
  unitsPerPixel: number | null;
  theme: ViewerTheme;
}

/** Y軸を上、+Z側を正面とする。値は注視点からカメラへの向き。 */
const PRESET_DIRECTION: Record<ViewPreset, MeasurementPoint> = {
  front: [0, 0, 1],
  back: [0, 0, -1],
  left: [-1, 0, 0],
  right: [1, 0, 0],
  top: [0, 1, 0],
  bottom: [0, -1, 0],
  isometric: [1, 1, 1],
};

/** 外接球に対する余白 */
const FIT_MARGIN = 1.06;

/**
 * Canvas は CSS の色変数を直接参照できないため、アプリの data-theme と同じ
 * タイミングで Three.js 側の配色も切り替える。ライト配色では背景より十分濃い
 * 点群・サーフェス・グリッドを使い、形状の輪郭が消えないようにしている。
 */
const VIEWER_PALETTE: Record<
  ViewerTheme,
  {
    background: THREE.ColorRepresentation;
    point: THREE.ColorRepresentation;
    mesh: THREE.ColorRepresentation;
    wireframe: THREE.ColorRepresentation;
    measurement: THREE.ColorRepresentation;
    gridCenter: THREE.ColorRepresentation;
    grid: THREE.ColorRepresentation;
    hemisphereSky: THREE.ColorRepresentation;
    hemisphereGround: THREE.ColorRepresentation;
    hemisphereIntensity: number;
    directionalIntensity: number;
  }
> = {
  dark: {
    background: 0x0b0f14,
    point: 0x4cc2ff,
    mesh: 0x93a8bd,
    wireframe: 0x16202b,
    measurement: 0xffc857,
    gridCenter: 0x3a4a5f,
    grid: 0x232d3a,
    hemisphereSky: 0xdfe8ff,
    hemisphereGround: 0x2a2f38,
    hemisphereIntensity: 1.1,
    directionalIntensity: 1.4,
  },
  light: {
    background: 0xe5ebf3,
    point: 0x006fa8,
    mesh: 0x3f6482,
    wireframe: 0xe9f1f8,
    measurement: 0xb85800,
    gridCenter: 0x6d8195,
    grid: 0xb5c2ce,
    hemisphereSky: 0xffffff,
    hemisphereGround: 0x91a2b1,
    hemisphereIntensity: 1.35,
    directionalIntensity: 1.65,
  },
};

/**
 * 3Dビューア(作業計画 1D)。Three.js + OrbitControls。
 * OrbitControlsはタッチ操作(1本指回転・2本指ズーム/パン)に対応しており、
 * Android実機でもそのまま動作する。
 */
export class ThreeView {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private perspectiveCamera: THREE.PerspectiveCamera;
  private orthographicCamera: THREE.OrthographicCamera;
  private camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  /** 最後にフィットした範囲の半径。正射影のfrustumはこれとアスペクト比から求める。 */
  private frameRadius = 100;
  private viewport = { width: 1, height: 1 };
  private controls: OrbitControls;
  private hemisphereLight: THREE.HemisphereLight;
  private directionalLight: THREE.DirectionalLight;
  private points: THREE.Points | null = null;
  private mesh: THREE.Mesh | null = null;
  private wireframeEnabled = false;
  // 以下はmeshの子にして、倍率と表示ON/OFFを引き継がせる。
  private wireframe: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> | null = null;
  private edgeLines: {
    kind: keyof EdgeOverlay;
    lines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  }[] = [];
  private pointWorldSize = 1;
  private pixelScaleListener: PixelScaleListener | null = null;
  private reportedPixelScale: number | null = null;
  private measurementGroup = new THREE.Group();
  private measurementPoints: THREE.Vector3[] = [];
  private measurementListener: MeasurementListener | null = null;
  private measurementEnabled = false;
  private displayScale = 1;
  /** 全マテリアルがこの配列自体を参照するので、中身の入替だけで反映される。 */
  private readonly clippingPlanes: THREE.Plane[] = [];
  private modelRadius = 0;
  private pointerStart: { id: number; x: number; y: number } | null = null;
  private raycaster = new THREE.Raycaster();
  private grid: THREE.GridHelper;
  private axes: THREE.AxesHelper;
  private raf = 0;
  private resizeObserver: ResizeObserver;
  private themeObserver: MutationObserver | null = null;
  private theme: ViewerTheme;

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.localClippingEnabled = true;
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.domElement.tabIndex = 0;
    this.renderer.domElement.setAttribute('role', 'img');
    this.renderer.domElement.setAttribute(
      'aria-label',
      '3D model viewer. Use the coordinate fields below for keyboard scale calibration.',
    );
    container.appendChild(this.renderer.domElement);

    this.perspectiveCamera = new THREE.PerspectiveCamera(50, 1, 0.1, 5000);
    this.perspectiveCamera.position.set(120, 90, 120);
    this.orthographicCamera = new THREE.OrthographicCamera();
    this.camera = this.perspectiveCamera;

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;

    this.hemisphereLight = new THREE.HemisphereLight(0xdfe8ff, 0x2a2f38, 1.1);
    this.scene.add(this.hemisphereLight);
    this.directionalLight = new THREE.DirectionalLight(0xffffff, 1.4);
    this.directionalLight.position.set(80, 140, 60);
    this.scene.add(this.directionalLight);

    this.grid = new THREE.GridHelper(200, 20, 0x3a4a5f, 0x232d3a);
    this.scene.add(this.grid);
    this.axes = new THREE.AxesHelper(1);
    this.scene.add(this.axes);
    this.scene.add(this.measurementGroup);

    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.addEventListener('pointerup', this.handlePointerUp);
    this.renderer.domElement.addEventListener('pointercancel', this.handlePointerCancel);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();

    this.theme = this.readTheme();
    this.setTheme(this.theme);
    // ThemeProvider writes the resolved value to <html data-theme="…">. Keeping
    // the observer in this renderer avoids coupling this non-React class to a
    // particular component and also covers a theme switch while this tab is open.
    this.themeObserver = new MutationObserver(() => this.setTheme(this.readTheme()));
    this.themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });

    const loop = () => {
      this.raf = requestAnimationFrame(loop);
      this.controls.update();
      this.renderFrame();
      this.reportPixelScale();
    };
    loop();
  }

  private renderFrame(): void {
    this.updatePointSize();
    this.renderer.render(this.scene, this.camera);
  }

  private unitsPerPixel(): number | null {
    if (this.camera !== this.orthographicCamera) return null;
    if (!this.points?.visible && !this.mesh?.visible) return null;
    const { top, bottom, zoom } = this.orthographicCamera;
    return (top - bottom) / zoom / this.viewport.height;
  }

  private reportPixelScale(): void {
    const next = this.unitsPerPixel();
    if (next === this.reportedPixelScale) return;
    this.reportedPixelScale = next;
    this.pixelScaleListener?.(next);
  }

  /** 値が変わったフレームだけ通知する。登録時に現在値を1度通知する。 */
  setPixelScaleListener(listener: PixelScaleListener | null): void {
    this.pixelScaleListener = listener;
    this.reportedPixelScale = this.unitsPerPixel();
    listener?.(this.reportedPixelScale);
  }

  /**
   * PointsMaterialの距離減衰は正射影では働かず、sizeがそのままpxになる。
   * 切替時に見かけの大きさが変わらないよう、透視のシェーダ式に合わせてpxへ換算する。
   */
  private updatePointSize(): void {
    const material = this.points?.material;
    if (!(material instanceof THREE.PointsMaterial)) return;
    const unitsPerPixel = this.unitsPerPixel();
    const halfFov = THREE.MathUtils.degToRad(this.perspectiveCamera.fov / 2);
    material.size =
      unitsPerPixel === null
        ? this.pointWorldSize
        : Math.max(1, (this.pointWorldSize * Math.tan(halfFov)) / unitsPerPixel);
  }

  private readTheme(): ViewerTheme {
    const dataTheme = document.documentElement.dataset.theme;
    if (dataTheme === 'light' || dataTheme === 'dark') return dataTheme;
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }

  /** data-theme の変更、または呼び出し元からの明示指定で描画配色を更新する。 */
  setTheme(theme: ViewerTheme = this.readTheme()): void {
    this.theme = theme;
    const palette = VIEWER_PALETTE[theme];
    this.renderer.setClearColor(palette.background, 1);
    if (!this.scene.background) this.scene.background = new THREE.Color(palette.background);
    else (this.scene.background as THREE.Color).set(palette.background);

    this.hemisphereLight.color.set(palette.hemisphereSky);
    this.hemisphereLight.groundColor.set(palette.hemisphereGround);
    this.hemisphereLight.intensity = palette.hemisphereIntensity;
    this.directionalLight.intensity = palette.directionalIntensity;
    this.replaceGrid(palette);

    const pointMaterial = this.points?.material;
    if (pointMaterial instanceof THREE.PointsMaterial) pointMaterial.color.set(palette.point);
    const meshMaterial = this.mesh?.material;
    if (meshMaterial instanceof THREE.MeshStandardMaterial) meshMaterial.color.set(palette.mesh);
    this.wireframe?.material.color.set(palette.wireframe);
    for (const { kind, lines } of this.edgeLines) {
      lines.material.color.set(EDGE_OVERLAY_COLORS[theme][kind]);
    }
    this.measurementGroup.traverse((object) => {
      const material = (object as THREE.Mesh | THREE.Line).material;
      if (material instanceof THREE.MeshBasicMaterial || material instanceof THREE.LineBasicMaterial) {
        material.color.set(palette.measurement);
      }
    });
  }

  /** r169 の GridHelper は色のsetterを公開していないため、位置を保って差し替える。 */
  private replaceGrid(palette: (typeof VIEWER_PALETTE)[ViewerTheme]): void {
    const position = this.grid.position.clone();
    this.scene.remove(this.grid);
    this.grid.geometry.dispose();
    const material = this.grid.material;
    if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
    else material.dispose();

    const displayedRadius = Math.max(this.modelRadius * this.displayScale, 0.25);
    this.grid = new THREE.GridHelper(displayedRadius * 4, 20, palette.gridCenter, palette.grid);
    this.grid.position.copy(position);
    this.scene.add(this.grid);
    this.axes.scale.setScalar(displayedRadius * 0.6);
  }

  private resize(): void {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.viewport = { width: w, height: h };
    this.renderer.setSize(w, h, false);
    this.perspectiveCamera.aspect = w / h;
    this.perspectiveCamera.updateProjectionMatrix();
    this.updateOrthographicFrustum();
  }

  /** 縦横の狭い方にframeRadiusの球が収まるfrustum。拡大率はcamera.zoomが別に持つ。 */
  private updateOrthographicFrustum(): void {
    const camera = this.orthographicCamera;
    const aspect = this.perspectiveCamera.aspect;
    const halfHeight = (this.frameRadius * FIT_MARGIN) / Math.min(1, aspect);
    camera.top = halfHeight;
    camera.bottom = -halfHeight;
    camera.right = halfHeight * aspect;
    camera.left = -camera.right;
    // 正射影ではnearを負にできる。パン後に回転してもモデルや机面が切れない範囲を取る。
    camera.far = (this.fittedDistance(this.frameRadius) + this.frameRadius) * 5;
    camera.near = -camera.far;
    camera.updateProjectionMatrix();
  }

  setPointCloud(positions: Float32Array | null): void {
    if (this.points) {
      this.scene.remove(this.points);
      this.points.geometry.dispose();
      (this.points.material as THREE.Material).dispose();
      this.points = null;
    }
    if (positions && positions.length >= 3) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.computeBoundingSphere();
      const mat = new THREE.PointsMaterial({
        color: VIEWER_PALETTE[this.theme].point,
        sizeAttenuation: true,
        clippingPlanes: this.clippingPlanes,
      });
      this.points = new THREE.Points(geo, mat);
      this.points.scale.setScalar(this.displayScale);
      this.scene.add(this.points);
    }
    this.updateGeometryScaleHelpers();
  }

  setMesh(positions: Float32Array | null, indices?: Uint32Array): void {
    this.removeWireframe();
    this.setEdgeOverlay(null);
    if (this.mesh) {
      this.scene.remove(this.mesh);
      this.mesh.geometry.dispose();
      (this.mesh.material as THREE.Material).dispose();
      this.mesh = null;
    }
    if (positions && indices && indices.length >= 3) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setIndex(new THREE.BufferAttribute(indices, 1));
      geo.computeVertexNormals();
      const mat = new THREE.MeshStandardMaterial({
        color: VIEWER_PALETTE[this.theme].mesh,
        flatShading: true,
        side: THREE.DoubleSide,
        metalness: 0.1,
        roughness: 0.75,
        // 同じ面に重ねるワイヤーフレームとのちらつきを防ぐ。
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
        clippingPlanes: this.clippingPlanes,
      });
      this.mesh = new THREE.Mesh(geo, mat);
      this.mesh.scale.setScalar(this.displayScale);
      this.scene.add(this.mesh);
      geo.computeBoundingSphere();
      if (this.wireframeEnabled) this.addWireframe();
    }
    this.updateGeometryScaleHelpers();
  }

  setWireframe(enabled: boolean): void {
    this.wireframeEnabled = enabled;
    this.removeWireframe();
    if (enabled) this.addWireframe();
  }

  private addWireframe(): void {
    if (!this.mesh) return;
    this.wireframe = new THREE.Mesh(
      this.mesh.geometry,
      new THREE.MeshBasicMaterial({
        color: VIEWER_PALETTE[this.theme].wireframe,
        wireframe: true,
        transparent: true,
        opacity: 0.55,
        clippingPlanes: this.clippingPlanes,
      }),
    );
    this.mesh.add(this.wireframe);
  }

  /** ジオメトリは本体と共有しているため、マテリアルだけを解放する。 */
  private removeWireframe(): void {
    if (!this.wireframe) return;
    this.wireframe.removeFromParent();
    this.wireframe.material.dispose();
    this.wireframe = null;
  }

  /** 現在のサーフェスに辺を重ねる。裏側の穴も見つけられるよう、面に隠さず描く。 */
  setEdgeOverlay(overlay: EdgeOverlay | null): void {
    for (const { lines } of this.edgeLines) {
      lines.removeFromParent();
      lines.geometry.dispose();
      lines.material.dispose();
    }
    this.edgeLines = [];
    if (!overlay || !this.mesh) return;
    for (const kind of ['boundary', 'nonManifold'] as const) {
      if (overlay[kind].length === 0) continue;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(overlay[kind], 3));
      const lines = new THREE.LineSegments(
        geometry,
        new THREE.LineBasicMaterial({
          color: EDGE_OVERLAY_COLORS[this.theme][kind],
          depthTest: false,
          // ワイヤーフレームと同じ透過パスに入れ、renderOrderで確実に手前へ描く。
          transparent: true,
          clippingPlanes: this.clippingPlanes,
        }),
      );
      lines.renderOrder = kind === 'boundary' ? 5 : 6;
      this.mesh.add(lines);
      this.edgeLines.push({ kind, lines });
    }
  }

  setVisibility(target: 'points' | 'mesh', visible: boolean): void {
    const obj = target === 'points' ? this.points : this.mesh;
    if (obj) obj.visible = visible;
  }

  /**
   * 元の再構成座標を上書きせず、表示時だけ project.unit / model unit の倍率を適用する。
   * ZIP内の生データと段階履歴は不変のまま、校正値を何度でも見直せる。
   */
  setScale(scale: number): void {
    this.displayScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
    this.points?.scale.setScalar(this.displayScale);
    this.mesh?.scale.setScalar(this.displayScale);
    this.updateGeometryScaleHelpers();
    this.renderMeasurement();
  }

  private updateGeometryScaleHelpers(): void {
    const radii = [
      this.points?.geometry.boundingSphere?.radius,
      this.mesh?.geometry.boundingSphere?.radius,
    ].filter((radius): radius is number => typeof radius === 'number' && radius > 0);
    this.modelRadius = radii.length > 0 ? Math.max(...radii) : 0;
    this.pointWorldSize = Math.max(
      1e-6,
      Math.max(this.modelRadius, 1e-3) * this.displayScale * 0.006,
    );
    this.replaceGrid(VIEWER_PALETTE[this.theme]);
  }

  /**
   * 形状の片側を表示だけ隠す(計測マーカーとグリッドは隠さない)。
   * 平面は表示座標、つまり校正倍率を適用した寸法で指定する。
   */
  setClipPlane(plane: CutPlane | null): void {
    this.clippingPlanes.length = 0;
    if (plane) this.clippingPlanes.push(new THREE.Plane(new THREE.Vector3(...plane.normal), -plane.offset));
  }

  /** 表示中オブジェクトの外接箱(表示座標)。断面プレビューの範囲に使う。 */
  displayBounds(): { min: MeasurementPoint; max: MeasurementPoint } | null {
    const box = this.visibleBounds()?.box;
    return box ? { min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] } : null;
  }

  setMeasurementEnabled(enabled: boolean, listener?: MeasurementListener): void {
    this.measurementEnabled = enabled;
    if (listener) this.measurementListener = listener;
    this.renderer.domElement.style.cursor = enabled ? 'crosshair' : '';
    if (!enabled) this.pointerStart = null;
  }

  setMeasurementPoints(points: MeasurementPoint[]): void {
    this.measurementPoints = points.slice(0, 2).map((point) => new THREE.Vector3(...point));
    this.renderMeasurement();
  }

  clearMeasurement(): void {
    this.measurementPoints = [];
    this.renderMeasurement();
    this.measurementListener?.([]);
  }

  private handlePointerDown = (event: PointerEvent): void => {
    if (!this.measurementEnabled || event.button !== 0) return;
    this.pointerStart = { id: event.pointerId, x: event.clientX, y: event.clientY };
  };

  private handlePointerCancel = (): void => {
    this.pointerStart = null;
  };

  private handlePointerUp = (event: PointerEvent): void => {
    const start = this.pointerStart;
    this.pointerStart = null;
    if (!this.measurementEnabled || !start || start.id !== event.pointerId) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) return;

    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const pointer = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(pointer, this.camera);
    if (this.camera === this.orthographicCamera) {
      // 正射影のrayはカメラ平面から始まる。パン後の回転でモデルが平面より手前に
      // 来ても選択できるよう、描画範囲の手前端まで始点を下げる。
      this.raycaster.ray.origin.addScaledVector(
        this.raycaster.ray.direction,
        this.orthographicCamera.near,
      );
    }
    this.raycaster.params.Points = {
      threshold: Math.max(1e-6, this.modelRadius * this.displayScale * 0.012),
    };
    const targets: THREE.Object3D[] = [];
    if (this.mesh?.visible) targets.push(this.mesh);
    if (this.points?.visible) targets.push(this.points);
    // raycastはクリッピングを考慮しないため、プレビューで隠れている側を除く。
    const hit = this.raycaster.intersectObjects(targets, false).find(({ object, index, point }) => {
      const shown = object === this.points && index !== undefined
        ? new THREE.Vector3()
            .fromBufferAttribute(this.points.geometry.getAttribute('position'), index)
            .multiplyScalar(this.displayScale)
        : point;
      return this.clippingPlanes.every((plane) => plane.distanceToPoint(shown) >= 0);
    });
    if (!hit) return;

    // Points.raycastのhit.pointは頂点ではなくray上の最近点なので、indexから
    // 実頂点を取得する。Mesh交点だけをworld→local変換する。
    let rawPoint: THREE.Vector3;
    if (hit.object === this.points && hit.index !== undefined) {
      const position = this.points.geometry.getAttribute('position');
      rawPoint = new THREE.Vector3(
        position.getX(hit.index),
        position.getY(hit.index),
        position.getZ(hit.index),
      );
    } else {
      rawPoint = hit.object.worldToLocal(hit.point.clone());
    }
    this.measurementPoints =
      this.measurementPoints.length >= 2 ? [rawPoint] : [...this.measurementPoints, rawPoint];
    this.renderMeasurement();
    this.measurementListener?.(
      this.measurementPoints.map((point) => [point.x, point.y, point.z] as const),
    );
  };

  private renderMeasurement(): void {
    while (this.measurementGroup.children.length > 0) {
      const child = this.measurementGroup.children[0];
      this.measurementGroup.remove(child);
      const drawable = child as THREE.Mesh | THREE.Line;
      drawable.geometry?.dispose();
      const material = drawable.material;
      if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
      else material?.dispose();
    }

    const color = VIEWER_PALETTE[this.theme].measurement;
    // 辺の重ね表示(透明パス)より手前に描くため、計測マーカーも透明パスへ載せて renderOrder を効かせる。
    const markerRadius = Math.max(this.modelRadius * 0.012, 1e-6);
    for (const point of this.measurementPoints) {
      const marker = new THREE.Mesh(
        new THREE.SphereGeometry(markerRadius, 16, 12),
        new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true }),
      );
      marker.position.copy(point);
      marker.renderOrder = 10;
      this.measurementGroup.add(marker);
    }
    if (this.measurementPoints.length === 2) {
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(this.measurementPoints),
        new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true }),
      );
      line.renderOrder = 10;
      this.measurementGroup.add(line);
    }
    this.measurementGroup.scale.setScalar(this.displayScale);
  }

  /** 表示中オブジェクトの外接箱と外接球(表示座標)。何も表示していなければnull。 */
  private visibleBounds(): { box: THREE.Box3; center: THREE.Vector3; radius: number } | null {
    const box = new THREE.Box3();
    let has = false;
    for (const obj of [this.points, this.mesh]) {
      if (obj && obj.visible) {
        box.expandByObject(obj);
        has = true;
      }
    }
    if (!has) return null;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    return { box, center: sphere.center, radius: Math.max(sphere.radius, 1e-3) };
  }

  /**
   * 水平・垂直の狭い方の視野角に外接球が収まる距離。
   * 固定係数(size×1.2)では縦長画面(スマホ縦持ち)で左右がはみ出すため。
   */
  private fittedDistance(radius: number): number {
    const fovV = THREE.MathUtils.degToRad(this.perspectiveCamera.fov);
    const fovH = 2 * Math.atan(Math.tan(fovV / 2) * this.perspectiveCamera.aspect);
    return (radius / Math.sin(Math.min(fovV, fovH) / 2)) * FIT_MARGIN;
  }

  /** 残っている慣性を消化し、視点を設定した直後に回転・移動が続かないようにする。 */
  private settleControls(): void {
    this.controls.enableDamping = false;
    this.controls.update();
    this.controls.enableDamping = true;
  }

  /** targetを中心とする半径radiusの球が収まるよう、directionの向きから見る。 */
  private frame(target: THREE.Vector3, radius: number, direction: THREE.Vector3): void {
    this.settleControls();
    this.frameRadius = radius;
    const dist = this.fittedDistance(radius);
    this.controls.target.copy(target);
    this.camera.position.copy(target).addScaledVector(direction.normalize(), dist);
    if (this.camera === this.perspectiveCamera) {
      this.camera.near = radius / 200;
      this.camera.far = (dist + radius) * 10;
      this.camera.updateProjectionMatrix();
    }
    this.orthographicCamera.zoom = 1;
    this.updateOrthographicFrustum();
    this.controls.update();
  }

  /** 表示中オブジェクトにカメラをフィット */
  fit(): void {
    const bounds = this.visibleBounds();
    if (!bounds) return;
    this.frame(bounds.center, bounds.radius, new THREE.Vector3(1, 0.7, 1));
    // 机面グリッドをモデル底面に合わせる
    this.grid.position.set(bounds.center.x, bounds.box.min.y, bounds.center.z);
  }

  /**
   * 注視点を保ったまま決まった向きから見る。パンで注視点がモデル中心から
   * 離れていても全体が画面に入るよう、離れた分だけ範囲を広げる。
   */
  setViewPreset(preset: ViewPreset): void {
    const bounds = this.visibleBounds();
    if (!bounds) return;
    this.settleControls();
    const target = this.controls.target.clone();
    const radius = bounds.radius + target.distanceTo(bounds.center);
    this.frame(target, radius, new THREE.Vector3(...PRESET_DIRECTION[preset]));
  }

  /** 向き・注視点・注視点での見かけの大きさを保って投影を切り替える。 */
  setProjection(projection: Projection): void {
    const next = projection === 'orthographic' ? this.orthographicCamera : this.perspectiveCamera;
    if (this.camera === next) return;
    this.settleControls();
    const target = this.controls.target;
    const offset = this.camera.position.clone().sub(target);
    const direction = offset.clone().normalize();
    const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(this.perspectiveCamera.fov / 2));
    this.updateOrthographicFrustum();
    if (next === this.orthographicCamera) {
      next.zoom = this.orthographicCamera.top / (offset.length() * tanHalfFov);
      next.position.copy(target).addScaledVector(direction, this.fittedDistance(this.frameRadius));
    } else {
      const dist = this.orthographicCamera.top / this.orthographicCamera.zoom / tanHalfFov;
      next.position.copy(target).addScaledVector(direction, dist);
      next.near = Math.min(this.frameRadius / 200, dist / 100);
      next.far = (Math.max(dist, this.fittedDistance(this.frameRadius)) + this.frameRadius) * 10;
    }
    next.updateProjectionMatrix();
    this.camera = next;
    this.controls.object = next;
    this.controls.update();
  }

  /**
   * 現在の表示をPNGにする。preserveDrawingBufferなしではrenderと同じタスク内でしか
   * 描画結果を読めないため、awaitを挟まず2Dキャンバスへ写してからエンコードする。
   */
  capturePng(
    annotate: (ctx: CanvasRenderingContext2D, frame: SnapshotFrame) => void,
  ): Promise<Blob> {
    const source = this.renderer.domElement;
    const canvas = document.createElement('canvas');
    canvas.width = source.width;
    canvas.height = source.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return Promise.reject(new Error('canvas 2Dコンテキストを取得できません'));
    ctx.fillStyle = new THREE.Color(VIEWER_PALETTE[this.theme].background).getStyle();
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    this.renderFrame();
    ctx.drawImage(source, 0, 0);
    ctx.scale(canvas.width / this.viewport.width, canvas.height / this.viewport.height);
    annotate(ctx, { ...this.viewport, unitsPerPixel: this.unitsPerPixel(), theme: this.theme });
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('画像のエンコードに失敗しました'))),
        'image/png',
      );
    });
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.resizeObserver.disconnect();
    this.themeObserver?.disconnect();
    this.themeObserver = null;
    this.setPointCloud(null);
    this.setMesh(null);
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.removeEventListener('pointerup', this.handlePointerUp);
    this.renderer.domElement.removeEventListener('pointercancel', this.handlePointerCancel);
    this.measurementListener = null;
    this.pixelScaleListener = null;
    this.clearMeasurement();
    this.scene.remove(this.measurementGroup);
    this.scene.remove(this.grid);
    this.grid.geometry.dispose();
    const gridMaterial = this.grid.material;
    if (Array.isArray(gridMaterial)) gridMaterial.forEach((entry) => entry.dispose());
    else gridMaterial.dispose();
    this.scene.remove(this.axes);
    this.axes.geometry.dispose();
    (this.axes.material as THREE.Material).dispose();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
