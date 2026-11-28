import { describe, expect, it } from "vitest";
import { lockedDofs, type Joint } from "../core/types";
import { isAncestorPart } from "./ArticulateTool";

const joint = (id: string, parent: string, child: string): Joint => ({
  id,
  name: id,
  parentPartId: parent,
  childPartId: child,
  pivot: { x: 0, y: 0, z: 0 },
  axis: { x: 1, y: 0, z: 0 },
  dofs: lockedDofs(),
});

describe("isAncestorPart", () => {
  const joints = [joint("j1", "body", "arm"), joint("j2", "arm", "hand"), joint("j3", "body", "leg")];
  it("finds parents and grandparents", () => {
    expect(isAncestorPart(joints, "body", "hand")).toBe(true);
    expect(isAncestorPart(joints, "arm", "hand")).toBe(true);
  });
  it("rejects descendants, siblings and the part itself", () => {
    expect(isAncestorPart(joints, "hand", "body")).toBe(false);
    expect(isAncestorPart(joints, "leg", "hand")).toBe(false);
    expect(isAncestorPart(joints, "arm", "arm")).toBe(false);
  });
});
