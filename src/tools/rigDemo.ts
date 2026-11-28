import * as THREE from "three";
import type { JointDofName } from "../core/types";
import { jointBasis } from "../core/articulation";
import { rayAt, type GestureView, type HoldTarget } from "./planeGestures";

/**
 * Touch rigging with the sketch plane widget (Lee, Kim & Bae 2022, §3.5,
 * Figs. 10–13): which joint a held handle + finger count demonstrates. The
 * plane gives the joint frame; the demonstration itself is the Rigging
 * tool's own (`JointTool.rigBegin` / `rigDrag*`), the same drag and range
 * fills as on the desktop. See TOUCH_MODE.md.
 *
 * | hold   | 1 finger                        | 2 fingers             |
 * |--------|---------------------------------|-----------------------|
 * | axis   | hinge about it (`twist`)        | slide along it        |
 * | bezel  | slide in the plane (direction   | (curved slider: none  |
 * |        | from the first drag)            |  in our joint model)  |
 * | centre | ball (`swingU/V` + `twist`)     | ball                  |
 */
export type RigKind = "hinge" | "axisSlide" | "planeSlide" | "ball";

export const RIG_DOFS: Record<RigKind, JointDofName[]> = {
  hinge: ["twist"],
  axisSlide: ["translation"],
  planeSlide: ["translation"],
  ball: ["twist", "swingU", "swingV"],
};

/** A bezel slide's direction is taken once the finger has moved this far. */
export const SLIDE_LOCK_PX = 12;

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

/**
 * A finger turning a part about a ball joint's pivot so that the point it
 * grabbed stays under it (absolute, like the hinge's knob drag): the grab
 * point lies on a sphere about the pivot, the finger's ray picks the new
 * point on that sphere, and the shortest rotation between the two is the
 * pose. Rays that miss the sphere use its silhouette point.
 */
export class BallDrag {
  private readonly from: THREE.Vector3;
  private readonly sphere: THREE.Sphere;

  constructor(
    private readonly pivot: THREE.Vector3,
    grab: THREE.Vector3,
    private readonly axis: THREE.Vector3,
    private readonly view: GestureView,
  ) {
    const radius = Math.max(grab.distanceTo(pivot), 1e-3);
    this.sphere = new THREE.Sphere(pivot.clone(), radius);
    this.from = grab.clone().sub(pivot).normalize();
  }

  values(fingerPx: THREE.Vector2): DofValues {
    const ray = rayAt(fingerPx, this.view);
    const hit =
      ray.intersectSphere(this.sphere, new THREE.Vector3()) ??
      ray.closestPointToPoint(this.pivot, new THREE.Vector3());
    const to = hit.sub(this.pivot);
    if (to.lengthSq() < 1e-12) return { twist: 0, swingU: 0, swingV: 0 };
    const rotation = new THREE.Quaternion().setFromUnitVectors(this.from, to.normalize());
    return decomposeBall(rotation, this.axis);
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
