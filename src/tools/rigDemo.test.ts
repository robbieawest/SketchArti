import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { BallDrag, decomposeBall, rigKindFor } from "./rigDemo";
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

function joint(axis: THREE.Vector3): Joint {
  return {
    id: "j",
    name: "j",
    parentPartId: "a",
    childPartId: "b",
    pivot: { x: 0, y: 0, z: 0 },
    axis: { x: axis.x, y: axis.y, z: axis.z },
    dofs: lockedDofs(),
  };
}

describe("rigKindFor", () => {
  it("maps held handle + finger count to a joint type", () => {
    expect(rigKindFor({ kind: "axis", axis: 0 }, 1)).toBe("hinge");
    expect(rigKindFor({ kind: "axis", axis: 2 }, 1)).toBe("hinge");
    expect(rigKindFor({ kind: "axis", axis: 1 }, 2)).toBe("axisSlide");
    expect(rigKindFor({ kind: "bezel" }, 1)).toBe("planeSlide");
    expect(rigKindFor({ kind: "bezel" }, 2)).toBeUndefined();
    expect(rigKindFor({ kind: "center" }, 1)).toBe("ball");
  });
});

describe("BallDrag", () => {
  it("keeps the grabbed point under the finger", () => {
    const view = frontView();
    const axis = new THREE.Vector3(0, 0, 1);
    const grab = new THREE.Vector3(0, 2, 0);
    const drag = new BallDrag(new THREE.Vector3(), grab, axis, view);
    // move the finger to where the grab point would be after a turn
    const target = new THREE.Vector3(1, Math.sqrt(3), 0);
    const values = drag.values(px(target, view));
    const moved = rigidApplyPoint(
      jointDelta(joint(axis), (_, dof) => values[dof] ?? 0),
      { x: grab.x, y: grab.y, z: grab.z },
    );
    const back = px(new THREE.Vector3(moved.x, moved.y, moved.z), view);
    expect(back.distanceTo(px(target, view))).toBeLessThan(1);
  });
});

describe("decomposeBall", () => {
  it("round-trips through the joint's own composition", () => {
    const axis = new THREE.Vector3(0.3, 1, 0.2).normalize();
    const values = { swingU: 0.4, swingV: -0.3, twist: 0.7 };
    const delta = jointDelta(joint(axis), (_, dof) => values[dof as keyof typeof values] ?? 0);
    const q = new THREE.Quaternion(delta.q.x, delta.q.y, delta.q.z, delta.q.w);
    const back = decomposeBall(q, axis);
    expect(back.swingU).toBeCloseTo(0.4, 6);
    expect(back.swingV).toBeCloseTo(-0.3, 6);
    expect(back.twist).toBeCloseTo(0.7, 6);
    const p = { x: 1, y: 2, z: 3 };
    const again = jointDelta(joint(axis), (_, dof) => back[dof] ?? 0);
    const a = rigidApplyPoint(delta, p);
    const b = rigidApplyPoint(again, p);
    expect(b.x).toBeCloseTo(a.x, 6);
    expect(b.y).toBeCloseTo(a.y, 6);
    expect(b.z).toBeCloseTo(a.z, 6);
  });
});
