import * as THREE from "three";

export interface FollowView {
  camera: THREE.Camera;
  /** Canvas size in CSS pixels. */
  size: THREE.Vector2;
}

/** Sampling step of the search around the circle. */
const STEP = THREE.MathUtils.degToRad(0.5);
/** Other near-best minima within this (px) count as equally good; the one
 *  closest to the current angle wins, so the part never jumps across. */
const TIE_PX = 4;

/**
 * Turning a part about an axis so the point the finger grabbed stays under
 * the finger (touch posing and rigging): the grabbed point moves on a circle
 * about the axis; each update picks the angle whose point lands closest to
 * the finger on screen. Works from any view — edge-on, the circle is a line
 * on screen and the finger slides the part along it. Continuous: the search
 * is centred on the current angle and ties go to the nearest, so the angle
 * accumulates past ±π without jumping.
 *
 * Angles are right-handed about `axis`.
 */
export class FollowRotateDrag {
  private center = new THREE.Vector3();
  private e1 = new THREE.Vector3(1, 0, 0);
  private e2 = new THREE.Vector3(0, 1, 0);
  private radius = 0;
  private angle = 0;

  constructor(
    pivot: THREE.Vector3,
    axis: THREE.Vector3,
    grab: THREE.Vector3,
    private readonly view: FollowView,
  ) {
    this.reframe(pivot, axis, grab);
  }

  /**
   * Move the circle (the axis moved with a parent part): `grab` is where
   * the grabbed point is at the start angle in the new frame. The angle so
   * far is kept, so the drag carries on smoothly.
   */
  reframe(pivot: THREE.Vector3, axis: THREE.Vector3, grab: THREE.Vector3): void {
    const a = axis.clone().normalize();
    this.center = pivot.clone().addScaledVector(a, grab.clone().sub(pivot).dot(a));
    const out = grab.clone().sub(this.center);
    this.radius = out.length();
    this.e1 = this.radius > 1e-9 ? out.divideScalar(this.radius) : new THREE.Vector3(1, 0, 0);
    this.e2 = new THREE.Vector3().crossVectors(a, this.e1);
  }

  /** The point at `angle` from the start (world). */
  pointAt(angle: number): THREE.Vector3 {
    return this.center
      .clone()
      .addScaledVector(this.e1, this.radius * Math.cos(angle))
      .addScaledVector(this.e2, this.radius * Math.sin(angle));
  }

  /** False when the grab point sits on the axis (nothing to follow). */
  get usable(): boolean {
    return this.radius > 1e-6;
  }

  /** The turn (radians) from the start that puts the grabbed point nearest
   *  the finger at `px` (canvas CSS px). */
  update(px: THREE.Vector2): number {
    if (!this.usable) return this.angle;
    const n = Math.round(Math.PI / STEP);
    const d: number[] = [];
    for (let i = -n; i <= n; i++) d.push(this.distance(this.angle + i * STEP, px));
    const best = Math.min(...d);
    let pick = n; // the current angle
    let pickOffset = Infinity;
    for (let i = 0; i < d.length; i++) {
      const isMin = (i === 0 || d[i] <= d[i - 1]) && (i === d.length - 1 || d[i] <= d[i + 1]);
      if (!isMin || d[i] > best + TIE_PX) continue;
      const offset = Math.abs(i - n);
      if (offset < pickOffset) {
        pick = i;
        pickOffset = offset;
      }
    }
    // refine between the neighbouring samples
    let angle = this.angle + (pick - n) * STEP;
    let bestDistance = this.distance(angle, px);
    for (let k = -10; k <= 10; k++) {
      const a = this.angle + (pick - n) * STEP + (k / 10) * STEP;
      const dist = this.distance(a, px);
      if (dist < bestDistance) {
        bestDistance = dist;
        angle = a;
      }
    }
    this.angle = angle;
    return angle;
  }

  /** Screen distance (px) from the grabbed point turned by `angle` to `px`. */
  private distance(angle: number, px: THREE.Vector2): number {
    const p = this.pointAt(angle).project(this.view.camera);
    if (p.z > 1 || p.z < -1) return Infinity;
    const sx = ((p.x + 1) / 2) * this.view.size.x;
    const sy = ((1 - p.y) / 2) * this.view.size.y;
    return Math.hypot(sx - px.x, sy - px.y);
  }
}
