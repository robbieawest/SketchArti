import * as THREE from "three";
import {
  MAX_ANCHORS,
  planeFromAnchors,
  type PlaneAnchor,
} from "../core/planeAnchors";
import type { CanvasSurface } from "./CanvasSurface";
import type { Viewport } from "./Viewport";
import type { AnchorHit } from "./anchorPicking";

/** Half the plane face's side (CanvasSurface builds a 5×5 plane). */
const FACE_HALF = 2.5;
const BEZEL_HALF = 3;
const AXIS_HALF = 3.5;
const ANCHOR_COLOR = 0xe0322b;

/**
 * The touch-mode sketch plane widget (Lee, Kim & Bae 2022, Figs. 4–5): the
 * drawing plane's face plus axes, bezel, centre and position anchors. See
 * TOUCH_MODE.md for how it maps onto the paper.
 *
 * Axes/bezel/centre are children of the surface mesh, so they follow its
 * transform and visibility. Anchors live in world space. Holds on-screen
 * state only; nothing here is written into the document.
 */
export class SketchPlaneWidget {
  private readonly handles = new THREE.Group();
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

    // bezel: a faint band framing the face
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
    const bezel = new THREE.Mesh(
      new THREE.ShapeGeometry(shape),
      new THREE.MeshBasicMaterial({
        color: 0x8d97a5,
        transparent: true,
        opacity: 0.18,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    bezel.name = "bezel";

    // axes: the plane's local X and Y through its centre
    const axes = new THREE.LineSegments(
      new THREE.BufferGeometry().setAttribute(
        "position",
        new THREE.Float32BufferAttribute(
          [-AXIS_HALF, 0, 0, AXIS_HALF, 0, 0, 0, -AXIS_HALF, 0, 0, AXIS_HALF, 0],
          3,
        ),
      ),
      new THREE.LineBasicMaterial({ color: 0x5d6672, transparent: true, opacity: 0.75 }),
    );
    axes.name = "axes";

    const center = new THREE.Points(
      new THREE.BufferGeometry().setAttribute(
        "position",
        new THREE.Float32BufferAttribute([0, 0, 0], 3),
      ),
      dotMaterial(dot, 0x3a3f47, 11),
    );
    center.name = "center";
    center.renderOrder = 10;

    this.handles.add(bezel, axes, center);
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
    const show = this.enabled && this.surface.mesh.visible;
    this.handles.visible = show;
    this.anchorPoints.visible = show && this.anchors.length > 0;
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
    for (const object of [...this.handles.children, this.anchorPoints]) {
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
