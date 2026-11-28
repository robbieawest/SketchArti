import * as THREE from "three";
import type { JointDofName, Vec3 } from "../core/types";
import { jointBasis } from "../core/articulation";
import { DofDrag } from "./dofDrag";
import {
  RollDrag,
  TrackballDrag,
  axisDirection,
  hitPlane,
  midpoint,
  planeNormal,
  planeOf,
  rayAt,
  type GestureView,
  type HoldTarget,
  type PlanePose,
} from "./planeGestures";

/**
 * Touch rigging with the sketch plane widget (Lee, Kim & Bae 2022, §3.5,
 * Figs. 10–13): hold a widget handle, drag a part repeatedly, and the
 * demonstrated motion becomes the joint. The plane fixes the joint frame;
 * the drags fix the range. See TOUCH_MODE.md.
 *
 * | hold   | 1 finger                        | 2 fingers             |
 * |--------|---------------------------------|-----------------------|
 * | axis   | hinge about it (`twist`)        | slide along it        |
 * | bezel  | slide in the plane (direction   | (curved slider: none  |
 * |        | from the first drag)            |  in our joint model)  |
 * | centre | ball (`twist` + `swingU/V`)     | ball (with spin)      |
 */
export type RigKind = "hinge" | "axisSlide" | "planeSlide" | "ball";

const RIG_DOFS: Record<RigKind, JointDofName[]> = {
  hinge: ["twist"],
  axisSlide: ["translation"],
  planeSlide: ["translation"],
  ball: ["twist", "swingU", "swingV"],
};

/** A bezel slide's direction is taken once the finger has moved this far. */
const SLIDE_LOCK_PX = 12;

export function rigKindFor(hold: HoldTarget, fingers: number): RigKind | undefined {
  switch (hold.kind) {
    case "axis":
      return fingers >= 2 ? "axisSlide" : "hinge";
    case "bezel":
      return fingers >= 2 ? undefined : "planeSlide";
    case "center":
      return "ball";
  }
}

export type DofValues = Partial<Record<JointDofName, number>>;

export interface RigResult {
  pivot: Vec3;
  axis: Vec3;
  /** Ranges of the demonstrated DoFs; every other DoF is locked. */
  ranges: Partial<Record<JointDofName, [number, number]>>;
}

/**
 * One hold's demonstration. Each drag (`beginDrag`) starts from rest and
 * maps finger positions to DoF values; the session keeps the extremes
 * across drags, always including 0.
 */
export class RigSession {
  readonly pivot: THREE.Vector3;
  /** Joint axis; for a bezel slide, set by the first drag. */
  private axis?: THREE.Vector3;
  private readonly min: DofValues = {};
  private readonly max: DofValues = {};

  constructor(
    readonly kind: RigKind,
    private readonly plane: PlanePose,
    hold: HoldTarget,
  ) {
    this.pivot = plane.position.clone();
    if (kind === "hinge" || kind === "axisSlide") {
      this.axis = axisDirection(plane.quaternion, hold.kind === "axis" ? hold.axis : 0);
    } else if (kind === "ball") {
      this.axis = planeNormal(plane.quaternion);
    }
  }

  get jointAxis(): THREE.Vector3 | undefined {
    return this.axis?.clone();
  }

  beginDrag(fingersPx: THREE.Vector2[], view: GestureView): { update(fingersPx: THREE.Vector2[]): DofValues } {
    const record = (values: DofValues): DofValues => {
      for (const [dof, value] of Object.entries(values) as [JointDofName, number][]) {
        this.min[dof] = Math.min(this.min[dof] ?? 0, value);
        this.max[dof] = Math.max(this.max[dof] ?? 0, value);
      }
      return values;
    };

    switch (this.kind) {
      case "hinge": {
        const roll = new RollDrag(this.axis!, this.pivot, fingersPx[0], view);
        return { update: (f) => record({ twist: roll.angle(f[0]) }) };
      }
      case "axisSlide": {
        const drag = new DofDrag("translate", this.pivot.clone(), this.axis!.clone(), view.camera, view.size);
        const mid = midpoint(fingersPx);
        drag.begin(rayAt(mid, view), mid);
        return {
          update: (f) => {
            const m = midpoint(f);
            return record({ translation: drag.update(rayAt(m, view), m) });
          },
        };
      }
      case "planeSlide": {
        const plane = planeOf(this.plane);
        const startPx = fingersPx[0].clone();
        const from = hitPlane(fingersPx[0], plane, view);
        return {
          update: (f) => {
            const to = from && hitPlane(f[0], plane, view);
            if (!from || !to) return {};
            const moved = to.sub(from);
            if (!this.axis) {
              if (f[0].distanceTo(startPx) < SLIDE_LOCK_PX || moved.lengthSq() < 1e-12) return {};
              this.axis = moved.clone().normalize();
            }
            return record({ translation: moved.dot(this.axis) });
          },
        };
      }
      case "ball": {
        const ball = new TrackballDrag(this.pivot, fingersPx, view);
        return { update: (f) => record(decomposeBall(ball.rotation(f), this.axis!)) };
      }
    }
  }

  /** The joint to commit, or undefined if nothing moved. */
  result(): RigResult | undefined {
    if (!this.axis) return undefined;
    const ranges: RigResult["ranges"] = {};
    let moved = false;
    for (const dof of RIG_DOFS[this.kind]) {
      const range: [number, number] = [this.min[dof] ?? 0, this.max[dof] ?? 0];
      if (range[0] < 0 || range[1] > 0) moved = true;
      ranges[dof] = range;
    }
    if (!moved) return undefined;
    const a = this.axis.clone().normalize();
    return {
      pivot: { x: this.pivot.x, y: this.pivot.y, z: this.pivot.z },
      axis: { x: a.x, y: a.y, z: a.z },
      ranges,
    };
  }
}

/**
 * A world rotation about a joint pivot, as the joint's ball DoFs: swing U,
 * then swing V, then twist about the axis (the order `jointDelta` composes
 * them). In the joint frame (x = U, y = V, z = axis) that is Rz·Ry·Rx, i.e.
 * three's Euler order "ZYX".
 */
export function decomposeBall(rotation: THREE.Quaternion, axis: THREE.Vector3): DofValues {
  const a = axis.clone().normalize();
  const { u, v } = jointBasis({ x: a.x, y: a.y, z: a.z });
  const basis = new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(
      new THREE.Vector3(u.x, u.y, u.z),
      new THREE.Vector3(v.x, v.y, v.z),
      a,
    ),
  );
  const local = basis.clone().invert().multiply(rotation).multiply(basis);
  const euler = new THREE.Euler().setFromQuaternion(local, "ZYX");
  return { swingU: euler.x, swingV: euler.y, twist: euler.z };
}
