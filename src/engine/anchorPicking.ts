import * as THREE from "three";
import type { PlaneAnchor } from "../core/planeAnchors";
import type { PickableStroke } from "./picking";

/** A tap resolved to a point on a curve, for a plane anchor. */
export interface AnchorHit extends PlaneAnchor {
  on: "stroke" | "grid";
  strokeId?: string;
}

/** Fingers are imprecise: how near (in CSS pixels) a tap must land. */
export const ANCHOR_TAP_TOLERANCE_PX = 24;

/** Ground grid lines exist at whole units on y = 0 (`InfiniteGrid`), and
 *  fade out this far from the camera. */
const GRID_SPACING = 1;
const GRID_REACH = 40;

/**
 * Where a tap at `screen` (CSS pixels from the canvas's top-left, in a
 * canvas of `size`) lands on a stroke centreline: the projected segment
 * nearest the tap within `tolerancePx`; among similar distances, the one
 * nearest the camera. The 3D point is interpolated along that segment, the
 * tangent is the stroke's direction there.
 */
export function pickStrokeAnchor(
  screen: THREE.Vector2,
  size: THREE.Vector2,
  camera: THREE.Camera,
  strokes: Iterable<PickableStroke>,
  tolerancePx = ANCHOR_TAP_TOLERANCE_PX,
): AnchorHit | undefined {
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const sa = new THREE.Vector2();
  const sb = new THREE.Vector2();
  let best: { score: number; hit: AnchorHit } | undefined;

  for (const stroke of strokes) {
    const p = stroke.points;
    for (let i = 0; i + 5 < p.length; i += 3) {
      a.fromArray(p, i).applyMatrix4(stroke.matrixWorld);
      b.fromArray(p, i + 3).applyMatrix4(stroke.matrixWorld);
      const depthA = toScreen(a, camera, size, sa);
      const depthB = toScreen(b, camera, size, sb);
      if (depthA === undefined || depthB === undefined) continue;
      const t = closestParam(screen, sa, sb);
      const distance = screen.distanceTo(sa.clone().lerp(sb, t));
      if (distance > tolerancePx) continue;
      // a few pixels of slack in favour of the stroke in front
      const depth = depthA + (depthB - depthA) * t;
      const score = distance + depth * 4;
      if (best && score >= best.score) continue;
      const point = a.clone().lerp(b, t);
      const tangent = strokeTangent(p, i / 3, stroke.matrixWorld);
      best = {
        score,
        hit: { on: "stroke", strokeId: stroke.id, point: toVec(point), tangent: toVec(tangent) },
      };
    }
  }
  return best?.hit;
}

/**
 * Where a tap lands on a ground grid line: the ray's hit on y = 0, snapped
 * to the nearest whole-unit line in x or z if that line is within
 * `tolerancePx` on screen. The tangent runs along the line.
 */
export function pickGridAnchor(
  screen: THREE.Vector2,
  size: THREE.Vector2,
  camera: THREE.Camera,
  tolerancePx = ANCHOR_TAP_TOLERANCE_PX,
): AnchorHit | undefined {
  const ndc = new THREE.Vector2(
    (screen.x / size.x) * 2 - 1,
    -(screen.y / size.y) * 2 + 1,
  );
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(ndc, camera);
  const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const hit = raycaster.ray.intersectPlane(ground, new THREE.Vector3());
  if (!hit) return undefined;
  const camPos = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
  if (Math.hypot(hit.x - camPos.x, hit.z - camPos.z) > GRID_REACH) return undefined;

  // candidates: the nearest line of constant x (runs along z) and of z
  const onX = new THREE.Vector3(Math.round(hit.x / GRID_SPACING) * GRID_SPACING, 0, hit.z);
  const onZ = new THREE.Vector3(hit.x, 0, Math.round(hit.z / GRID_SPACING) * GRID_SPACING);
  const s = new THREE.Vector2();
  let best: AnchorHit | undefined;
  let bestDistance = tolerancePx;
  for (const [point, tangent] of [
    [onX, new THREE.Vector3(0, 0, 1)],
    [onZ, new THREE.Vector3(1, 0, 0)],
  ] as const) {
    if (toScreen(point, camera, size, s) === undefined) continue;
    const distance = s.distanceTo(screen);
    if (distance <= bestDistance) {
      bestDistance = distance;
      best = { on: "grid", point: toVec(point), tangent: toVec(tangent) };
    }
  }
  return best;
}

/** Project to CSS pixels; returns the NDC depth, or undefined if behind
 *  the camera. */
function toScreen(
  p: THREE.Vector3,
  camera: THREE.Camera,
  size: THREE.Vector2,
  out: THREE.Vector2,
): number | undefined {
  const v = p.clone().project(camera);
  if (v.z > 1 || v.z < -1) return undefined;
  out.set(((v.x + 1) / 2) * size.x, ((1 - v.y) / 2) * size.y);
  return v.z;
}

/** Parameter in [0, 1] of the point on segment ab nearest p. */
function closestParam(p: THREE.Vector2, a: THREE.Vector2, b: THREE.Vector2): number {
  const ab = b.clone().sub(a);
  const lengthSq = ab.lengthSq();
  if (lengthSq === 0) return 0;
  return THREE.MathUtils.clamp(p.clone().sub(a).dot(ab) / lengthSq, 0, 1);
}

/** World-space direction of a stroke around segment `i` (spanning one
 *  point either side, so a jittery segment doesn't skew the plane). */
function strokeTangent(points: Float32Array, i: number, matrix: THREE.Matrix4): THREE.Vector3 {
  const count = points.length / 3;
  const from = Math.max(0, i - 1);
  const to = Math.min(count - 1, i + 2);
  const a = new THREE.Vector3().fromArray(points, from * 3).applyMatrix4(matrix);
  const b = new THREE.Vector3().fromArray(points, to * 3).applyMatrix4(matrix);
  return b.sub(a).normalize();
}

function toVec(v: THREE.Vector3): { x: number; y: number; z: number } {
  return { x: v.x, y: v.y, z: v.z };
}
