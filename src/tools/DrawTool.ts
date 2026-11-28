import * as THREE from "three";
import type { SketchDocument } from "../core/SketchDocument";
import type { UndoStack } from "../core/undo";
import type { FillStyle, Stroke, StrokeStyle } from "../core/types";
import { newStrokeId } from "../core/types";
import { recenterPoints } from "../core/geometry";
import type { Viewport } from "../engine/Viewport";
import type { CanvasSurface } from "../engine/CanvasSurface";
import {
  buildRibbonGeometry,
  computeVertexWidths,
  createRibbonMaterial,
} from "../engine/ribbon";
import { HIGHLIGHT_COLORS, type StrokeRenderer } from "../engine/StrokeRenderer";
import type { HoldTarget, SketchPlaneWidget } from "../engine/SketchPlaneWidget";
import { PlaneManipulator } from "./PlaneManipulator";
import { collectPickables } from "../engine/picking";
import {
  ANCHOR_TAP_TOLERANCE_PX,
  pickGridAnchor,
  pickStrokeAnchor,
  type AnchorHit,
} from "../engine/anchorPicking";

const SMOOTHING_WINDOW = 4;
/** A touch counts as a tap if it ends this soon, having moved this little. */
const TAP_MAX_MS = 400;
const TAP_MAX_PX = 10;

/** What a single finger does in the Draw tool (TOUCH_MODE.md). The mouse
 *  and the Apple Pencil ignore it: they always draw. */
export type FingerMode = "draw" | "manipulate";

/**
 * Left-drag draws a stroke onto the canvas surface: each pointer move is
 * raycast through the camera onto the surface mesh, smoothed with a small
 * moving average (Penzil's approach), and shown via a live preview mesh.
 * On release the points are recentered on their pivot and committed to the
 * document through the undo stack.
 *
 * Touch: in "draw" finger mode one finger draws and a second finger
 * cancels the stroke (the camera takes both). In "manipulate" mode fingers
 * never draw; a tap on a stroke or grid line anchors the sketch plane
 * widget, a tap on an anchor removes it, and holding a widget handle while
 * dragging with more fingers moves the plane (`PlaneManipulator`). The pen
 * always draws.
 */
export type MirrorAxis = "off" | "x" | "y" | "z";

export class DrawTool {
  strokeStyle: StrokeStyle = { visible: true, color: "#1c1c1e", width: 0.016 };
  fillStyle: FillStyle = { visible: false, color: "#1c1c1e" };
  /** When set, each stroke also commits a twin reflected across the world
   *  plane perpendicular to this axis. The twin is an independent stroke
   *  (unlike Penzil's live-linked mirrors). */
  mirrorAxis: MirrorAxis = "off";
  /** While a part is selected, new strokes join it automatically; the live
   *  preview glows purple so the user knows. */
  targetPartId?: string;

  fingerMode: FingerMode = "draw";
  /** Touch-mode sketch plane widget; anchor taps need it. */
  widget?: SketchPlaneWidget;
  /** An anchor was added (with what it landed on) or removed. */
  onAnchorTap?: (change: "add" | "remove", count: number, on?: AnchorHit["on"]) => void;
  /** A hold-and-drag gesture moved the plane. */
  onPlaneMoved?: (hold: HoldTarget["kind"], fingers: number) => void;
  /** The first Apple Pencil touch (the editor switches fingers to manipulate). */
  onPenSeen?: () => void;

  private drawing = false;
  private drawingPointerId = -1;
  private readonly touchesDown = new Set<number>();
  private tap?: { pointerId: number; x: number; y: number; time: number };
  private penSeen = false;
  private manipulator?: PlaneManipulator;
  private points: number[] = [];
  private smoothingBuffer: THREE.Vector3[] = [];
  private previewMesh?: THREE.Mesh;
  private readonly raycaster = new THREE.Raycaster();

  constructor(
    private readonly viewport: Viewport,
    private readonly surface: CanvasSurface,
    private readonly doc: SketchDocument,
    private readonly undo: UndoStack,
    private readonly strokeRenderer: StrokeRenderer,
  ) {}

  attach(): void {
    const dom = this.viewport.renderer.domElement;
    dom.addEventListener("pointerdown", this.onPointerDown);
    dom.addEventListener("pointermove", this.onPointerMove);
    dom.addEventListener("pointerup", this.onPointerUp);
    dom.addEventListener("pointercancel", this.onPointerCancel);
    if (this.widget && !this.manipulator) {
      const manipulator = new PlaneManipulator(this.viewport, this.surface, this.widget);
      manipulator.enabled = () => this.fingerMode === "manipulate" && !!this.widget?.active;
      // a tap on a handle may remove an anchor sitting on it, but never adds
      // one: that would move the plane the user was reaching for
      manipulator.onTap = (event) => this.anchorTap(event, false);
      manipulator.onMoved = (hold, fingers) => this.onPlaneMoved?.(hold, fingers);
      this.manipulator = manipulator;
    }
    this.manipulator?.attach();
  }

  detach(): void {
    const dom = this.viewport.renderer.domElement;
    dom.removeEventListener("pointerdown", this.onPointerDown);
    dom.removeEventListener("pointermove", this.onPointerMove);
    dom.removeEventListener("pointerup", this.onPointerUp);
    dom.removeEventListener("pointercancel", this.onPointerCancel);
    this.manipulator?.detach();
    this.drawing = false;
    this.touchesDown.clear();
    this.tap = undefined;
    this.surface.suppressGizmo("drawing", false);
    this.discardPreview();
  }

  private onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === "touch") {
      this.touchesDown.add(event.pointerId);
      if (this.touchesDown.size > 1) {
        // a second finger: the camera has them both
        this.tap = undefined;
        if (this.drawing) this.onPointerCancel();
        return;
      }
      if (this.fingerMode === "manipulate") {
        this.tap = {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          time: performance.now(),
        };
        return;
      }
    } else if (event.pointerType === "pen" && !this.penSeen) {
      this.penSeen = true;
      this.onPenSeen?.();
    }
    if (
      event.button !== 0 ||
      this.viewport.cameraOwnsPointer ||
      this.surface.gizmoActive
    ) {
      return;
    }
    // while exploded, a stroke must go into a part: a loose one has no
    // explode offset to undo, so it would stay put on collapse
    if (this.doc.exploded && !this.targetPartId) return;
    this.drawing = true;
    this.drawingPointerId = event.pointerId;
    this.points = [];
    this.smoothingBuffer = [];
    this.surface.suppressGizmo("drawing", true);
    this.viewport.renderer.domElement.setPointerCapture(event.pointerId);
    this.addPoint(event);
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (
      this.tap?.pointerId === event.pointerId &&
      Math.hypot(event.clientX - this.tap.x, event.clientY - this.tap.y) > TAP_MAX_PX
    ) {
      this.tap = undefined; // a drag: the camera's orbit
    }
    if (!this.drawing || event.pointerId !== this.drawingPointerId) return;
    this.addPoint(event);
    this.updatePreview();
  };

  private onPointerUp = (event: PointerEvent): void => {
    this.touchesDown.delete(event.pointerId);
    if (this.tap?.pointerId === event.pointerId) {
      const tap = this.tap;
      this.tap = undefined;
      if (performance.now() - tap.time <= TAP_MAX_MS) this.anchorTap(event);
      return;
    }
    if (!this.drawing || event.pointerId !== this.drawingPointerId) return;
    this.drawing = false;
    this.viewport.renderer.domElement.releasePointerCapture(event.pointerId);
    this.commit();
  };

  private onPointerCancel = (event?: PointerEvent): void => {
    if (event) this.touchesDown.delete(event.pointerId);
    if (this.tap && (!event || this.tap.pointerId === event.pointerId)) this.tap = undefined;
    if (!this.drawing) return;
    this.drawing = false;
    this.surface.suppressGizmo("drawing", false);
    this.discardPreview();
    this.viewport.invalidate();
  };

  /** A manipulate-mode tap: remove the anchor under it, else (if `add`)
   *  anchor on the stroke under it, else on a grid line. */
  private anchorTap(event: PointerEvent, add = true): void {
    const widget = this.widget;
    if (!widget || !this.surface.mesh.visible) return;
    const rect = this.viewport.renderer.domElement.getBoundingClientRect();
    const screen = new THREE.Vector2(event.clientX - rect.left, event.clientY - rect.top);
    const size = new THREE.Vector2(rect.width, rect.height);
    const camera = this.viewport.camera;
    camera.updateMatrixWorld();

    const existing = widget.anchorAt(screen, size, ANCHOR_TAP_TOLERANCE_PX);
    if (existing !== undefined) {
      widget.removeAnchor(existing);
      this.onAnchorTap?.("remove", widget.anchorCount);
      return;
    }
    if (!add) return;
    const strokes = collectPickables(this.viewport, this.doc, this.strokeRenderer);
    const hit =
      pickStrokeAnchor(screen, size, camera, strokes) ?? pickGridAnchor(screen, size, camera);
    if (!hit) return;
    widget.addAnchor(hit);
    this.onAnchorTap?.("add", widget.anchorCount, hit.on);
  }

  /** Raycast the cursor onto the drawing surface; misses are skipped, so
   *  strokes pause at the surface's edge exactly like Penzil. */
  private addPoint(event: PointerEvent): void {
    const dom = this.viewport.renderer.domElement;
    const rect = dom.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.viewport.camera);
    const hit = this.raycaster.intersectObject(this.surface.mesh, false)[0];
    if (!hit) return;

    this.smoothingBuffer.push(hit.point);
    if (this.smoothingBuffer.length > SMOOTHING_WINDOW) {
      this.smoothingBuffer.shift();
    }
    const smoothed = new THREE.Vector3();
    for (const p of this.smoothingBuffer) smoothed.add(p);
    smoothed.divideScalar(this.smoothingBuffer.length);

    this.points.push(smoothed.x, smoothed.y, smoothed.z);
  }

  private updatePreview(): void {
    const pointCount = this.points.length / 3;
    if (pointCount < 2) return;

    const points = new Float32Array(this.points);
    const geometry = buildRibbonGeometry(
      points,
      computeVertexWidths(new Float32Array(pointCount)), // mouse: no pressure
    );

    if (!this.previewMesh) {
      const material = createRibbonMaterial(
        this.strokeStyle.color,
        this.strokeStyle.width,
        this.viewport.resolution,
      );
      if (this.targetPartId) {
        material.uniforms.highlight.value = 1;
        (material.uniforms.highlightColor.value as THREE.Color).copy(
          HIGHLIGHT_COLORS.part,
        );
      }
      this.previewMesh = new THREE.Mesh(geometry, material);
      this.viewport.scene.add(this.previewMesh);
    } else {
      this.previewMesh.geometry.dispose();
      this.previewMesh.geometry = geometry;
    }
    this.viewport.invalidate();
  }

  private commit(): void {
    this.surface.suppressGizmo("drawing", false);
    this.discardPreview();

    if (this.points.length / 3 >= 2) {
      const strokes = [this.makeStroke(this.points)];
      if (this.mirrorAxis !== "off") {
        strokes.push(this.makeStroke(mirrorPoints(this.points, this.mirrorAxis)));
      }

      const doc = this.doc;
      this.undo.push({
        label: "Draw stroke",
        execute: () => strokes.forEach((s) => doc.addStroke(s)),
        undo: () => strokes.forEach((s) => doc.removeStroke(s.id)),
      });
    }

    this.points = [];
    this.smoothingBuffer = [];
    this.viewport.invalidate();
  }

  private makeStroke(worldPoints: number[]): Stroke {
    const { points, center } = recenterPoints(new Float32Array(worldPoints));
    return {
      id: newStrokeId(),
      points,
      pressure: new Float32Array(worldPoints.length / 3),
      style: { ...this.strokeStyle },
      fill: { ...this.fillStyle },
      transform: {
        position: center,
        quaternion: { x: 0, y: 0, z: 0, w: 1 },
        scale: { x: 1, y: 1, z: 1 },
      },
      surface: this.surface.snapshot(),
      ...(this.targetPartId && { partId: this.targetPartId }),
    };
  }

  private discardPreview(): void {
    if (!this.previewMesh) return;
    this.viewport.scene.remove(this.previewMesh);
    this.previewMesh.geometry.dispose();
    (this.previewMesh.material as THREE.Material).dispose();
    this.previewMesh = undefined;
  }
}

function mirrorPoints(points: number[], axis: "x" | "y" | "z"): number[] {
  const offset = axis === "x" ? 0 : axis === "y" ? 1 : 2;
  const mirrored = [...points];
  for (let i = offset; i < mirrored.length; i += 3) {
    mirrored[i] = -mirrored[i];
  }
  return mirrored;
}
