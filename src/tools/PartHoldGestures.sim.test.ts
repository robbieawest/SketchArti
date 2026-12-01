import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { SketchDocument } from "../core/SketchDocument";
import { UndoStack } from "../core/undo";
import { identityTransform, newStrokeId, type Stroke } from "../core/types";
import { ExplodeTool } from "./ExplodeTool";
import { PartHoldGestures } from "./PartHoldGestures";

// minimal DOM stand-ins (node environment)
class FakeEvent extends Event {
  constructor(type: string, init: Record<string, unknown> = {}) {
    super(type, init);
    for (const [k, v] of Object.entries(init)) {
      if (!(k in Event.prototype)) Object.defineProperty(this, k, { value: v });
    }
  }
}
const g = globalThis as Record<string, unknown>;
const win = new EventTarget();
g.window = win;
g.PointerEvent = class extends FakeEvent {};

function stroke(x: number, partId: string): Stroke {
  const t = identityTransform();
  t.position.x = x;
  return {
    id: newStrokeId(),
    points: new Float32Array([-0.3, 0, 0, 0.3, 0, 0]),
    pressure: new Float32Array(2),
    style: { visible: true, color: "#000", width: 0.01 },
    fill: { visible: false, color: "#000" },
    transform: t,
    surface: { shape: "plane", transform: identityTransform() },
    partId,
  };
}

describe("PartHoldGestures (simulated touches)", () => {
  it("hold a part, drag on empty space with a second finger → explodes", () => {
    const doc = new SketchDocument();
    const strokes: Stroke[] = [];
    ["a", "b"].forEach((id, i) => {
      doc.addPart({ id, name: id });
      const s = stroke(i * 4 - 2, id);
      doc.addStroke(s);
      strokes.push(s);
    });
    const camera = new THREE.PerspectiveCamera(50, 800 / 600, 0.1, 100);
    camera.position.set(0, 0, 10);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const interceptors: ((e: PointerEvent) => boolean)[] = [];
    const dom = Object.assign(new EventTarget(), {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    });
    // as in a browser, events dispatched on the canvas bubble up to window
    dom.dispatchEvent = (event: Event) => win.dispatchEvent(event);
    const viewport = {
      camera,
      scene: new THREE.Scene(),
      renderer: { domElement: dom },
      invalidate() {},
      addTouchInterceptor: (fn: (e: PointerEvent) => boolean) => interceptors.push(fn),
      removeTouchInterceptor() {},
    };
    const groups = new Map(strokes.map((s) => {
      const group = new THREE.Group();
      group.position.set(s.transform.position.x, 0, 0);
      group.updateMatrixWorld();
      return [s.id, group];
    }));
    const renderer = {
      groupFor: (id: string) => groups.get(id),
      highlightOf: () => undefined,
      setHighlight() {},
    };
    const explode = new ExplodeTool(viewport as never, doc, new UndoStack());
    const gestures = new PartHoldGestures(viewport as never, doc, renderer as never, explode);
    gestures.enabled = () => true;
    gestures.attach();

    const px = (p: THREE.Vector3) => {
      const v = p.clone().project(camera);
      return { clientX: ((v.x + 1) / 2) * 800, clientY: ((1 - v.y) / 2) * 600 };
    };
    const down = (id: number, at: { clientX: number; clientY: number }, primary: boolean) =>
      interceptors.some((fn) =>
        fn({ pointerId: id, pointerType: "touch", isPrimary: primary, ...at } as unknown as PointerEvent),
      );
    const move = (id: number, at: { clientX: number; clientY: number }) =>
      win.dispatchEvent(Object.assign(new Event("pointermove"), { pointerId: id, ...at }));

    let now = 1000;
    g.performance = { now: () => now };
    // both fingers down together: a pinch, left to the camera
    expect(down(1, px(new THREE.Vector3(-2, 0, 0)), true)).toBe(false);
    expect(down(2, px(new THREE.Vector3(0, 2, 0)), false)).toBe(false);
    win.dispatchEvent(Object.assign(new Event("pointerup"), { pointerId: 2 }));
    win.dispatchEvent(Object.assign(new Event("pointerup"), { pointerId: 1 }));

    expect(down(1, px(new THREE.Vector3(-2, 0, 0)), true)).toBe(false); // hold part a: the tool's
    now += 400;
    const start = px(new THREE.Vector3(0, 2, 0)); // empty space
    expect(down(2, start, false)).toBe(true); // claimed: a pull
    move(2, { clientX: start.clientX, clientY: start.clientY - 200 });
    expect(doc.exploded).toBe(true);
    expect(doc.getStroke(strokes[0].id)!.transform.position.x).toBeCloseTo(-2, 6); // held part stays
    expect(doc.getStroke(strokes[1].id)!.transform.position.x).toBeGreaterThan(2);
    // the holding finger is still tracked: lifting it ends the pull, and the
    // next pull starts afresh
    const spread = doc.getStroke(strokes[1].id)!.transform.position.x;
    win.dispatchEvent(Object.assign(new Event("pointerup"), { pointerId: 1 }));
    move(2, { clientX: start.clientX, clientY: start.clientY - 300 });
    expect(doc.getStroke(strokes[1].id)!.transform.position.x).toBeCloseTo(spread, 6);
    win.dispatchEvent(Object.assign(new Event("pointerup"), { pointerId: 2 }));

    // hold the same part again and pull: it spreads further
    now += 1000;
    expect(down(3, px(new THREE.Vector3(-2, 0, 0)), true)).toBe(false);
    now += 400;
    expect(down(4, start, false)).toBe(true);
    move(4, { clientX: start.clientX, clientY: start.clientY - 200 });
    expect(doc.getStroke(strokes[1].id)!.transform.position.x).toBeGreaterThan(spread + 0.5);
  });
});
