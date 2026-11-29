import * as THREE from "three";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import type { SketchDocument } from "../core/SketchDocument";
import type { UndoStack } from "../core/undo";
import {
  addJointCommand,
  compoundCommand,
  removeJointCommand,
  resetArticulationCommand,
  updateJointCommand,
} from "../core/undo";
import type { Joint, JointDofName, Transform, Vec3 } from "../core/types";
import {
  JOINT_DOF_NAMES,
  cloneJoint,
  cloneTransform,
  jointPosed,
  lockedDofs,
} from "../core/types";
import {
  atRest,
  computePartDeltas,
  partsInSubtree,
  type JointValues,
} from "../core/articulation";
import {
  applyRigidToTransform,
  identityRigid,
  rigidInvert,
  rigidMultiply,
} from "../core/rigid";
import type { Viewport } from "../engine/Viewport";
import type { StrokeRenderer } from "../engine/StrokeRenderer";
import { pickStrokeForPointer } from "../engine/picking";
import { dofRangeVisual } from "../engine/jointRangeVisual";
import { posedJointFrame } from "./ArticulateTool";
import { DofDrag } from "./dofDrag";
import { SNAP_LEVELS, type SnapLevel } from "../engine/CanvasSurface";
import { MotionGuide } from "../engine/motionGuide";
import { JointAxisGuide } from "../engine/JointAxisGuide";
import { strokesRadius } from "../core/geometry";
import { BallDrag, type DofValues } from "./rigDemo";
import { FollowRotateDrag } from "./followDrag";

export interface JointToolState {
  /** Joint currently being edited (its axis gizmo is showing). */
  jointId: string | null;
  /** DoF being demonstrated, or null when placing the axis. */
  armedDof: JointDofName | null;
  mirror: boolean;
}

/**
 * Authoring and editing are one process: joints are "filled in" rather
 * than wizard-stepped.
 *
 * - Drag from one part to another to create a joint between them (parent →
 *   child); the new joint starts fully locked with its pivot at the child's
 *   centroid and its axis along world +X.
 * - Click a part to edit the joint that drives it. The axis shows as a
 *   single arrow; the gizmo places it: T moves the pivot (world axes), R
 *   aims the direction (rolling about the axis is meaningless, so that ring
 *   is hidden), and `setAxis` snaps it to a world axis. With snapping on,
 *   moves and turns go in SNAP increments.
 * - Arm a DoF in the Articulations panel and drag anywhere in the view to
 *   demonstrate its range: the drag is mapped onto the DoF (`DofDrag`), the
 *   child moves live and the extremes you reach become the range ([min,
 *   max], always containing 0). Each armed session starts fresh, so
 *   re-demonstrating can shrink a range. With mirror on, the committed range
 *   is symmetrized. On release the part snaps back to rest.
 *
 * The selected joint's parent part highlights purple, the child yellow.
 * The tool always works at the rest pose: selecting or creating first
 * drives any posed joints back to zero (one undoable step).
 */
export class JointTool {
  private jointId: string | null = null;
  private armedDof: JointDofName | null = null;
  private mirror = false;

  /** Connect gesture in progress: parent part + candidate child. */
  private connectParent: string | null = null;
  private connectCandidate: string | null = null;
  private connectMoved = false;
  private downPos = new THREE.Vector2();

  private proxy?: THREE.Group;
  /** Range fills, fixed at the rest frame so they hold still while the
   *  child part moves during a demonstration. */
  private rangeGroup?: THREE.Group;
  private controls?: TransformControls;
  private axisGuide?: JointAxisGuide;
  /** Pivot → child part at rest, joint-local; fixed zero of the range fills. */
  private restDirection = new THREE.Vector3(0, 1, 0);
  private pivotMode: "translate" | "rotate" = "translate";
  private snap: SnapLevel = "off";
  private dragging = false;
  /** Range demonstration in progress (armed DoF, pointer held). */
  private demo: DofDrag | null = null;
  private dragStartQuat = new THREE.Quaternion();
  private dragStartPos = new THREE.Vector3();
  /** Demonstration session state (reset when a DoF is armed). */
  private sessionMin = 0;
  private sessionMax = 0;
  private baselineTransforms = new Map<string, Transform>();

  onStateChanged?: (state: JointToolState) => void;

  constructor(
    private readonly viewport: Viewport,
    private readonly doc: SketchDocument,
    private readonly undo: UndoStack,
    private readonly strokeRenderer: StrokeRenderer,
  ) {}

  attach(): void {
    const dom = this.viewport.renderer.domElement;
    dom.addEventListener("pointerdown", this.onPointerDown);
    dom.addEventListener("pointermove", this.onPointerMove);
    dom.addEventListener("pointerup", this.onPointerUp);
    dom.addEventListener("pointercancel", this.onPointerUp);
    window.addEventListener("keydown", this.onKeyDown);
  }

  detach(): void {
    const dom = this.viewport.renderer.domElement;
    dom.removeEventListener("pointerdown", this.onPointerDown);
    dom.removeEventListener("pointermove", this.onPointerMove);
    dom.removeEventListener("pointerup", this.onPointerUp);
    dom.removeEventListener("pointercancel", this.onPointerUp);
    window.removeEventListener("keydown", this.onKeyDown);
    this.pointersDown.clear();
    this.deselect();
  }

  /** Touch rigging: the joint is set with the sketch plane's handles
   *  (`TouchRigTool`), so the pivot gizmo and axis guide stay hidden. */
  setPlaneRigging(on: boolean): void {
    if (this.planeRigging === on) return;
    this.planeRigging = on;
    this.rebuildGizmo();
  }

  private planeRigging = false;
  private touchInput = true;

  /** Whether finger/Pencil input reaches the tool (off while the touch UI
   *  moves the sketch plane: sketches are inert then). Mouse unaffected. */
  setTouchInput(on: boolean): void {
    this.touchInput = on;
  }

  suppressGizmo(on: boolean): void {
    if (!this.controls) return;
    this.controls.enabled = !on;
    this.controls.getHelper().visible = !on;
    this.viewport.invalidate();
  }

  deselect(): void {
    if (this.rig) {
      this.rigDragEnd();
      this.rig = undefined;
    }
    this.setHighlights(false);
    this.jointId = null;
    this.armedDof = null;
    this.destroyGizmo();
    this.notify();
    this.viewport.invalidate();
  }

  /** Edit an existing joint (e.g. from the Articulations panel). */
  selectJoint(jointId: string): void {
    const joint = this.doc.getJoint(jointId);
    if (!joint) return;
    this.deselect();
    this.ensureRestPose();
    this.jointId = jointId;
    this.armedDof = null;
    this.setHighlights(true);
    this.buildGizmo();
    this.notify();
  }

  /** Arm a DoF for range demonstration (null returns to axis placement). */
  armDof(dof: JointDofName | null): void {
    if (!this.jointId || this.doc.exploded) return;
    this.armedDof = this.armedDof === dof ? null : dof;
    this.sessionMin = 0;
    this.sessionMax = 0;
    this.rebuildGizmo();
    this.notify();
  }

  setMirror(on: boolean): void {
    this.mirror = on;
    this.notify();
  }

  /** Snap the axis gizmo's moves/turns to a SNAP_LEVELS increment. */
  setSnap(level: SnapLevel): void {
    this.snap = level;
    if (this.controls) this.applySnap(this.controls);
  }

  /** Point the edited joint's axis along `axis` (e.g. a world axis), or
   *  reverse it with "flip". One undo step. */
  setAxis(axis: Vec3 | "flip"): void {
    const joint = this.jointId ? this.doc.getJoint(this.jointId) : undefined;
    if (!joint || this.dragging) return;
    const next =
      axis === "flip"
        ? { x: -joint.axis.x, y: -joint.axis.y, z: -joint.axis.z }
        : axis;
    const before = cloneJoint(joint);
    const after = cloneJoint(joint);
    after.axis = { ...next };
    this.undo.push(
      updateJointCommand(this.doc, before, after, axis === "flip" ? "Flip joint axis" : "Set joint axis"),
    );
    this.rebuildGizmo();
  }

  deleteJoint(jointId: string): void {
    const joint = this.doc.getJoint(jointId);
    if (!joint) return;
    if (this.jointId === jointId) this.deselect();
    const commands = [];
    if (this.doc.allJoints().some(jointPosed)) {
      // deleting a posed joint would orphan its motion; go to rest first
      commands.push(resetArticulationCommand(this.doc));
    }
    commands.push(removeJointCommand(this.doc, jointId));
    this.undo.push(compoundCommand("Delete joint", commands));
  }

  private notify(): void {
    this.onStateChanged?.({
      jointId: this.jointId,
      armedDof: this.armedDof,
      mirror: this.mirror,
    });
  }

  /** The Joint tool always works at the rest pose. */
  private ensureRestPose(): void {
    if (this.doc.allJoints().some(jointPosed)) {
      this.undo.push(resetArticulationCommand(this.doc));
    }
  }

  // --- pointer: click = edit, drag part→part = create ---

  private pointerDownEmpty = false;
  /** Pointers down on the canvas; a second one (a pinch) or a drag makes
   *  an empty-space press a camera gesture, not a deselecting click. */
  private readonly pointersDown = new Set<number>();
  private emptyPressIsClick = false;

  private onPointerDown = (event: PointerEvent): void => {
    // a primary pointer means nothing else is down (also drops ids whose
    // pointerup landed outside the canvas)
    if (event.isPrimary) this.pointersDown.clear();
    this.pointersDown.add(event.pointerId);
    if (this.pointersDown.size > 1) this.emptyPressIsClick = false;
    if (event.pointerType !== "mouse" && !this.touchInput) return;
    if (event.button !== 0 || this.viewport.cameraOwnsPointer) return;
    if (this.armedDof && this.jointId) {
      this.beginDemo(event);
      return;
    }
    if (this.controls && (this.controls.dragging || this.controls.axis)) {
      return; // gizmo interaction
    }
    const partId = this.partAt(event);
    this.downPos.set(event.clientX, event.clientY);
    this.connectMoved = false;
    if (!partId) {
      this.pointerDownEmpty = true;
      this.emptyPressIsClick = this.pointersDown.size === 1;
      return;
    }
    this.pointerDownEmpty = false;
    this.connectParent = partId;
    this.connectCandidate = null;
    this.highlightPart(partId, true, "part");
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (this.demo) {
      this.updateDemo(event);
      return;
    }
    if (
      this.pointerDownEmpty &&
      event.pointerType !== "mouse" && // the mouse never drives the camera with left
      Math.hypot(event.clientX - this.downPos.x, event.clientY - this.downPos.y) > 5
    ) {
      this.emptyPressIsClick = false; // orbiting / panning (touch)
    }
    if (!this.connectParent) return;
    if (
      Math.hypot(event.clientX - this.downPos.x, event.clientY - this.downPos.y) > 5
    ) {
      this.connectMoved = true;
    }
    if (!this.connectMoved) return;
    const over = this.partAt(event);
    const candidate = over && over !== this.connectParent ? over : null;
    if (candidate !== this.connectCandidate) {
      if (this.connectCandidate) {
        this.highlightPart(this.connectCandidate, false, "jointChild");
      }
      this.connectCandidate = candidate;
      if (candidate) this.highlightPart(candidate, true, "jointChild");
    }
  };

  private onPointerUp = (event: PointerEvent): void => {
    this.pointersDown.delete(event.pointerId);
    if (this.demo) {
      this.demo = null;
      this.viewport.renderer.domElement.releasePointerCapture?.(event.pointerId);
      this.onDragEnd();
      return;
    }
    if (this.pointerDownEmpty) {
      // a plain click on empty space clears the selection; lift the last
      // finger of a camera gesture first
      if (this.pointersDown.size > 0) return;
      this.pointerDownEmpty = false;
      if (this.emptyPressIsClick && !this.dragging) this.deselect();
      return;
    }
    if (!this.connectParent) return;
    const parent = this.connectParent;
    const candidate = this.connectCandidate;
    this.highlightPart(parent, false, "part");
    if (candidate) this.highlightPart(candidate, false, "jointChild");
    this.connectParent = null;
    this.connectCandidate = null;

    if (this.connectMoved && candidate) {
      this.createJoint(parent, candidate);
    } else if (!this.connectMoved) {
      // plain click: edit the joint driving this part, if any
      const driver = this.doc.allJoints().find((j) => j.childPartId === parent);
      if (driver) {
        this.selectJoint(driver.id);
      } else {
        this.deselect();
      }
    }
    // reapply the editing highlights the gesture may have overwritten
    this.setHighlights(true);
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    if (event.target instanceof HTMLElement && ["INPUT", "SELECT", "TEXTAREA"].includes(event.target.tagName))
      return;
    if (event.code === "Escape") {
      if (this.armedDof) {
        this.armDof(null);
      } else {
        this.deselect();
      }
    } else if (this.jointId && !this.armedDof && !this.dragging) {
      if (event.code === "KeyT" && this.pivotMode !== "translate") {
        this.pivotMode = "translate";
        this.rebuildGizmo();
      } else if (event.code === "KeyR" && this.pivotMode !== "rotate") {
        this.pivotMode = "rotate";
        this.rebuildGizmo();
      }
    }
  };

  private cursor(event: PointerEvent): {
    ray: THREE.Ray;
    px: THREE.Vector2;
    size: THREE.Vector2;
  } {
    const dom = this.viewport.renderer.domElement;
    const rect = dom.getBoundingClientRect();
    const px = new THREE.Vector2(event.clientX - rect.left, event.clientY - rect.top);
    const ndc = new THREE.Vector2(
      (px.x / rect.width) * 2 - 1,
      -(px.y / rect.height) * 2 + 1,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, this.viewport.camera);
    return { ray: raycaster.ray.clone(), px, size: new THREE.Vector2(rect.width, rect.height) };
  }

  private partAt(event: PointerEvent): string | undefined {
    const hitId = pickStrokeForPointer(event, this.viewport, this.doc, this.strokeRenderer);
    return hitId ? this.doc.getStroke(hitId)?.partId : undefined;
  }

  // --- creation ---

  private createJoint(parentPartId: string, childPartId: string): void {
    const joints = this.doc.allJoints();
    if (partsInSubtree(joints, childPartId).has(parentPartId)) {
      alert("That connection would create a loop in the part hierarchy.");
      return;
    }
    this.ensureRestPose();

    const childCenter = this.restCentroid(childPartId);
    if (!childCenter) return;
    // a predictable world direction to start from; the user aims it (R) or
    // picks another world axis from the toolbar
    const axis: Vec3 = { x: 1, y: 0, z: 0 };

    const joint: Joint = {
      id: crypto.randomUUID(),
      name: `Joint ${this.doc.allJoints().length + 1}`,
      parentPartId,
      childPartId,
      pivot: childCenter,
      axis,
      dofs: lockedDofs(),
    };
    const replaced = joints.find((j) => j.childPartId === childPartId);
    this.undo.push(addJointCommand(this.doc, joint, replaced));
    this.selectJoint(joint.id);
  }

  /** A part's centroid at rest (explode offsets subtracted). */
  private restCentroid(partId: string): Vec3 | undefined {
    const strokes = this.doc.strokesInPart(partId);
    if (strokes.length === 0) return undefined;
    const c = { x: 0, y: 0, z: 0 };
    for (const s of strokes) {
      c.x += s.transform.position.x;
      c.y += s.transform.position.y;
      c.z += s.transform.position.z;
    }
    const offset = this.doc.getPart(partId)?.explodeOffset ?? { x: 0, y: 0, z: 0 };
    return {
      x: c.x / strokes.length - offset.x,
      y: c.y / strokes.length - offset.y,
      z: c.z / strokes.length - offset.z,
    };
  }

  // --- highlights ---

  private setHighlights(on: boolean): void {
    const joint = this.jointId ? this.doc.getJoint(this.jointId) : undefined;
    if (!joint) return;
    this.highlightPart(joint.parentPartId, on, "part");
    this.highlightPart(joint.childPartId, on, "jointChild");
  }

  private highlightPart(
    partId: string,
    on: boolean,
    kind: "part" | "jointChild",
  ): void {
    for (const stroke of this.doc.strokesInPart(partId)) {
      this.strokeRenderer.setHighlight(stroke.id, on, kind);
    }
  }

  // --- gizmo ---

  private rebuildGizmo(): void {
    this.destroyGizmo();
    this.buildGizmo();
  }

  private buildGizmo(): void {
    const joint = this.jointId ? this.doc.getJoint(this.jointId) : undefined;
    if (!joint) return;

    this.proxy = new THREE.Group();
    // while exploded, show the axis where the child currently sits
    const offset = this.doc.getPart(joint.childPartId)?.explodeOffset ?? {
      x: 0,
      y: 0,
      z: 0,
    };
    this.proxy.position.set(
      joint.pivot.x + offset.x,
      joint.pivot.y + offset.y,
      joint.pivot.z + offset.z,
    );
    this.proxy.quaternion.copy(
      posedJointFrame(joint, { x: 0, y: 0, z: 0, w: 1 }),
    );
    // the axis arrow and pivot keep a fixed size on screen (same guide as
    // the Articulate tool), however big the part or close the camera. Touch
    // rigging shows the sketch plane instead
    if (!this.planeRigging) {
      this.axisGuide = new JointAxisGuide(
        this.viewport.camera,
        this.viewport.renderer.domElement,
      );
      this.proxy.add(this.axisGuide);
    }
    // armed: show the motion being demonstrated (the circle it turns along,
    // or the line it slides on), as the gizmo ring used to
    if (this.armedDof) {
      this.proxy.add(
        new MotionGuide(this.armedDof, this.viewport.camera, this.viewport.renderer.domElement),
      );
    }
    this.viewport.scene.add(this.proxy);

    this.rangeGroup = new THREE.Group();
    this.rangeGroup.position.copy(this.proxy.position);
    this.rangeGroup.quaternion.copy(this.proxy.quaternion);
    this.viewport.scene.add(this.rangeGroup);
    // anchor the range fills where the part sits at rest. Gizmos are only
    // (re)built at rest — never mid-demonstration — so this is the true
    // zero of the motion, and it stays put while the part moves
    this.restDirection = this.partDirection(joint);
    this.refreshRangeVisuals();

    // while demonstrating, the part itself is dragged — no gizmo; touch
    // rigging places the joint with the plane — no gizmo either
    if (this.armedDof !== null || this.planeRigging) {
      this.viewport.invalidate();
      return;
    }

    this.controls = new TransformControls(
      this.viewport.camera,
      this.viewport.renderer.domElement,
    );
    this.controls.setSize(0.6);
    // placing the axis: T moves the pivot along world axes, R aims the
    // direction in the joint's own frame
    this.controls.setSpace(this.pivotMode === "translate" ? "world" : "local");
    this.controls.setMode(this.pivotMode);
    if (this.pivotMode === "rotate") {
      this.controls.showX = false; // roll about the axis is meaningless
    }
    this.applySnap(this.controls);
    this.controls.addEventListener("change", () => this.viewport.invalidate());
    this.controls.addEventListener("objectChange", () => this.onGizmoChange());
    this.controls.addEventListener("dragging-changed", (event) => {
      if (event.value) {
        this.onDragStart();
      } else {
        this.onDragEnd();
      }
    });
    this.viewport.scene.add(this.controls.getHelper());
    this.controls.attach(this.proxy);
    this.viewport.invalidate();
  }

  private applySnap(controls: TransformControls): void {
    const snap = SNAP_LEVELS[this.snap];
    controls.setTranslationSnap(snap?.translate ?? null);
    controls.setRotationSnap(snap?.rotate ?? null);
  }

  private destroyGizmo(): void {
    if (this.controls) {
      this.controls.detach();
      this.viewport.scene.remove(this.controls.getHelper());
      this.controls.dispose();
      this.controls = undefined;
    }
    this.axisGuide?.dispose();
    this.axisGuide = undefined;
    if (this.proxy) {
      this.viewport.scene.remove(this.proxy);
      this.proxy.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose();
          (object.material as THREE.Material).dispose();
        }
      });
      this.proxy = undefined;
    }
    if (this.rangeGroup) {
      this.clearRangeVisuals();
      this.viewport.scene.remove(this.rangeGroup);
      this.rangeGroup = undefined;
    }
  }

  private clearRangeVisuals(): void {
    if (!this.rangeGroup) return;
    for (const child of [...this.rangeGroup.children]) {
      this.rangeGroup.remove(child);
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        (child.material as THREE.Material).dispose();
      }
    }
  }

  /** Rebuild the range fills: while a DoF is armed only that DoF shows
   *  (touch rigging: the DoFs being demonstrated); `preview` overrides
   *  stored ranges mid-demonstration. Otherwise every unlocked DoF's
   *  committed range shows. */
  private refreshRangeVisuals(preview?: Partial<Record<JointDofName, [number, number]>>): void {
    const joint = this.jointId ? this.doc.getJoint(this.jointId) : undefined;
    if (!this.rangeGroup || !joint) return;
    this.clearRangeVisuals();
    const length = this.axisLength(joint);
    const dofs = this.rig?.dofs ?? (this.armedDof ? [this.armedDof] : JOINT_DOF_NAMES);
    for (const dof of dofs) {
      const range = preview?.[dof] ?? joint.dofs[dof].range;
      const mesh = dofRangeVisual(dof, range, length, this.restDirection);
      if (mesh) this.rangeGroup.add(mesh);
    }
    this.viewport.invalidate();
  }

  /** Where the child part sits relative to the pivot, in the joint frame
   *  (X = axis, Y = U, Z = V) at rest — the range fills start from here so
   *  they sweep from the part, not from an arbitrary reference direction. */
  private partDirection(joint: Joint): THREE.Vector3 {
    const centroid = this.restCentroid(joint.childPartId);
    if (!centroid) return new THREE.Vector3(0, 1, 0);
    const offset = new THREE.Vector3(
      centroid.x - joint.pivot.x,
      centroid.y - joint.pivot.y,
      centroid.z - joint.pivot.z,
    );
    const frame = posedJointFrame(joint, { x: 0, y: 0, z: 0, w: 1 });
    return offset.applyQuaternion(frame.invert());
  }

  /** Radius for the range fills and motion guide, from the child part's
   *  own size — independent of where the pivot is, so moving the pivot
   *  away never inflates them. */
  private axisLength(joint: Joint): number {
    const radius = strokesRadius(this.doc.strokesInPart(joint.childPartId));
    return Math.min(Math.max(radius * 0.9, 0.3), 3);
  }

  // --- dragging (axis placement or range demonstration) ---

  private onDragStart(): void {
    if (!this.proxy) return;
    this.dragging = true;
    this.dragStartQuat.copy(this.proxy.quaternion);
    this.dragStartPos.copy(this.proxy.position);
  }

  private onGizmoChange(): void {
    if (!this.dragging || !this.proxy || this.armedDof) return;
    // axis placement commits at release; the range fills ride along
    if (this.rangeGroup) {
      this.rangeGroup.position.copy(this.proxy.position);
      this.rangeGroup.quaternion.copy(this.proxy.quaternion);
    }
  }

  // --- range demonstration: drag the part through its motion ---

  private beginDemo(event: PointerEvent): void {
    const joint = this.jointId ? this.doc.getJoint(this.jointId) : undefined;
    const dof = this.armedDof;
    if (!joint || !dof) return;
    const { ray, px, size } = this.cursor(event);

    const pivot = new THREE.Vector3(joint.pivot.x, joint.pivot.y, joint.pivot.z);
    const frame = posedJointFrame(joint, { x: 0, y: 0, z: 0, w: 1 });
    // the joint frame's X is the axis, Y/Z the swing U/V directions
    const local =
      dof === "swingU"
        ? new THREE.Vector3(0, 1, 0)
        : dof === "swingV"
          ? new THREE.Vector3(0, 0, 1)
          : new THREE.Vector3(1, 0, 0);
    const axis = local.applyQuaternion(frame);
    this.demo = new DofDrag(
      dof === "translation" ? "translate" : "rotate",
      pivot,
      axis,
      this.viewport.camera,
      size,
    );
    this.demo.begin(ray, px);
    this.viewport.renderer.domElement.setPointerCapture?.(event.pointerId);

    this.dragging = true;
    this.captureBaseline(joint);
  }

  private updateDemo(event: PointerEvent): void {
    const joint = this.jointId ? this.doc.getJoint(this.jointId) : undefined;
    if (!this.demo || !joint || !this.armedDof) return;
    const { ray, px } = this.cursor(event);
    const raw = this.demo.update(ray, px);
    this.sessionMin = Math.min(this.sessionMin, raw);
    this.sessionMax = Math.max(this.sessionMax, raw);
    this.refreshRangeVisuals({ [this.armedDof]: this.sessionRange() });
    this.applyDemoValues(joint, { [this.armedDof]: raw });
  }

  /** The range this demonstration session would commit right now. */
  private sessionRange(min = this.sessionMin, max = this.sessionMax): [number, number] {
    if (this.mirror) {
      const extreme = Math.max(-min, max);
      return [-extreme, extreme];
    }
    return [Math.min(0, min), Math.max(0, max)];
  }

  /** Move the child subtree live during a demonstration (unclamped). */
  private applyDemoValues(joint: Joint, values: DofValues): void {
    const joints = this.doc.allJoints();
    // the baseline transforms were captured at rest (the tool guarantees
    // it), so measure from all-zero values — never from the joint's current
    // value, which this method itself overwrites every frame
    const before: JointValues = atRest;
    const after: JointValues = (j, d) => (j.id === joint.id ? (values[d] ?? 0) : 0);
    const baseDeltas = computePartDeltas(joints, before);
    const nowDeltas = computePartDeltas(joints, after);
    for (const [strokeId, transform] of this.baselineTransforms) {
      const stroke = this.doc.getStroke(strokeId);
      if (!stroke?.partId) continue;
      const base = baseDeltas.get(stroke.partId) ?? identityRigid();
      const current = nowDeltas.get(stroke.partId) ?? identityRigid();
      const patch = rigidMultiply(current, rigidInvert(base));
      this.doc.setStrokeTransform(strokeId, applyRigidToTransform(patch, transform));
    }
    for (const [dof, value] of Object.entries(values) as [JointDofName, number][]) {
      this.doc.setJointValue(joint.id, dof, value);
    }
  }

  /** Capture the child subtree's rest transforms for a demonstration. */
  private captureBaseline(joint: Joint): void {
    this.baselineTransforms.clear();
    for (const partId of partsInSubtree(this.doc.allJoints(), joint.childPartId)) {
      for (const stroke of this.doc.strokesInPart(partId)) {
        this.baselineTransforms.set(stroke.id, cloneTransform(stroke.transform));
      }
    }
  }

  /** Put the demonstrated subtree back at rest. */
  private restoreBaseline(joint: Joint, dofs: JointDofName[]): void {
    for (const [strokeId, transform] of this.baselineTransforms) {
      if (this.doc.getStroke(strokeId)) this.doc.setStrokeTransform(strokeId, transform);
    }
    for (const dof of dofs) this.doc.setJointValue(joint.id, dof, 0);
    this.baselineTransforms.clear();
  }

  // --- touch rigging with the sketch plane (driven by TouchRigTool) ---

  /** Demonstration with the plane: the DoFs shown and their extremes over
   *  every drag of one handle hold. */
  private rig?: {
    dofs: JointDofName[];
    pivot: Vec3;
    axis: Vec3;
    min: DofValues;
    max: DofValues;
  };
  private rigDrag?: { values(fingersPx: THREE.Vector2[]): DofValues };

  /**
   * Start demonstrating `dofs` of joint `jointId` in the frame the sketch
   * plane gives (`pivot`, `axis`); the same joint, DoFs and frame as the
   * running demonstration continue it. Starting places the joint there and
   * locks every other DoF (one undo step: the paper's joint type is
   * inferred from the handle). Each drag then works like the desktop
   * demonstration (`rigDragBegin` … `rigDragEnd`).
   */
  rigBegin(jointId: string, pivot: Vec3, axis: Vec3, dofs: JointDofName[]): void {
    const current = this.rig;
    if (
      current &&
      this.jointId === jointId &&
      current.dofs.join() === dofs.join() &&
      close(current.pivot, pivot) &&
      close(current.axis, axis)
    ) {
      return;
    }
    this.rigEnd();
    if (!this.doc.getJoint(jointId) || this.doc.exploded) return;
    if (this.jointId !== jointId) this.selectJoint(jointId);
    else this.ensureRestPose();
    const joint = this.doc.getJoint(jointId)!;
    const after = cloneJoint(joint);
    after.pivot = { ...pivot };
    after.axis = { ...axis };
    after.dofs = lockedDofs();
    this.undo.push(updateJointCommand(this.doc, cloneJoint(joint), after, "Place joint on plane"));
    this.rig = { dofs: [...dofs], pivot: { ...pivot }, axis: { ...axis }, min: {}, max: {} };
    this.armedDof = dofs.length === 1 ? dofs[0] : null;
    this.rebuildGizmo();
    this.notify();
  }

  /**
   * One drag of the demonstration, from the fingers' positions now. A hinge
   * or a ball keeps the grabbed point `grab` under the finger
   * (`FollowRotateDrag`, `BallDrag`); a slider follows the fingers along the
   * axis (`DofDrag`, as on the desktop).
   */
  rigDragBegin(fingersPx: THREE.Vector2[], grab?: THREE.Vector3): void {
    const joint = this.jointId ? this.doc.getJoint(this.jointId) : undefined;
    const rig = this.rig;
    if (!joint || !rig || fingersPx.length === 0) return;
    this.rigDragEnd();
    this.viewport.camera.updateMatrixWorld();
    const rect = this.viewport.renderer.domElement.getBoundingClientRect();
    const size = new THREE.Vector2(rect.width, rect.height);
    const view = { camera: this.viewport.camera, size };
    const pivot = new THREE.Vector3(joint.pivot.x, joint.pivot.y, joint.pivot.z);
    const axis = new THREE.Vector3(joint.axis.x, joint.axis.y, joint.axis.z).normalize();
    const at = (fingers: THREE.Vector2[]) =>
      fingers.length >= 2 ? fingers[0].clone().add(fingers[1]).multiplyScalar(0.5) : fingers[0].clone();
    const rayOf = (px: THREE.Vector2) => {
      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(
        new THREE.Vector2((px.x / size.x) * 2 - 1, -(px.y / size.y) * 2 + 1),
        this.viewport.camera,
      );
      return raycaster.ray;
    };

    const follow =
      rig.dofs.length === 1 && rig.dofs[0] !== "translation" && grab
        ? new FollowRotateDrag(pivot, axis, grab, view)
        : undefined;
    if (follow?.usable) {
      // a hinge: the grabbed point stays under the finger
      const dof = rig.dofs[0];
      this.rigDrag = { values: (fingers) => ({ [dof]: follow.update(fingers[0]) }) };
    } else if (rig.dofs.length === 1) {
      const dof = rig.dofs[0];
      const drag = new DofDrag(
        dof === "translation" ? "translate" : "rotate",
        pivot,
        axis,
        this.viewport.camera,
        size,
      );
      const start = at(fingersPx);
      drag.begin(rayOf(start), start);
      this.rigDrag = {
        values: (fingers) => {
          const px = at(fingers);
          return { [dof]: drag.update(rayOf(px), px) };
        },
      };
    } else {
      const ball = new BallDrag(pivot, grab ?? this.restCentroidVector(joint) ?? pivot, axis, view);
      this.rigDrag = { values: (fingers) => ball.values(fingers[0]) };
    }
    this.dragging = true;
    this.captureBaseline(joint);
  }

  rigDragUpdate(fingersPx: THREE.Vector2[]): void {
    const joint = this.jointId ? this.doc.getJoint(this.jointId) : undefined;
    const rig = this.rig;
    if (!joint || !rig || !this.rigDrag || fingersPx.length === 0) return;
    const values = this.rigDrag.values(fingersPx);
    const preview: Partial<Record<JointDofName, [number, number]>> = {};
    for (const dof of rig.dofs) {
      const value = values[dof] ?? 0;
      rig.min[dof] = Math.min(rig.min[dof] ?? 0, value);
      rig.max[dof] = Math.max(rig.max[dof] ?? 0, value);
      preview[dof] = this.sessionRange(rig.min[dof], rig.max[dof]);
    }
    this.refreshRangeVisuals(preview);
    this.applyDemoValues(joint, values);
  }

  /** The drag lifted: the part snaps back to rest and the ranges shown so
   *  far are committed (one undo step), as on the desktop. */
  rigDragEnd(): void {
    if (!this.rigDrag) return;
    this.rigDrag = undefined;
    this.dragging = false;
    const joint = this.jointId ? this.doc.getJoint(this.jointId) : undefined;
    const rig = this.rig;
    if (!joint || !rig) return;
    this.restoreBaseline(joint, rig.dofs);
    const before = cloneJoint(joint);
    const after = cloneJoint(joint);
    let changed = false;
    for (const dof of rig.dofs) {
      const range = this.sessionRange(rig.min[dof] ?? 0, rig.max[dof] ?? 0);
      after.dofs[dof].range = range;
      changed ||= range[0] !== before.dofs[dof].range[0] || range[1] !== before.dofs[dof].range[1];
    }
    if (changed) this.undo.push(updateJointCommand(this.doc, before, after, "Set joint range"));
    this.refreshRangeVisuals();
  }

  /** The handle was let go: the demonstration is over. True if it set a
   *  range. */
  rigEnd(): boolean {
    this.rigDragEnd();
    const rig = this.rig;
    if (!rig) return false;
    this.rig = undefined;
    this.armedDof = null;
    this.rebuildGizmo();
    this.notify();
    return rig.dofs.some((dof) => (rig.min[dof] ?? 0) < 0 || (rig.max[dof] ?? 0) > 0);
  }

  private restCentroidVector(joint: Joint): THREE.Vector3 | undefined {
    const c = this.restCentroid(joint.childPartId);
    return c && new THREE.Vector3(c.x, c.y, c.z);
  }

  private onDragEnd(): void {
    if (!this.dragging) return;
    this.dragging = false;
    const joint = this.jointId ? this.doc.getJoint(this.jointId) : undefined;
    if (!joint || !this.proxy) return;

    if (this.armedDof) {
      // snap the part back to rest and commit the demonstrated range
      this.restoreBaseline(joint, [this.armedDof]);

      const range = this.sessionRange();
      const before = cloneJoint(joint);
      const after = cloneJoint(joint);
      after.dofs[this.armedDof].range = range;
      if (
        before.dofs[this.armedDof].range[0] !== range[0] ||
        before.dofs[this.armedDof].range[1] !== range[1]
      ) {
        this.undo.push(updateJointCommand(this.doc, before, after, "Set joint range"));
      }
      this.rebuildGizmo();
      return;
    }

    // axis placement: read the proxy back into pivot + axis
    const offset = this.doc.getPart(joint.childPartId)?.explodeOffset ?? {
      x: 0,
      y: 0,
      z: 0,
    };
    const pivot: Vec3 = {
      x: this.proxy.position.x - offset.x,
      y: this.proxy.position.y - offset.y,
      z: this.proxy.position.z - offset.z,
    };
    const axisV = new THREE.Vector3(1, 0, 0)
      .applyQuaternion(this.proxy.quaternion)
      .normalize();
    const before = cloneJoint(joint);
    const after = cloneJoint(joint);
    after.pivot = pivot;
    after.axis = { x: axisV.x, y: axisV.y, z: axisV.z };
    const changed =
      Math.hypot(
        after.pivot.x - before.pivot.x,
        after.pivot.y - before.pivot.y,
        after.pivot.z - before.pivot.z,
      ) > 1e-9 ||
      Math.hypot(
        after.axis.x - before.axis.x,
        after.axis.y - before.axis.y,
        after.axis.z - before.axis.z,
      ) > 1e-9;
    if (changed) {
      this.undo.push(updateJointCommand(this.doc, before, after, "Place joint axis"));
    }
    // re-orthonormalize the proxy's basis (U/V are derived from the axis)
    this.rebuildGizmo();
  }
}

function close(a: Vec3, b: Vec3): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 1e-6;
}
