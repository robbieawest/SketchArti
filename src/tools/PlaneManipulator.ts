import * as THREE from "three";
import type { Viewport } from "../engine/Viewport";
import type { CanvasSurface } from "../engine/CanvasSurface";
import type { HoldTarget, SketchPlaneWidget } from "../engine/SketchPlaneWidget";
import { startPlaneGesture, type PlaneGesture } from "./planeGestures";

/** A hold this short and still, with no drag, is a tap (for anchors). */
const TAP_MAX_MS = 400;
const TAP_MAX_PX = 10;

interface Finger {
  pointerId: number;
  px: THREE.Vector2;
  /** Where the finger first touched (what it landed on decides the drag). */
  landing: THREE.Vector2;
}

/** A tool's own handling of a hold's drag (e.g. rigging a part). */
export interface HoldDrag {
  update(fingersPx: THREE.Vector2[]): void;
  /** The dragging fingers changed or lifted. */
  end(): void;
}

/**
 * Hold a sketch plane handle with one finger and drag with one or two more
 * (Fig. 6; gestures in `planeGestures.ts`). Claims touches through
 * `Viewport.addTouchInterceptor`, so a held handle and its dragging fingers
 * never reach the camera or the draw tool.
 *
 * A hold starts only when the touch is the only finger down and lands on a
 * handle. A quick tap on a handle without dragging is handed back via
 * `onTap` (it may be meant for removing an anchor on the handle).
 */
export class PlaneManipulator {
  /** Whether a touch may start a hold now (manipulate mode, widget shown). */
  enabled: () => boolean = () => false;
  /** A touch here belongs to something else even on a handle (e.g. a part
   *  to pose, which sits in front of the plane). */
  yieldsTo?: (px: THREE.Vector2) => boolean;
  onTap?: (event: PointerEvent) => void;
  /** A drag moved the plane (once per drag, when its fingers change or lift). */
  onMoved?: (hold: HoldTarget["kind"], fingers: number) => void;
  /** Offered every drag first (the dragging fingers' landing points and
   *  current positions, in order); return a `HoldDrag` to take it over, or
   *  undefined to move the plane. */
  dragOverride?: (
    hold: HoldTarget,
    landings: THREE.Vector2[],
    now: THREE.Vector2[],
  ) => HoldDrag | undefined;
  /** The held finger lifted (after any drag ended). */
  onHoldEnd?: (hold: HoldTarget) => void;

  private readonly touchesDown = new Set<number>();
  private hold?: Finger & { target: HoldTarget; time: number; start: THREE.Vector2; dragged: boolean };
  private drags: Finger[] = [];
  private gesture?: PlaneGesture;
  private custom?: HoldDrag;
  private gestureMoved = false;

  constructor(
    private readonly viewport: Viewport,
    private readonly surface: CanvasSurface,
    private readonly widget: SketchPlaneWidget,
  ) {}

  /** A handle is being held right now. */
  get holding(): boolean {
    return this.hold !== undefined;
  }

  attach(): void {
    // before other touch gestures: a finger on a handle is the plane's
    this.viewport.addTouchInterceptor(this.intercept, 0);
    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);
    window.addEventListener("pointercancel", this.onPointerUp);
  }

  detach(): void {
    this.viewport.removeTouchInterceptor(this.intercept);
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerUp);
    this.touchesDown.clear();
    this.release();
  }

  private intercept = (event: PointerEvent): boolean => {
    this.touchesDown.add(event.pointerId);
    const px = this.toCanvas(event);
    if (this.hold) {
      // further fingers drag (two at most; extras are swallowed)
      if (this.drags.length < 2) {
        this.endSegment();
        this.drags.push({ pointerId: event.pointerId, px, landing: px.clone() });
        this.hold.dragged = true;
        this.startSegment();
      }
      return true;
    }
    if (!this.enabled() || this.touchesDown.size > 1) return false;
    if (this.yieldsTo?.(px)) return false;
    const target = this.widget.handleAt(px, this.canvasSize());
    if (!target) return false;
    this.hold = {
      pointerId: event.pointerId,
      px,
      landing: px.clone(),
      start: px.clone(),
      target,
      time: performance.now(),
      dragged: false,
    };
    this.widget.setHeld(target);
    return true;
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (!this.hold) return;
    const px = this.toCanvas(event);
    if (event.pointerId === this.hold.pointerId) {
      this.hold.px = px;
      return;
    }
    const drag = this.drags.find((d) => d.pointerId === event.pointerId);
    if (!drag) return;
    drag.px = px;
    if (this.custom) {
      this.custom.update(this.drags.map((d) => d.px));
      return;
    }
    if (!this.gesture) return;
    const pose = this.gesture.update(this.drags.map((d) => d.px));
    this.surface.placeAt(pose.position, pose.quaternion, true);
    this.gestureMoved = true;
  };

  private onPointerUp = (event: PointerEvent): void => {
    this.touchesDown.delete(event.pointerId);
    const hold = this.hold;
    if (!hold) return;
    if (event.pointerId === hold.pointerId) {
      const tap =
        !hold.dragged &&
        performance.now() - hold.time <= TAP_MAX_MS &&
        hold.px.distanceTo(hold.start) <= TAP_MAX_PX;
      this.release();
      if (tap) this.onTap?.(event);
      return;
    }
    const index = this.drags.findIndex((d) => d.pointerId === event.pointerId);
    if (index < 0) return;
    this.endSegment();
    this.drags.splice(index, 1);
    this.startSegment(); // carry on with the finger that's left, if any
  };

  /** Start a gesture from the plane's current pose and the dragging
   *  fingers now (re-done whenever a dragging finger lands or lifts). */
  private startSegment(): void {
    if (!this.hold || this.drags.length === 0) {
      this.gesture = undefined;
      return;
    }
    this.custom = this.dragOverride?.(
      this.hold.target,
      this.drags.map((d) => d.landing.clone()),
      this.drags.map((d) => d.px.clone()),
    );
    if (this.custom) return;
    this.viewport.camera.updateMatrixWorld();
    const mesh = this.surface.mesh;
    this.gesture = startPlaneGesture(
      this.hold.target,
      this.drags.map((d) => d.px.clone()),
      { position: mesh.position.clone(), quaternion: mesh.quaternion.clone() },
      { camera: this.viewport.camera, size: this.canvasSize() },
    );
    this.gestureMoved = false;
  }

  private endSegment(): void {
    if (this.custom) {
      this.custom.end();
      this.custom = undefined;
    }
    if (this.hold && this.gesture && this.gestureMoved) {
      this.onMoved?.(this.hold.target.kind, this.drags.length);
    }
    this.gesture = undefined;
    this.gestureMoved = false;
  }

  private release(): void {
    this.endSegment();
    const hold = this.hold;
    this.hold = undefined;
    if (hold) this.onHoldEnd?.(hold.target);
    this.drags = [];
    this.widget.setHeld(null);
  }

  private toCanvas(event: PointerEvent): THREE.Vector2 {
    const rect = this.viewport.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(event.clientX - rect.left, event.clientY - rect.top);
  }

  private canvasSize(): THREE.Vector2 {
    const rect = this.viewport.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(rect.width, rect.height);
  }
}
