import * as THREE from "three";
import type { SketchDocument } from "../core/SketchDocument";
import type { Viewport } from "../engine/Viewport";
import type { HighlightKind, StrokeRenderer } from "../engine/StrokeRenderer";
import { collectPickables, MARK_TOLERANCE_PX } from "../engine/picking";
import { pickStrokeAnchor } from "../engine/anchorPicking";
import type { ExplodeTool } from "./ExplodeTool";

/** The held finger may drift this much and still count as holding. */
const HOLD_SLOP_PX = 20;
/** How near a stroke (CSS px, to its centre line) a finger counts as on
 *  that part for holding: a fingertip's worth, wider than the stroke pick
 *  (12 px), so a resting finger reliably holds instead of orbiting. The
 *  editor uses the same reach to keep such a finger off the camera. */
export const HOLD_REACH_PX = 28;
/** The part must have been held this long before the second finger lands;
 *  a pinch or two-finger pan puts both fingers down almost together. */
const HOLD_BEFORE_MS = 250;
/** Pulling this fraction of the canvas's smaller side spreads the parts by
 *  one standard explode step (as the mouse drag). */
const EXPLODE_DRAG_FRACTION = 0.2;

interface Touch {
  px: THREE.Vector2;
  landing: THREE.Vector2;
}

/**
 * Touch explode (Lee, Kim & Bae 2022, Fig. 9): hold a part with one
 * finger and drag outward on empty space with another. The held part stays
 * put; the others spread out from it (`ExplodeTool.beginHeld`). Collapse
 * is a button.
 *
 * The holding finger first reaches the active tool as usual; once the
 * second finger starts the pull, the first is taken back from the tool
 * with a synthetic `pointercancel` and the second is claimed outright
 * (`Viewport.addTouchInterceptor`).
 */
export class PartHoldGestures {
  /** Whether holding a part explodes in the current tab/mode. */
  enabled: () => boolean = () => false;
  onExploded?: () => void;
  /** The pull couldn't start: explode needs two parts with strokes. */
  onRefused?: () => void;

  private readonly touches = new Map<number, Touch>();
  private hold?: {
    pointerId: number;
    partId: string;
    time: number;
    /** Lights the part up once it's been held long enough to pull. */
    timer: ReturnType<typeof setTimeout>;
  };
  private gesture?: { drag: number; from: THREE.Vector2; startDistance: number };
  private readonly highlighted = new Map<string, HighlightKind | undefined>();
  /** Set while sending our own `pointercancel` (see `cancelInTool`): it
   *  bubbles to the window, where this class mustn't mistake it for the
   *  holding finger lifting. */
  private cancelling = false;

  constructor(
    private readonly viewport: Viewport,
    private readonly doc: SketchDocument,
    private readonly strokeRenderer: StrokeRenderer,
    private readonly explode: ExplodeTool,
  ) {}

  attach(): void {
    this.viewport.addTouchInterceptor(this.intercept, 1);
    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);
    window.addEventListener("pointercancel", this.onPointerUp);
  }

  detach(): void {
    this.viewport.removeTouchInterceptor(this.intercept);
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerUp);
    this.endGesture();
    this.dropHold();
    this.touches.clear();
  }

  private intercept = (event: PointerEvent): boolean => {
    const px = this.toCanvas(event);
    if (event.isPrimary) {
      this.touches.clear();
      this.dropHold();
    }
    this.touches.set(event.pointerId, { px, landing: px.clone() });
    if (this.gesture) return true; // extra fingers during a pull are swallowed
    if (!this.enabled()) return false;

    if (this.touches.size === 1) {
      const partId = this.partAt(px, HOLD_REACH_PX);
      if (partId) {
        this.hold = {
          pointerId: event.pointerId,
          partId,
          time: performance.now(),
          timer: setTimeout(() => this.highlight(partId), HOLD_BEFORE_MS),
        };
      }
      return false; // the tool gets the first finger as usual
    }
    // a second finger on empty space while a part is held: pull with it
    const hold = this.hold;
    if (this.touches.size !== 2 || !hold || this.partAt(px, MARK_TOLERANCE_PX.touch)) return false;
    if (performance.now() - hold.time < HOLD_BEFORE_MS) return false; // a pinch
    const held = this.touches.get(hold.pointerId)!;
    if (!this.explode.beginHeld(hold.partId)) {
      this.onRefused?.();
      return false;
    }
    this.cancelInTool(hold.pointerId);
    this.highlight(hold.partId);
    this.gesture = { drag: event.pointerId, from: held.landing, startDistance: px.distanceTo(held.landing) };
    return true;
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (this.cancelling) return;
    const touch = this.touches.get(event.pointerId);
    if (!touch) return;
    touch.px = this.toCanvas(event);
    const gesture = this.gesture;
    if (gesture) {
      if (event.pointerId !== gesture.drag) return;
      const rect = this.viewport.renderer.domElement.getBoundingClientRect();
      const scale = EXPLODE_DRAG_FRACTION * Math.min(rect.width, rect.height);
      this.explode.updateHeld((touch.px.distanceTo(gesture.from) - gesture.startDistance) / scale);
      return;
    }
    if (this.hold?.pointerId === event.pointerId && touch.px.distanceTo(touch.landing) > HOLD_SLOP_PX) {
      this.dropHold(); // an ordinary drag, the tool's
    }
  };

  private onPointerUp = (event: PointerEvent): void => {
    if (this.cancelling) return; // our own cancel, not a finger lifting
    if (!this.touches.delete(event.pointerId)) return;
    if (this.gesture) {
      if (event.pointerId === this.gesture.drag || event.pointerId === this.hold?.pointerId) {
        this.endGesture();
        this.dropHold();
      }
      return;
    }
    if (event.pointerId === this.hold?.pointerId) this.dropHold();
  };

  private endGesture(): void {
    if (!this.gesture) return;
    this.gesture = undefined;
    this.explode.endHeld();
    this.onExploded?.();
  }

  private dropHold(): void {
    if (this.hold) clearTimeout(this.hold.timer);
    this.hold = undefined;
    for (const [id, kind] of this.highlighted) {
      if (kind) this.strokeRenderer.setHighlight(id, true, kind);
      else this.strokeRenderer.setHighlight(id, false);
    }
    this.highlighted.clear();
    this.viewport.invalidate();
  }

  private highlight(partId: string): void {
    for (const stroke of this.doc.strokesInPart(partId)) {
      if (!this.highlighted.has(stroke.id)) {
        this.highlighted.set(stroke.id, this.strokeRenderer.highlightOf(stroke.id));
      }
      this.strokeRenderer.setHighlight(stroke.id, true, "part");
    }
    this.viewport.invalidate();
  }

  /** Take the held finger back from the tool that got its pointerdown. */
  private cancelInTool(pointerId: number): void {
    const touch = this.touches.get(pointerId);
    const rect = this.viewport.renderer.domElement.getBoundingClientRect();
    this.cancelling = true;
    try {
      this.viewport.renderer.domElement.dispatchEvent(
        new PointerEvent("pointercancel", {
          pointerId,
          pointerType: "touch",
          bubbles: true,
          clientX: (touch?.px.x ?? 0) + rect.left,
          clientY: (touch?.px.y ?? 0) + rect.top,
        }),
      );
    } finally {
      this.cancelling = false;
    }
  }

  /** The part a finger at `px` (canvas CSS px) would hold, if any. The
   *  editor asks this too, to keep such a finger off the camera. */
  partToHold(px: THREE.Vector2): string | undefined {
    return this.partAt(px, HOLD_REACH_PX);
  }

  /** The part of the stroke nearest `px` within `reach` (CSS px). */
  private partAt(px: THREE.Vector2, reach: number): string | undefined {
    this.viewport.camera.updateMatrixWorld();
    const rect = this.viewport.renderer.domElement.getBoundingClientRect();
    const hit = pickStrokeAnchor(
      px,
      new THREE.Vector2(rect.width, rect.height),
      this.viewport.camera,
      collectPickables(this.viewport, this.doc, this.strokeRenderer).filter(
        (s) => this.doc.getStroke(s.id)?.partId !== undefined,
      ),
      reach,
    );
    return hit?.strokeId ? this.doc.getStroke(hit.strokeId)?.partId : undefined;
  }

  private toCanvas(event: PointerEvent): THREE.Vector2 {
    const rect = this.viewport.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(event.clientX - rect.left, event.clientY - rect.top);
  }
}
