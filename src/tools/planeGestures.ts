import * as THREE from "three";
import { DofDrag } from "./dofDrag";
import type { AxisIndex, HoldTarget } from "../engine/SketchPlaneWidget";

export type { AxisIndex, HoldTarget };

/**
 * Sketch plane manipulation gestures (Lee, Kim & Bae 2022, Fig. 6): one
 * finger holds a widget handle, one or two more drag. See TOUCH_MODE.md.
 *
 * | hold   | 1 finger                    | 2 fingers                        |
 * |--------|-----------------------------|----------------------------------|
 * | axis   | roll about the axis         | slide along the axis             |
 * | bezel  | slide within the plane      | slide + spin within the plane    |
 * | centre | orbit about the centre      | orbit + spin about the view axis |
 *
 * Each gesture starts from the plane's pose and the dragging fingers'
 * positions, and maps later finger positions to a new pose. Direct where
 * possible: the touched point stays under the finger.
 */

export interface PlanePose {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
}

export interface PlaneGesture {
  /** The pose for the fingers now (same count and order as at the start). */
  update(fingersPx: THREE.Vector2[]): PlanePose;
}

export interface GestureView {
  camera: THREE.Camera;
  /** Canvas size in CSS pixels. */
  size: THREE.Vector2;
}

/** Axis rotation: radius of the virtual wheel (the plane's half-width). */
const ROLL_RADIUS = 2.5;
/** Every rotation turns this much more than the finger's own motion
 *  (tuned on the iPad: 1:1 felt sluggish). Slides stay 1:1. */
export const ROTATION_GAIN = 1.3;

export function startPlaneGesture(
  hold: HoldTarget,
  fingersPx: THREE.Vector2[],
  start: PlanePose,
  view: GestureView,
): PlaneGesture {
  const two = fingersPx.length >= 2;
  const pose = {
    position: start.position.clone(),
    quaternion: start.quaternion.clone(),
  };
  switch (hold.kind) {
    case "axis":
      return two
        ? new AxisSlide(hold.axis, fingersPx, pose, view)
        : new AxisRotate(hold.axis, fingersPx[0], pose, view);
    case "bezel":
      return two
        ? new BezelSlideSpin(fingersPx, pose, view)
        : new BezelSlide(fingersPx[0], pose, view);
    case "center":
      return new CenterOrbit(fingersPx, pose, view);
  }
}

/** World direction of the plane's local X (axis 0), Y (axis 1) or normal
 *  (axis 2). */
export function axisDirection(quaternion: THREE.Quaternion, axis: AxisIndex): THREE.Vector3 {
  return new THREE.Vector3(axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0).applyQuaternion(
    quaternion,
  );
}

export function planeNormal(quaternion: THREE.Quaternion): THREE.Vector3 {
  return new THREE.Vector3(0, 0, 1).applyQuaternion(quaternion);
}

export function rayAt(px: THREE.Vector2, view: GestureView): THREE.Ray {
  const ndc = new THREE.Vector2(
    (px.x / view.size.x) * 2 - 1,
    -(px.y / view.size.y) * 2 + 1,
  );
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(ndc, view.camera);
  return raycaster.ray;
}

function toPx(p: THREE.Vector3, view: GestureView): { px: THREE.Vector2; depth: number } {
  const v = p.clone().project(view.camera);
  return {
    px: new THREE.Vector2(((v.x + 1) / 2) * view.size.x, ((1 - v.y) / 2) * view.size.y),
    depth: v.z,
  };
}

export function midpoint(fingers: THREE.Vector2[]): THREE.Vector2 {
  return fingers[0].clone().add(fingers[1]).multiplyScalar(0.5);
}

/** Counterclockwise screen angle of the line from finger 0 to finger 1. */
function pairAngle(fingers: THREE.Vector2[]): number {
  return Math.atan2(-(fingers[1].y - fingers[0].y), fingers[1].x - fingers[0].x);
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

export function hitPlane(px: THREE.Vector2, plane: THREE.Plane, view: GestureView): THREE.Vector3 | undefined {
  return rayAt(px, view).intersectPlane(plane, new THREE.Vector3()) ?? undefined;
}

export function planeOf(pose: PlanePose): THREE.Plane {
  return new THREE.Plane().setFromNormalAndCoplanarPoint(planeNormal(pose.quaternion), pose.position);
}

/**
 * A finger rolling something about an axis through `center`, like a scroll
 * wheel or a rolling log: the side facing the viewer moves the way the
 * finger moves; dragging `radius` worth of screen turns it about a radian
 * (times `ROTATION_GAIN`). When the axis points at the viewer there is no
 * side to roll, so the finger turns it as a knob around the centre
 * (`DofDrag`) instead. Used for the plane (Fig. 6) and hinge rigging.
 */
export class RollDrag {
  private readonly startPx: THREE.Vector2;
  /** Screen direction the facing side moves for a positive turn, in px per
   *  radian (scroll mode). */
  private readonly pxPerRadian?: THREE.Vector2;
  private readonly knob?: DofDrag;

  constructor(
    axis: THREE.Vector3,
    center: THREE.Vector3,
    fingerPx: THREE.Vector2,
    private readonly view: GestureView,
    radius = ROLL_RADIUS,
  ) {
    this.startPx = fingerPx.clone();
    const cameraPos = new THREE.Vector3().setFromMatrixPosition(view.camera.matrixWorld);
    const toViewer = cameraPos.sub(center);
    const facing = toViewer.clone().addScaledVector(axis, -toViewer.dot(axis));
    if (facing.length() > 0.2 * toViewer.length()) {
      facing.normalize();
      // the facing point of the wheel, and where a small positive turn takes it
      const front = center.clone().addScaledVector(facing, radius);
      const tangent = new THREE.Vector3().crossVectors(axis, facing);
      const step = 0.01;
      const ahead = front.clone().addScaledVector(tangent, radius * step);
      this.pxPerRadian = toPx(ahead, view).px.sub(toPx(front, view).px).divideScalar(step);
    } else {
      this.knob = new DofDrag("rotate", center.clone(), axis.clone(), view.camera, view.size);
      this.knob.begin(rayAt(fingerPx, view), fingerPx);
    }
  }

  /** Turn (radians, gain applied) for the finger now, from the start. */
  angle(fingerPx: THREE.Vector2): number {
    let angle = 0;
    if (this.pxPerRadian) {
      const rate = this.pxPerRadian.lengthSq();
      const moved = fingerPx.clone().sub(this.startPx);
      angle = rate > 1e-6 ? moved.dot(this.pxPerRadian) / rate : 0;
    } else if (this.knob) {
      angle = this.knob.update(rayAt(fingerPx, this.view), fingerPx);
    }
    return angle * ROTATION_GAIN;
  }
}

/** Hold axis + 1 finger: the plane rolls about the held axis (`RollDrag`). */
class AxisRotate implements PlaneGesture {
  private readonly axis: THREE.Vector3;
  private readonly roll: RollDrag;

  constructor(
    axisIndex: AxisIndex,
    fingerPx: THREE.Vector2,
    private readonly start: PlanePose,
    view: GestureView,
  ) {
    this.axis = axisDirection(start.quaternion, axisIndex);
    this.roll = new RollDrag(this.axis, start.position.clone(), fingerPx, view);
  }

  update(fingersPx: THREE.Vector2[]): PlanePose {
    const turn = new THREE.Quaternion().setFromAxisAngle(this.axis, this.roll.angle(fingersPx[0]));
    return {
      position: this.start.position.clone(),
      quaternion: turn.multiply(this.start.quaternion),
    };
  }
}

/** Beyond this |cos| between the axis and the line of sight, a slide
 *  along the axis goes "into the screen" and has no screen direction. */
const DEPTH_SLIDE_COS = 0.9;

/**
 * Two fingers sliding something along an axis through `pivot`: the axis
 * point stays under the fingers' midpoint (`DofDrag`). When the axis
 * points (nearly) at the viewer, e.g. the normal of a plane facing you,
 * there is no such point, so the midpoint dragged up pushes it away from
 * the viewer and down pulls it closer, 1:1 at the pivot's depth.
 */
export class SlideDrag {
  private readonly drag?: DofDrag;
  private readonly startPx: THREE.Vector2;
  /** Depth mode: axis units per px dragged upward. */
  private readonly unitsPerPxUp: number = 0;

  constructor(axis: THREE.Vector3, pivot: THREE.Vector3, fingersPx: THREE.Vector2[], private readonly view: GestureView) {
    const a = axis.clone().normalize();
    const start = fingersPx.length >= 2 ? midpoint(fingersPx) : fingersPx[0].clone();
    this.startPx = start;
    const cameraPos = new THREE.Vector3().setFromMatrixPosition(view.camera.matrixWorld);
    const sight = pivot.clone().sub(cameraPos);
    const distance = sight.length();
    const cos = distance > 1e-9 ? a.dot(sight) / distance : 0;
    if (Math.abs(cos) > DEPTH_SLIDE_COS) {
      const camera = view.camera as THREE.PerspectiveCamera & THREE.OrthographicCamera;
      const worldHeight = camera.isPerspectiveCamera
        ? 2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)
        : (camera.top - camera.bottom) / camera.zoom;
      // up = away from the viewer, whichever way the axis points
      this.unitsPerPxUp = (worldHeight / view.size.y) * Math.sign(cos);
    } else {
      this.drag = new DofDrag("translate", pivot.clone(), a, view.camera, view.size);
      this.drag.begin(rayAt(start, view), start);
    }
  }

  /** Distance moved along the axis for the fingers now. */
  distance(fingersPx: THREE.Vector2[]): number {
    const now = fingersPx.length >= 2 ? midpoint(fingersPx) : fingersPx[0];
    if (this.drag) return this.drag.update(rayAt(now, this.view), now);
    return (this.startPx.y - now.y) * this.unitsPerPxUp;
  }
}

/** Hold axis + 2 fingers: slide along the axis (`SlideDrag`). */
class AxisSlide implements PlaneGesture {
  private readonly axis: THREE.Vector3;
  private readonly drag: SlideDrag;

  constructor(
    axisIndex: AxisIndex,
    fingersPx: THREE.Vector2[],
    private readonly start: PlanePose,
    view: GestureView,
  ) {
    this.axis = axisDirection(start.quaternion, axisIndex);
    this.drag = new SlideDrag(this.axis, start.position, fingersPx, view);
  }

  update(fingersPx: THREE.Vector2[]): PlanePose {
    const t = this.drag.distance(fingersPx);
    return {
      position: this.start.position.clone().addScaledVector(this.axis, t),
      quaternion: this.start.quaternion.clone(),
    };
  }
}

/** Hold bezel + 1 finger: slide within the plane; the touched point stays
 *  under the finger. */
class BezelSlide implements PlaneGesture {
  private readonly plane: THREE.Plane;
  private readonly from?: THREE.Vector3;

  constructor(
    fingerPx: THREE.Vector2,
    private readonly start: PlanePose,
    private readonly view: GestureView,
  ) {
    this.plane = planeOf(start);
    this.from = hitPlane(fingerPx, this.plane, view);
  }

  update(fingersPx: THREE.Vector2[]): PlanePose {
    const to = this.from && hitPlane(fingersPx[0], this.plane, this.view);
    const position = this.start.position.clone();
    if (this.from && to) position.add(to.sub(this.from));
    return { position, quaternion: this.start.quaternion.clone() };
  }
}

/** Hold bezel + 2 fingers: slide with the fingers' midpoint and spin about
 *  the normal as the fingers turn, both measured on the plane. */
class BezelSlideSpin implements PlaneGesture {
  private readonly plane: THREE.Plane;
  private readonly normal: THREE.Vector3;
  private readonly from?: { mid: THREE.Vector3; dir: THREE.Vector3 };

  constructor(
    fingersPx: THREE.Vector2[],
    private readonly start: PlanePose,
    private readonly view: GestureView,
  ) {
    this.plane = planeOf(start);
    this.normal = planeNormal(start.quaternion);
    this.from = this.measure(fingersPx);
  }

  private measure(fingersPx: THREE.Vector2[]): { mid: THREE.Vector3; dir: THREE.Vector3 } | undefined {
    const a = hitPlane(fingersPx[0], this.plane, this.view);
    const b = hitPlane(fingersPx[1], this.plane, this.view);
    if (!a || !b) return undefined;
    return { mid: a.clone().add(b).multiplyScalar(0.5), dir: b.sub(a) };
  }

  update(fingersPx: THREE.Vector2[]): PlanePose {
    const now = this.from && this.measure(fingersPx);
    if (!this.from || !now) {
      return { position: this.start.position.clone(), quaternion: this.start.quaternion.clone() };
    }
    const cross = new THREE.Vector3().crossVectors(this.from.dir, now.dir);
    const angle = Math.atan2(cross.dot(this.normal), this.from.dir.dot(now.dir)) * ROTATION_GAIN;
    const spin = new THREE.Quaternion().setFromAxisAngle(this.normal, angle);
    // turn about the fingers' midpoint, then follow it
    const position = this.start.position.clone().sub(this.from.mid).applyQuaternion(spin).add(now.mid);
    return { position, quaternion: spin.multiply(this.start.quaternion) };
  }
}

/**
 * A virtual trackball about `center` the size of `radius` on screen: one
 * finger (or two fingers' midpoint) orbits; with two fingers, their turn
 * also spins about the view axis. Accumulates a world rotation (gain
 * applied). Used for the plane (Fig. 6) and ball-joint rigging.
 */
export class TrackballDrag {
  private readonly centerPx: THREE.Vector2;
  private readonly radiusPx: number;
  private prevBall: THREE.Vector3;
  private prevPair?: number;
  private readonly total = new THREE.Quaternion();
  private readonly cameraQuaternion: THREE.Quaternion;

  constructor(center: THREE.Vector3, fingersPx: THREE.Vector2[], view: GestureView, radius = 2.5) {
    this.cameraQuaternion = view.camera.getWorldQuaternion(new THREE.Quaternion());
    this.centerPx = toPx(center, view).px;
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.cameraQuaternion);
    const edge = toPx(center.clone().addScaledVector(right, radius), view).px;
    this.radiusPx = Math.max(80, edge.distanceTo(this.centerPx));
    this.prevBall = this.ball(this.anchorPx(fingersPx));
    if (fingersPx.length >= 2) this.prevPair = pairAngle(fingersPx);
  }

  private anchorPx(fingersPx: THREE.Vector2[]): THREE.Vector2 {
    return fingersPx.length >= 2 ? midpoint(fingersPx) : fingersPx[0];
  }

  /** Point on the virtual trackball (camera space) under `px`; a hyperbolic
   *  sheet outside the ball keeps it smooth there. */
  private ball(px: THREE.Vector2): THREE.Vector3 {
    const x = (px.x - this.centerPx.x) / this.radiusPx;
    const y = -(px.y - this.centerPx.y) / this.radiusPx;
    const d2 = x * x + y * y;
    const z = d2 <= 0.5 ? Math.sqrt(1 - d2) : 0.5 / Math.sqrt(d2);
    return new THREE.Vector3(x, y, z).normalize();
  }

  /** The world rotation for the fingers now, accumulated from the start. */
  rotation(fingersPx: THREE.Vector2[]): THREE.Quaternion {
    const ball = this.ball(this.anchorPx(fingersPx));
    const orbit = scaleRotation(
      new THREE.Quaternion().setFromUnitVectors(this.prevBall, ball),
      ROTATION_GAIN,
    );
    this.prevBall = ball;
    let step = orbit;
    if (this.prevPair !== undefined && fingersPx.length >= 2) {
      const pair = pairAngle(fingersPx);
      const spin = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 0, 1),
        wrapAngle(pair - this.prevPair) * ROTATION_GAIN,
      );
      this.prevPair = pair;
      step = spin.multiply(orbit);
    }
    // camera space → world
    const world = this.cameraQuaternion
      .clone()
      .multiply(step)
      .multiply(this.cameraQuaternion.clone().invert());
    this.total.premultiply(world);
    return this.total.clone();
  }
}

/** Hold centre + 1 finger: trackball orbit about the centre. + 2 fingers:
 *  the midpoint orbits and the fingers' turn spins about the view axis. */
class CenterOrbit implements PlaneGesture {
  private readonly ball: TrackballDrag;

  constructor(
    fingersPx: THREE.Vector2[],
    private readonly start: PlanePose,
    view: GestureView,
  ) {
    this.ball = new TrackballDrag(start.position, fingersPx, view);
  }

  update(fingersPx: THREE.Vector2[]): PlanePose {
    return {
      position: this.start.position.clone(),
      quaternion: this.ball.rotation(fingersPx).multiply(this.start.quaternion),
    };
  }
}

/** The same rotation axis, angle multiplied by `gain`. */
function scaleRotation(q: THREE.Quaternion, gain: number): THREE.Quaternion {
  const angle = 2 * Math.acos(THREE.MathUtils.clamp(q.w, -1, 1));
  if (angle < 1e-9) return q;
  const axis = new THREE.Vector3(q.x, q.y, q.z).normalize();
  return new THREE.Quaternion().setFromAxisAngle(axis, angle * gain);
}
