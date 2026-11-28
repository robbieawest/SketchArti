import * as THREE from "three";
import type { SketchDocument } from "../core/SketchDocument";
import type { StrokeRenderer } from "./StrokeRenderer";
import type { Viewport } from "./Viewport";
import { pickStrokeAnchor } from "./anchorPicking";

// Ribbon meshes are zero-width on the CPU (the shader gives them width), so
// triangle raycasting can never hit them. Strokes are picked the way
// Penzil's MeshLineRaycast did it: distance from the ray to each centerline
// segment, in world space.

export interface PickableStroke {
  id: string;
  /** Centerline xyz triplets, local space. */
  points: Float32Array;
  matrixWorld: THREE.Matrix4;
}

/**
 * The stroke whose centerline passes within `threshold` (world units) of
 * the ray, nearest to the ray origin. Returns undefined if none is close
 * enough.
 */
export function pickStroke(
  ray: THREE.Ray,
  strokes: Iterable<PickableStroke>,
  threshold = 0.08,
): string | undefined {
  const thresholdSq = threshold * threshold;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const onRay = new THREE.Vector3();
  const onSegment = new THREE.Vector3();

  let bestId: string | undefined;
  let bestAlong = Infinity;

  for (const stroke of strokes) {
    const p = stroke.points;
    for (let i = 0; i + 5 < p.length; i += 3) {
      a.fromArray(p, i).applyMatrix4(stroke.matrixWorld);
      b.fromArray(p, i + 3).applyMatrix4(stroke.matrixWorld);
      const distSq = ray.distanceSqToSegment(a, b, onRay, onSegment);
      if (distSq < thresholdSq) {
        const along = onRay.distanceToSquared(ray.origin);
        if (along < bestAlong) {
          bestAlong = along;
          bestId = stroke.id;
        }
      }
    }
  }
  return bestId;
}

/**
 * Every stroke whose centerline passes within `threshold` of the ray —
 * front to back, no early out. This is the segmentation pen's "collision
 * that goes through strokes".
 */
export function pickAllStrokes(
  ray: THREE.Ray,
  strokes: Iterable<PickableStroke>,
  threshold = 0.08,
): string[] {
  const thresholdSq = threshold * threshold;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const onRay = new THREE.Vector3();
  const onSegment = new THREE.Vector3();

  const hits: string[] = [];
  for (const stroke of strokes) {
    const p = stroke.points;
    for (let i = 0; i + 5 < p.length; i += 3) {
      a.fromArray(p, i).applyMatrix4(stroke.matrixWorld);
      b.fromArray(p, i + 3).applyMatrix4(stroke.matrixWorld);
      if (ray.distanceSqToSegment(a, b, onRay, onSegment) < thresholdSq) {
        hits.push(stroke.id);
        break;
      }
    }
  }
  return hits;
}

/** Collect pickable centerlines for the whole document. */
export function collectPickables(
  viewport: Viewport,
  doc: SketchDocument,
  strokeRenderer: StrokeRenderer,
): PickableStroke[] {
  viewport.scene.updateMatrixWorld();
  const candidates: PickableStroke[] = [];
  for (const stroke of doc.allStrokes()) {
    const group = strokeRenderer.groupFor(stroke.id);
    if (group) {
      candidates.push({
        id: stroke.id,
        points: stroke.points,
        matrixWorld: group.matrixWorld,
      });
    }
  }
  return candidates;
}

/**
 * Full cursor pick used by the select/erase tools: centerline distance
 * first, then the fill surfaces (fills are real triangle meshes, so a plain
 * raycast works — clicking anywhere inside a filled stroke hits it).
 */
export function pickStrokeAtCursor(
  ndc: THREE.Vector2,
  viewport: Viewport,
  doc: SketchDocument,
  strokeRenderer: StrokeRenderer,
): string | undefined {
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(ndc, viewport.camera);

  const candidates = collectPickables(viewport, doc, strokeRenderer);
  const fillGroups: THREE.Object3D[] = [];
  for (const stroke of doc.allStrokes()) {
    if (!stroke.fill.visible) continue;
    const group = strokeRenderer.groupFor(stroke.id);
    if (group) fillGroups.push(group);
  }

  const byCenterline = pickStroke(raycaster.ray, candidates);
  if (byCenterline) return byCenterline;

  // ribbon meshes in these groups are zero-width, so only fills can hit
  const hit = raycaster.intersectObjects(fillGroups, true)[0];
  return hit ? strokeRenderer.strokeIdFor(hit.object) : undefined;
}

/** Screen-space pick tolerances (CSS px) for erasing and marking strokes:
 *  tight for the mouse, a fingertip's worth for touch and pen. */
export const MARK_TOLERANCE_PX = { mouse: 6, touch: 12, pen: 8 } as const;

export function markTolerance(pointerType: string): number {
  return pointerType === "touch"
    ? MARK_TOLERANCE_PX.touch
    : pointerType === "pen"
      ? MARK_TOLERANCE_PX.pen
      : MARK_TOLERANCE_PX.mouse;
}

/**
 * The stroke whose centreline passes within `tolerancePx` of a point on
 * screen (CSS px from the canvas's top-left), nearest first. Unlike the
 * world-space `pickStroke`, the reach doesn't grow as the camera zooms in.
 */
export function pickStrokeOnScreen(
  screen: THREE.Vector2,
  viewport: Viewport,
  doc: SketchDocument,
  strokeRenderer: StrokeRenderer,
  tolerancePx: number,
): string | undefined {
  const rect = viewport.renderer.domElement.getBoundingClientRect();
  viewport.camera.updateMatrixWorld();
  return pickStrokeAnchor(
    screen,
    new THREE.Vector2(rect.width, rect.height),
    viewport.camera,
    collectPickables(viewport, doc, strokeRenderer),
    tolerancePx,
  )?.strokeId;
}

/**
 * The stroke under a pointer event: the mouse keeps the original pick
 * (`pickStrokeAtCursor`), a finger or pen gets a screen-space reach
 * (`MARK_TOLERANCE_PX`) since a fingertip is far less precise.
 */
export function pickStrokeForPointer(
  event: MouseEvent,
  viewport: Viewport,
  doc: SketchDocument,
  strokeRenderer: StrokeRenderer,
): string | undefined {
  const rect = viewport.renderer.domElement.getBoundingClientRect();
  const pointerType = "pointerType" in event ? (event as PointerEvent).pointerType : "mouse";
  if (pointerType === "touch" || pointerType === "pen") {
    return pickStrokeOnScreen(
      new THREE.Vector2(event.clientX - rect.left, event.clientY - rect.top),
      viewport,
      doc,
      strokeRenderer,
      markTolerance(pointerType),
    );
  }
  const ndc = new THREE.Vector2(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1,
  );
  return pickStrokeAtCursor(ndc, viewport, doc, strokeRenderer);
}
