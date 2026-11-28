import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { planeNormal, ROTATION_GAIN, startPlaneGesture, type GestureView, type PlanePose } from "./planeGestures";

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
    // fingers turn counterclockwise, so the plane turns a quarter
    const a = Math.PI / 2 / ROTATION_GAIN;
    const next = g.update([
      px(V(-Math.cos(a), -Math.sin(a), 0), view),
      px(V(Math.cos(a), Math.sin(a), 0), view),
    ]);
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

  it("axis + 1 finger rolls: dragging down tips the top toward the viewer", () => {
    const g = startPlaneGesture({ kind: "axis", axis: 0 }, [px(V(1, 0.5, 0), view)], pose(), view);
    const start = px(V(1, 0.5, 0), view);
    const next = g.update([start.clone().add(new THREE.Vector2(0, 40))]);
    const y = V(0, 1, 0).applyQuaternion(next.quaternion);
    expect(y.z).toBeGreaterThan(0.1);
    expect(next.position.length()).toBeCloseTo(0, 6);
    // and dragging up tips it away
    const back = g.update([start.clone().add(new THREE.Vector2(0, -40))]);
    expect(V(0, 1, 0).applyQuaternion(back.quaternion).z).toBeLessThan(-0.1);
  });

  it("axis + 1 finger ignores movement along the axis", () => {
    const start = px(V(1, 0.5, 0), view);
    const g = startPlaneGesture({ kind: "axis", axis: 0 }, [start], pose(), view);
    const next = g.update([start.clone().add(new THREE.Vector2(80, 0))]);
    expect(next.quaternion.angleTo(new THREE.Quaternion())).toBeCloseTo(0, 6);
  });

  it("axis + 1 finger: about one radian per plane half-width dragged", () => {
    const start = px(V(0, 0, 0), view);
    const g = startPlaneGesture({ kind: "axis", axis: 1 }, [start], pose(), view);
    // the facing side of a vertical wheel moves sideways
    const next = g.update([px(V(2.5, 0, 0), view)]);
    // (a bit under 1: the facing side is nearer the camera, so moves more px)
    const angle = next.quaternion.angleTo(new THREE.Quaternion());
    expect(angle / ROTATION_GAIN).toBeGreaterThan(0.6);
    expect(angle / ROTATION_GAIN).toBeLessThan(1.1);
    // dragging right turns the face to the right (normal gains +x)
    expect(planeNormal(next.quaternion).x).toBeGreaterThan(0.5);
  });

  it("axis + 1 finger pointing at the viewer turns like a knob", () => {
    const end = new THREE.Quaternion().setFromAxisAngle(V(0, 1, 0), Math.PI / 2); // local X → -Z
    const start = { position: new THREE.Vector3(), quaternion: end };
    const g = startPlaneGesture({ kind: "axis", axis: 0 }, [px(V(1, 0, 0), view)], start, view);
    const next = g.update([px(V(0, 1, 0), view)]);
    expect(next.quaternion.angleTo(end)).toBeCloseTo((Math.PI / 2) * ROTATION_GAIN, 1);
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
    const a = Math.PI / 2 / ROTATION_GAIN;
    const next = g.update([
      px(V(-Math.cos(a), -Math.sin(a), 0), view),
      px(V(Math.cos(a), Math.sin(a), 0), view),
    ]);
    const x = V(1, 0, 0).applyQuaternion(next.quaternion);
    expect(x.y).toBeCloseTo(1, 2);
    expect(planeNormal(next.quaternion).z).toBeCloseTo(1, 2);
  });
});
