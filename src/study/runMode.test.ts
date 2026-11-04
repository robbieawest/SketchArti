import { describe, expect, it } from "vitest";
import { runModeFromPath } from "./runMode";

describe("runModeFromPath", () => {
  it("defaults to the study", () => {
    expect(runModeFromPath("/")).toBe("study");
    expect(runModeFromPath("/SketchArti/")).toBe("study");
    expect(runModeFromPath("/SketchArti/index.html")).toBe("study");
    expect(runModeFromPath("/SketchArti")).toBe("study");
  });

  it("picks test and data viewer from the last segment", () => {
    expect(runModeFromPath("/SketchArti/test/")).toBe("test");
    expect(runModeFromPath("/SketchArti/test")).toBe("test");
    expect(runModeFromPath("/SketchArti/test/index.html")).toBe("test");
    expect(runModeFromPath("/dataview/")).toBe("viewer");
    expect(runModeFromPath("/SketchArti/dataview")).toBe("viewer");
  });

  it("ignores other paths", () => {
    expect(runModeFromPath("/SketchArti/testing/")).toBe("study");
    expect(runModeFromPath("/SketchArti/constructor/")).toBe("study");
  });
});
