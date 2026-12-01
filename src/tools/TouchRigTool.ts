import * as THREE from "three";
import type { SketchDocument } from "../core/SketchDocument";
import type { Vec3 } from "../core/types";
import type { Viewport } from "../engine/Viewport";
import type { CanvasSurface } from "../engine/CanvasSurface";
import type { HoldTarget, SketchPlaneWidget } from "../engine/SketchPlaneWidget";
import type { StrokeRenderer } from "../engine/StrokeRenderer";
import { collectPickables, MARK_TOLERANCE_PX } from "../engine/picking";
import { pickStrokeAnchor } from "../engine/anchorPicking";
import { PlaneManipulator, type HoldDrag } from "./PlaneManipulator";
import { RIG_DOFS, SLIDE_LOCK_PX, rigKindFor, type RigKind } from "./rigDemo";
import { axisDirection, hitPlane, planeNormal, planeOf } from "./planeGestures";
import { TapDetector, anchorTap, type AnchorTapResult } from "./anchorTap";
import type { JointTool } from "./JointTool";

/** "manipulate": holds move the plane and taps anchor it, sketches can't
 *  be touched; "rig": the plane stays put and holds rig parts. */
export type RigTouchMode = "manipulate" | "rig";

/** Why a rigging drag did nothing (for a hint). */
export type RigRefusal = "exploded" | "no-parent" | "curved-slider";

/**
 * Touch rigging in the Rigging tab (paper §3.5; TOUCH_MODE.md): hold a
 * sketch plane handle, then drag a part, as often as you like. The plane
 * only supplies the joint's frame (pivot = its centre, axis = the held
 * handle's); the demonstration itself is the Rigging tool's own
 * (`JointTool.rigBegin`/`rigDrag*`): the same drag that keeps the part
 * under the finger, the same red range fills, a range committed per drag.
 *
 * Two modes (`RigTouchMode`), never mixed: in "manipulate" holds only move
 * the plane and taps anchor it on strokes or grid lines (as in Draw →
 * Manipulate), so it can be put exactly on a hinge; in "rig" the plane
 * stays put and only drags on parts do anything.
 *
 * The part needs a parent already (Rig mode: drag from the parent part to
 * the child).
 */
export class TouchRigTool {
  private readonly manipulator: PlaneManipulator;
  private readonly taps: TapDetector;
  /** A bezel slide's direction, once the hold's first drag has shown it. */
  private slideAxis?: THREE.Vector3;
  /** What this hold has demonstrated, for `onRigged`. */
  private rigged?: { kind: RigKind; jointId: string };

  /** Set while detached (the editor re-attaches on change). */
  mode: RigTouchMode = "manipulate";
  onRigged?: (kind: RigKind, jointId: string) => void;
  onRefused?: (reason: RigRefusal) => void;
  onAnchorTap?: (result: AnchorTapResult) => void;
  /** A handle was let go (after any commit). */
  onHoldEnded?: () => void;

  /** A plane handle is being held right now. */
  get holding(): boolean {
    return this.manipulator.holding;
  }

  constructor(
    private readonly viewport: Viewport,
    private readonly surface: CanvasSurface,
    private readonly widget: SketchPlaneWidget,
    private readonly doc: SketchDocument,
    private readonly strokeRenderer: StrokeRenderer,
    private readonly jointTool: JointTool,
  ) {
    this.manipulator = new PlaneManipulator(viewport, surface, widget);
    this.manipulator.enabled = () => widget.active;
    this.manipulator.dragOverride = (hold, landings, now) => this.rigDrag(hold, landings, now);
    this.manipulator.onHoldEnd = () => this.holdEnded();
    // a tap on a handle: in Rig mode, if a part is under it, select that
    // part's joint (the part is in front of the plane); otherwise it may
    // remove an anchor on the handle, never add one
    this.manipulator.onTap = (event) => {
      if (this.mode === "rig" && this.selectJointAt(event)) return;
      this.tapAnchor(event, false);
    };
    this.taps = new TapDetector((event) => this.tapAnchor(event, true));
  }

  attach(): void {
    this.manipulator.attach();
    const dom = this.viewport.renderer.domElement;
    dom.addEventListener("pointerdown", this.onPointerDown);
    dom.addEventListener("pointermove", this.onPointerMove);
    dom.addEventListener("pointerup", this.onPointerUp);
    dom.addEventListener("pointercancel", this.onPointerCancel);
  }

  detach(): void {
    this.manipulator.detach(); // ends any hold
    const dom = this.viewport.renderer.domElement;
    dom.removeEventListener("pointerdown", this.onPointerDown);
    dom.removeEventListener("pointermove", this.onPointerMove);
    dom.removeEventListener("pointerup", this.onPointerUp);
    dom.removeEventListener("pointercancel", this.onPointerCancel);
    this.taps.reset();
  }

  private onPointerDown = (event: PointerEvent): void => this.taps.pointerDown(event);
  private onPointerMove = (event: PointerEvent): void => this.taps.pointerMove(event);
  private onPointerUp = (event: PointerEvent): void => this.taps.pointerUp(event);
  private onPointerCancel = (event: PointerEvent): void => this.taps.pointerUp(event, true);

  private tapAnchor(event: PointerEvent, add: boolean): void {
    if (this.mode !== "manipulate") return;
    const result = anchorTap(event, this.viewport, this.widget, this.doc, this.strokeRenderer, add);
    if (result) this.onAnchorTap?.(result);
  }

  /** Select the joint that moves the part under a tap, if any. */
  private selectJointAt(event: PointerEvent): boolean {
    const rect = this.viewport.renderer.domElement.getBoundingClientRect();
    const px = new THREE.Vector2(event.clientX - rect.left, event.clientY - rect.top);
    const view = this.view();
    const hit = pickStrokeAnchor(
      px,
      view.size,
      view.camera,
      collectPickables(this.viewport, this.doc, this.strokeRenderer),
      MARK_TOLERANCE_PX.touch,
    );
    const partId = hit?.strokeId ? this.doc.getStroke(hit.strokeId)?.partId : undefined;
    const driver = partId && this.doc.allJoints().find((j) => j.childPartId === partId);
    if (!driver) return false;
    this.jointTool.selectJoint(driver.id);
    return true;
  }

  private holdEnded(): void {
    const rigged = this.rigged;
    this.rigged = undefined;
    this.slideAxis = undefined;
    if (this.jointTool.rigEnd() && rigged) this.onRigged?.(rigged.kind, rigged.jointId);
    this.onHoldEnded?.();
  }

  private view() {
    this.viewport.camera.updateMatrixWorld();
    const rect = this.viewport.renderer.domElement.getBoundingClientRect();
    return { camera: this.viewport.camera, size: new THREE.Vector2(rect.width, rect.height) };
  }

  private rigDrag(
    hold: HoldTarget,
    landings: THREE.Vector2[],
    now: THREE.Vector2[],
  ): HoldDrag | undefined {
    if (this.mode === "manipulate") return undefined; // move the plane
    // rig mode: the plane stays put; only a drag on a part does anything
    const idle: HoldDrag = { update: () => {}, end: () => {} };
    const view = this.view();
    const hit = pickStrokeAnchor(
      landings[0],
      view.size,
      view.camera,
      collectPickables(this.viewport, this.doc, this.strokeRenderer),
      MARK_TOLERANCE_PX.touch,
    );
    const partId = hit?.strokeId ? this.doc.getStroke(hit.strokeId)?.partId : undefined;
    if (!partId) return idle;

    if (this.doc.exploded) {
      this.onRefused?.("exploded");
      return idle;
    }
    const kind = rigKindFor(hold, now.length);
    if (!kind) {
      this.onRefused?.("curved-slider");
      return idle;
    }
    const driver = this.doc.allJoints().find((j) => j.childPartId === partId);
    if (!driver) {
      this.onRefused?.("no-parent");
      return idle;
    }

    const mesh = this.surface.mesh;
    const pivot = mesh.position.clone();
    const grab = new THREE.Vector3(hit!.point.x, hit!.point.y, hit!.point.z);
    const begin = (axis: THREE.Vector3, fingers: THREE.Vector2[]) => {
      this.jointTool.rigBegin(driver.id, vec(pivot), vec(axis.normalize()), RIG_DOFS[kind]);
      this.jointTool.rigDragBegin(fingers, grab);
      this.rigged = { kind, jointId: driver.id };
    };

    if (kind === "planeSlide" && !this.slideAxis) {
      // the slide's direction comes from the first drag of the hold; the
      // demonstration starts from where the finger landed once it's known
      const plane = planeOf({ position: mesh.position, quaternion: mesh.quaternion });
      const from = hitPlane(landings[0], plane, view);
      let started = false;
      return {
        update: (fingers) => {
          if (!started) {
            const to = from && hitPlane(fingers[0], plane, view);
            if (!from || !to || fingers[0].distanceTo(landings[0]) < SLIDE_LOCK_PX) return;
            const moved = to.sub(from);
            if (moved.lengthSq() < 1e-12) return;
            this.slideAxis = moved.normalize();
            begin(this.slideAxis.clone(), landings);
            started = true;
          }
          this.jointTool.rigDragUpdate(fingers);
        },
        end: () => this.jointTool.rigDragEnd(),
      };
    }

    const axis =
      kind === "planeSlide"
        ? this.slideAxis!.clone()
        : kind === "ball"
          ? planeNormal(mesh.quaternion)
          : axisDirection(mesh.quaternion, hold.kind === "axis" ? hold.axis : 0);
    begin(axis, now);
    return {
      update: (fingers) => this.jointTool.rigDragUpdate(fingers),
      end: () => this.jointTool.rigDragEnd(),
    };
  }
}

function vec(v: THREE.Vector3): Vec3 {
  return { x: v.x, y: v.y, z: v.z };
}
