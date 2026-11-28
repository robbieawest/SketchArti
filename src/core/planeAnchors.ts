import type { Quat, Vec3 } from "./types";

/**
 * Sketch plane position anchors (Lee, Kim & Bae 2022, Fig. 5): 1–3 points
 * on existing curves that the drawing plane must contain, each with the
 * curve's tangent there. See TOUCH_MODE.md.
 */
export interface PlaneAnchor {
  point: Vec3;
  /** Direction of the anchored curve at `point` (any length, any sign). */
  tangent: Vec3;
}

export interface AnchoredPlane {
  /** Plane centre: the anchor, the midpoint of two, or the centroid of three. */
  origin: Vec3;
  /** Unit normal, facing the viewer when a view position is given. */
  normal: Vec3;
  /** Orientation mapping the plane geometry (XY, normal +Z) onto the plane:
   *  with two anchors local +X runs through both; otherwise local +Y is as
   *  close to world up as the normal allows. */
  quaternion: Quat;
}

export const MAX_ANCHORS = 3;

const EPS = 1e-6;

/**
 * The plane through the anchors (none → undefined):
 * - 1: normal = the curve's tangent (a cross-section of the curve);
 * - 2: normal = average of the tangents, made perpendicular to the line
 *   between the points so both lie on the plane; the plane's X axis runs
 *   along that line (through both points);
 * - 3: the plane through all three (collinear → the 2-anchor rule on the
 *   first and last).
 *
 * `view` (camera position) turns the face toward the viewer and breaks the
 * 2-anchor tie when the averaged tangent runs along the line.
 */
export function planeFromAnchors(
  anchors: readonly PlaneAnchor[],
  view?: Vec3,
): AnchoredPlane | undefined {
  if (anchors.length === 0) return undefined;
  const used = anchors.slice(0, MAX_ANCHORS);
  const origin = centroid(used.map((a) => a.point));

  let normal: Vec3 | undefined;
  if (used.length === 3) {
    const [a, b, c] = used.map((x) => x.point);
    normal = normalize(cross(sub(b, a), sub(c, a)));
    if (!normal) return planeFromAnchors([used[0], used[2]], view);
  } else if (used.length === 2) {
    normal = twoAnchorNormal(used[0], used[1], origin, view);
  } else {
    normal = normalize(used[0].tangent);
  }
  if (!normal) {
    // degenerate tangent: face the viewer, else lie flat
    normal = (view && normalize(sub(view, origin))) ?? { x: 0, y: 1, z: 0 };
  }

  if (view && dot(normal, sub(view, origin)) < 0) normal = scale(normal, -1);
  // two anchors: the plane's X axis runs through both, so a hinge can be
  // rigged about the line between two tapped points
  const line = used.length === 2 ? normalize(reject(sub(used[1].point, used[0].point), normal)) : undefined;
  return { origin, normal, quaternion: line ? alignedQuaternion(normal, line) : uprightQuaternion(normal) };
}

function twoAnchorNormal(
  a: PlaneAnchor,
  b: PlaneAnchor,
  origin: Vec3,
  view?: Vec3,
): Vec3 | undefined {
  const line = normalize(sub(b.point, a.point));
  const ta = normalize(a.tangent);
  let tb = normalize(b.tangent);
  if (!line) return ta; // same point twice: behave like one anchor
  let average: Vec3 | undefined;
  if (ta && tb) {
    if (dot(ta, tb) < 0) tb = scale(tb, -1);
    average = add(ta, tb);
  } else {
    average = ta ?? tb;
  }
  const fromTangents = average && normalize(reject(average, line));
  if (fromTangents) return fromTangents;
  // tangents along the line: any plane containing it works; prefer the one
  // facing the viewer, else the one closest to upright
  const toView = view && normalize(reject(sub(view, origin), line));
  return toView ?? normalize(reject({ x: 0, y: 1, z: 0 }, line)) ?? normalize(reject({ x: 1, y: 0, z: 0 }, line));
}

/** Quaternion taking +Z to `normal`, with local +Y as near world up as
 *  possible (world -Z when the plane is horizontal, so a flat plane reads
 *  like the "top" preset). */
export function uprightQuaternion(normal: Vec3): Quat {
  const n = normalize(normal) ?? { x: 0, y: 0, z: 1 };
  const up =
    normalize(reject({ x: 0, y: 1, z: 0 }, n)) ??
    (normalize(reject({ x: 0, y: 0, z: -1 }, n)) as Vec3);
  const right = cross(up, n);
  return quatFromBasis(right, up, n);
}

/** Quaternion taking +Z to `normal` and +X along `xAxis` (a unit vector in
 *  the plane), flipped if needed so local +Y points up rather than down. */
export function alignedQuaternion(normal: Vec3, xAxis: Vec3): Quat {
  const n = normalize(normal) ?? { x: 0, y: 0, z: 1 };
  let x = xAxis;
  let y = cross(n, x);
  if (y.y < -EPS || (Math.abs(y.y) <= EPS && y.z > 0)) {
    x = scale(x, -1);
    y = scale(y, -1);
  }
  return quatFromBasis(x, y, n);
}

/** Rotation whose columns are the given orthonormal axes. */
function quatFromBasis(x: Vec3, y: Vec3, z: Vec3): Quat {
  const m00 = x.x, m01 = y.x, m02 = z.x;
  const m10 = x.y, m11 = y.y, m12 = z.y;
  const m20 = x.z, m21 = y.z, m22 = z.z;
  const trace = m00 + m11 + m22;
  let q: Quat;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    q = { w: 0.25 / s, x: (m21 - m12) * s, y: (m02 - m20) * s, z: (m10 - m01) * s };
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    q = { w: (m21 - m12) / s, x: 0.25 * s, y: (m01 + m10) / s, z: (m02 + m20) / s };
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    q = { w: (m02 - m20) / s, x: (m01 + m10) / s, y: 0.25 * s, z: (m12 + m21) / s };
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    q = { w: (m10 - m01) / s, x: (m02 + m20) / s, y: (m12 + m21) / s, z: 0.25 * s };
  }
  return q;
}

function centroid(points: Vec3[]): Vec3 {
  const sum = points.reduce(add, { x: 0, y: 0, z: 0 });
  return scale(sum, 1 / points.length);
}

function add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}
function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}
function scale(a: Vec3, s: number): Vec3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}
function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}
function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}
/** `v` minus its component along unit `axis`. */
function reject(v: Vec3, axis: Vec3): Vec3 {
  return sub(v, scale(axis, dot(v, axis)));
}
function normalize(v: Vec3): Vec3 | undefined {
  const length = Math.hypot(v.x, v.y, v.z);
  return length < EPS ? undefined : scale(v, 1 / length);
}
