import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { planeNormal, startPlaneGesture, type GestureView, type PlanePose } from "./planeGestures";

const size = new THREE.Vector2(800, 600);

/** Camera on +z looking at the origin; the plane faces it. */
function frontView(): GestureView {
  const camera = new THREE.PerspectiveCamera(50, size.x / size.y, 0.1, 100);
  camera.position.set(0, 0, 10);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return { camera, size };
}

function px(p: THREE.Vector3, view: GestureView): THREE.Vector2 {
  const v = p.clone().project(view.camera);
  return new THREE.Vector2(((v.x + 1) / 2) * size.x, ((1 - v.y) / 2) * size.y);
}

function pose(): PlanePose {
  return { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() };
}

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

describe("plane gestures", () => {
  const view = frontView();

  it("bezel + 1 finger slides the plane with the finger", () => {
    const g = startPlaneGesture({ kind: "bezel" }, [px(V(1, 1, 0), view)], pose(), view);
    const next = g.update([px(V(2, 0.5, 0), view)]);
    expect(next.position.x).toBeCloseTo(1, 4);
    expect(next.position.y).toBeCloseTo(-0.5, 4);
    expect(next.position.z).toBeCloseTo(0, 4);
    expect(next.quaternion.angleTo(new THREE.Quaternion())).toBeCloseTo(0, 6);
  });

  it("bezel + 2 fingers spins the plane about its normal", () => {
    const g = startPlaneGesture(
      { kind: "bezel" },
      [px(V(-1, 0, 0), view), px(V(1, 0, 0), view)],
      pose(),
      view,
    );
    // fingers turn a quarter counterclockwise about the origin
    const next = g.update([px(V(0, -1, 0), view), px(V(0, 1, 0), view)]);
    const x = V(1, 0, 0).applyQuaternion(next.quaternion);
    expect(x.y).toBeCloseTo(1, 4);
    expect(next.position.length()).toBeCloseTo(0, 4);
    expect(planeNormal(next.quaternion).z).toBeCloseTo(1, 6);
  });

  it("axis + 2 fingers slides along the held axis only", () => {
    const g = startPlaneGesture(
      { kind: "axis", axis: 0 },
      [px(V(0.5, 1, 0), view), px(V(0.5, -1, 0), view)],
      pose(),
      view,
    );
    const next = g.update([px(V(2, 1, 0), view), px(V(2, -1, 0), view)]);
    expect(next.position.x).toBeCloseTo(1.5, 3);
    expect(next.position.y).toBeCloseTo(0, 6);
  });

  it("axis + 1 finger turns about the axis, keeping the touch under the finger", () => {
    // tilted view so the turn isn't seen edge-on
    const camera = new THREE.PerspectiveCamera(50, size.x / size.y, 0.1, 100);
    camera.position.set(0, 6, 8);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const tilted = { camera, size };
    const g = startPlaneGesture({ kind: "axis", axis: 0 }, [px(V(0, 1.5, 0), tilted)], pose(), tilted);
    // the target: the touched point turned 30° toward +z about x
    const target = V(0, 1.5 * Math.cos(Math.PI / 6), 1.5 * Math.sin(Math.PI / 6));
    let next = pose();
    for (let i = 1; i <= 5; i++) {
      next = g.update([px(target.clone().lerp(V(0, 1.5, 0), 1 - i / 5), tilted)]);
    }
    const y = V(0, 1, 0).applyQuaternion(next.quaternion);
    expect(Math.atan2(y.z, y.y)).toBeCloseTo(Math.PI / 6, 2);
    expect(next.position.length()).toBeCloseTo(0, 6);
  });

  it("axis + 1 finger seen edge-on swings toward the viewer", () => {
    const g = startPlaneGesture({ kind: "axis", axis: 0 }, [px(V(0, 1.5, 0), view)], pose(), view);
    const next = g.update([px(V(0, 1.2, 0), view)]);
    const y = V(0, 1, 0).applyQuaternion(next.quaternion);
    expect(y.z).toBeGreaterThan(0.1);
  });

  it("centre + 1 finger orbits about the centre without moving it", () => {
    const g = startPlaneGesture({ kind: "center" }, [px(V(0, 0, 0), view)], pose(), view);
    const next = g.update([px(V(1, 0, 0), view)]);
    // dragging right turns the face toward the right
    expect(planeNormal(next.quaternion).x).toBeGreaterThan(0.1);
    expect(next.position.length()).toBeCloseTo(0, 6);
  });

  it("centre + 2 fingers spins about the view axis", () => {
    const g = startPlaneGesture(
      { kind: "center" },
      [px(V(-1, 0, 0), view), px(V(1, 0, 0), view)],
      pose(),
      view,
    );
    const next = g.update([px(V(0, -1, 0), view), px(V(0, 1, 0), view)]);
    const x = V(1, 0, 0).applyQuaternion(next.quaternion);
    expect(x.y).toBeCloseTo(1, 4);
    expect(planeNormal(next.quaternion).z).toBeCloseTo(1, 4);
  });
});
