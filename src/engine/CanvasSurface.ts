import * as THREE from "three";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import type { Quat, SurfaceShape, Transform, Vec3 } from "../core/types";
import type { Viewport } from "./Viewport";

export type GizmoMode = "translate" | "rotate" | "scale";

/** Axis-aligned plane orientations, named by the view they face. */
export type PlaneOrientation = "front" | "side" | "top";

/** Snap settings: increments for moving, turning and scaling gizmos. */
export type SnapLevel = "off" | "fine" | "coarse";

export const SNAP_LEVELS: Record<
  SnapLevel,
  { translate: number; rotate: number; scale: number } | null
> = {
  off: null,
  fine: { translate: 0.05, rotate: THREE.MathUtils.degToRad(5), scale: 0.05 },
  coarse: { translate: 0.25, rotate: THREE.MathUtils.degToRad(15), scale: 0.25 },
};

/**
 * The drawing surface ("canvas" in Penzil terms): a translucent mesh the
 * draw tool raycasts against, positioned by a TransformControls gizmo.
 * Drawing still works while the surface is hidden — raycasting ignores
 * visibility — matching Penzil's behavior.
 */
export class CanvasSurface {
  readonly mesh: THREE.Mesh;
  readonly controls: TransformControls;
  shape: SurfaceShape = "plane";
  private visibleState = true;
  private readonly gizmoSuppressions = new Set<string>();
  /** The user moved the plane by hand (gizmo, presets, reset, snapping);
   *  not called for `placeAt`. Anchors listen to drop themselves. */
  onMovedByUser?: () => void;
  onVisibilityChanged?: () => void;

  constructor(private readonly viewport: Viewport) {
    const material = new THREE.MeshToonMaterial({
      color: 0xe6edf5,
      transparent: true,
      // faint and never writing depth, so strokes behind the plane stay
      // visible while drawing on it
      opacity: 0.3,
      depthWrite: false,
      side: THREE.DoubleSide,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0.3,
      polygonOffset: true,
      polygonOffsetFactor: 2.5,
      polygonOffsetUnits: -1,
    });
    this.mesh = new THREE.Mesh(makeGeometry("plane"), material);
    viewport.scene.add(this.mesh);

    this.controls = new TransformControls(
      viewport.camera,
      viewport.renderer.domElement,
    );
    this.controls.setSize(0.5);
    this.controls.addEventListener("change", () => viewport.invalidate());
    this.controls.addEventListener("objectChange", () => this.onMovedByUser?.());
    viewport.scene.add(this.controls.getHelper());
    this.controls.attach(this.mesh);
    viewport.invalidate();
  }

  /** True while the pointer is over or dragging the gizmo — the draw tool
   *  must not start a stroke then. */
  get gizmoActive(): boolean {
    return (
      this.controls.enabled &&
      (this.controls.dragging || this.controls.axis !== null)
    );
  }

  setShape(shape: SurfaceShape): void {
    if (shape === this.shape) return;
    this.shape = shape;
    this.mesh.geometry.dispose();
    this.mesh.geometry = makeGeometry(shape);
    this.viewport.invalidate();
  }

  setGizmoMode(mode: GizmoMode): void {
    this.controls.setMode(mode);
    this.viewport.invalidate();
  }

  /** Snap gizmo moves to a SNAP_LEVELS increment ("off" = free). Turning
   *  snapping on also lands the plane on that lattice, so later snapped
   *  moves stay on round values. */
  setSnap(level: SnapLevel): void {
    const snap = SNAP_LEVELS[level];
    this.controls.setTranslationSnap(snap?.translate ?? null);
    this.controls.setRotationSnap(snap?.rotate ?? null);
    this.controls.setScaleSnap(snap?.scale ?? null);
    if (snap) {
      const p = this.mesh.position;
      const t = snap.translate;
      p.set(Math.round(p.x / t) * t, Math.round(p.y / t) * t, Math.round(p.z / t) * t);
      const e = new THREE.Euler().setFromQuaternion(this.mesh.quaternion);
      const r = snap.rotate;
      e.set(Math.round(e.x / r) * r, Math.round(e.y / r) * r, Math.round(e.z / r) * r);
      this.mesh.quaternion.setFromEuler(e);
      this.onMovedByUser?.();
    }
    this.viewport.invalidate();
  }

  /** Turn the plane to face an axis-aligned view, keeping its position. */
  setOrientation(orientation: PlaneOrientation): void {
    // the plane geometry lies in XY (normal +Z): front as built
    const e = new THREE.Euler(
      orientation === "top" ? -Math.PI / 2 : 0,
      orientation === "side" ? Math.PI / 2 : 0,
      0,
    );
    this.mesh.quaternion.setFromEuler(e);
    this.onMovedByUser?.();
    this.viewport.invalidate();
  }

  /** Put the plane's centre at `position`, turned by `quaternion` (scale
   *  unchanged). Used by the touch widget: anchors place it (`byUser`
   *  false), hold-and-drag gestures move it by hand (true). */
  placeAt(position: Vec3, quaternion: Quat, byUser = false): void {
    this.mesh.position.set(position.x, position.y, position.z);
    this.mesh.quaternion.set(quaternion.x, quaternion.y, quaternion.z, quaternion.w);
    if (byUser) this.onMovedByUser?.();
    this.viewport.invalidate();
  }

  /** Tint the face pink while a touch handle is held (Fig. 6), so the
   *  feedback shows even where the finger covers the handle. */
  setTint(on: boolean): void {
    (this.mesh.material as THREE.MeshToonMaterial).color.setHex(on ? 0xffb8b8 : 0xe6edf5);
    this.viewport.invalidate();
  }

  /** Default size of the surface (1 = the 5×5 plane). Touch uses a
   *  smaller one, since there's no gizmo to resize it there. */
  private baseScale = 1;

  /** Set the default size and apply it now (no-op if unchanged, so a size
   *  set with the desktop scale gizmo survives repeated calls). */
  setBaseScale(scale: number): void {
    if (scale === this.baseScale) return;
    this.baseScale = scale;
    this.mesh.scale.setScalar(scale);
    this.viewport.invalidate();
  }

  /** Return the surface to the origin with no rotation and default scale. */
  resetTransform(): void {
    this.mesh.position.set(0, 0, 0);
    this.mesh.quaternion.identity();
    this.mesh.scale.setScalar(this.baseScale);
    this.onMovedByUser?.();
    this.viewport.invalidate();
  }

  setVisible(visible: boolean): void {
    this.visibleState = visible;
    this.mesh.visible = visible;
    this.applyGizmoVisibility();
    this.onVisibilityChanged?.();
  }

  /** Temporarily hide the gizmo (while drawing, while the camera moves…).
   *  Suppressions from different reasons stack; the gizmo returns when all
   *  are lifted and the surface itself is visible. */
  suppressGizmo(reason: string, on: boolean): void {
    if (on) {
      this.gizmoSuppressions.add(reason);
    } else {
      this.gizmoSuppressions.delete(reason);
    }
    this.applyGizmoVisibility();
  }

  private applyGizmoVisibility(): void {
    const show = this.visibleState && this.gizmoSuppressions.size === 0;
    this.controls.enabled = show;
    this.controls.getHelper().visible = show;
    this.viewport.invalidate();
  }

  /** Shape + world transform, recorded into each stroke drawn on it. */
  snapshot(): { shape: SurfaceShape; transform: Transform } {
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    this.mesh.getWorldPosition(position);
    this.mesh.getWorldQuaternion(quaternion);
    this.mesh.getWorldScale(scale);
    return {
      shape: this.shape,
      transform: {
        position: { x: position.x, y: position.y, z: position.z },
        quaternion: {
          x: quaternion.x,
          y: quaternion.y,
          z: quaternion.z,
          w: quaternion.w,
        },
        scale: { x: scale.x, y: scale.y, z: scale.z },
      },
    };
  }

  dispose(): void {
    this.controls.dispose();
    this.viewport.scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

function makeGeometry(shape: SurfaceShape): THREE.BufferGeometry {
  switch (shape) {
    case "plane":
      return new THREE.PlaneGeometry(5, 5);
    case "cube":
      return new THREE.BoxGeometry(5, 5, 5);
    case "cylinder":
      return new THREE.CylinderGeometry(2.5, 2.5, 5, 24);
    case "sphere":
      return new THREE.SphereGeometry(2.5, 24, 24);
  }
}
