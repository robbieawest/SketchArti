import * as THREE from "three";
import type { SketchDocument } from "../core/SketchDocument";
import type { Viewport } from "../engine/Viewport";
import type { HighlightKind, StrokeRenderer } from "../engine/StrokeRenderer";
import { collectPickables, markTolerance, type PickableStroke } from "../engine/picking";
import { pickStrokeAnchor } from "../engine/anchorPicking";

/** What a held touch button does to the strokes marked while it's down. */
export type MarkKind = "erase" | "add" | "remove";

const MARK_HIGHLIGHT: Record<MarkKind, HighlightKind> = {
  erase: "erase",
  add: "part",
  remove: "unmark",
};

/** Sample a fast swipe at least this often (CSS px), so it can't skip a
 *  stroke between two pointer events. */
const SAMPLE_STEP_PX = 5;

/**
 * Touch quasi-mode (Lee, Kim & Bae 2022, Figs. 7b, 8): while one hand holds
 * an on-screen button, the other marks strokes by sweeping a finger or the
 * Pencil over them. Each time the finger comes onto a stroke it toggles,
 * so going back over a marked stroke unmarks it (sliding along one stroke
 * doesn't flicker). Marked strokes light up; nothing changes until the
 * button is released, when the editor applies `end()`'s result as one undo
 * step. See TOUCH_MODE.md.
 *
 * Claims every finger/pen touch-down on the canvas while marking
 * (`Viewport.modalInterceptor`), so neither the active tool nor the camera
 * sees them.
 */
export class StrokeMarker {
  private kind?: MarkKind;
  private accepts: (strokeId: string) => boolean = () => true;
  private readonly marked = new Set<string>();
  /** Highlights the marked strokes had before, restored afterwards. */
  private readonly previous = new Map<string, HighlightKind | undefined>();
  /** Active marking pointers: last position, type, and the stroke under
   *  them at the last sample (a stroke toggles only on entering it). */
  private readonly pointers = new Map<
    number,
    { px: THREE.Vector2; type: string; over?: string }
  >();

  constructor(
    private readonly viewport: Viewport,
    private readonly doc: SketchDocument,
    private readonly strokeRenderer: StrokeRenderer,
  ) {}

  get active(): boolean {
    return this.kind !== undefined;
  }

  get count(): number {
    return this.marked.size;
  }

  /** Start marking; `accepts` filters which strokes can be marked (e.g.
   *  only strokes in a part, for "remove"). */
  begin(kind: MarkKind, accepts: (strokeId: string) => boolean = () => true): void {
    this.cancel();
    this.kind = kind;
    this.accepts = accepts;
    this.viewport.modalInterceptor = this.intercept;
    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);
    window.addEventListener("pointercancel", this.onPointerUp);
  }

  /** Stop marking and return the marked strokes that still exist. */
  end(): string[] {
    const ids = [...this.marked].filter((id) => this.doc.getStroke(id));
    this.stop();
    return ids;
  }

  cancel(): void {
    this.stop();
  }

  private stop(): void {
    if (this.viewport.modalInterceptor === this.intercept) {
      this.viewport.modalInterceptor = undefined;
    }
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerUp);
    for (const [id, kind] of this.previous) {
      if (kind) this.strokeRenderer.setHighlight(id, true, kind);
      else this.strokeRenderer.setHighlight(id, false);
    }
    this.previous.clear();
    this.marked.clear();
    this.pointers.clear();
    this.kind = undefined;
  }

  private intercept = (event: PointerEvent): boolean => {
    if (!this.kind) return false;
    const px = this.toCanvas(event);
    const pointer = { px, type: event.pointerType, over: undefined };
    this.pointers.set(event.pointerId, pointer);
    this.markAt([px], pointer);
    return true;
  };

  private onPointerMove = (event: PointerEvent): void => {
    const pointer = this.pointers.get(event.pointerId);
    if (!pointer) return;
    const to = this.toCanvas(event);
    const steps = Math.max(1, Math.ceil(pointer.px.distanceTo(to) / SAMPLE_STEP_PX));
    const samples: THREE.Vector2[] = [];
    for (let i = 1; i <= steps; i++) samples.push(pointer.px.clone().lerp(to, i / steps));
    this.markAt(samples, pointer);
    pointer.px = to;
  };

  private onPointerUp = (event: PointerEvent): void => {
    this.pointers.delete(event.pointerId);
  };

  /** Walk the samples, toggling each stroke the pointer comes onto (one
   *  stroke list for all samples). */
  private markAt(
    samples: THREE.Vector2[],
    pointer: { type: string; over?: string },
  ): void {
    const kind = this.kind;
    if (!kind) return;
    const strokes: PickableStroke[] = collectPickables(this.viewport, this.doc, this.strokeRenderer);
    const rect = this.viewport.renderer.domElement.getBoundingClientRect();
    const size = new THREE.Vector2(rect.width, rect.height);
    this.viewport.camera.updateMatrixWorld();
    const tolerance = markTolerance(pointer.type);
    for (const px of samples) {
      const id = pickStrokeAnchor(px, size, this.viewport.camera, strokes, tolerance)?.strokeId;
      const entered = id !== undefined && id !== pointer.over;
      pointer.over = id;
      if (!entered || !this.accepts(id)) continue;
      if (this.marked.has(id)) {
        this.marked.delete(id);
        const before = this.previous.get(id);
        this.previous.delete(id);
        if (before) this.strokeRenderer.setHighlight(id, true, before);
        else this.strokeRenderer.setHighlight(id, false);
      } else {
        this.marked.add(id);
        this.previous.set(id, this.strokeRenderer.highlightOf(id));
        this.strokeRenderer.setHighlight(id, true, MARK_HIGHLIGHT[kind]);
      }
    }
  }

  private toCanvas(event: PointerEvent): THREE.Vector2 {
    const rect = this.viewport.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(event.clientX - rect.left, event.clientY - rect.top);
  }
}
