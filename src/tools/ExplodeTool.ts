import * as THREE from "three";
import type { SketchDocument } from "../core/SketchDocument";
import type { UndoStack } from "../core/undo";
import {
  explodeStateCommand,
  type PartOffsetChange,
  type StrokeTransformChange,
} from "../core/undo";
import { computeExplodeLayout } from "../core/explode";
import type { Transform, Vec3 } from "../core/types";
import { cloneTransform } from "../core/types";
import type { Viewport } from "../engine/Viewport";

/** Upper bound on the explode factor (1 = the standard spread). */
const MAX_FACTOR = 4;
/** Dragging this fraction of the viewport's smaller dimension away from the
 *  model center adds one unit of explode factor. */
const DRAG_FRACTION = 0.2;

/**
 * Drag-to-explode: while attached (explode mode on, no other tool active),
 * left-dragging away from the model's center pushes every part outward
 * along its explode direction; dragging back in reduces the spread, but
 * never past the original pose (the factor is clamped to [0, MAX_FACTOR] —
 * no imploding). Each drag is one undoable command. Detaching keeps the
 * exploded layout so other tools can work on it; only turning explode mode
 * off (in the Parts panel) collapses back to the original pose.
 */
export class ExplodeTool {
  /** Per-part outward offset at factor 1, computed from the rest pose. */
  private baseOffsets = new Map<string, Vec3>();
  private center: Vec3 = { x: 0, y: 0, z: 0 };
  private dragging = false;
  private startFactor = 0;
  private startDistance = 0;
  private factor = 0;
  /** Stroke transforms and part offsets captured at drag start; each frame
   *  re-derives from these so nothing accumulates within a drag. */
  private baselineTransforms = new Map<string, Transform>();
  private strokeParts = new Map<string, string>();
  private baselineOffsets = new Map<string, Vec3 | undefined>();

  constructor(
    private readonly viewport: Viewport,
    private readonly doc: SketchDocument,
    private readonly undo: UndoStack,
  ) {}

  private attachedNow = false;

  attach(): void {
    this.attachedNow = true;
    const layout = computeExplodeLayout(this.doc);
    this.baseOffsets = layout.offsets;
    this.center = layout.center;
    const dom = this.viewport.renderer.domElement;
    dom.addEventListener("pointerdown", this.onPointerDown);
    dom.addEventListener("pointermove", this.onPointerMove);
    dom.addEventListener("pointerup", this.onPointerUp);
    dom.addEventListener("pointercancel", this.onPointerUp);
  }

  detach(): void {
    const dom = this.viewport.renderer.domElement;
    dom.removeEventListener("pointerdown", this.onPointerDown);
    dom.removeEventListener("pointermove", this.onPointerMove);
    dom.removeEventListener("pointerup", this.onPointerUp);
    dom.removeEventListener("pointercancel", this.onPointerUp);
    if (this.dragging) this.endDrag();
    this.attachedNow = false;
    this.baseOffsets.clear();
  }

  /** Jump straight to `factor` as one undoable adjustment — used for the
   *  small initial spread when explode mode is turned on. */
  setFactor(factor: number): void {
    if (this.baseOffsets.size === 0) return;
    this.beginAdjust();
    this.applyFactor(Math.min(Math.max(factor, 0), MAX_FACTOR));
    this.endDrag();
  }

  private onPointerDown = (event: PointerEvent): void => {
    // touch explodes by holding a part (`beginHeld`), not by this drag
    if (event.pointerType !== "mouse") return;
    if (event.button !== 0 || this.viewport.cameraOwnsPointer) return;
    if (this.baseOffsets.size === 0) return;
    this.dragging = true;
    this.viewport.renderer.domElement.setPointerCapture(event.pointerId);
    this.startDistance = this.cursorDistance(event);
    this.beginAdjust();
  };

  /** Capture the baselines one adjustment (drag or jump) re-derives from. */
  private beginAdjust(): void {
    // derive the factor from the stored offsets so undo/redo between drags
    // can't leave the tool out of sync with the document
    this.startFactor = this.currentFactor();
    this.factor = this.startFactor;

    this.baselineTransforms.clear();
    this.strokeParts.clear();
    this.baselineOffsets.clear();
    for (const partId of this.baseOffsets.keys()) {
      const offset = this.doc.getPart(partId)?.explodeOffset;
      this.baselineOffsets.set(partId, offset ? { ...offset } : undefined);
      for (const stroke of this.doc.strokesInPart(partId)) {
        this.baselineTransforms.set(stroke.id, cloneTransform(stroke.transform));
        this.strokeParts.set(stroke.id, partId);
      }
    }
  }

  private onPointerMove = (event: PointerEvent): void => {
    if (!this.dragging) return;
    const rect = this.viewport.renderer.domElement.getBoundingClientRect();
    const scale = DRAG_FRACTION * Math.min(rect.width, rect.height);
    const raw =
      this.startFactor + (this.cursorDistance(event) - this.startDistance) / scale;
    this.applyFactor(Math.min(Math.max(raw, 0), MAX_FACTOR));
  };

  private onPointerUp = (): void => {
    if (this.dragging) this.endDrag();
  };

  /** Screen-space distance (px) between the cursor and the model center. */
  private cursorDistance(event: PointerEvent): number {
    const rect = this.viewport.renderer.domElement.getBoundingClientRect();
    const projected = new THREE.Vector3(
      this.center.x,
      this.center.y,
      this.center.z,
    ).project(this.viewport.camera);
    const cx = rect.left + ((projected.x + 1) / 2) * rect.width;
    const cy = rect.top + ((1 - projected.y) / 2) * rect.height;
    return Math.hypot(event.clientX - cx, event.clientY - cy);
  }

  private currentFactor(): number {
    for (const [partId, base] of this.baseOffsets) {
      const length = Math.hypot(base.x, base.y, base.z);
      if (length < 1e-9) continue;
      const offset = this.doc.getPart(partId)?.explodeOffset;
      return offset ? Math.hypot(offset.x, offset.y, offset.z) / length : 0;
    }
    return 0;
  }

  // --- touch: hold a part, pull the others away (Fig. 9) ---

  /** Per-part outward direction of the touch spread (layout offsets
   *  relative to the held part's, so the held part stays put). */
  private heldOffsets?: Map<string, Vec3>;
  private heldAmount = 0;
  /** How far this touch may pull back in (≤ 0): until the first part is
   *  back at its place along its pull direction, never past it. */
  private heldMin = 0;

  /**
   * Start spreading the parts away from `partId`, which stays where it is
   * (paper Fig. 9: hold a part, pull the others apart). Works on top of any
   * existing spread. Returns false if there is nothing to spread.
   */
  beginHeld(partId: string): boolean {
    if (this.dragging || this.heldOffsets) return false;
    const layout = computeExplodeLayout(this.doc);
    const held = layout.offsets.get(partId) ?? { x: 0, y: 0, z: 0 };
    const relative = new Map<string, Vec3>();
    for (const [id, base] of layout.offsets) {
      relative.set(id, { x: base.x - held.x, y: base.y - held.y, z: base.z - held.z });
    }
    if (relative.size < 2) return false;
    this.heldOffsets = relative;
    this.baseOffsets = layout.offsets;
    this.beginAdjust();
    this.heldAmount = 0;
    // pulling back in is allowed while every moving part still has spread
    // left along its direction
    let room = Infinity;
    for (const [id, dir] of relative) {
      const lengthSq = dir.x * dir.x + dir.y * dir.y + dir.z * dir.z;
      if (lengthSq < 1e-12) continue; // the held part doesn't move
      const offset = this.baselineOffsets.get(id) ?? { x: 0, y: 0, z: 0 };
      const along = (offset.x * dir.x + offset.y * dir.y + offset.z * dir.z) / lengthSq;
      room = Math.min(room, Math.max(along, 0));
    }
    this.heldMin = Number.isFinite(room) ? -room : 0;
    return true;
  }

  /** Spread by `amount` (1 = the standard spread) beyond where this touch
   *  started; negative pulls the parts back in, at most until they're back
   *  in place. */
  updateHeld(amount: number): void {
    const relative = this.heldOffsets;
    if (!relative) return;
    const delta = Math.min(Math.max(amount, this.heldMin), MAX_FACTOR);
    this.heldAmount = delta;
    for (const [strokeId, baseline] of this.baselineTransforms) {
      const dir = relative.get(this.strokeParts.get(strokeId)!)!;
      const t = cloneTransform(baseline);
      t.position.x += dir.x * delta;
      t.position.y += dir.y * delta;
      t.position.z += dir.z * delta;
      this.doc.setStrokeTransform(strokeId, t);
    }
    let any = false;
    for (const [partId, dir] of relative) {
      const before = this.baselineOffsets.get(partId) ?? { x: 0, y: 0, z: 0 };
      const offset = {
        x: before.x + dir.x * delta,
        y: before.y + dir.y * delta,
        z: before.z + dir.z * delta,
      };
      const zero = Math.hypot(offset.x, offset.y, offset.z) < 1e-9;
      any ||= !zero;
      this.doc.setPartExplodeOffset(partId, zero ? undefined : offset);
    }
    this.doc.setExploded(any);
    this.viewport.invalidate();
  }

  /** End the touch spread: one undoable "Adjust explode". */
  endHeld(): void {
    if (!this.heldOffsets) return;
    this.heldOffsets = undefined;
    // endDrag compares factors; mark this one as changed if it moved
    this.factor = this.startFactor + this.heldAmount;
    this.endDrag();
    if (!this.attachedNow) this.baseOffsets.clear();
  }

  private applyFactor(factor: number): void {
    this.factor = factor;
    const delta = factor - this.startFactor;
    for (const [strokeId, baseline] of this.baselineTransforms) {
      const base = this.baseOffsets.get(this.strokeParts.get(strokeId)!)!;
      const t = cloneTransform(baseline);
      t.position.x += base.x * delta;
      t.position.y += base.y * delta;
      t.position.z += base.z * delta;
      this.doc.setStrokeTransform(strokeId, t);
    }
    for (const [partId, base] of this.baseOffsets) {
      this.doc.setPartExplodeOffset(
        partId,
        factor > 1e-9
          ? { x: base.x * factor, y: base.y * factor, z: base.z * factor }
          : undefined,
      );
    }
    this.doc.setExploded(factor > 1e-9);
    this.viewport.invalidate();
  }

  private endDrag(): void {
    this.dragging = false;
    if (this.factor === this.startFactor) return;

    const strokeChanges: StrokeTransformChange[] = [];
    for (const [id, before] of this.baselineTransforms) {
      const stroke = this.doc.getStroke(id);
      if (stroke) {
        strokeChanges.push({ id, before, after: cloneTransform(stroke.transform) });
      }
    }
    const offsetChanges: PartOffsetChange[] = [];
    for (const [partId, before] of this.baselineOffsets) {
      const after = this.doc.getPart(partId)?.explodeOffset;
      offsetChanges.push({ partId, before, after: after ? { ...after } : undefined });
    }
    this.baselineTransforms.clear();
    this.strokeParts.clear();
    this.baselineOffsets.clear();
    this.undo.push(
      explodeStateCommand(this.doc, "Adjust explode", strokeChanges, offsetChanges),
    );
  }
}
