import { describe, expect, it } from "vitest";
import { SketchDocument } from "../core/SketchDocument";
import { UndoStack, collapseCommand } from "../core/undo";
import type { Stroke } from "../core/types";
import { identityTransform, newStrokeId } from "../core/types";
import type { Viewport } from "../engine/Viewport";
import { ExplodeTool } from "./ExplodeTool";

function makeStroke(x: number, partId: string): Stroke {
  const t = identityTransform();
  t.position.x = x;
  return {
    id: newStrokeId(),
    points: new Float32Array([0, 0, 0, 1, 0, 0]),
    pressure: new Float32Array(2),
    style: { visible: true, color: "#000", width: 0.01 },
    fill: { visible: false, color: "#000" },
    transform: t,
    surface: { shape: "plane", transform: identityTransform() },
    partId,
  };
}

const viewport = { invalidate() {} } as unknown as Viewport;

function threeParts() {
  const doc = new SketchDocument();
  const strokes: Stroke[] = [];
  ["a", "b", "c"].forEach((id, i) => {
    doc.addPart({ id, name: id });
    const s = makeStroke(i * 2 - 2, id);
    doc.addStroke(s);
    strokes.push(s);
  });
  return { doc, strokes };
}

describe("ExplodeTool held spread (touch, Fig. 9)", () => {
  it("keeps the held part still and spreads the others away from it", () => {
    const { doc, strokes } = threeParts();
    const undo = new UndoStack();
    const tool = new ExplodeTool(viewport, doc, undo);
    expect(tool.beginHeld("a")).toBe(true);
    tool.updateHeld(1);
    tool.endHeld();
    const x = (i: number) => doc.getStroke(strokes[i].id)!.transform.position.x;
    expect(x(0)).toBeCloseTo(-2, 6); // held
    expect(x(1)).toBeGreaterThan(0);
    expect(x(2)).toBeGreaterThan(x(1) + 2); // the far part moves furthest
    expect(doc.exploded).toBe(true);

    // one undo step, and collapse puts everything back
    undo.undo();
    expect(x(2)).toBeCloseTo(2, 6);
    undo.redo();
    undo.push(collapseCommand(doc));
    expect(x(1)).toBeCloseTo(0, 6);
    expect(x(2)).toBeCloseTo(2, 6);
    expect(doc.exploded).toBe(false);
  });

  it("never pulls parts in past their place", () => {
    const { doc, strokes } = threeParts();
    const tool = new ExplodeTool(viewport, doc, new UndoStack());
    tool.beginHeld("b");
    tool.updateHeld(-3);
    expect(doc.getStroke(strokes[0].id)!.transform.position.x).toBeCloseTo(-2, 6);
    tool.endHeld();
  });

  it("a second pull on the same part can pull the others back in", () => {
    const { doc, strokes } = threeParts();
    const tool = new ExplodeTool(viewport, doc, new UndoStack());
    const x = (i: number) => doc.getStroke(strokes[i].id)!.transform.position.x;
    tool.beginHeld("a");
    tool.updateHeld(1);
    tool.endHeld();
    const spread = x(2);
    tool.beginHeld("a");
    tool.updateHeld(-0.5); // halfway back
    expect(x(2)).toBeLessThan(spread);
    expect(x(2)).toBeGreaterThan(2);
    tool.updateHeld(-5); // all the way: back in place, not past it
    expect(x(1)).toBeCloseTo(0, 6);
    expect(x(2)).toBeCloseTo(2, 6);
    expect(doc.exploded).toBe(false);
    tool.endHeld();
  });
});
