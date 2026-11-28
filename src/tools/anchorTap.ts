import * as THREE from "three";
import type { SketchDocument } from "../core/SketchDocument";
import type { Viewport } from "../engine/Viewport";
import type { SketchPlaneWidget } from "../engine/SketchPlaneWidget";
import type { StrokeRenderer } from "../engine/StrokeRenderer";
import { collectPickables } from "../engine/picking";
import {
  ANCHOR_TAP_TOLERANCE_PX,
  pickGridAnchor,
  pickStrokeAnchor,
  type AnchorHit,
} from "../engine/anchorPicking";

/** A touch counts as a tap if it ends this soon, having moved this little. */
export const TAP_MAX_MS = 400;
export const TAP_MAX_PX = 10;

export interface AnchorTapResult {
  change: "add" | "remove";
  /** Anchors after the change. */
  count: number;
  on?: AnchorHit["on"];
}

/**
 * A tap on the sketch plane widget's scene (Fig. 5): remove the anchor
 * under it, else (if `add`) anchor the plane on the stroke under it, else
 * on a grid line. Shared by Draw → Manipulate and the Rigging tab.
 */
export function anchorTap(
  event: PointerEvent,
  viewport: Viewport,
  widget: SketchPlaneWidget,
  doc: SketchDocument,
  strokeRenderer: StrokeRenderer,
  add = true,
): AnchorTapResult | undefined {
  if (!widget.active) return undefined;
  const rect = viewport.renderer.domElement.getBoundingClientRect();
  const screen = new THREE.Vector2(event.clientX - rect.left, event.clientY - rect.top);
  const size = new THREE.Vector2(rect.width, rect.height);
  const camera = viewport.camera;
  camera.updateMatrixWorld();

  const existing = widget.anchorAt(screen, size, ANCHOR_TAP_TOLERANCE_PX);
  if (existing !== undefined) {
    widget.removeAnchor(existing);
    return { change: "remove", count: widget.anchorCount };
  }
  if (!add) return undefined;
  const strokes = collectPickables(viewport, doc, strokeRenderer);
  const hit = pickStrokeAnchor(screen, size, camera, strokes) ?? pickGridAnchor(screen, size, camera);
  if (!hit) return undefined;
  widget.addAnchor(hit);
  return { change: "add", count: widget.anchorCount, on: hit.on };
}

/**
 * Recognises one-finger taps on the canvas (a second finger or a drag
 * cancels; touch only, the mouse never taps anchors).
 */
export class TapDetector {
  private readonly down = new Set<number>();
  private tap?: { pointerId: number; x: number; y: number; time: number };

  constructor(private readonly onTap: (event: PointerEvent) => void) {}

  pointerDown(event: PointerEvent): void {
    if (event.pointerType !== "touch") return;
    if (event.isPrimary) this.down.clear();
    this.down.add(event.pointerId);
    this.tap =
      this.down.size === 1
        ? { pointerId: event.pointerId, x: event.clientX, y: event.clientY, time: performance.now() }
        : undefined;
  }

  pointerMove(event: PointerEvent): void {
    if (
      this.tap?.pointerId === event.pointerId &&
      Math.hypot(event.clientX - this.tap.x, event.clientY - this.tap.y) > TAP_MAX_PX
    ) {
      this.tap = undefined;
    }
  }

  pointerUp(event: PointerEvent, cancelled = false): void {
    this.down.delete(event.pointerId);
    if (this.tap?.pointerId !== event.pointerId) return;
    const tap = this.tap;
    this.tap = undefined;
    if (!cancelled && performance.now() - tap.time <= TAP_MAX_MS) this.onTap(event);
  }

  reset(): void {
    this.down.clear();
    this.tap = undefined;
  }
}
