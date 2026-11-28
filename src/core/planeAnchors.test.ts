import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { planeFromAnchors, uprightQuaternion, type PlaneAnchor } from "./planeAnchors";
import type { Quat, Vec3 } from "./types";

const v = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
const anchor = (point: Vec3, tangent: Vec3): PlaneAnchor => ({ point, tangent });

function expectVec(actual: Vec3, expected: Vec3): void {
  expect(actual.x).toBeCloseTo(expected.x, 6);
  expect(actual.y).toBeCloseTo(expected.y, 6);
  expect(actual.z).toBeCloseTo(expected.z, 6);
}

/** Signed distance of `p` from the plane. */
function offPlane(p: Vec3, origin: Vec3, normal: Vec3): number {
  return (p.x - origin.x) * normal.x + (p.y - origin.y) * normal.y + (p.z - origin.z) * normal.z;
}

/** Apply a quaternion to a vector, via three. */
function rotate(q: Quat, p: Vec3): Vec3 {
  const r = new THREE.Vector3(p.x, p.y, p.z).applyQuaternion(
    new THREE.Quaternion(q.x, q.y, q.z, q.w),
  );
  return { x: r.x, y: r.y, z: r.z };
}

describe("planeFromAnchors", () => {
  it("has no plane without anchors", () => {
    expect(planeFromAnchors([])).toBeUndefined();
  });

  it("1 anchor: through the point, normal along the tangent", () => {
    const plane = planeFromAnchors([anchor(v(1, 2, 3), v(0, 0, 5))])!;
    expectVec(plane.origin, v(1, 2, 3));
    expectVec(plane.normal, v(0, 0, 1));
  });

  it("2 anchors: contains both points, normal from the averaged tangents", () => {
    // two parallel rails along z, anchored at x = ±1: a cross-section plane
    const a = anchor(v(-1, 0, 2), v(0, 0, 1));
    const b = anchor(v(1, 0, 2), v(0, 0, -1)); // opposite sign: aligned first
    const plane = planeFromAnchors([a, b])!;
    expectVec(plane.origin, v(0, 0, 2));
    expect(Math.abs(plane.normal.z)).toBeCloseTo(1, 6);
    expect(offPlane(a.point, plane.origin, plane.normal)).toBeCloseTo(0, 6);
    expect(offPlane(b.point, plane.origin, plane.normal)).toBeCloseTo(0, 6);
  });

  it("2 anchors: tilted tangents still give a plane containing both points", () => {
    const a = anchor(v(0, 0, 0), v(1, 0.3, 1));
    const b = anchor(v(2, 1, 0), v(0.2, 0, 1));
    const plane = planeFromAnchors([a, b])!;
    expect(offPlane(a.point, plane.origin, plane.normal)).toBeCloseTo(0, 6);
    expect(offPlane(b.point, plane.origin, plane.normal)).toBeCloseTo(0, 6);
  });

  it("2 anchors with tangents along their line: falls back to facing the view", () => {
    const a = anchor(v(-1, 0, 0), v(1, 0, 0));
    const b = anchor(v(1, 0, 0), v(1, 0, 0));
    const plane = planeFromAnchors([a, b], v(0, 0, 10))!;
    expectVec(plane.normal, v(0, 0, 1));
  });

  it("2 anchors: the plane's X axis runs through both points, Y upward", () => {
    const a = v(-1, 0, 0);
    const b = v(1, 2, 0);
    const plane = planeFromAnchors(
      [anchor(a, v(0, 0, 1)), anchor(b, v(0, 0, 1))],
      v(0, 0, 10),
    )!;
    const x = rotate(plane.quaternion, v(1, 0, 0));
    const y = rotate(plane.quaternion, v(0, 1, 0));
    const along = Math.SQRT1_2;
    // X parallel to b - a (either sign), Y on the up side, +Z the normal
    expect(Math.abs(x.x * along + x.y * along)).toBeCloseTo(1, 6);
    expect(y.y).toBeGreaterThan(0);
    expectVec(rotate(plane.quaternion, v(0, 0, 1)), plane.normal);
  });

  it("3 anchors: the plane through all three", () => {
    const points = [v(0, 1, 0), v(1, 1, 0), v(0, 1, 1)];
    const plane = planeFromAnchors(
      points.map((p) => anchor(p, v(1, 0, 0))),
      v(0, 5, 0),
    )!;
    expectVec(plane.normal, v(0, 1, 0));
    expectVec(plane.origin, v(1 / 3, 1, 1 / 3));
  });

  it("3 collinear anchors fall back to the 2-anchor rule", () => {
    const plane = planeFromAnchors([
      anchor(v(0, 0, 0), v(0, 0, 1)),
      anchor(v(1, 0, 0), v(0, 0, 1)),
      anchor(v(2, 0, 0), v(0, 0, 1)),
    ])!;
    expect(Math.abs(plane.normal.z)).toBeCloseTo(1, 6);
  });

  it("turns the face toward the viewer", () => {
    const plane = planeFromAnchors([anchor(v(0, 0, 0), v(0, 0, 1))], v(0, 0, -10))!;
    expectVec(plane.normal, v(0, 0, -1));
  });

  it("quaternion maps the plane geometry's +Z onto the normal", () => {
    const plane = planeFromAnchors([anchor(v(0, 0, 0), v(1, 1, 0))])!;
    expectVec(rotate(plane.quaternion, v(0, 0, 1)), plane.normal);
  });
});

describe("uprightQuaternion", () => {
  it("is the identity for a front-facing plane", () => {
    const q = uprightQuaternion(v(0, 0, 1));
    expectVec(rotate(q, v(0, 1, 0)), v(0, 1, 0));
    expectVec(rotate(q, v(1, 0, 0)), v(1, 0, 0));
  });

  it("keeps local up as close to world up as the normal allows", () => {
    const q = uprightQuaternion(v(1, 0, 0));
    expectVec(rotate(q, v(0, 1, 0)), v(0, 1, 0));
    expectVec(rotate(q, v(0, 0, 1)), v(1, 0, 0));
  });

  it("lies flat like the top preset for a horizontal plane", () => {
    const q = uprightQuaternion(v(0, 1, 0));
    expectVec(rotate(q, v(0, 0, 1)), v(0, 1, 0));
    expectVec(rotate(q, v(0, 1, 0)), v(0, 0, -1));
  });
});
