import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { decomposeBall, RigSession, rigKindFor } from "./rigDemo";
import { jointDelta } from "../core/articulation";
import { lockedDofs, type Joint } from "../core/types";
import { rigidApplyPoint } from "../core/rigid";

const size = new THREE.Vector2(800, 600);

function frontView() {
  const camera = new THREE.PerspectiveCamera(50, size.x / size.y, 0.1, 100);
  camera.position.set(0, 0, 10);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return { camera, size };
}

function px(p: THREE.Vector3, view: { camera: THREE.Camera }): THREE.Vector2 {
  const v = p.clone().project(view.camera);
  return new THREE.Vector2(((v.x + 1) / 2) * size.x, ((1 - v.y) / 2) * size.y);
}

const plane = () => ({ position: new THREE.Vector3(0, 1, 0), quaternion: new THREE.Quaternion() });

describe("rigKindFor", () => {
  it("maps held handle + finger count to a joint type", () => {
    expect(rigKindFor({ kind: "axis", axis: 0 }, 1)).toBe("hinge");
    expect(rigKindFor({ kind: "axis", axis: 1 }, 2)).toBe("axisSlide");
    expect(rigKindFor({ kind: "bezel" }, 1)).toBe("planeSlide");
    expect(rigKindFor({ kind: "bezel" }, 2)).toBeUndefined();
    expect(rigKindFor({ kind: "center" }, 1)).toBe("ball");
  });
});

describe("RigSession", () => {
  const view = frontView();

  it("hinge: axis and pivot from the plane, range from repeated drags", () => {
    const session = new RigSession("hinge", plane(), { kind: "axis", axis: 0 });
    const start = px(new THREE.Vector3(1, 1.5, 0), view);
    const a = session.beginDrag([start], view);
    a.update([start.clone().add(new THREE.Vector2(0, 40))]); // tips toward the viewer
    const b = session.beginDrag([start], view);
    b.update([start.clone().add(new THREE.Vector2(0, -20))]); // and the other way
    const result = session.result()!;
    expect(result.axis).toEqual({ x: 1, y: 0, z: 0 });
    expect(result.pivot).toEqual({ x: 0, y: 1, z: 0 });
    const [min, max] = result.ranges.twist!;
    expect(max).toBeGreaterThan(0);
    expect(min).toBeLessThan(0);
    expect(max).toBeGreaterThan(-min); // the bigger drag went further
    expect(result.ranges.translation).toBeUndefined();
  });

  it("axis slide follows the fingers' midpoint along the axis", () => {
    const session = new RigSession("axisSlide", plane(), { kind: "axis", axis: 0 });
    const f = [px(new THREE.Vector3(0, 2, 0), view), px(new THREE.Vector3(0, 0, 0), view)];
    const drag = session.beginDrag(f, view);
    const values = drag.update([px(new THREE.Vector3(1, 2, 0), view), px(new THREE.Vector3(1, 0, 0), view)]);
    expect(values.translation).toBeCloseTo(1, 3);
    expect(session.result()!.ranges.translation![1]).toBeCloseTo(1, 3);
  });

  it("bezel slide takes its direction from the first drag", () => {
    const session = new RigSession("planeSlide", plane(), { kind: "bezel" });
    const start = px(new THREE.Vector3(0, 1, 0), view);
    const drag = session.beginDrag([start], view);
    drag.update([px(new THREE.Vector3(0, 1.01, 0), view)]); // too small: no direction yet
    expect(session.jointAxis).toBeUndefined();
    drag.update([px(new THREE.Vector3(0, 2, 0), view)]);
    const axis = session.jointAxis!;
    expect(axis.y).toBeCloseTo(1, 4);
    // a later drag sideways only counts its component along that direction
    const again = session.beginDrag([start], view);
    const values = again.update([px(new THREE.Vector3(1, 1, 0), view)]);
    expect(values.translation).toBeCloseTo(0, 4);
    expect(session.result()!.ranges.translation![1]).toBeCloseTo(1, 3);
  });

  it("hinge about the normal axis (seen end-on: turned like a knob)", () => {
    const session = new RigSession("hinge", plane(), { kind: "axis", axis: 2 });
    const start = px(new THREE.Vector3(1, 1, 0), view);
    const drag = session.beginDrag([start], view);
    // a quarter turn counterclockwise on screen around the plane centre
    drag.update([px(new THREE.Vector3(0.7, 1.7, 0), view)]);
    const values = drag.update([px(new THREE.Vector3(0, 2, 0), view)]);
    expect(values.twist).toBeGreaterThan(0.5);
    const result = session.result()!;
    expect(result.axis).toEqual({ x: 0, y: 0, z: 1 });
    expect(result.pivot).toEqual({ x: 0, y: 1, z: 0 });
  });

  it("nothing moved: nothing to commit", () => {
    const session = new RigSession("hinge", plane(), { kind: "axis", axis: 0 });
    expect(session.result()).toBeUndefined();
  });
});

describe("decomposeBall", () => {
  it("round-trips through the joint's own composition", () => {
    const axis = new THREE.Vector3(0.3, 1, 0.2).normalize();
    const joint: Joint = {
      id: "j",
      name: "j",
      parentPartId: "a",
      childPartId: "b",
      pivot: { x: 0, y: 0, z: 0 },
      axis: { x: axis.x, y: axis.y, z: axis.z },
      dofs: lockedDofs(),
    };
    const values = { swingU: 0.4, swingV: -0.3, twist: 0.7 };
    const delta = jointDelta(joint, (_, dof) => values[dof as keyof typeof values] ?? 0);
    const q = new THREE.Quaternion(delta.q.x, delta.q.y, delta.q.z, delta.q.w);
    const back = decomposeBall(q, axis);
    expect(back.swingU).toBeCloseTo(0.4, 6);
    expect(back.swingV).toBeCloseTo(-0.3, 6);
    expect(back.twist).toBeCloseTo(0.7, 6);
    // and the decomposed values move a point the same way
    const p = { x: 1, y: 2, z: 3 };
    const again = jointDelta(joint, (_, dof) => back[dof] ?? 0);
    const a = rigidApplyPoint(delta, p);
    const b = rigidApplyPoint(again, p);
    expect(b.x).toBeCloseTo(a.x, 6);
    expect(b.y).toBeCloseTo(a.y, 6);
    expect(b.z).toBeCloseTo(a.z, 6);
  });
});
