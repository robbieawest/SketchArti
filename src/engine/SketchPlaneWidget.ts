import * as THREE from "three";
import {
  MAX_ANCHORS,
  planeFromAnchors,
  type PlaneAnchor,
} from "../core/planeAnchors";
import type { CanvasSurface } from "./CanvasSurface";
import type { Viewport } from "./Viewport";
import type { AnchorHit } from "./anchorPicking";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";

/** A widget axis: the plane's local X (0), Y (1) or normal Z (2). */
export type AxisIndex = 0 | 1 | 2;

/** A widget handle a finger can hold (Fig. 6). */
export type HoldTarget =
  | { kind: "axis"; axis: AxisIndex }
  | { kind: "bezel" }
  | { kind: "center" };

/** Half the plane face's side (CanvasSurface builds a 5×5 plane). */
const FACE_HALF = 2.5;
const BEZEL_HALF = 3;
/** Axes run past the bezel, so they can be held outside the plane (Fig. 6a). */
const AXIS_HALF = 4.5;
const ANCHOR_COLOR = 0xe0322b;
const HELD_COLOR = 0xe0322b;
/** Three clearly different axis colours (avoiding the orange/purple
 *  selection hues and the red of anchors / held handles): X blue, Y green,
 *  normal gold. */
const AXIS_COLORS = [0x2f6fd0, 0x23996a, 0xc9930a] as const;
const AXES = [0, 1, 2] as const;

/** Local end point of an axis (the other end is its negation). */
function axisEnd(axis: AxisIndex): THREE.Vector3 {
  return new THREE.Vector3(
    axis === 0 ? AXIS_HALF : 0,
    axis === 1 ? AXIS_HALF : 0,
    axis === 2 ? AXIS_HALF : 0,
  );
}
const BEZEL_COLOR = 0x6a7d92;
const BEZEL_EDGE_COLOR = 0x4b5a6b;
const CENTER_COLOR = 0x2b3038;

/** Line widths and dot sizes, CSS px. */
const AXIS_WIDTH = 3;
const AXIS_HELD_WIDTH = 5.5;
const BEZEL_EDGE_WIDTH = 1.5;
const BEZEL_EDGE_HELD_WIDTH = 3;
const KNOB_SIZE = 18;
const CENTER_SIZE = 15;
/** Ring shown around a held centre, so it shows past the finger. */
const CENTER_RING_SIZE = 96;

/** Touch tolerances (CSS px) for holding a handle. */
const CENTER_TOLERANCE_PX = 28;
const AXIS_TOLERANCE_PX = 22;
/** The bezel band, widened a little inward and outward (plane units). */
const BEZEL_HOLD_MIN = FACE_HALF - 0.08;
const BEZEL_HOLD_MAX = BEZEL_HALF + 0.15;

/**
 * The touch-mode sketch plane widget (Lee, Kim & Bae 2022, Figs. 4–6): the
 * drawing plane's face plus axes (with end knobs), bezel, centre and
 * position anchors. See TOUCH_MODE.md for how it maps onto the paper.
 *
 * Axes/bezel/centre are children of the surface mesh, so they follow its
 * transform and visibility. Anchors live in world space. Holds on-screen
 * state only; nothing here is written into the document.
 */
export class SketchPlaneWidget {
  private readonly handles = new THREE.Group();
  private readonly bezel: THREE.Mesh;
  private readonly bezelEdges: LineSegments2;
  private readonly axisLines: LineSegments2[];
  private readonly axisKnobs: THREE.Points[];
  private readonly center: THREE.Points;
  private readonly centerRing: THREE.Points;
  private readonly anchorPoints: THREE.Points;
  private anchors: AnchorHit[] = [];
  private enabled = false;
  /** Called after the anchor set changes (count after the change). */
  onAnchorsChanged?: (count: number) => void;

  constructor(
    private readonly viewport: Viewport,
    private readonly surface: CanvasSurface,
  ) {
    const dot = makeDotTexture();
    const ring = makeRingTexture();

    // bezel: a band framing the face, with crisp edges
    const shape = new THREE.Shape()
      .moveTo(-BEZEL_HALF, -BEZEL_HALF)
      .lineTo(BEZEL_HALF, -BEZEL_HALF)
      .lineTo(BEZEL_HALF, BEZEL_HALF)
      .lineTo(-BEZEL_HALF, BEZEL_HALF)
      .closePath();
    shape.holes.push(
      new THREE.Path()
        .moveTo(-FACE_HALF, -FACE_HALF)
        .lineTo(-FACE_HALF, FACE_HALF)
        .lineTo(FACE_HALF, FACE_HALF)
        .lineTo(FACE_HALF, -FACE_HALF)
        .closePath(),
    );
    this.bezel = new THREE.Mesh(
      new THREE.ShapeGeometry(shape),
      new THREE.MeshBasicMaterial({
        color: BEZEL_COLOR,
        transparent: true,
        opacity: 0.34,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    // after the (transparent) grid and face, so it never sorts behind them
    this.bezel.renderOrder = 5;

    const square = (h: number) => [
      -h, -h, 0, h, -h, 0,
      h, -h, 0, h, h, 0,
      h, h, 0, -h, h, 0,
      -h, h, 0, -h, -h, 0,
    ];
    this.bezelEdges = this.fatLine(
      [...square(FACE_HALF), ...square(BEZEL_HALF)],
      BEZEL_EDGE_COLOR,
      BEZEL_EDGE_WIDTH,
    );
    this.bezelEdges.renderOrder = 6;

    const axisSegment = (axis: AxisIndex) => {
      const end = axisEnd(axis);
      return [-end.x, -end.y, -end.z, end.x, end.y, end.z];
    };
    this.axisLines = AXES.map((axis) =>
      this.fatLine(axisSegment(axis), AXIS_COLORS[axis], AXIS_WIDTH),
    );
    this.axisLines.forEach((line) => (line.renderOrder = 7));

    // knobs at both ends of each axis: something obvious to hold
    const points = (positions: number[], color: number, size: number, map = dot) => {
      const p = new THREE.Points(
        new THREE.BufferGeometry().setAttribute(
          "position",
          new THREE.Float32BufferAttribute(positions, 3),
        ),
        dotMaterial(map, color, size),
      );
      p.renderOrder = 9;
      return p;
    };
    this.axisKnobs = AXES.map((axis) => points(axisSegment(axis), AXIS_COLORS[axis], KNOB_SIZE));

    this.center = points([0, 0, 0], CENTER_COLOR, CENTER_SIZE);
    this.center.renderOrder = 10;
    this.centerRing = points([0, 0, 0], HELD_COLOR, CENTER_RING_SIZE, ring);
    this.centerRing.renderOrder = 10;
    this.centerRing.visible = false;

    this.handles.add(
      this.bezel,
      this.bezelEdges,
      ...this.axisLines,
      ...this.axisKnobs,
      this.center,
      this.centerRing,
    );
    this.handles.visible = false;
    surface.mesh.add(this.handles);

    this.anchorPoints = new THREE.Points(
      new THREE.BufferGeometry(),
      dotMaterial(dot, ANCHOR_COLOR, 16),
    );
    this.anchorPoints.renderOrder = 11;
    this.anchorPoints.frustumCulled = false;
    this.anchorPoints.visible = false;
    viewport.scene.add(this.anchorPoints);

    // anchors only hold while the plane passes through them
    surface.onMovedByUser = () => this.clearAnchors();
    surface.onVisibilityChanged = () => this.updateVisibility();
  }

  /** Screen-width line segments (pairs of points), `widthPx` CSS px. */
  private fatLine(segments: number[], color: number, widthPx: number): LineSegments2 {
    const geometry = new LineSegmentsGeometry().setPositions(segments);
    const material = new LineMaterial({
      color,
      linewidth: widthPx * window.devicePixelRatio,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });
    const line = new LineSegments2(geometry, material);
    // the material needs the drawing-buffer size, which changes on resize
    line.onBeforeRender = () => material.resolution.copy(this.viewport.resolution);
    return line;
  }

  get anchorCount(): number {
    return this.anchors.length;
  }

  /** Show the widget's extra parts (touch mode only; the mouse UI keeps
   *  the bare plane). */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.updateVisibility();
  }

  /** Follow the surface's own visibility (hidden outside the Draw tool). */
  updateVisibility(): void {
    const show = this.active && !this.suppressed;
    this.handles.visible = show;
    this.anchorPoints.visible = show && this.anchors.length > 0;
    this.viewport.invalidate();
  }

  private suppressed = false;

  /** Hide the handles and anchors for a while (the camera is moving), as
   *  the other gizmos do; the widget stays usable underneath. */
  setSuppressed(on: boolean): void {
    if (this.suppressed === on) return;
    this.suppressed = on;
    this.updateVisibility();
  }

  /** True while the widget is in use (touch UI, a tab that shows it, plane
   *  shown), even if hidden for a moment while the camera moves. */
  get active(): boolean {
    return this.enabled && this.surface.mesh.visible;
  }

  /**
   * The handle under a touch at `screen` (CSS px in a canvas of `size`):
   * the centre first, then the nearest axis, then the bezel band. The
 * normal axis seen end-on shrinks toward the centre, which wins there.
   */
  handleAt(screen: THREE.Vector2, size: THREE.Vector2): HoldTarget | undefined {
    if (!this.active) return undefined;
    const camera = this.viewport.camera;
    const mesh = this.surface.mesh;
    mesh.updateMatrixWorld();
    const toPx = (local: THREE.Vector3): THREE.Vector2 | undefined => {
      const v = mesh.localToWorld(local.clone()).project(camera);
      if (v.z < -1 || v.z > 1) return undefined;
      return new THREE.Vector2(((v.x + 1) / 2) * size.x, ((1 - v.y) / 2) * size.y);
    };

    const c = toPx(new THREE.Vector3());
    if (c && c.distanceTo(screen) <= CENTER_TOLERANCE_PX) return { kind: "center" };

    let best: { axis: AxisIndex; distance: number } | undefined;
    for (const axis of AXES) {
      const dir = axisEnd(axis);
      const a = toPx(dir.clone().negate());
      const b = toPx(dir);
      if (!a || !b) continue;
      const distance = distanceToSegment(screen, a, b);
      if (distance <= AXIS_TOLERANCE_PX && (!best || distance < best.distance)) {
        best = { axis, distance };
      }
    }
    if (best) return { kind: "axis", axis: best.axis };

    const ndc = new THREE.Vector2((screen.x / size.x) * 2 - 1, -(screen.y / size.y) * 2 + 1);
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, camera);
    const normal = new THREE.Vector3(0, 0, 1).transformDirection(mesh.matrixWorld);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
      normal,
      mesh.getWorldPosition(new THREE.Vector3()),
    );
    const hit = raycaster.ray.intersectPlane(plane, new THREE.Vector3());
    if (hit) {
      const local = mesh.worldToLocal(hit);
      const ring = Math.max(Math.abs(local.x), Math.abs(local.y));
      if (ring >= BEZEL_HOLD_MIN && ring <= BEZEL_HOLD_MAX) return { kind: "bezel" };
    }
    return undefined;
  }

  /** Show which handle is held (red, thicker), or none; the face tints
   *  while anything is held, so the feedback shows past the finger. */
  setHeld(hold: HoldTarget | null): void {
    const bezelHeld = hold?.kind === "bezel";
    (this.bezel.material as THREE.MeshBasicMaterial).color.setHex(bezelHeld ? HELD_COLOR : BEZEL_COLOR);
    (this.bezel.material as THREE.MeshBasicMaterial).opacity = bezelHeld ? 0.45 : 0.34;
    const edges = this.bezelEdges.material as LineMaterial;
    edges.color.setHex(bezelHeld ? HELD_COLOR : BEZEL_EDGE_COLOR);
    edges.linewidth = (bezelHeld ? BEZEL_EDGE_HELD_WIDTH : BEZEL_EDGE_WIDTH) * window.devicePixelRatio;

    this.axisLines.forEach((line, i) => {
      const held = hold?.kind === "axis" && hold.axis === i;
      const material = line.material as LineMaterial;
      material.color.setHex(held ? HELD_COLOR : AXIS_COLORS[i as AxisIndex]);
      material.linewidth = (held ? AXIS_HELD_WIDTH : AXIS_WIDTH) * window.devicePixelRatio;
      (this.axisKnobs[i].material as THREE.PointsMaterial).color.setHex(
        held ? HELD_COLOR : AXIS_COLORS[i as AxisIndex],
      );
    });

    const centerHeld = hold?.kind === "center";
    (this.center.material as THREE.PointsMaterial).color.setHex(
      centerHeld ? HELD_COLOR : CENTER_COLOR,
    );
    this.centerRing.visible = centerHeld;
    this.surface.setTint(hold !== null);
    this.viewport.invalidate();
  }

  /** Index of the anchor drawn within `tolerancePx` of `screen` (CSS px in
   *  a canvas of `size`), if any. */
  anchorAt(screen: THREE.Vector2, size: THREE.Vector2, tolerancePx: number): number | undefined {
    const s = new THREE.Vector2();
    let best: number | undefined;
    let bestDistance = tolerancePx;
    this.anchors.forEach((anchor, i) => {
      const v = new THREE.Vector3(anchor.point.x, anchor.point.y, anchor.point.z).project(
        this.viewport.camera,
      );
      s.set(((v.x + 1) / 2) * size.x, ((1 - v.y) / 2) * size.y);
      const distance = s.distanceTo(screen);
      if (distance <= bestDistance) {
        bestDistance = distance;
        best = i;
      }
    });
    return best;
  }

  /** Add an anchor and re-solve the plane. A 4th starts a new set. */
  addAnchor(hit: AnchorHit): void {
    if (this.anchors.length >= MAX_ANCHORS) this.anchors = [];
    this.anchors.push(hit);
    this.applyAnchors();
  }

  removeAnchor(index: number): void {
    this.anchors.splice(index, 1);
    this.applyAnchors();
  }

  clearAnchors(): void {
    if (this.anchors.length === 0) return;
    this.anchors = [];
    this.refreshAnchorPoints();
    this.onAnchorsChanged?.(0);
  }

  private applyAnchors(): void {
    const cam = this.viewport.camera.position;
    const plane = planeFromAnchors(this.anchors as PlaneAnchor[], {
      x: cam.x,
      y: cam.y,
      z: cam.z,
    });
    if (plane) this.surface.placeAt(plane.origin, plane.quaternion);
    this.refreshAnchorPoints();
    this.onAnchorsChanged?.(this.anchors.length);
  }

  private refreshAnchorPoints(): void {
    const positions = this.anchors.flatMap((a) => [a.point.x, a.point.y, a.point.z]);
    this.anchorPoints.geometry.dispose();
    this.anchorPoints.geometry = new THREE.BufferGeometry().setAttribute(
      "position",
      new THREE.Float32BufferAttribute(positions, 3),
    );
    this.updateVisibility();
  }

  dispose(): void {
    this.surface.onMovedByUser = undefined;
    this.surface.onVisibilityChanged = undefined;
    this.surface.mesh.remove(this.handles);
    this.viewport.scene.remove(this.anchorPoints);
    for (const object of [...this.handles.children, this.anchorPoints] as THREE.Object3D[]) {
      const o = object as THREE.Mesh;
      o.geometry.dispose();
      const material = o.material as THREE.Material & { map?: THREE.Texture | null };
      material.map?.dispose();
      material.dispose();
    }
  }
}

/** Screen-sized round dots drawn over everything. */
function dotMaterial(map: THREE.Texture | null, color: number, size: number): THREE.PointsMaterial {
  return new THREE.PointsMaterial({
    color,
    size,
    sizeAttenuation: false,
    map,
    transparent: true,
    alphaTest: 0.3,
    depthTest: false,
    depthWrite: false,
  });
}

/** A round white disc, tinted by the material colour. */
function makeDotTexture(): THREE.Texture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.beginPath();
  ctx.arc(32, 32, 28, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = "rgba(255,255,255,0.55)";
  ctx.stroke();
  return new THREE.CanvasTexture(canvas);
}

function distanceToSegment(p: THREE.Vector2, a: THREE.Vector2, b: THREE.Vector2): number {
  const ab = b.clone().sub(a);
  const lengthSq = ab.lengthSq();
  const t = lengthSq === 0 ? 0 : THREE.MathUtils.clamp(p.clone().sub(a).dot(ab) / lengthSq, 0, 1);
  return p.distanceTo(a.clone().addScaledVector(ab, t));
}

/** A red ring (transparent middle), tinted by the material colour. */
function makeRingTexture(): THREE.Texture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.beginPath();
  ctx.arc(64, 64, 56, 0, Math.PI * 2);
  ctx.lineWidth = 9;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();
  return new THREE.CanvasTexture(canvas);
}
