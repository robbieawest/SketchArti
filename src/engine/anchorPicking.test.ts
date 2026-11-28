import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { pickGridAnchor, pickStrokeAnchor } from "./anchorPicking";

const size = new THREE.Vector2(800, 600);

/** Camera on +z looking at the origin. */
function frontCamera(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(50, size.x / size.y, 0.1, 100);
  camera.position.set(0, 0, 10);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return camera;
}

function stroke(id: string, points: number[]) {
  return { id, points: new Float32Array(points), matrixWorld: new THREE.Matrix4() };
}

function screenOf(p: THREE.Vector3, camera: THREE.Camera): THREE.Vector2 {
  const v = p.clone().project(camera);
  return new THREE.Vector2(((v.x + 1) / 2) * size.x, ((1 - v.y) / 2) * size.y);
}

describe("pickStrokeAnchor", () => {
  const camera = frontCamera();
  // a horizontal line along x at y = 1
  const line = stroke("line", [-2, 1, 0, -1, 1, 0, 0, 1, 0, 1, 1, 0, 2, 1, 0]);

  it("anchors on the stroke near the tap, with its tangent", () => {
    const tap = screenOf(new THREE.Vector3(0.5, 1, 0), camera).add(new THREE.Vector2(0, 10));
    const hit = pickStrokeAnchor(tap, size, camera, [line])!;
    expect(hit.on).toBe("stroke");
    expect(hit.strokeId).toBe("line");
    expect(hit.point.x).toBeCloseTo(0.5, 2);
    expect(hit.point.y).toBeCloseTo(1, 6);
    expect(Math.abs(hit.tangent.x)).toBeCloseTo(1, 6);
  });

  it("misses when the tap is too far away", () => {
    const tap = screenOf(new THREE.Vector3(0, 1, 0), camera).add(new THREE.Vector2(0, 60));
    expect(pickStrokeAnchor(tap, size, camera, [line])).toBeUndefined();
  });

  it("prefers the stroke in front when two overlap on screen", () => {
    const front = stroke("front", [-1, 0, 2, 1, 0, 2]);
    const back = stroke("back", [-1, 0, -2, 1, 0, -2]);
    const tap = screenOf(new THREE.Vector3(0, 0, 0), camera);
    expect(pickStrokeAnchor(tap, size, camera, [back, front])!.strokeId).toBe("front");
  });
});

describe("pickGridAnchor", () => {
  // looking down at the ground from above and in front
  const camera = new THREE.PerspectiveCamera(50, size.x / size.y, 0.1, 100);
  camera.position.set(0.3, 8, 6);
  camera.lookAt(0.3, 0, 0);
  camera.updateMatrixWorld();

  it("snaps to the nearest grid line, tangent along it", () => {
    const tap = screenOf(new THREE.Vector3(1.03, 0, 0.5), camera);
    const hit = pickGridAnchor(tap, size, camera)!;
    expect(hit.on).toBe("grid");
    expect(hit.point.x).toBeCloseTo(1, 6);
    expect(hit.point.y).toBe(0);
    expect(hit.tangent).toEqual({ x: 0, y: 0, z: 1 });
  });

  it("misses between lines", () => {
    const tap = screenOf(new THREE.Vector3(0.5, 0, 0.5), camera);
    expect(pickGridAnchor(tap, size, camera)).toBeUndefined();
  });

  it("misses when the tap is above the horizon", () => {
    expect(pickGridAnchor(new THREE.Vector2(400, 0), size, frontCamera())).toBeUndefined();
  });
});
