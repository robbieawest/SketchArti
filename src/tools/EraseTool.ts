import * as THREE from "three";
import type { SketchDocument } from "../core/SketchDocument";
import type { UndoStack } from "../core/undo";
import { removeStrokeCommand } from "../core/undo";
import type { Viewport } from "../engine/Viewport";
import type { StrokeRenderer } from "../engine/StrokeRenderer";
import { markTolerance, pickStrokeOnScreen } from "../engine/picking";

/** Left-drag erases every stroke the cursor passes over (within a few
 *  screen pixels, `MARK_TOLERANCE_PX`). Each removal is its own undoable
 *  command, like Penzil. */
export class EraseTool {
  private erasing = false;

  constructor(
    private readonly viewport: Viewport,
    private readonly doc: SketchDocument,
    private readonly undo: UndoStack,
    private readonly strokeRenderer: StrokeRenderer,
  ) {}

  attach(): void {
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
    this.erasing = false;
  }

  private onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || this.viewport.cameraOwnsPointer) return;
    this.erasing = true;
    this.eraseAt(event);
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (this.erasing) this.eraseAt(event);
  };

  private onPointerUp = (): void => {
    this.erasing = false;
  };

  private eraseAt(event: PointerEvent): void {
    const rect = this.viewport.renderer.domElement.getBoundingClientRect();
    const hitId = pickStrokeOnScreen(
      new THREE.Vector2(event.clientX - rect.left, event.clientY - rect.top),
      this.viewport,
      this.doc,
      this.strokeRenderer,
      markTolerance(event.pointerType),
    );
    if (hitId) {
      this.undo.push(removeStrokeCommand(this.doc, hitId));
    }
  }
}
