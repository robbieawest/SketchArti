import * as THREE from "three";
import type { SketchDocument } from "../core/SketchDocument";
import type { UndoStack } from "../core/undo";
import { resetArticulationCommand, updateJointCommand } from "../core/undo";
import { atRest, computePartDeltas, partsInSubtree } from "../core/articulation";
import {
  applyRigidToTransform,
  identityRigid,
  rigidInvert,
  rigidMultiply,
} from "../core/rigid";
import {
  JOINT_DOF_NAMES,
  cloneJoint,
  cloneTransform,
  jointPosed,
  lockedDofs,
  type Joint,
  type Transform,
} from "../core/types";
import type { Viewport } from "../engine/Viewport";
import type { CanvasSurface } from "../engine/CanvasSurface";
import type { HoldTarget, SketchPlaneWidget } from "../engine/SketchPlaneWidget";
import type { StrokeRenderer } from "../engine/StrokeRenderer";
import { MARK_TOLERANCE_PX, pickStrokeOnScreen } from "../engine/picking";
import { PlaneManipulator, type HoldDrag } from "./PlaneManipulator";
import { RigSession, rigKindFor, type DofValues, type RigKind } from "./rigDemo";

/** Why a rigging drag did nothing (for a hint). */
export type RigRefusal = "exploded" | "no-parent" | "curved-slider";

/**
 * Touch rigging in the Joint tab (paper §3.5; TOUCH_MODE.md): hold a sketch
 * plane handle, then drag a part, as often as you like. The part moves live
 * and snaps back each time the finger lifts; letting go of the handle turns
 * the demonstration into the joint that drives that part (type and frame
 * from the handle and the plane, range from the drags) in one undo step.
 * Dragging empty space instead still moves the plane.
 *
 * The part needs a parent already (connect them with the Joint tool's drag
 * from parent part to child part).
 */
export class TouchRigTool {
  private readonly manipulator: PlaneManipulator;
  private session?: {
    rig: RigSession;
    joint: Joint;
    /** Transforms of the child's whole subtree at rest. */
    baseline: Map<string, Transform>;
  };

  onRigged?: (kind: RigKind, jointId: string) => void;
  onRefused?: (reason: RigRefusal) => void;

  constructor(
    private readonly viewport: Viewport,
    private readonly surface: CanvasSurface,
    widget: SketchPlaneWidget,
    private readonly doc: SketchDocument,
    private readonly undo: UndoStack,
    private readonly strokeRenderer: StrokeRenderer,
  ) {
    this.manipulator = new PlaneManipulator(viewport, surface, widget);
    this.manipulator.enabled = () => widget.active;
    this.manipulator.dragOverride = (hold, landings, now) => this.rigDrag(hold, landings, now);
    this.manipulator.onHoldEnd = () => this.commit();
  }

  attach(): void {
    this.manipulator.attach();
  }

  detach(): void {
    this.manipulator.detach(); // ends any hold, which commits
  }

  private rigDrag(
    hold: HoldTarget,
    landings: THREE.Vector2[],
    now: THREE.Vector2[],
  ): HoldDrag | undefined {
    const strokeId = pickStrokeOnScreen(
      landings[0],
      this.viewport,
      this.doc,
      this.strokeRenderer,
      MARK_TOLERANCE_PX.touch,
    );
    const partId = strokeId ? this.doc.getStroke(strokeId)?.partId : undefined;
    if (!partId) return undefined; // not on a part: move the plane

    // from here on the drag is about the part; refusals do nothing at all
    const idle: HoldDrag = { update: () => {}, end: () => {} };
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

    if (!this.session || this.session.joint.id !== driver.id || this.session.rig.kind !== kind) {
      this.commit(); // a different joint or type: keep what was shown so far
      this.startSession(driver, kind, hold);
    }
    const session = this.session!;
    this.viewport.camera.updateMatrixWorld();
    const rect = this.viewport.renderer.domElement.getBoundingClientRect();
    const drag = session.rig.beginDrag(now, {
      camera: this.viewport.camera,
      size: new THREE.Vector2(rect.width, rect.height),
    });
    return {
      update: (fingers) => this.show(drag.update(fingers)),
      end: () => this.show({}), // snap back to rest
    };
  }

  private startSession(joint: Joint, kind: RigKind, hold: HoldTarget): void {
    // rigging works at the rest pose, like the Joint tool
    if (this.doc.allJoints().some(jointPosed)) {
      this.undo.push(resetArticulationCommand(this.doc));
    }
    const mesh = this.surface.mesh;
    const rig = new RigSession(
      kind,
      { position: mesh.position.clone(), quaternion: mesh.quaternion.clone() },
      hold,
    );
    const baseline = new Map<string, Transform>();
    for (const partId of partsInSubtree(this.doc.allJoints(), joint.childPartId)) {
      for (const stroke of this.doc.strokesInPart(partId)) {
        baseline.set(stroke.id, cloneTransform(stroke.transform));
      }
    }
    this.session = { rig, joint: cloneJoint(joint), baseline };
  }

  /** Move the child subtree as the demonstrated joint would at `values`
   *  (`{}` = rest). The stored joint isn't touched until commit. */
  private show(values: DofValues): void {
    const session = this.session;
    if (!session) return;
    const axis = session.rig.jointAxis;
    const trial: Joint = {
      ...cloneJoint(session.joint),
      pivot: { x: session.rig.pivot.x, y: session.rig.pivot.y, z: session.rig.pivot.z },
      ...(axis && { axis: { x: axis.x, y: axis.y, z: axis.z } }),
    };
    const joints = this.doc.allJoints().map((j) => (j.id === trial.id ? trial : j));
    const deltas = computePartDeltas(joints, (j, dof) =>
      j.id === trial.id ? (values[dof] ?? 0) : 0,
    );
    const rest = computePartDeltas(joints, atRest);
    for (const [strokeId, transform] of session.baseline) {
      const stroke = this.doc.getStroke(strokeId);
      if (!stroke?.partId) continue;
      const patch = rigidMultiply(
        deltas.get(stroke.partId) ?? identityRigid(),
        rigidInvert(rest.get(stroke.partId) ?? identityRigid()),
      );
      this.doc.setStrokeTransform(strokeId, applyRigidToTransform(patch, transform));
    }
    this.viewport.invalidate();
  }

  /** Turn the session's demonstration into the joint (one undo step). */
  private commit(): void {
    const session = this.session;
    this.session = undefined;
    if (!session) return;
    // the part is already back at rest (each drag's end snaps it back)
    const result = session.rig.result();
    const current = this.doc.getJoint(session.joint.id);
    if (!result || !current) return;
    const after = cloneJoint(current);
    after.pivot = result.pivot;
    after.axis = result.axis;
    after.dofs = lockedDofs();
    for (const dof of JOINT_DOF_NAMES) {
      const range = result.ranges[dof];
      if (range) after.dofs[dof].range = [...range];
    }
    this.undo.push(updateJointCommand(this.doc, cloneJoint(current), after, "Rig joint"));
    this.onRigged?.(session.rig.kind, current.id);
  }
}
