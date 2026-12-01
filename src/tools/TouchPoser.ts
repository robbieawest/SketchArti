import * as THREE from "three";
import type { SketchDocument } from "../core/SketchDocument";
import type { UndoStack } from "../core/undo";
import {
  articulateCommand,
  type JointValueChange,
  type StrokeTransformChange,
} from "../core/undo";
import {
  JOINT_DOF_NAMES,
  cloneTransform,
  dofUnlocked,
  type Joint,
  type JointDofName,
  type Transform,
  type Vec3,
} from "../core/types";
import {
  computePartDeltas,
  jointBasis,
  jointChainTo,
  poseFrom,
  solveIK,
  valuesOfPose,
  type JointPose,
} from "../core/articulation";
import {
  applyRigidToTransform,
  identityRigid,
  rigidApplyPoint,
  rigidInvert,
  rigidMultiply,
  rotateVec,
  type RigidTransform,
} from "../core/rigid";
import type { Viewport } from "../engine/Viewport";
import type { CanvasSurface } from "../engine/CanvasSurface";
import type { HoldTarget, SketchPlaneWidget } from "../engine/SketchPlaneWidget";
import type { HighlightKind, StrokeRenderer } from "../engine/StrokeRenderer";
import { collectPickables } from "../engine/picking";
import { pickStrokeAnchor } from "../engine/anchorPicking";
import { strokesRadius } from "../core/geometry";
import { PlaneManipulator, type HoldDrag } from "./PlaneManipulator";
import { FollowRotateDrag } from "./followDrag";
import { DofDrag } from "./dofDrag";
import { SlideDrag, axisDirection, hitPlane, planeNormal, rayAt, type GestureView } from "./planeGestures";
import { TapDetector, anchorTap, type AnchorTapResult } from "./anchorTap";

/** "manipulate": holds move the plane and taps anchor it, parts can't be
 *  touched; "pose": fingers pose parts, and a held plane handle constrains
 *  the pose (§3.6). */
export type PoseTouchMode = "manipulate" | "pose";

const ROTATIONAL: JointDofName[] = ["twist", "swingU", "swingV"];

interface Finger {
  px: THREE.Vector2;
  partId: string;
  /** The touched stroke point, world, when the finger landed. */
  grab: THREE.Vector3;
}

/** One finger turning or sliding one joint (FK). */
interface FkDrag {
  kind: "fk";
  finger: number;
  joint: Joint;
  dof: JointDofName;
  startValue: number;
  /** The grabbed point in the dragged part's rest space. */
  grabRest: Vec3;
  /** The part the finger is on (the grab rides on it). */
  partId: string;
  follow?: FollowRotateDrag;
  slide?: DofDrag;
  depth: number;
}

/** Fingers dragging a point of a part; the chain solves to follow it (IK). */
interface IkDrag {
  kind: "ik";
  fingers: number[];
  chain: Joint[];
  /** The grabbed point in the dragged part's rest space. */
  restPoint: Vec3;
  /** Target for the fingers now. */
  target: (fingersPx: THREE.Vector2[]) => THREE.Vector3 | undefined;
  /** Fingers' positions for `target` (plane-held drags track their own). */
  fingersPx?: THREE.Vector2[];
  /** Two-finger IK on a part: the part, and a re-anchor for when fingers
   *  lift or land again, so the grabbed point carries on without a jump. */
  partId?: string;
  rebase?: (fingersPx: THREE.Vector2[]) => void;
  /** A second point of the same part with its own target, so the IK also
   *  turns the part (two fingers on the bezel or centre). */
  second?: { restPoint: Vec3; target: (fingersPx: THREE.Vector2[]) => THREE.Vector3 | undefined };
}

/** A finger landing this close (CSS px) to the one left of a two-finger
 *  IK drag rejoins it, even off the part: dragging often lifts a finger. */
const IK_REJOIN_PX = 90;
/** Finger reach for posing (CSS px to a stroke's centre line); a little
 *  wider than the stroke pick (12 px). */
const POSE_REACH_PX = 22;

type Drag = FkDrag | IkDrag;

/**
 * Touch posing in the Posing tab (Lee, Kim & Bae 2022, §3.6, Fig. 14).
 * Every finger that lands on a part belongs to it (claimed through
 * `Viewport.addTouchInterceptor`; fingers on empty space still orbit/zoom):
 *
 * - one finger on a part turns (or slides) the joint that moves it, the
 *   grabbed point staying under the finger (`FollowRotateDrag`); several
 *   fingers on several parts pose them all at once (Fig. 14c). A finger
 *   held still keeps its part still, so holding an ancestor and dragging a
 *   descendant moves only the joints below the held part (Fig. 14a–b);
 * - a second finger on the same part solves every movable joint between it
 *   and the nearest held ancestor (or the root) so the grabbed point
 *   follows the two fingers (IK, Fig. 14d). It stays IK until the last of
 *   them lifts: one finger lifting carries on with the other, and a finger
 *   landing again nearby rejoins (dragging often lifts a finger);
 * - holding a sketch plane handle and dragging a part solves the chain to
 *   the root with the grabbed point constrained by the plane (§3.6; Fig.
 *   14e–f shows the bezel + 1 finger case):
 *   axis = rotates about it (1 finger) or translates along it (2); bezel =
 *   translates on the plane (2 fingers: and rotates); centre = orbits it
 *   (2 fingers: and spins) — see `constrainedMotion`.
 *
 * One touch session (first finger down → last up) is one undo step.
 * Posing needs a collapsed sketch.
 */
export class TouchPoser {
  /** Set while detached (the editor re-attaches on change). */
  mode: PoseTouchMode = "pose";
  onAnchorTap?: (result: AnchorTapResult) => void;
  /** A pose was committed: how many fingers / whether IK / plane used. */
  onPosed?: (detail: { fk: number; ik: boolean; plane: boolean }) => void;
  onRefused?: (reason: "exploded") => void;

  private readonly manipulator: PlaneManipulator;
  private readonly taps: TapDetector;
  private readonly fingers = new Map<number, Finger>();
  private drags: Drag[] = [];
  private session?: {
    values: JointPose;
    transforms: Map<string, Transform>;
    baseDeltas: Map<string, RigidTransform>;
    highlights: Map<string, HighlightKind | undefined>;
    fk: number;
    ik: boolean;
    plane: boolean;
  };
  private planeHoldDrags = 0;

  constructor(
    private readonly viewport: Viewport,
    private readonly surface: CanvasSurface,
    private readonly widget: SketchPlaneWidget,
    private readonly doc: SketchDocument,
    private readonly undo: UndoStack,
    private readonly strokeRenderer: StrokeRenderer,
  ) {
    this.manipulator = new PlaneManipulator(viewport, surface, widget);
    this.manipulator.enabled = () => widget.active;
    // in Pose mode a finger on a part poses it, even over a plane handle
    this.manipulator.yieldsTo = (px) => this.mode === "pose" && !!this.partAt(px);
    this.manipulator.dragOverride = (hold, landings, now) => this.planeDrag(hold, landings, now);
    this.manipulator.onTap = (event) => this.tapAnchor(event, false);
    this.taps = new TapDetector((event) => this.tapAnchor(event, true));
  }

  attach(): void {
    this.manipulator.attach();
    this.viewport.addTouchInterceptor(this.intercept, 1);
    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);
    window.addEventListener("pointercancel", this.onPointerUp);
    const dom = this.viewport.renderer.domElement;
    dom.addEventListener("pointerdown", this.onCanvasDown);
    dom.addEventListener("pointermove", this.onCanvasMove);
    dom.addEventListener("pointerup", this.onCanvasUp);
    dom.addEventListener("pointercancel", this.onCanvasCancel);
  }

  detach(): void {
    this.manipulator.detach();
    this.viewport.removeTouchInterceptor(this.intercept);
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerUp);
    const dom = this.viewport.renderer.domElement;
    dom.removeEventListener("pointerdown", this.onCanvasDown);
    dom.removeEventListener("pointermove", this.onCanvasMove);
    dom.removeEventListener("pointerup", this.onCanvasUp);
    dom.removeEventListener("pointercancel", this.onCanvasCancel);
    this.taps.reset();
    this.fingers.clear();
    this.drags = [];
    this.endSession();
  }

  // anchor taps (Move plane mode) arrive as ordinary canvas events
  private onCanvasDown = (event: PointerEvent): void => this.taps.pointerDown(event);
  private onCanvasMove = (event: PointerEvent): void => this.taps.pointerMove(event);
  private onCanvasUp = (event: PointerEvent): void => this.taps.pointerUp(event);
  private onCanvasCancel = (event: PointerEvent): void => this.taps.pointerUp(event, true);

  private tapAnchor(event: PointerEvent, add: boolean): void {
    if (this.mode !== "manipulate") return;
    const result = anchorTap(event, this.viewport, this.widget, this.doc, this.strokeRenderer, add);
    if (result) this.onAnchorTap?.(result);
  }

  // --- fingers on parts ---

  private intercept = (event: PointerEvent): boolean => {
    if (this.mode !== "pose") return false;
    const px = this.toCanvas(event);
    const hit = this.partAt(px);
    if (!hit) return false; // empty space: the camera's
    if (this.doc.exploded) {
      this.onRefused?.("exploded");
      return false;
    }
    this.fingers.set(event.pointerId, { px, partId: hit.partId, grab: hit.point });
    this.beginSession();
    this.highlightPart(hit.partId);

    // a finger landing again on a two-finger IK that lost one: rejoin it
    const rejoin = this.drags.find(
      (d): d is IkDrag =>
        d.kind === "ik" &&
        !!d.rebase &&
        d.fingers.length === 1 &&
        (d.partId === hit.partId ||
          (this.fingers.get(d.fingers[0])?.px.distanceTo(px) ?? Infinity) <= IK_REJOIN_PX),
    );
    if (rejoin) {
      rejoin.fingers.push(event.pointerId);
      rejoin.rebase!(this.fingerPositions(rejoin.fingers));
      return true;
    }

    // a second finger on a part another finger is on: IK between them
    const other = [...this.fingers.entries()].find(
      ([id, f]) => id !== event.pointerId && f.partId === hit.partId,
    );
    const otherDrag = other && this.drags.find((d) => d.kind === "fk" && d.finger === other[0]);
    if (other && otherDrag) {
      this.drags = this.drags.filter((d) => d !== otherDrag);
      const ik = this.startTwoFingerIk(other[0], event.pointerId);
      if (ik) this.drags.push(ik);
      return true;
    }
    const fk = this.startFk(event.pointerId);
    if (fk) this.drags.push(fk);
    return true;
  };

  private onPointerMove = (event: PointerEvent): void => {
    const finger = this.fingers.get(event.pointerId);
    if (!finger) return;
    finger.px = this.toCanvas(event);
    this.solve();
  };

  private onPointerUp = (event: PointerEvent): void => {
    if (!this.fingers.delete(event.pointerId)) return;
    const id = event.pointerId;
    this.drags = this.drags.filter((d) => {
      if (d.kind === "fk") return d.finger !== id;
      if (!d.fingers.includes(id)) return true;
      // a two-finger IK keeps going on the finger that's left (and takes a
      // finger back if one lands again); it ends with its last finger
      d.fingers = d.fingers.filter((f) => f !== id);
      if (d.fingers.length === 0) return false;
      d.rebase?.(this.fingerPositions(d.fingers));
      return true;
    });
    if (this.fingers.size === 0 && this.planeHoldDrags === 0) this.endSession();
  };

  private fingerPositions(ids: number[]): THREE.Vector2[] {
    return ids.map((f) => this.fingers.get(f)?.px).filter((p): p is THREE.Vector2 => !!p);
  }

  /** Joints at or above a part some other finger holds stay put: the held
   *  part mustn't move. */
  private heldParts(except: number): Set<string> {
    const held = new Set<string>();
    for (const [id, f] of this.fingers) if (id !== except) held.add(f.partId);
    return held;
  }

  /** The joint a finger on `partId` drives: the nearest movable one up the
   *  chain, but never one that would move a part another finger holds (an
   *  ancestor or the part itself; Fig. 14a). */
  private drivingJoint(partId: string, held: Set<string>): Joint | undefined {
    const chain = jointChainTo(this.doc.allJoints(), partId);
    for (let i = chain.length - 1; i >= 0; i--) {
      if (held.has(chain[i].childPartId)) return undefined;
      if (movable(chain[i])) return chain[i];
    }
    return undefined;
  }

  private startFk(fingerId: number): FkDrag | undefined {
    const finger = this.fingers.get(fingerId);
    if (!finger) return undefined;
    const joint = this.drivingJoint(finger.partId, this.heldParts(fingerId));
    if (!joint) return undefined; // a part held still
    const dof = ROTATIONAL.find((d) => dofUnlocked(joint.dofs[d])) ?? "translation";
    const deltas = computePartDeltas(this.doc.allJoints());
    const grabRest = rigidApplyPoint(
      rigidInvert(deltas.get(finger.partId) ?? identityRigid()),
      { x: finger.grab.x, y: finger.grab.y, z: finger.grab.z },
    );
    const { pivot, axis } = this.posedAxis(joint, dof, deltas);
    const view = this.view();
    const drag: FkDrag = {
      kind: "fk",
      finger: fingerId,
      joint,
      dof,
      startValue: joint.dofs[dof].value,
      grabRest,
      partId: finger.partId,
      depth: jointChainTo(this.doc.allJoints(), joint.childPartId).length,
    };
    if (dof === "translation") {
      drag.slide = new DofDrag("translate", pivot, axis, view.camera, view.size);
      drag.slide.begin(rayAt(finger.px, view), finger.px);
    } else {
      drag.follow = new FollowRotateDrag(pivot, axis, finger.grab.clone(), view);
      if (!drag.follow.usable) {
        drag.follow = undefined;
        drag.slide = new DofDrag("rotate", pivot, axis, view.camera, view.size);
        drag.slide.begin(rayAt(finger.px, view), finger.px);
      }
    }
    return drag;
  }

  private startTwoFingerIk(first: number, second: number): IkDrag | undefined {
    const a = this.fingers.get(first);
    const b = this.fingers.get(second);
    if (!a || !b) return undefined;
    const joints = this.doc.allJoints();
    const held = this.heldParts(first);
    held.delete(b.partId);
    const full = jointChainTo(joints, a.partId);
    // only joints below the nearest held ancestor
    let from = 0;
    full.forEach((j, i) => {
      if (held.has(j.childPartId)) from = i + 1;
    });
    const chain = full.slice(from).filter(movable);
    if (chain.length === 0) return undefined;
    const view = this.view();
    const grab = a.grab.clone();
    const facing = view.camera.getWorldDirection(new THREE.Vector3());
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(facing, grab);
    // the grabbed point follows the fingers' centroid (one or two fingers)
    const centroid = (f: THREE.Vector2[]) =>
      f.reduce((sum, p) => sum.add(p), new THREE.Vector2()).divideScalar(f.length);
    const onPlane = (f: THREE.Vector2[]) =>
      f.length ? rayAt(centroid(f), view).intersectPlane(plane, new THREE.Vector3()) ?? undefined : undefined;
    const start = onPlane([a.px, b.px]);
    let offset = start ? grab.clone().sub(start) : new THREE.Vector3();
    let last = grab.clone();
    const deltas = computePartDeltas(joints);
    this.session!.ik = true;
    return {
      kind: "ik",
      fingers: [first, second],
      chain,
      partId: a.partId,
      restPoint: rigidApplyPoint(rigidInvert(deltas.get(a.partId) ?? identityRigid()), {
        x: grab.x,
        y: grab.y,
        z: grab.z,
      }),
      target: (f) => {
        const p = onPlane(f);
        if (!p) return undefined;
        last = p.add(offset);
        return last.clone();
      },
      // fingers changed: keep the target where it is, follow from here
      rebase: (f) => {
        const p = onPlane(f);
        if (p) offset = last.clone().sub(p);
      },
    };
  }

  // --- a held plane handle constrains the pose (§3.6, Fig. 14e–f) ---

  private planeDrag(hold: HoldTarget, landings: THREE.Vector2[], now: THREE.Vector2[]): HoldDrag | undefined {
    if (this.mode === "manipulate") return undefined; // move the plane
    const idle: HoldDrag = { update: () => {}, end: () => {} };
    const hit = this.partAt(landings[0]);
    if (!hit) return idle;
    if (this.doc.exploded) {
      this.onRefused?.("exploded");
      return idle;
    }
    const joints = this.doc.allJoints();
    const chain = jointChainTo(joints, hit.partId).filter(movable);
    if (chain.length === 0) return idle;
    this.beginSession();
    this.highlightPart(hit.partId);
    this.session!.plane = true;

    const view = this.view();
    const mesh = {
      position: this.surface.mesh.position.clone(),
      quaternion: this.surface.mesh.quaternion.clone(),
    };
    const grab = hit.point.clone();
    const motion = this.constrainedMotion(hold, now, grab, mesh, view);
    const deltas = computePartDeltas(joints);
    const toRest = rigidInvert(deltas.get(hit.partId) ?? identityRigid());
    const rest = (p: THREE.Vector3) => rigidApplyPoint(toRest, { x: p.x, y: p.y, z: p.z });
    const drag: IkDrag = {
      kind: "ik",
      fingers: [],
      chain,
      restPoint: rest(grab),
      target: (f) => motion(f)?.(grab),
      fingersPx: now.map((p) => p.clone()),
    };
    // two fingers on the bezel or centre also turn the part: a second point
    // of it, beside the grab, pins the turn (the IK solves points only)
    if (now.length >= 2 && hold.kind !== "axis") {
      const side =
        hold.kind === "bezel"
          ? axisDirection(mesh.quaternion, 0)
          : new THREE.Vector3(1, 0, 0).applyQuaternion(view.camera.quaternion);
      const reach = Math.max(strokesRadius(this.doc.strokesInPart(hit.partId)) * 0.6, 0.05);
      const second = grab.clone().addScaledVector(side, reach);
      drag.second = { restPoint: rest(second), target: (f) => motion(f)?.(second) };
    }
    this.drags.push(drag);
    this.planeHoldDrags++;
    return {
      update: (fingers) => {
        drag.fingersPx = fingers.map((p) => p.clone());
        this.solve();
      },
      end: () => {
        this.drags = this.drags.filter((d) => d !== drag);
        this.planeHoldDrags--;
        if (this.fingers.size === 0 && this.planeHoldDrags === 0) this.endSession();
      },
    };
  }

  /**
   * How the dragged part moves for the fingers, constrained by the held
   * handle (§3.6), as a map from a point of the part to where it goes:
   *
   * | hold   | 1 finger                       | 2 fingers                         |
   * |--------|--------------------------------|-----------------------------------|
   * | axis   | rotates about the axis line    | translates along the axis         |
   * | bezel  | translates on the plane        | translates and rotates on it      |
   * | centre | orbits about the centre        | orbits and spins about the centre |
   *
   * Rotations with two fingers follow the fingers' turn on screen.
   */
  private constrainedMotion(
    hold: HoldTarget,
    start: THREE.Vector2[],
    grab: THREE.Vector3,
    plane: { position: THREE.Vector3; quaternion: THREE.Quaternion },
    view: GestureView,
  ): (fingers: THREE.Vector2[]) => ((p: THREE.Vector3) => THREE.Vector3) | undefined {
    const center = plane.position.clone();
    const two = start.length >= 2;
    const at = (f: THREE.Vector2[]) => (f.length >= 2 ? f[0].clone().add(f[1]).multiplyScalar(0.5) : f[0]);
    // the fingers' turn on screen since the start (counterclockwise +)
    const pairAngle = (f: THREE.Vector2[]) => Math.atan2(-(f[1].y - f[0].y), f[1].x - f[0].x);
    const startAngle = two ? pairAngle(start) : 0;
    const turned = (f: THREE.Vector2[]) => {
      if (!two || f.length < 2) return 0;
      let a = pairAngle(f) - startAngle;
      while (a > Math.PI) a -= 2 * Math.PI;
      while (a < -Math.PI) a += 2 * Math.PI;
      return a;
    };
    const cameraPos = new THREE.Vector3().setFromMatrixPosition(view.camera.matrixWorld);
    const toViewer = cameraPos.clone().sub(center).normalize();
    switch (hold.kind) {
      case "axis": {
        const axis = axisDirection(plane.quaternion, hold.axis);
        if (two) {
          const slide = new SlideDrag(axis, grab, start, view);
          return (f) => {
            const t = slide.distance(f);
            return (p) => p.clone().addScaledVector(axis, t);
          };
        }
        const follow = new FollowRotateDrag(center, axis, grab, view);
        return (f) => {
          const turn = new THREE.Quaternion().setFromAxisAngle(axis, follow.update(f[0]));
          return (p) => p.clone().sub(center).applyQuaternion(turn).add(center);
        };
      }
      case "bezel": {
        // translate parallel to the plane (through the grabbed point); with
        // two fingers also rotate about the plane normal, around the grab
        const normal = planeNormal(plane.quaternion);
        const parallel = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, grab);
        const from = hitPlane(at(start), parallel, view);
        const sign = normal.dot(toViewer) >= 0 ? 1 : -1;
        return (f) => {
          const to = hitPlane(at(f), parallel, view);
          if (!from || !to) return undefined;
          const move = to.sub(from);
          const turn = new THREE.Quaternion().setFromAxisAngle(normal, sign * turned(f));
          return (p) => p.clone().sub(grab).applyQuaternion(turn).add(grab).add(move);
        };
      }
      case "center": {
        // orbit on the sphere through the grab; with two fingers also spin
        // about the view axis through the centre
        const radius = Math.max(grab.distanceTo(center), 1e-3);
        const sphere = new THREE.Sphere(center, radius);
        const onSphere = (px: THREE.Vector2) => {
          const ray = rayAt(px, view);
          const p =
            ray.intersectSphere(sphere, new THREE.Vector3()) ??
            ray.closestPointToPoint(center, new THREE.Vector3());
          return p.sub(center).normalize();
        };
        const from = onSphere(at(start));
        return (f) => {
          const orbit = new THREE.Quaternion().setFromUnitVectors(from, onSphere(at(f)));
          const spin = new THREE.Quaternion().setFromAxisAngle(toViewer, turned(f));
          const turn = spin.multiply(orbit);
          return (p) => p.clone().sub(center).applyQuaternion(turn).add(center);
        };
      }
    }
  }

  // --- solving and applying ---

  private beginSession(): void {
    if (this.session) return;
    const joints = this.doc.allJoints();
    const transforms = new Map<string, Transform>();
    for (const stroke of this.doc.allStrokes()) {
      if (stroke.partId) transforms.set(stroke.id, cloneTransform(stroke.transform));
    }
    this.session = {
      values: poseFrom(joints),
      transforms,
      baseDeltas: computePartDeltas(joints),
      highlights: new Map(),
      fk: 0,
      ik: false,
      plane: false,
    };
  }

  /** Every drag's values for the fingers now, applied together: FK root
   *  first (a parent's turn carries its children's drags), then IK. */
  private solve(): void {
    const session = this.session;
    if (!session) return;
    const joints = this.doc.allJoints();
    const pose: JointPose = poseFrom(joints);
    const fks = this.drags.filter((d): d is FkDrag => d.kind === "fk").sort((a, b) => a.depth - b.depth);
    for (const d of fks) {
      const finger = this.fingers.get(d.finger);
      if (!finger) continue;
      const range = d.joint.dofs[d.dof].range;
      let value = d.startValue;
      if (d.follow) {
        // the joint as its parent carries it now, the grab at the start value
        const atStart = new Map(pose);
        atStart.set(d.joint.id, { ...pose.get(d.joint.id)!, [d.dof]: d.startValue });
        const deltas = computePartDeltas(joints, valuesOfPose(atStart));
        const { pivot, axis } = this.posedAxis(d.joint, d.dof, deltas);
        const g = rigidApplyPoint(deltas.get(d.partId) ?? identityRigid(), d.grabRest);
        d.follow.reframe(pivot, axis, new THREE.Vector3(g.x, g.y, g.z));
        value = d.startValue + d.follow.update(finger.px);
      } else if (d.slide) {
        const view = this.view();
        value = d.startValue + d.slide.update(rayAt(finger.px, view), finger.px);
      }
      pose.set(d.joint.id, {
        ...pose.get(d.joint.id)!,
        [d.dof]: Math.min(Math.max(value, range[0]), range[1]),
      });
    }
    for (const d of this.drags) {
      if (d.kind !== "ik") continue;
      const fingersPx = d.fingersPx ?? d.fingers.map((id) => this.fingers.get(id)?.px).filter((p) => p);
      if (fingersPx.length === 0) continue;
      const target = d.target(fingersPx as THREE.Vector2[]);
      if (!target) continue;
      const secondTarget = d.second?.target(fingersPx as THREE.Vector2[]);
      // with a second point, alternate between the two so both settle
      const rounds = secondTarget ? 4 : 1;
      for (let i = 0; i < rounds; i++) {
        for (const [id, v] of solveIK(joints, d.chain, pose, d.restPoint, vec3(target))) pose.set(id, v);
        if (secondTarget && d.second) {
          for (const [id, v] of solveIK(joints, d.chain, pose, d.second.restPoint, vec3(secondTarget))) {
            pose.set(id, v);
          }
        }
      }
    }
    this.apply(pose);
  }

  private apply(pose: JointPose): void {
    const session = this.session!;
    const joints = this.doc.allJoints();
    const now = computePartDeltas(joints, valuesOfPose(pose));
    for (const [strokeId, transform] of session.transforms) {
      const stroke = this.doc.getStroke(strokeId);
      if (!stroke?.partId) continue;
      const base = session.baseDeltas.get(stroke.partId) ?? identityRigid();
      const current = now.get(stroke.partId) ?? identityRigid();
      this.doc.setStrokeTransform(
        strokeId,
        applyRigidToTransform(rigidMultiply(current, rigidInvert(base)), transform),
      );
    }
    for (const [jointId, v] of pose) {
      const joint = this.doc.getJoint(jointId);
      if (!joint) continue;
      for (const dof of JOINT_DOF_NAMES) {
        if (joint.dofs[dof].value !== v[dof]) this.doc.setJointValue(jointId, dof, v[dof]);
      }
    }
    session.fk = Math.max(session.fk, this.drags.filter((d) => d.kind === "fk").length);
    this.viewport.invalidate();
  }

  /** The last finger lifted: one undo step for the whole touch. */
  private endSession(): void {
    const session = this.session;
    this.session = undefined;
    this.drags = [];
    if (!session) return;
    for (const [id, kind] of session.highlights) {
      if (kind) this.strokeRenderer.setHighlight(id, true, kind);
      else this.strokeRenderer.setHighlight(id, false);
    }
    const jointChanges: JointValueChange[] = [];
    for (const [jointId, before] of session.values) {
      const joint = this.doc.getJoint(jointId);
      if (!joint) continue;
      for (const dof of JOINT_DOF_NAMES) {
        if (joint.dofs[dof].value !== before[dof]) {
          jointChanges.push({ jointId, dof, before: before[dof], after: joint.dofs[dof].value });
        }
      }
    }
    if (jointChanges.length === 0) {
      this.viewport.invalidate();
      return;
    }
    const strokeChanges: StrokeTransformChange[] = [];
    for (const [id, before] of session.transforms) {
      const stroke = this.doc.getStroke(id);
      if (stroke) strokeChanges.push({ id, before, after: cloneTransform(stroke.transform) });
    }
    this.undo.push(articulateCommand(this.doc, "Pose (touch)", jointChanges, strokeChanges));
    this.onPosed?.({ fk: session.fk, ik: session.ik, plane: session.plane });
  }

  private highlightPart(partId: string): void {
    const session = this.session;
    if (!session) return;
    for (const stroke of this.doc.strokesInPart(partId)) {
      if (!session.highlights.has(stroke.id)) {
        session.highlights.set(stroke.id, this.strokeRenderer.highlightOf(stroke.id));
      }
      this.strokeRenderer.setHighlight(stroke.id, true, "part");
    }
    this.viewport.invalidate();
  }

  /** A joint's DoF axis and pivot as its parent carries them (`deltas`). */
  private posedAxis(
    joint: Joint,
    dof: JointDofName,
    deltas: Map<string, RigidTransform>,
  ): { pivot: THREE.Vector3; axis: THREE.Vector3 } {
    const parent = deltas.get(joint.parentPartId) ?? identityRigid();
    const p = rigidApplyPoint(parent, joint.pivot);
    const { u, v } = jointBasis(joint.axis);
    const rest = dof === "swingU" ? u : dof === "swingV" ? v : joint.axis;
    const a = rotateVec(parent.q, rest);
    return { pivot: new THREE.Vector3(p.x, p.y, p.z), axis: new THREE.Vector3(a.x, a.y, a.z).normalize() };
  }

  private partAt(px: THREE.Vector2): { partId: string; point: THREE.Vector3 } | undefined {
    const view = this.view();
    const hit = pickStrokeAnchor(
      px,
      view.size,
      view.camera,
      // parts only: a loose stroke nearer the finger mustn't hide one
      collectPickables(this.viewport, this.doc, this.strokeRenderer).filter(
        (s) => this.doc.getStroke(s.id)?.partId !== undefined,
      ),
      POSE_REACH_PX,
    );
    const partId = hit?.strokeId ? this.doc.getStroke(hit.strokeId)?.partId : undefined;
    return partId && hit ? { partId, point: new THREE.Vector3(hit.point.x, hit.point.y, hit.point.z) } : undefined;
  }

  private view(): GestureView {
    this.viewport.camera.updateMatrixWorld();
    const rect = this.viewport.renderer.domElement.getBoundingClientRect();
    return { camera: this.viewport.camera, size: new THREE.Vector2(rect.width, rect.height) };
  }

  private toCanvas(event: PointerEvent): THREE.Vector2 {
    const rect = this.viewport.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(event.clientX - rect.left, event.clientY - rect.top);
  }
}

function movable(joint: Joint): boolean {
  return JOINT_DOF_NAMES.some((d) => dofUnlocked(joint.dofs[d]));
}

function vec3(v: THREE.Vector3): Vec3 {
  return { x: v.x, y: v.y, z: v.z };
}
