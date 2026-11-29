import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { FollowRotateDrag } from "./followDrag";

const size = new THREE.Vector2(800, 600);

function view(position: THREE.Vector3) {
  const camera = new THREE.PerspectiveCamera(50, size.x / size.y, 0.1, 100);
  camera.position.copy(position);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return { camera, size };
}

function px(p: THREE.Vector3, v: { camera: THREE.Camera }): THREE.Vector2 {
  const q = p.clone().project(v.camera);
  return new THREE.Vector2(((q.x + 1) / 2) * size.x, ((1 - q.y) / 2) * size.y);
}

const turned = (p: THREE.Vector3, axis: THREE.Vector3, angle: number) =>
  p.clone().applyAxisAngle(axis, angle);

describe("FollowRotateDrag", () => {
  it("face-on: the grabbed point lands under the finger", () => {
    const v = view(new THREE.Vector3(0, 0, 10));
    const axis = new THREE.Vector3(0, 0, 1);
    const grab = new THREE.Vector3(2, 0, 0);
    const drag = new FollowRotateDrag(new THREE.Vector3(), axis, grab, v);
    const angle = drag.update(px(turned(grab, axis, 0.8), v));
    expect(angle).toBeCloseTo(0.8, 2);
  });

  it("oblique view: still follows the finger, not a screen angle", () => {
    const v = view(new THREE.Vector3(6, 5, 6));
    const axis = new THREE.Vector3(1, 0, 0);
    const grab = new THREE.Vector3(0.5, 2, 0);
    const drag = new FollowRotateDrag(new THREE.Vector3(), axis, grab, v);
    let angle = 0;
    for (const a of [0.3, 0.6, 0.9, 1.2]) angle = drag.update(px(turned(grab, axis, a), v));
    expect(angle).toBeCloseTo(1.2, 2);
  });

  it("accumulates past a half turn without jumping", () => {
    const v = view(new THREE.Vector3(0, 0, 10));
    const axis = new THREE.Vector3(0, 0, 1);
    const grab = new THREE.Vector3(2, 0, 0);
    const drag = new FollowRotateDrag(new THREE.Vector3(), axis, grab, v);
    let angle = 0;
    for (let a = 0.2; a <= 4.01; a += 0.2) angle = drag.update(px(turned(grab, axis, a), v));
    expect(angle).toBeCloseTo(4, 2);
  });
});
