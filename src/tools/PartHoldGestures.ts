import * as THREE from "three";
import type { SketchDocument } from "../core/SketchDocument";
import type { Vec3 } from "../core/types";
import type { Viewport } from "../engine/Viewport";
import type { StrokeRenderer } from "../engine/StrokeRenderer";
import { collectPickables, MARK_TOLERANCE_PX } from "../engine/picking";
import { pickStrokeAnchor } from "../engine/anchorPicking";
import type { ExplodeTool } from "./ExplodeTool";
import { isAncestorPart, type ArticulateTool } from "./ArticulateTool";

/** What holding a part + dragging with another finger does in a tab. */
export type PartHoldMode = "explode" | "pose" | "off";

/** The held finger may drift this much and still count as holding. */
const HOLD_SLOP_PX = 12;
/** Pulling this fraction of the canvas's smaller side spreads the parts by
 *  one standard explode step (as the mouse drag). */
const EXPLODE_DRAG_FRACTION = 0.2;

interface Touch {
  px: THREE.Vector2;
  landing: THREE.Vector2;
}

/**
 * Bimanual touch gestures on parts (Lee, Kim & Bae 2022): one finger holds
 * a part still, another drags.
 *
 * - "explode" (Fig. 9; Parts / Select / no tool): hold a part, drag on
 *   empty space away from it → the other parts spread out from the held
 *   one (`ExplodeTool.beginHeld`). Collapse is a button.
 * - "pose" (Fig. 14a, b, d; Posing): hold a part, drag one of its
 *   descendants → with 1 finger its own joint moves (FK); with 2 fingers
 *   every joint between the two parts solves (IK)
 *   (`ArticulateTool.touchPose*`).
 *
 * The first finger reaches the active tool as usual (a lone finger still
 * poses, selects…); when the second lands in a way that starts a gesture,
 * the first is cancelled in the tool (a synthetic pointercancel) and both
 * belong to the gesture (`Viewport.touchInterceptor`: neither the camera
 * nor the tool sees them). Anything else is left alone.
 */
export class PartHoldGestures {
  mode: () => PartHoldMode = () => "off";
  /** A gesture started / ended, for logging. */
  onGesture?: (kind: "explode" | "pose-fk" | "pose-ik", phase: "start" | "end") => void;

  private readonly touches = new Map<number, Touch>();
  /** A first finger that landed on a part and hasn't moved away. */
  private hold?: { pointerId: number; partId: string };
  private gesture?:
    | { kind: "explode"; drag: number; startDistance: number }
    | { kind: "pose"; anchor: string; partId: string; drags: number[]; grab: Vec3 };

  constructor(
    private readonly viewport: Viewport,
    private readonly doc: SketchDocument,
    private readonly strokeRenderer: StrokeRenderer,
    private readonly explode: ExplodeTool,
    private readonly posing: ArticulateTool,
  ) {}

  attach(): void {
    this.viewport.touchInterceptor = this.intercept;
    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);
    window.addEventListener("pointercancel", this.onPointerUp);
  }

  detach(): void {
    if (this.viewport.touchInterceptor === this.intercept) this.viewport.touchInterceptor = undefined;
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerUp);
    this.endGesture();
    this.touches.clear();
    this.hold = undefined;
  }

  private intercept = (event: PointerEvent): boolean => {
    const px = this.toCanvas(event);
    if (event.isPrimary) {
      this.touches.clear();
      this.hold = undefined;
    }
    this.touches.set(event.pointerId, { px, landing: px.clone() });
    if (this.gesture) {
      this.addToGesture(event.pointerId);
      return true; // fingers joining a gesture are its own
    }
    const mode = this.mode();
    if (mode === "off") return false;
    if (this.touches.size === 1) {
      const partId = this.partAt(px)?.partId;
      this.hold = partId ? { pointerId: event.pointerId, partId } : undefined;
      return false; // the tool gets the first finger as usual
    }
    if (this.touches.size !== 2 || !this.hold) return false;

    const hold = this.hold;
    const hit = this.partAt(px);
    if (mode === "explode" && !hit) {
      this.cancelInTool(hold.pointerId);
      if (!this.explode.beginHeld(hold.partId)) return false;
      this.gesture = {
        kind: "explode",
        drag: event.pointerId,
        startDistance: px.distanceTo(this.touches.get(hold.pointerId)!.landing),
      };
      this.onGesture?.("explode", "start");
      return true;
    }
    if (
      mode === "pose" &&
      hit &&
      !this.doc.exploded &&
      isAncestorPart(this.doc.allJoints(), hold.partId, hit.partId)
    ) {
      this.cancelInTool(hold.pointerId);
      this.gesture = { kind: "pose", anchor: hold.partId, partId: hit.partId, drags: [event.pointerId], grab: hit.point };
      if (!this.startPose()) {
        this.gesture = undefined;
        return false;
      }
      return true;
    }
    return false;
  };

  private addToGesture(pointerId: number): void {
    const gesture = this.gesture;
    if (gesture?.kind !== "pose" || gesture.drags.length >= 2) return; // swallowed
    // a second dragging finger turns FK into IK
    this.posing.touchPoseEnd();
    this.onGesture?.("pose-fk", "end");
    gesture.drags.push(pointerId);
    this.startPose();
  }

  private startPose(): boolean {
    const gesture = this.gesture;
    if (gesture?.kind !== "pose") return false;
    const fingers = gesture.drags.map((id) => this.touches.get(id)!.px.clone());
    const ok = this.posing.touchPoseBegin(gesture.anchor, gesture.partId, fingers, gesture.grab);
    if (ok) this.onGesture?.(fingers.length >= 2 ? "pose-ik" : "pose-fk", "start");
    return ok;
  }

  private onPointerMove = (event: PointerEvent): void => {
    const touch = this.touches.get(event.pointerId);
    if (!touch) return;
    touch.px = this.toCanvas(event);
    if (
      this.hold?.pointerId === event.pointerId &&
      !this.gesture &&
      touch.px.distanceTo(touch.landing) > HOLD_SLOP_PX
    ) {
      this.hold = undefined; // a drag of its own (posing, painting…)
    }
    const gesture = this.gesture;
    if (!gesture) return;
    if (gesture.kind === "explode" && event.pointerId === gesture.drag) {
      const held = this.touches.get(this.hold?.pointerId ?? -1)?.landing;
      if (!held) return;
      const rect = this.viewport.renderer.domElement.getBoundingClientRect();
      const scale = EXPLODE_DRAG_FRACTION * Math.min(rect.width, rect.height);
      this.explode.updateHeld((touch.px.distanceTo(held) - gesture.startDistance) / scale);
    } else if (gesture.kind === "pose" && gesture.drags.includes(event.pointerId)) {
      this.posing.touchPoseUpdate(gesture.drags.map((id) => this.touches.get(id)!.px));
    }
  };

  private onPointerUp = (event: PointerEvent): void => {
    if (!this.touches.delete(event.pointerId)) return;
    const gesture = this.gesture;
    if (!gesture) {
      if (this.hold?.pointerId === event.pointerId) this.hold = undefined;
      return;
    }
    const lifted =
      event.pointerId === this.hold?.pointerId ||
      (gesture.kind === "explode" && event.pointerId === gesture.drag) ||
      (gesture.kind === "pose" && gesture.drags.includes(event.pointerId));
    if (!lifted) return;
    if (gesture.kind === "pose" && event.pointerId !== this.hold?.pointerId && gesture.drags.length === 2) {
      // one of two dragging fingers lifted: carry on with FK on the other
      this.posing.touchPoseEnd();
      this.onGesture?.("pose-ik", "end");
      gesture.drags = gesture.drags.filter((id) => id !== event.pointerId);
      this.startPose();
      return;
    }
    this.endGesture();
    if (event.pointerId === this.hold?.pointerId) this.hold = undefined;
  };

  private endGesture(): void {
    const gesture = this.gesture;
    if (!gesture) return;
    this.gesture = undefined;
    if (gesture.kind === "explode") {
      this.explode.endHeld();
      this.onGesture?.("explode", "end");
    } else {
      this.posing.touchPoseEnd();
      this.onGesture?.(gesture.drags.length >= 2 ? "pose-ik" : "pose-fk", "end");
    }
  }

  /** Take the held finger back from the tool that got its pointerdown. */
  private cancelInTool(pointerId: number): void {
    const touch = this.touches.get(pointerId);
    const rect = this.viewport.renderer.domElement.getBoundingClientRect();
    this.viewport.renderer.domElement.dispatchEvent(
      new PointerEvent("pointercancel", {
        pointerId,
        pointerType: "touch",
        bubbles: true,
        clientX: (touch?.px.x ?? 0) + rect.left,
        clientY: (touch?.px.y ?? 0) + rect.top,
      }),
    );
  }

  private partAt(px: THREE.Vector2): { partId: string; point: Vec3 } | undefined {
    this.viewport.camera.updateMatrixWorld();
    const rect = this.viewport.renderer.domElement.getBoundingClientRect();
    const hit = pickStrokeAnchor(
      px,
      new THREE.Vector2(rect.width, rect.height),
      this.viewport.camera,
      collectPickables(this.viewport, this.doc, this.strokeRenderer),
      MARK_TOLERANCE_PX.touch,
    );
    const partId = hit?.strokeId ? this.doc.getStroke(hit.strokeId)?.partId : undefined;
    return partId && hit ? { partId, point: hit.point } : undefined;
  }

  private toCanvas(event: PointerEvent): THREE.Vector2 {
    const rect = this.viewport.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(event.clientX - rect.left, event.clientY - rect.top);
  }
}
