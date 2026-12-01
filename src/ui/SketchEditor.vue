<template>
  <div class="editor">
    <div ref="viewportEl" class="viewport"></div>

    <!-- the hold buttons' marking squiggles (touch) -->
    <svg v-if="markTrails.length > 0" class="mark-trails" :class="holdKind ?? ''" aria-hidden="true">
      <polyline v-for="(points, i) in markTrails" :key="i" :points="points" />
    </svg>

    <!-- One overlay grid over the canvas, so regions can never overlap:
         tool palette (left column) · options bar (top row) · panels (right
         column) · tips button + popup (bottom of the free area). The grid itself lets
         pointer events through to the canvas; only its contents take them. -->
    <div class="overlay">
      <nav class="palette" :class="{ compact: touchUi }" aria-label="Tools">
        <button
          v-for="tool in paletteTools"
          :key="tool.name"
          class="tool"
          :class="{ active: activeTool === tool.name }"
          :title="tool.title"
          @click="toggleTool(tool.name)"
        >
          <span class="tool-label">{{ tool.label }}</span>
          <kbd v-if="!touchUi">{{ tool.key }}</kbd>
        </button>
      </nav>

      <!-- touch: hold buttons for the left thumb; the other hand marks
           strokes, letting go applies it (TOUCH_MODE.md) -->
      <div v-if="touchUi && holdButtons.length > 0" class="hold-stack">
        <button
          v-for="kind in holdButtons"
          :key="kind"
          class="hold"
          :class="[kind, { held: holdKind === kind }]"
          :aria-label="HOLD_LABELS[kind]"
          :title="HOLD_TITLES[kind]"
          @pointerdown="startHold(kind, $event)"
          @pointerup="endHold"
          @pointercancel="cancelHold"
          @contextmenu.prevent
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <template v-if="kind === 'erase'">
              <path d="M8 20h12" />
              <path d="M4.5 15.5l9-9a2 2 0 0 1 2.8 0l2.2 2.2a2 2 0 0 1 0 2.8L12 18H7l-2.5-2.5z" />
              <path d="M9 11l5 5" />
            </template>
            <template v-else>
              <rect x="4" y="4" width="16" height="16" rx="3" />
              <path d="M8 12h8" />
              <path v-if="kind === 'add'" d="M12 8v8" />
            </template>
          </svg>
        </button>
      </div>

      <div class="topbar">
        <!-- options for the active tool -->
        <div class="options">
          <template v-if="activeTool === 'draw'">
            <div v-if="touchUi" class="group finger-mode" role="radiogroup" aria-label="Touch mode">
              <button
                role="radio"
                aria-label="Manipulate"
                :aria-checked="fingerMode === 'manipulate'"
                :class="{ active: fingerMode === 'manipulate' }"
                title="Manipulate — tap strokes or grid lines to place position anchors; hold an axis, the bezel or the centre and drag with another finger to rotate or translate it; drag empty space to orbit"
                @click="setFingerMode('manipulate')"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M8 12V5.5a1.5 1.5 0 0 1 3 0V11" />
                  <path d="M11 10V4.5a1.5 1.5 0 0 1 3 0V11" />
                  <path d="M14 10.5V6a1.5 1.5 0 0 1 3 0v7.5c0 4-2.5 6.5-6 6.5-2.6 0-4-1.2-5.4-3.2L3.8 14a1.5 1.5 0 0 1 2.4-1.8L8 14" />
                </svg>
              </button>
              <button
                role="radio"
                aria-label="Draw"
                :aria-checked="fingerMode === 'draw'"
                :class="{ active: fingerMode === 'draw' }"
                title="Draw — one finger draws; two fingers pan and zoom; three fingers orbit"
                @click="setFingerMode('draw')"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M4 20l4-1 11-11-3-3L5 16l-1 4z" />
                  <path d="M14 7l3 3" />
                </svg>
              </button>
            </div>
            <div v-if="!touchUi" class="group">
              <span class="caption">Plane</span>
              <button
                v-for="o in ORIENTATIONS"
                :key="o.name"
                :title="o.title"
                @click="orientPlane(o.name)"
              >
                {{ o.label }}
              </button>
              <button
                title="Put the drawing plane back at the origin (position, rotation and scale)"
                @click="surface?.resetTransform()"
              >
                Reset
              </button>
              <button
                :class="{ active: !canvasVisible }"
                title="Hide the drawing plane (drawing still works while hidden)"
                @click="toggleCanvasVisible"
              >
                {{ canvasVisible ? "Hide" : "Show" }}
              </button>
            </div>
            <div v-if="!touchUi" class="group">
              <span class="caption">Gizmo</span>
              <button
                title="What the plane's gizmo does — press T (move), R (rotate) or S (scale), or click to cycle"
                @click="cycleGizmoMode"
              >
                {{ GIZMO_LABELS[gizmoMode] }}
              </button>
              <select v-model="snap" title="Snapping for the plane gizmo">
                <option v-for="(label, level) in SNAP_LABELS" :key="level" :value="level">
                  {{ label }}
                </option>
              </select>
            </div>
            <button
              v-if="selectedPart"
              class="part-chip"
              title="New strokes join this part automatically (they preview purple). Click or press Esc to stop."
              @click="selectTool?.deselect()"
            >
              Into {{ doc.getPart(selectedPart)?.name ?? "part" }} ✕
            </button>
          </template>

          <template v-else-if="activeTool === 'select'">
            <div class="group">
              <span class="caption">Gizmo</span>
              <button
                title="Gizmo mode — press T (move), R (rotate) or S (scale), or click to cycle"
                @click="cycleGizmoMode"
              >
                {{ GIZMO_LABELS[gizmoMode] }}
              </button>
              <button
                title="Deselect everything (Esc) — tip: ctrl+click adds/removes strokes from the selection, double-click selects a whole part"
                @click="selectTool?.deselect()"
              >
                Deselect
              </button>
            </div>
          </template>

          <template v-else-if="activeTool === 'segment'">
            <div v-if="!touchUi" class="group">
              <button
                :disabled="partsList.length === 0 && !explodeMode"
                :title="
                  explodeMode
                    ? 'Turn explode off — every part returns to its original placement'
                    : 'Explode — spread the parts apart, then drag away from the model center to spread them further; Collapse puts them back'
                "
                @click="toggleExplode"
              >
                {{ explodeMode ? "Collapse" : "Explode" }}
              </button>
            </div>
            <div class="group">
              <span class="caption">Pen</span>
              <select
                v-model="segmentMode"
                title="Whether the pen adds strokes to the active part or removes them from it"
              >
                <option value="add">Adds to part</option>
                <option value="remove">Removes from part</option>
              </select>
            </div>
          </template>

          <template v-else-if="activeTool === 'articulate' && touchUi">
            <div class="group finger-mode" role="radiogroup" aria-label="Posing touch mode">
              <button
                role="radio"
                aria-label="Move plane"
                :aria-checked="poseMode === 'manipulate'"
                :class="{ active: poseMode === 'manipulate' }"
                title="Move plane — tap strokes or grid lines to place position anchors; hold an axis, the bezel or the centre and drag with another finger to rotate or translate it. Parts can't be touched in this mode."
                @click="setPoseMode('manipulate')"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M8 12V5.5a1.5 1.5 0 0 1 3 0V11" />
                  <path d="M11 10V4.5a1.5 1.5 0 0 1 3 0V11" />
                  <path d="M14 10.5V6a1.5 1.5 0 0 1 3 0v7.5c0 4-2.5 6.5-6 6.5-2.6 0-4-1.2-5.4-3.2L3.8 14a1.5 1.5 0 0 1 2.4-1.8L8 14" />
                </svg>
              </button>
              <button
                role="radio"
                aria-label="Pose"
                :aria-checked="poseMode === 'pose'"
                :class="{ active: poseMode === 'pose' }"
                title="Pose — hold an ancestor part and drag a descendant (1 finger: FK, 2 fingers: IK); hold a plane axis, bezel or centre and drag a part for IK constrained by the plane"
                @click="setPoseMode('pose')"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="7" cy="17" r="2" />
                  <circle cx="13" cy="11" r="2" />
                  <path d="M8.4 15.6l3.2-3.2" />
                  <path d="M14.6 9.6L19 5" />
                  <path d="M16 4.5l3.5 0.5 0.5 3.5" />
                </svg>
              </button>
            </div>
          </template>

          <template v-else-if="activeTool === 'joint' && touchUi">
            <div class="group finger-mode" role="radiogroup" aria-label="Rigging touch mode">
              <button
                role="radio"
                aria-label="Move plane"
                :aria-checked="rigMode === 'manipulate'"
                :class="{ active: rigMode === 'manipulate' }"
                title="Move plane — tap strokes or grid lines to place position anchors; hold an axis, the bezel or the centre and drag with another finger to rotate or translate it. Sketches can't be touched in this mode."
                @click="setRigMode('manipulate')"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M8 12V5.5a1.5 1.5 0 0 1 3 0V11" />
                  <path d="M11 10V4.5a1.5 1.5 0 0 1 3 0V11" />
                  <path d="M14 10.5V6a1.5 1.5 0 0 1 3 0v7.5c0 4-2.5 6.5-6 6.5-2.6 0-4-1.2-5.4-3.2L3.8 14a1.5 1.5 0 0 1 2.4-1.8L8 14" />
                </svg>
              </button>
              <button
                role="radio"
                aria-label="Rig"
                :aria-checked="rigMode === 'rig'"
                :class="{ active: rigMode === 'rig' }"
                title="Rig — the plane stays put; hold an axis, the bezel or the centre and drag a part repeatedly to create its joint; drag from a parent part to a child part to connect them"
                @click="setRigMode('rig')"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="9" cy="15" r="2.2" />
                  <path d="M10.6 13.4L18 6" />
                  <path d="M11.2 15H20" />
                  <path d="M15 5.5a7 7 0 0 1 2.2 6" />
                </svg>
              </button>
            </div>
          </template>

          <template v-else-if="activeTool === 'joint' && editingJointId && !armedDof && !touchUi">
            <div class="group">
              <span class="caption">Axis</span>
              <button
                v-for="a in AXIS_PRESETS"
                :key="a.label"
                :title="`Point the joint axis along world ${a.label}`"
                @click="setJointAxis(a.label, a.axis)"
              >
                {{ a.label }}
              </button>
              <button title="Reverse the joint axis" @click="setJointAxis('flip', 'flip')">
                Flip
              </button>
            </div>
            <div class="group">
              <span class="caption">Snap</span>
              <select v-model="snap" title="Snapping for the joint axis gizmo">
                <option v-for="(label, level) in SNAP_LABELS" :key="level" :value="level">
                  {{ label }}
                </option>
              </select>
            </div>
          </template>
        </div>
      </div>

      <!-- always available: undo/redo pinned top right -->
      <div class="globals">
        <div class="group">
          <button :disabled="!canUndo" title="Undo (Ctrl+Z)" @click="undoStack.undo()">
            Undo
          </button>
          <button
            :disabled="!canRedo"
            title="Redo (Ctrl+Shift+Z or Ctrl+Y)"
            @click="undoStack.redo()"
          >
            Redo
          </button>
        </div>
        <!-- shown whenever the parts are spread out, in every tab -->
        <div v-if="explodeMode" class="group">
          <button
            class="collapse"
            title="Collapse — every part returns to its original placement"
            @click="collapseExplode"
          >
            Collapse
          </button>
        </div>
        <div v-if="STUDY_CONFIG.guides.length > 1" class="group">
          <select
            v-model="guideKind"
            :disabled="!guideReady"
            title="Show a faint trace of the reference model to help with proportions"
          >
            <option v-for="kind in STUDY_CONFIG.guides" :key="kind" :value="kind">
              {{ GUIDE_LABELS[kind] }}
            </option>
          </select>
        </div>
        <div class="group">
          <button
            :class="{ active: !sketchVisible }"
            title="Show or hide all sketch strokes (drawing and selection still work)"
            @click="toggleSketchVisible"
          >
            {{ sketchVisible ? "Hide sketch" : "Show sketch" }}
          </button>
        </div>
      </div>

      <div class="tip-area">
        <p v-if="flashHint" class="flash" role="status">{{ flashHint }}</p>
        <section v-if="tipOpen && helpTip" class="tip-popup" aria-label="Tips">
          <header>
            <strong>{{ helpTip.title }}</strong>
            <button class="tip-close" aria-label="Close tips" @click="toggleTip">×</button>
          </header>
          <dl>
            <template v-for="[gesture, effect] in helpTip.items" :key="gesture">
              <dt>{{ gesture }}</dt>
              <dd>{{ effect }}</dd>
            </template>
          </dl>
        </section>
        <button
          v-if="helpTip"
          class="tip-button"
          :class="{ active: tipOpen }"
          :aria-expanded="tipOpen"
          aria-label="Tips for this tool"
          title="Tips for this tool"
          @click="toggleTip"
        >
          ?
        </button>
      </div>

      <div class="side">
    <bottom-panels
      :visible="visiblePanels"
      :collapsed="collapsedPanels"
      :parts="partsList"
      :poses="posesList"
      :joints="jointsList"
      :ik="ikEnabled"
      :selected-joint-id="selectedJointId"
      :editing-joint-id="editingJointId"
      :armed-dof="armedDof"
      :plane-rigging="touchUi"
      :mirror="mirrorRange"
      :active-part-id="activePartId"
      :stroke-counts="strokeCounts"
      :part-colors="partColors"
      @toggle-collapsed="toggleCollapsed"
      @set-active-part="setActivePart"
      @add-part="addPart"
      @remove-part="removePart"
      @save-pose="savePose"
      @apply-pose="applyPose"
      @remove-pose="removePose"
      @toggle-ik="toggleIk"
      @reset-articulation="resetArticulation"
      @select-joint="selectJoint"
      @edit-joint="editJoint"
      @delete-joint="deleteJoint"
      @new-joint="newJoint"
      @arm-dof="armDof"
      @toggle-mirror="toggleMirror"
    />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useTemplateRef, watch } from "vue";
import { Viewport } from "../engine/Viewport";
import { StrokeRenderer, partColor } from "../engine/StrokeRenderer";
import { JointLines } from "../engine/JointLines";
import {
  CanvasSurface,
  type GizmoMode,
  type PlaneOrientation,
  type SnapLevel,
} from "../engine/CanvasSurface";
import { ReferenceGuide, type GuideFrame, type GuideKind } from "../engine/ReferenceGuide";
import type { ReferenceModel } from "../reference/model";
import { GUIDE_LABELS, STUDY_CONFIG } from "./studyConfig";
import { DrawTool, type FingerMode } from "../tools/DrawTool";
import { SketchPlaneWidget } from "../engine/SketchPlaneWidget";
import { setRibbonWidthScale } from "../engine/ribbon";

/** On touch, strokes render this much thicker (display only). */
const TOUCH_STROKE_SCALE = 2;
import { StrokeMarker, type MarkKind } from "../tools/StrokeMarker";
import { TouchRigTool, type RigRefusal, type RigTouchMode } from "../tools/TouchRigTool";
import { pickStrokeOnScreen, MARK_TOLERANCE_PX } from "../engine/picking";
import * as THREE from "three";
import { EraseTool } from "../tools/EraseTool";
import { SelectTool } from "../tools/SelectTool";
import { SegmentTool, type SegmentMode } from "../tools/SegmentTool";
import { ArticulateTool } from "../tools/ArticulateTool";
import { JointTool } from "../tools/JointTool";
import { ExplodeTool } from "../tools/ExplodeTool";
import { PartHoldGestures } from "../tools/PartHoldGestures";
import { TouchPoser, type PoseTouchMode } from "../tools/TouchPoser";
import { alignedQuaternion } from "../core/planeAnchors";
import BottomPanels, { type PanelName } from "./BottomPanels.vue";
import type { SketchDocument } from "../core/SketchDocument";
import {
  applyPoseCommand,
  collapseCommand,
  compoundCommand,
  removeStrokeCommand,
  setStrokesPartCommand,
  resetArticulationCommand,
  type UndoStack,
} from "../core/undo";
import type { JointDofName, Transform, Vec3 } from "../core/types";
import { dofUnlocked, jointPosed } from "../core/types";
import { jointBasis } from "../core/articulation";
import type { StudyMode } from "../study/types";
import type { ToolName } from "../study/timeline";

const props = defineProps<{
  doc: SketchDocument;
  undoStack: UndoStack;
  /** The reference model, for proportion guides (null until loaded). */
  reference: ReferenceModel | null;
  referenceUrl: string;
}>();

const emit = defineEmits<{
  /** The active tool changed (including back to "none"). */
  tool: [tool: ToolName];
  /** A panel action, after it has been applied; `mode` is the study mode
   *  it implies. */
  panel: [mode: StudyMode | null, action: string, data?: Record<string, unknown>];
  /** The editor's viewport, for camera-activity logging. */
  ready: [viewport: Viewport];
  /** How the guides map the reference model into sketch space. */
  "guide-frame": [frame: GuideFrame];
}>();

const doc = props.doc;
const undoStack = props.undoStack;

const TOOL_BUTTONS: { name: Exclude<ToolName, "none">; label: string; key: string; title: string }[] = [
  {
    name: "draw",
    label: "Draw",
    key: "D",
    title: "Draw (D) — left-drag on the drawing plane to sketch; move the plane with its gizmo",
  },
  {
    name: "erase",
    label: "Erase",
    key: "E",
    title: "Erase (E) — left-drag over strokes to delete them",
  },
  {
    name: "select",
    label: "Select",
    key: "V",
    title: "Select (V) — click a stroke, double-click a part; T/R/S set the gizmo, Delete removes, Esc deselects",
  },
  {
    name: "segment",
    label: "Parts",
    key: "G",
    title: "Parts (G) — drag a pen through strokes to add/remove them from the active part; the Parts panel shows here",
  },
  {
    name: "joint",
    label: "Rigging",
    key: "J",
    title: "Rigging (J) — drag from a parent part to a child part to create a joint; click a part to edit the joint that drives it",
  },
  {
    name: "articulate",
    label: "Posing",
    key: "A",
    title: "Posing (A) — grab a part and drag it: turn it like a knob around its joint, or slide it; R/T switch motion when a joint has several. IK (Poses panel) drags parts freely. Turn explode off first.",
  },
];

const ORIENTATIONS: { name: PlaneOrientation; label: string; title: string }[] = [
  { name: "front", label: "Front", title: "Turn the drawing plane to face the front (upright, facing +Z)" },
  { name: "side", label: "Side", title: "Turn the drawing plane to face the side (upright, facing +X)" },
  { name: "top", label: "Top", title: "Lay the drawing plane flat (facing up)" },
];

const AXIS_PRESETS: { label: string; axis: Vec3 }[] = [
  { label: "X", axis: { x: 1, y: 0, z: 0 } },
  { label: "Y", axis: { x: 0, y: 1, z: 0 } },
  { label: "Z", axis: { x: 0, y: 0, z: 1 } },
];

const SNAP_LABELS: Record<SnapLevel, string> = {
  off: "Snap off",
  fine: "Snap 5° · 0.05",
  coarse: "Snap 15° · 0.25",
};

const GIZMO_LABELS: Record<GizmoMode, string> = {
  translate: "move",
  rotate: "rotate",
  scale: "scale",
};

const viewportEl = useTemplateRef("viewportEl");

let viewport: Viewport | undefined;
let strokeRenderer: StrokeRenderer | undefined;
let surface: CanvasSurface | undefined;
interface ToolHandler {
  attach(): void;
  detach(): void;
}
let tools: Record<Exclude<ToolName, "none">, ToolHandler> | undefined;
let attachedHandler: ToolHandler | null = null;
let explodeTool: ExplodeTool | undefined;
let partHold: PartHoldGestures | undefined;
let touchPoser: TouchPoser | undefined;
let drawTool: DrawTool | undefined;
let selectTool: SelectTool | undefined;
let segmentTool: SegmentTool | undefined;
let articulateTool: ArticulateTool | undefined;
let jointTool: JointTool | undefined;
let jointLines: JointLines | undefined;
let guide: ReferenceGuide | undefined;
let planeWidget: SketchPlaneWidget | undefined;
let strokeMarker: StrokeMarker | undefined;
let touchRig: TouchRigTool | undefined;

const activeTool = ref<ToolName>("none");
/** Explode mode persists across tool switches so you can draw, select, etc.
 *  on the exploded model; turning it off restores the original pose. */
const explodeMode = ref(false);
const gizmoMode = ref<GizmoMode>("translate");
const canvasVisible = ref(true);
const sketchVisible = ref(true);
const snap = ref<SnapLevel>(STUDY_CONFIG.snap);
const guideKind = ref<GuideKind>(STUDY_CONFIG.defaultGuide);
const guideReady = ref(false);
/** Touch UI (TOUCH_MODE.md): shown on coarse-pointer devices, or once a
 *  finger or pen touches the sketch view. */
const touchUi = ref(
  typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true,
);
/** Touch starts in Manipulate (placing the plane comes before drawing). */
const fingerMode = ref<FingerMode>("manipulate");

/** Touch hold buttons (TOUCH_MODE.md): held by the left thumb while the
 *  other hand marks strokes; letting go applies it as one undo step. */
const HOLD_LABELS: Record<MarkKind, string> = {
  erase: "Erase",
  add: "Segment",
  remove: "Unsegment",
};
const HOLD_TITLES: Record<MarkKind, string> = {
  erase: "Erase — hold, and squiggle over strokes with your other hand (squiggle over a marked stroke again to unmark it); let go to erase them",
  add: "Add to part — hold, and squiggle over strokes with your other hand (squiggle over a marked stroke again to unmark it); let go to add them to the active part",
  remove: "Remove from part — hold, and squiggle over strokes with your other hand (squiggle over a marked stroke again to unmark it); let go to remove them from their part",
};
const holdKind = ref<MarkKind | null>(null);
/** SVG `points` strings of the marking squiggles in progress. */
const markTrails = ref<string[]>([]);
const canUndo = ref(false);
const canRedo = ref(false);

/** Each tab shows only its own panel (bottom right); whether a panel is
 *  collapsed is remembered per viewer (browser storage, best effort). */
const PANELS_OF: Partial<Record<ToolName, PanelName[]>> = {
  segment: ["parts"],
  joint: ["articulations"],
  articulate: ["poses"],
};
const COLLAPSED_KEY = "sketcharti.collapsedPanels";
const collapsedPanels = ref<Partial<Record<PanelName, boolean>>>(loadCollapsed());
const visiblePanels = computed<PanelName[]>(() =>
  // the exploded no-tool state belongs to the Parts tab
  activeTool.value === "none" && explodeMode.value
    ? ["parts"]
    : (PANELS_OF[activeTool.value] ?? []),
);

function loadCollapsed(): Partial<Record<PanelName, boolean>> {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY);
    return raw ? (JSON.parse(raw) as Partial<Record<PanelName, boolean>>) : {};
  } catch {
    return {};
  }
}
const activePartId = ref<string | null>(null);
/** The part selected via double-click in select mode; drawing joins it. */
const selectedPart = ref<string | null>(null);
const segmentMode = ref<SegmentMode>("add");
const ikEnabled = ref(false);
const selectedJointId = ref<string | null>(null);
const editingJointId = ref<string | null>(null);
const armedDof = ref<JointDofName | null>(null);
const mirrorRange = ref(false);
const docVersion = ref(0);
const unsubscribeDoc = doc.subscribe(() => docVersion.value++);

const partsList = computed(() => {
  void docVersion.value;
  return doc.allParts();
});
const posesList = computed(() => {
  void docVersion.value;
  return doc.allPoses();
});
const jointsList = computed(() => {
  void docVersion.value;
  return doc.allJoints();
});
const strokeCounts = computed(() => {
  void docVersion.value;
  const counts: Record<string, number> = {};
  for (const stroke of doc.allStrokes()) {
    if (stroke.partId) counts[stroke.partId] = (counts[stroke.partId] ?? 0) + 1;
  }
  return counts;
});
// same derivation as StrokeRenderer, so swatches match the strokes
const partColors = computed(() =>
  Object.fromEntries(partsList.value.map((part, i) => [part.id, partColor(i)])),
);
const activePart = computed(() =>
  activePartId.value ? doc.getPart(activePartId.value) : undefined,
);
let partCounter = doc.allParts().length;

/** On touch, erasing is the Draw tab's hold button, not a tool of its own. */
const paletteTools = computed(() =>
  touchUi.value ? TOOL_BUTTONS.filter((t) => t.name !== "erase") : TOOL_BUTTONS,
);
const holdButtons = computed<MarkKind[]>(() =>
  activeTool.value === "draw" ? ["erase"] : activeTool.value === "segment" ? ["add", "remove"] : [],
);

const RIG_LABELS: Record<string, string> = {
  hinge: "hinge joint",
  axisSlide: "linear slider (along the axis)",
  planeSlide: "linear slider (on the plane)",
  ball: "ball joint",
};

/** Tips for the current tab and mode, shown in a small popup when the
 *  help button is pressed: a title and [gesture, effect] rows. */
interface HelpTip {
  title: string;
  items: [string, string][];
}

const HOLD_TIPS: Record<MarkKind, HelpTip> = {
  erase: {
    title: "Erase",
    items: [
      ["Squiggle over strokes", "marks them red"],
      ["Squiggle over a marked stroke again", "unmarks it"],
      ["Let go of the button", "erases the marked strokes"],
    ],
  },
  add: {
    title: "Add to part",
    items: [
      ["Squiggle over strokes", "marks them"],
      ["Squiggle over a marked stroke again", "unmarks it"],
      ["Let go of the button", "adds the marked strokes to the active part"],
    ],
  },
  remove: {
    title: "Remove from part",
    items: [
      ["Squiggle over strokes", "marks them"],
      ["Squiggle over a marked stroke again", "unmarks it"],
      ["Let go of the button", "removes the marked strokes from their part"],
    ],
  },
};

const PLANE_TIPS: [string, string][] = [
  ["Tap a stroke or grid line", "places a position anchor the plane passes through; with two anchors the blue axis runs through both"],
  ["Tap an anchor", "removes it"],
  ["Hold an axis, the bezel or the centre, drag with 1–2 more fingers", "rotates or translates the plane"],
  ["Drag empty space", "orbits the camera; two fingers pan and zoom"],
];

const helpTip = computed<HelpTip | null>(() => {
  if (holdKind.value) return HOLD_TIPS[holdKind.value];
  switch (activeTool.value) {
    case "joint":
      if (touchUi.value) {
        return rigMode.value === "manipulate"
          ? {
              title: "Rigging · Move plane",
              items: [
                ...PLANE_TIPS,
                ["Place the plane where the joint should be", "then switch to Rig (hinge icon)"],
              ],
            }
          : {
              title: "Rigging · Rig",
              items: [
                ["Tap a part", "selects the joint that moves it; the plane moves onto the joint (tap empty space to get your plane back)"],
                ["Drag from a parent part to a child part", "connects them (kinematic pair)"],
                ["Hold an axis, drag a part repeatedly", "hinge joint about the axis; with 2 fingers, a linear slider along it"],
                ["Hold the bezel, drag a part repeatedly", "linear slider on the plane"],
                ["Hold the centre, drag a part repeatedly", "ball joint"],
                ["Each drag", "extends the joint's range of motion (red)"],
                ["Let go of the axis, bezel or centre", "the joint is set; Undo steps back"],
              ],
            };
      }
      if (!editingJointId.value) {
        return {
          title: "Rigging",
          items: [
            ["Drag from a parent part to a child part", "creates a joint"],
            ["Click a part", "edits the joint that drives it"],
          ],
        };
      }
      if (armedDof.value) {
        return {
          title: "Rigging · Range",
          items: [
            ["Drag the part through its motion", "how far you go becomes the range"],
            ["Release", "the part snaps back"],
          ],
        };
      }
      return {
        title: "Rigging · Axis",
        items: [
          ["T", "moves the pivot"],
          ["R", "rotates the joint axis"],
          ["Arm a motion in the panel", "then drag to demonstrate its range"],
        ],
      };
    case "draw":
      if (explodeMode.value && !selectedPart.value) {
        return {
          title: "Draw · Exploded",
          items: [["Pick a part in the Parts tab", "to draw into it, or collapse first"]],
        };
      }
      if (!touchUi.value) return null;
      return fingerMode.value === "draw"
        ? {
            title: "Draw",
            items: [
              ["One finger", "draws"],
              ["Two fingers", "pan and zoom"],
              ["Three fingers", "orbit"],
              ["Hold the erase button, squiggle over strokes", "erases them when you let go"],
              ["Hold a part, drag outward on empty space with another finger", "exploded view: the other parts move apart from the held one"],
              ["Hand icon", "switches to moving the plane"],
            ],
          }
        : {
            title: "Draw · Move plane",
            items: [
              ...PLANE_TIPS,
              ["Hold a part, drag outward on empty space with another finger", "exploded view: the other parts move apart from the held one"],
            ],
          };
    case "segment":
      return {
        title: "Parts",
        items: [
          ["Active part", activePart.value?.name ?? "none"],
          ...(touchUi.value
            ? ([
                ["Hold + and squiggle over strokes", "adds them to the active part"],
                ["Hold − and squiggle over strokes", "removes them from their part"],
                ["Hold a part, drag outward on empty space with another finger", "exploded view: the other parts move apart from the held one"],
                ["Collapse (top right)", "returns every part to its place"],
              ] as [string, string][])
            : []),
        ],
      };
    case "select":
      return touchUi.value
        ? {
            title: "Select",
            items: [
              ["Tap a stroke", "selects it"],
              ["Hold a part, drag outward on empty space with another finger", "exploded view: the other parts move apart from the held one"],
            ],
          }
        : null;
    case "articulate":
      if (!touchUi.value) return null;
      return poseMode.value === "manipulate"
        ? {
            title: "Posing · Move plane",
            items: [...PLANE_TIPS, ["Then", "switch to Pose to pose with the plane as a constraint"]],
          }
        : {
            title: "Posing",
            items: [
              ["Hold an ancestor part, drag a descendant part with 1 finger", "FK: actuates the one joint that moves the descendant"],
              ["… with 2 fingers", "IK: actuates all the joints connecting the two parts"],
              ["Drag parts with several fingers, one per part", "FK: actuates each part's joint at the same time"],
              ["Drag a part with 1 finger (nothing held)", "FK: actuates its joint; the point you grabbed follows your finger"],
              ["Hold a plane axis, drag a part", "IK: the part rotates about the axis; with 2 fingers it translates along it"],
              ["Hold the plane bezel, drag a part", "IK: the part translates on the plane; with 2 fingers it also rotates on it"],
              ["Hold the plane centre, drag a part", "IK: the part orbits about the centre; with 2 fingers it also spins"],
              ["Drag empty space", "orbits the camera; two fingers pan and zoom"],
            ],
          };
    case "none":
      return explodeMode.value
        ? {
            title: "Exploded",
            items: [
              touchUi.value
                ? ["Hold a part, drag outward on empty space with another finger", "moves the other parts further apart"]
                : ["Drag away from the model's centre", "spreads the parts further"],
              ["Collapse (top right)", "returns every part to its place"],
            ],
          }
        : null;
    default:
      return null;
  }
});

const tipOpen = ref(false);
function toggleTip(): void {
  tipOpen.value = !tipOpen.value;
  emit("panel", null, tipOpen.value ? "open-tips" : "close-tips", { tool: activeTool.value });
}

undoStack.onChange = () => {
  canUndo.value = undoStack.canUndo;
  canRedo.value = undoStack.canRedo;
};

onMounted(() => {
  viewport = new Viewport(viewportEl.value!);
  strokeRenderer = new StrokeRenderer(doc, viewport);
  surface = new CanvasSurface(viewport);
  drawTool = new DrawTool(viewport, surface, doc, undoStack, strokeRenderer);
  planeWidget = new SketchPlaneWidget(viewport, surface);
  strokeMarker = new StrokeMarker(viewport, doc, strokeRenderer);
  // a lone finger on a stroke belongs to the tool (select, pose, connect…),
  // not the camera
  viewport.touchWantedByTool = (event) => {
    const tool = activeTool.value;
    if (!viewport || !strokeRenderer) return false;
    if (tool === "draw" && fingerMode.value === "draw") return false;
    if (tool === "joint" && rigMode.value === "manipulate") return false; // plane only
    if (tool === "articulate" && poseMode.value === "manipulate") return false;
    const rect = viewport.renderer.domElement.getBoundingClientRect();
    const screen = new THREE.Vector2(event.clientX - rect.left, event.clientY - rect.top);
    // where a part can be held to explode, a finger that would hold one
    // (`PartHoldGestures`' own test) doesn't orbit
    if (explodeByHold() && partHold?.partToHold(screen)) return true;
    // Draw → Manipulate: only a part can be held; a loose stroke still
    // orbits like empty space
    if (tool === "draw") return false;
    return pickStrokeOnScreen(screen, viewport, doc, strokeRenderer, MARK_TOLERANCE_PX.touch) !== undefined;
  };
  strokeMarker.onTrail = (trails) => {
    markTrails.value = trails.map((t) => t.map((p) => `${p.x},${p.y}`).join(" "));
  };
  drawTool.widget = planeWidget;
  drawTool.onAnchorTap = (change, count, on) => {
    emit("panel", "sketching", change === "add" ? "plane-anchor" : "plane-anchor-remove", {
      count,
      ...(on && { on }),
    });
  };
  drawTool.onPlaneMoved = (hold, fingers) => {
    emit("panel", "sketching", "plane-move", { hold, fingers });
  };
  drawTool.onPenSeen = () => {
    touchUi.value = true;
    setFingerMode("manipulate");
  };
  selectTool = new SelectTool(viewport, doc, undoStack, strokeRenderer);
  selectTool.onPartSelectionChanged = (partId) => {
    selectedPart.value = partId;
  };
  segmentTool = new SegmentTool(viewport, doc, undoStack, strokeRenderer);
  articulateTool = new ArticulateTool(viewport, doc, undoStack, strokeRenderer);
  articulateTool.onJointSelected = (jointId) => {
    selectedJointId.value = jointId;
  };
  jointTool = new JointTool(viewport, doc, undoStack, strokeRenderer);
  jointTool.onStateChanged = (state) => {
    editingJointId.value = state.jointId;
    armedDof.value = state.armedDof;
    mirrorRange.value = state.mirror;
  };
  touchRig = new TouchRigTool(viewport, surface, planeWidget, doc, strokeRenderer, jointTool);
  touchRig.onRigged = (kind, jointId) => {
    emit("panel", "rigging", "touch-rig", { kind, jointId });
    flash(`Joint set: ${RIG_LABELS[kind]}`);
  };
  touchRig.onRefused = (reason) => flash(RIG_REFUSALS[reason]);
  // the plane wasn't turned while held: catch up now
  touchRig.onHoldEnded = () => syncPlaneToJoint();
  touchRig.onAnchorTap = ({ change, count, on }) => {
    emit("panel", "rigging", change === "add" ? "plane-anchor" : "plane-anchor-remove", {
      count,
      ...(on && { on }),
    });
  };
  jointLines = new JointLines(doc, viewport);
  explodeTool = new ExplodeTool(viewport, doc, undoStack);
  partHold = new PartHoldGestures(viewport, doc, strokeRenderer, explodeTool);
  partHold.enabled = explodeByHold;
  partHold.onExploded = () => {
    emit("panel", "segmenting", "touch-explode", { exploded: doc.exploded });
    // pulled all the way back in: nothing left to collapse
    if (!doc.exploded) explodeMode.value = false;
  };
  partHold.onRefused = () => flash("Exploding needs at least two parts: make parts in the Parts tab first");
  touchPoser = new TouchPoser(viewport, surface, planeWidget, doc, undoStack, strokeRenderer);
  touchPoser.onPosed = (detail) => emit("panel", "posing", "touch-pose", detail);
  touchPoser.onRefused = () => flash("Collapse the parts first (top right): posing works on the assembled object");
  touchPoser.onAnchorTap = ({ change, count, on }) => {
    emit("panel", "posing", change === "add" ? "plane-anchor" : "plane-anchor-remove", {
      count,
      ...(on && { on }),
    });
  };
  tools = {
    draw: drawTool,
    erase: new EraseTool(viewport, doc, undoStack, strokeRenderer),
    select: selectTool,
    segment: segmentTool,
    articulate: articulateTool,
    joint: jointTool,
  };
  explodeMode.value = doc.exploded;
  surface.setSnap(snap.value);
  jointTool.setSnap(snap.value);
  guide = new ReferenceGuide(viewport);
  void loadGuide();
  activate(activeTool.value);

  // gizmos get out of the way while the camera is being driven
  viewport.onCameraActivity((active) => {
    surface?.suppressGizmo("camera", active);
    planeWidget?.setSuppressed(active);
    selectTool?.suppressGizmo(active);
    articulateTool?.suppressGizmo(active);
    jointTool?.suppressGizmo(active);
  });

  viewportEl.value!.addEventListener("pointerdown", onAnyPointerDown, { capture: true });
  applyTouchState();

  window.addEventListener("keydown", onKeyDown);
  emit("ready", viewport);
  // dev builds only: lets the tutorial screenshot script frame the camera
  // and fit the sketch (see TOUCH_MODE.md, "Tutorial screenshots")
  if (import.meta.env.DEV) {
    (window as unknown as Record<string, unknown>).__sketchDev = { viewport, doc, strokeRenderer, surface };
  }
});

onUnmounted(() => {
  partHold?.detach();
  touchPoser?.detach();
  touchRig?.detach();
  clearTimeout(flashTimer);
  window.removeEventListener("keydown", onKeyDown);
  viewportEl.value?.removeEventListener("pointerdown", onAnyPointerDown, { capture: true });
  unsubscribeDoc();
  undoStack.onChange = undefined;
  attachedHandler?.detach();
  attachedHandler = null;
  jointLines?.dispose();
  guide?.dispose();
  planeWidget?.dispose();
  surface?.dispose();
  strokeRenderer?.dispose();
  viewport?.dispose();
});

// while a part is selected, drawing targets it; keep its purple glow
// current in draw mode (including strokes just drawn into it)
watch([activeTool, selectedPart, docVersion], () => {
  if (drawTool) drawTool.targetPartId = selectedPart.value ?? undefined;
  if (activeTool.value !== "draw" || !strokeRenderer) return;
  if (selectedPart.value) {
    for (const stroke of doc.allStrokes()) {
      strokeRenderer.setHighlight(
        stroke.id,
        stroke.partId === selectedPart.value,
        "part",
      );
    }
  } else {
    strokeRenderer.clearHighlights();
  }
});
// undo/redo can re-explode the document while the mode toggle is off; pick
// the mode back up so the panel button and idle drag stay truthful
watch(docVersion, () => {
  if (doc.exploded && !explodeMode.value) {
    explodeMode.value = true;
    if (activeTool.value === "none") activate("none");
  }
});
watch(ikEnabled, (value) => articulateTool?.setIkMode(value));
watch(segmentMode, (value) => {
  if (segmentTool) segmentTool.mode = value;
  emit("panel", "segmenting", "segment-mode", { mode: value });
});

let guideLoading = false;

async function loadGuide(): Promise<void> {
  if (!guide || !props.reference || guideReady.value || guideLoading) return;
  guideLoading = true;
  try {
    const frame = await guide.load(props.reference, props.referenceUrl);
    guide.setKind(guideKind.value);
    guideReady.value = true;
    emit("guide-frame", frame);
  } catch (error) {
    console.error("proportion guide unavailable:", error);
  } finally {
    guideLoading = false;
  }
}
// the reference may arrive after the editor mounts
watch(() => props.reference, () => void loadGuide());
watch(guideKind, (kind) => {
  guide?.setKind(kind);
  emit("panel", null, "guide", { kind });
});

watch(snap, (level) => {
  surface?.setSnap(level);
  jointTool?.setSnap(level);
  emit("panel", null, "snap", { level });
});

function orientPlane(orientation: PlaneOrientation): void {
  surface?.setOrientation(orientation);
  emit("panel", null, "orient-plane", { orientation });
}

function startHold(kind: MarkKind, event: PointerEvent): void {
  if (!strokeMarker || holdKind.value) return;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  holdKind.value = kind;
  const activePartNow = activePartId.value;
  strokeMarker.begin(kind, (id) => {
    const partId = doc.getStroke(id)?.partId;
    if (kind === "remove") return partId !== undefined;
    if (kind === "add") return !activePartNow || partId !== activePartNow;
    return true;
  });
}

function endHold(): void {
  if (!holdKind.value || !strokeMarker) return;
  const kind = holdKind.value;
  const ids = strokeMarker.end();
  holdKind.value = null;
  if (ids.length === 0) return;
  if (kind === "erase") {
    undoStack.push(compoundCommand("Erase strokes", ids.map((id) => removeStrokeCommand(doc, id))));
    emit("panel", "sketching", "hold-erase", { count: ids.length });
  } else {
    if (kind === "add" && !activePartId.value) addPart();
    const partId = kind === "add" ? activePartId.value ?? undefined : undefined;
    undoStack.push(
      setStrokesPartCommand(
        doc,
        ids.map((strokeId) => ({ strokeId, before: doc.getStroke(strokeId)?.partId, after: partId })),
        kind === "add" ? "Add strokes to part" : "Remove strokes from part",
      ),
    );
    emit("panel", "segmenting", kind === "add" ? "hold-add" : "hold-remove", {
      count: ids.length,
      ...(partId && { partId }),
    });
  }
}

function cancelHold(): void {
  strokeMarker?.cancel();
  holdKind.value = null;
}

function onAnyPointerDown(event: PointerEvent): void {
  if (event.pointerType !== "mouse") touchUi.value = true;
}

function setFingerMode(mode: FingerMode): void {
  if (mode === fingerMode.value) return;
  fingerMode.value = mode;
  emit("panel", "sketching", "finger-mode", { mode });
}

/** On touch the sketch plane is smaller (3×3 instead of 5×5): it can't be
 *  resized there, and a big plane covers what's being rigged. */
const TOUCH_PLANE_SCALE = 0.6;

/** Posing tab on touch: pose by finger (default), or move the plane that
 *  constrains a pose (parts inert). */
const poseMode = ref<PoseTouchMode>("pose");

function setPoseMode(mode: PoseTouchMode): void {
  if (mode === poseMode.value) return;
  poseMode.value = mode;
  emit("panel", "posing", "pose-mode", { mode });
}

/** Rigging tab on touch: move the plane (sketches inert) or rig with it
 *  (plane fixed). Like Draw's Manipulate/Draw, the two never mix. */
const rigMode = ref<RigTouchMode>("manipulate");

function setRigMode(mode: RigTouchMode): void {
  if (mode === rigMode.value) return;
  rigMode.value = mode;
  emit("panel", "rigging", "rig-mode", { mode });
}

/** Push the touch settings into the engine: one finger orbits except in
 *  the Draw tool's draw mode. On touch the T/R/S gizmo is never shown (the
 *  plane is moved with the widget, in Manipulate only), and the widget's
 *  handles and anchors only show in Manipulate. Strokes draw thicker. */

function applyTouchState(): void {
  if (!viewport || !drawTool) return;
  const drawing = activeTool.value === "draw";
  drawTool.fingerMode = fingerMode.value;
  viewport.setOneFingerOrbit(!drawing || fingerMode.value === "manipulate");
  surface?.suppressGizmo("touch", touchUi.value);
  surface?.setBaseScale(touchUi.value ? TOUCH_PLANE_SCALE : 1);
  if (segmentTool) segmentTool.fingerPaint = !touchUi.value;
  planeWidget?.setEnabled(
    touchUi.value &&
      ((drawing && fingerMode.value === "manipulate") ||
        activeTool.value === "joint" ||
        activeTool.value === "articulate"),
  );
  setRibbonWidthScale(touchUi.value ? TOUCH_STROKE_SCALE : 1);
  syncPlaneAndRig();
  viewport.invalidate();
}

/** The drawing plane shows in the Draw tab, and on touch also in the Rigging
 *  tab, where its handles rig joints (`TouchRigTool`), and in Posing, where
 *  they constrain the pose (`TouchPoser`). */
function syncPlaneAndRig(): void {
  const tool = activeTool.value;
  const rigging = touchUi.value && tool === "joint";
  const posing = touchUi.value && tool === "articulate";
  surface?.setVisible((tool === "draw" || rigging || posing) && canvasVisible.value);
  touchRig?.detach();
  touchPoser?.detach();
  if (touchRig) touchRig.mode = rigMode.value;
  if (touchPoser) touchPoser.mode = poseMode.value;
  if (rigging) touchRig?.attach();
  if (posing) touchPoser?.attach();
  // touch posing is TouchPoser's; the Posing tool keeps the mouse
  articulateTool?.setTouchInput(!touchUi.value);
  jointTool?.setPlaneRigging(touchUi.value);
  // moving the plane: fingers never reach the sketch
  jointTool?.setTouchInput(!rigging || rigMode.value === "rig");
}

/** The plane the user had (for drawing) while touch rigging borrows it. */
let drawingPlane: { position: THREE.Vector3; quaternion: THREE.Quaternion } | undefined;

/**
 * Touch rigging: selecting a joint moves the sketch plane onto it (pivot at
 * the centre, joint axis along the blue X axis, face toward the viewer), so
 * holding that axis re-rigs it about the same line. A ball joint instead
 * gets its own frame (normal = axis, green = swing U, blue = swing V). Deselecting it, or
 * leaving the tab, puts back the plane the user had. A plane already
 * holding the joint (pivot at its centre, axis along or in it, e.g. right
 * after rigging with it) isn't moved.
 */
function syncPlaneToJoint(): void {
  if (!surface || !viewport) return;
  const joint =
    touchUi.value && activeTool.value === "joint" && editingJointId.value
      ? doc.getJoint(editingJointId.value)
      : undefined;
  const mesh = surface.mesh;
  if (!joint) {
    if (drawingPlane) {
      surface.placeAt(drawingPlane.position, drawingPlane.quaternion, true);
      drawingPlane = undefined;
    }
    return;
  }
  drawingPlane ??= { position: mesh.position.clone(), quaternion: mesh.quaternion.clone() };
  const offset = doc.getPart(joint.childPartId)?.explodeOffset;
  const pivot = new THREE.Vector3(
    joint.pivot.x + (offset?.x ?? 0),
    joint.pivot.y + (offset?.y ?? 0),
    joint.pivot.z + (offset?.z ?? 0),
  );
  const axis = new THREE.Vector3(joint.axis.x, joint.axis.y, joint.axis.z).normalize();
  // never turn the plane under a hand that's holding it: sync on release
  if (touchRig?.holding) return;

  // a ball joint: the plane takes the joint's own frame, so each range fill
  // stands at right angles to the plane axis of its colour — normal (gold)
  // = the joint axis (twist, red fill in the face), green = swing U, blue =
  // swing V (blue = -V keeps the frame right-handed; the line is the same)
  if (dofUnlocked(joint.dofs.swingU) || dofUnlocked(joint.dofs.swingV)) {
    const { u, v } = jointBasis(joint.axis);
    const green = new THREE.Vector3(u.x, u.y, u.z);
    const blue = new THREE.Vector3(-v.x, -v.y, -v.z);
    const frame = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(blue, green, axis),
    );
    if (mesh.position.distanceTo(pivot) < 1e-4 && mesh.quaternion.angleTo(frame) < 1e-3) return;
    surface.placeAt(pivot, frame, true);
    return;
  }

  const normalNow = new THREE.Vector3(0, 0, 1).applyQuaternion(mesh.quaternion);
  const along = Math.abs(axis.dot(normalNow));
  if (mesh.position.distanceTo(pivot) < 1e-4 && (along < 1e-4 || along > 1 - 1e-4)) return;
  const toViewer = viewport.camera.position.clone().sub(pivot);
  let normal = toViewer.addScaledVector(axis, -toViewer.dot(axis));
  if (normal.lengthSq() < 1e-9) {
    normal = new THREE.Vector3(0, 1, 0).addScaledVector(axis, -axis.y);
    if (normal.lengthSq() < 1e-9) normal = new THREE.Vector3(1, 0, 0).addScaledVector(axis, -axis.x);
  }
  normal.normalize();
  surface.placeAt(
    pivot,
    alignedQuaternion({ x: normal.x, y: normal.y, z: normal.z }, { x: axis.x, y: axis.y, z: axis.z }),
    true,
  );
}

watch([editingJointId, activeTool, touchUi, docVersion], syncPlaneToJoint);

/** A short-lived hint (e.g. why a rigging drag did nothing). */
const flashHint = ref<string | null>(null);
let flashTimer: ReturnType<typeof setTimeout> | undefined;
function flash(message: string): void {
  flashHint.value = message;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => (flashHint.value = null), 3500);
}

const RIG_REFUSALS: Record<RigRefusal, string> = {
  exploded: "Collapse the parts first: joints are rigged at the original placement",
  "no-parent": "Connect this part to its parent first: drag from the parent part to this one",
  "curved-slider": "Bezel + 2 fingers would make a curved slider, which isn't supported here: drag with 1 finger",
};
watch([touchUi, fingerMode, activeTool, rigMode, poseMode], applyTouchState);

function setJointAxis(label: string, axis: Vec3 | "flip"): void {
  jointTool?.setAxis(axis);
  emit("panel", "rigging", "set-joint-axis", { axis: label });
}

/** Where holding a part and pulling with a second finger explodes on touch
 *  (`PartHoldGestures`): Draw (either mode), Parts, Select, no tool. Not
 *  Rigging or Posing, which need the parts assembled. */
const EXPLODE_TABS: ToolName[] = ["segment", "select", "none", "draw"];
function explodeByHold(): boolean {
  return touchUi.value && EXPLODE_TABS.includes(activeTool.value);
}

function activate(tool: ToolName): void {
  if (!tools) return;
  partHold?.detach();
  attachedHandler?.detach();
  strokeRenderer?.clearHighlights(); // each tool re-applies its own
  const changed = tool !== activeTool.value;
  activeTool.value = tool;
  attachedHandler =
    tool === "none"
      ? explodeMode.value
        ? (explodeTool ?? null)
        : null
      : tools[tool];
  attachedHandler?.attach();
  // the drawing plane only participates in drawing; elsewhere it would
  // obstruct clicks on strokes
  syncPlaneAndRig();
  // after the tools (it only claims a second finger once a part is held)
  if (EXPLODE_TABS.includes(tool)) partHold?.attach();

  if (tool === "segment") {
    // segmentation needs a target part: create one if none exists yet, and
    // surface the parts panel for orientation
    if (!activePartId.value) {
      addPart();
    } else {
      segmentTool?.setActivePart(activePartId.value);
    }
  }
  if (changed) emit("tool", tool);
}

/** Explicit switch (panel actions etc.) — never toggles off. */
function setTool(tool: ToolName): void {
  if (tool !== activeTool.value) activate(tool);
}

/** Toolbar buttons and keybinds: picking the active tool again turns it
 *  off, back to the idle state. */
function toggleTool(tool: ToolName): void {
  activate(tool === activeTool.value ? "none" : tool);
}

function toggleCollapsed(panel: PanelName): void {
  const collapsed = !collapsedPanels.value[panel];
  collapsedPanels.value = { ...collapsedPanels.value, [panel]: collapsed };
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsedPanels.value));
  } catch {
    // storage unavailable (private mode…): just don't remember
  }
  emit("panel", null, collapsed ? "close-panel" : "open-panel", { panel });
}

function resetArticulation(): void {
  if (doc.allJoints().some(jointPosed)) {
    undoStack.push(resetArticulationCommand(doc));
  }
  emit("panel", "posing", "reset-articulation");
}

function toggleIk(): void {
  ikEnabled.value = !ikEnabled.value;
  emit("panel", "posing", "toggle-ik", { on: ikEnabled.value });
}

function editJoint(jointId: string): void {
  setTool("joint");
  jointTool?.selectJoint(jointId);
  emit("panel", "rigging", "edit-joint", { jointId });
}

function newJoint(): void {
  setTool("joint");
  jointTool?.deselect();
  emit("panel", "rigging", "new-joint");
}

function deleteJoint(jointId: string): void {
  // the articulate gizmo may be sitting on this joint
  articulateTool?.deselect();
  jointTool?.deleteJoint(jointId);
  emit("panel", "rigging", "delete-joint", { jointId });
}

function armDof(dof: JointDofName): void {
  jointTool?.armDof(dof);
  emit("panel", "rigging", "arm-dof", { dof, armed: armedDof.value === dof });
}

function toggleMirror(): void {
  jointTool?.setMirror(!mirrorRange.value);
  emit("panel", "rigging", "toggle-mirror", { on: mirrorRange.value });
}

function setActivePart(partId: string): void {
  activePartId.value = partId;
  segmentTool?.setActivePart(partId);
  // clicking a part also selects it (purple): drawing now targets it, and
  // in select mode its strokes share a gizmo
  selectTool?.select(
    doc.strokesInPart(partId).map((s) => s.id),
    partId,
  );
  emit("panel", "segmenting", "set-active-part", { partId });
}

function addPart(): void {
  const part = {
    id: crypto.randomUUID(),
    name: `Part ${++partCounter}`,
  };
  doc.addPart(part);
  activePartId.value = part.id;
  segmentTool?.setActivePart(part.id);
  selectTool?.select([], part.id);
  emit("panel", "segmenting", "add-part", { partId: part.id });
}

function removePart(partId: string): void {
  if (selectedPart.value === partId) selectTool?.deselect();
  doc.removePart(partId);
  if (activePartId.value === partId) {
    activePartId.value = null;
    segmentTool?.setActivePart(undefined);
  }
  emit("panel", "segmenting", "remove-part", { partId });
}

/** Put every part back (one undo step), staying in the current tab. */
function collapseExplode(): void {
  if (!explodeMode.value) return;
  explodeMode.value = false;
  // drop the drag handler if it was attached, then restore the pose
  if (activeTool.value === "none") activate("none");
  if (doc.allParts().some((p) => p.explodeOffset)) {
    undoStack.push(collapseCommand(doc));
  }
  emit("panel", "segmenting", "toggle-explode", { on: false });
}

function toggleExplode(): void {
  if (explodeMode.value) {
    collapseExplode();
    return;
  } else {
    explodeMode.value = true;
    // enter the idle state, where dragging adjusts the explosion
    activate("none");
    // start with a small spread so toggling visibly does something
    if (!doc.exploded) explodeTool?.setFactor(0.5);
  }
  emit("panel", "segmenting", "toggle-explode", { on: explodeMode.value });
}

function selectJoint(jointId: string): void {
  setTool("articulate");
  articulateTool?.selectJoint(jointId);
  emit("panel", "posing", "select-joint", { jointId });
}

function savePose(): void {
  if (!viewport) return;
  const transforms: Record<string, Transform> = {};
  for (const stroke of doc.allStrokes()) {
    transforms[stroke.id] = {
      position: { ...stroke.transform.position },
      quaternion: { ...stroke.transform.quaternion },
      scale: { ...stroke.transform.scale },
    };
  }
  const pose = {
    id: crypto.randomUUID(),
    name: `Pose ${doc.allPoses().length + 1}`,
    thumbnail: viewport.captureThumbnail(),
    transforms,
  };
  doc.addPose(pose);
  emit("panel", "posing", "save-pose", { poseId: pose.id });
}

function applyPose(poseId: string): void {
  const pose = doc.getPose(poseId);
  if (pose) undoStack.push(applyPoseCommand(doc, pose));
  emit("panel", "posing", "apply-pose", { poseId });
}

function removePose(poseId: string): void {
  doc.removePose(poseId);
  emit("panel", "posing", "remove-pose", { poseId });
}

function toggleSketchVisible(): void {
  sketchVisible.value = !sketchVisible.value;
  strokeRenderer?.setVisible(sketchVisible.value);
  emit("panel", null, "toggle-sketch-visible", { on: sketchVisible.value });
}

function cycleGizmoMode(): void {
  const order: GizmoMode[] = ["translate", "rotate", "scale"];
  setGizmoMode(order[(order.indexOf(gizmoMode.value) + 1) % order.length]);
}

function setGizmoMode(mode: GizmoMode): void {
  gizmoMode.value = mode;
  surface?.setGizmoMode(mode);
  selectTool?.setGizmoMode(mode);
}

function toggleCanvasVisible(): void {
  canvasVisible.value = !canvasVisible.value;
  syncPlaneAndRig();
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.ctrlKey || event.metaKey) {
    if (event.code === "KeyZ") {
      event.preventDefault();
      event.shiftKey ? undoStack.redo() : undoStack.undo();
    } else if (event.code === "KeyY") {
      event.preventDefault();
      undoStack.redo();
    }
    return;
  }
  // avoid hijacking typing in inputs/selects
  if (
    event.target instanceof HTMLElement &&
    ["INPUT", "SELECT", "TEXTAREA"].includes(event.target.tagName)
  ) {
    return;
  }
  if (event.code === "Escape") selectTool?.deselect();
  else if (event.code === "KeyT") setGizmoMode("translate");
  else if (event.code === "KeyR") setGizmoMode("rotate");
  else if (event.code === "KeyS") setGizmoMode("scale");
  else if (event.code === "KeyD") toggleTool("draw");
  else if (event.code === "KeyE") toggleTool("erase");
  else if (event.code === "KeyV") toggleTool("select");
  else if (event.code === "KeyG") toggleTool("segment");
  else if (event.code === "KeyA") toggleTool("articulate");
  else if (event.code === "KeyJ") toggleTool("joint");
}
</script>

<style scoped>
.editor {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

.viewport {
  width: 100%;
  height: 100%;
  touch-action: none;
}

/* the layout: fixed regions in a grid, so nothing can overlap whatever the
   pane size; the top row grows when the options wrap */
.overlay {
  position: absolute;
  inset: 0;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) clamp(190px, 28%, 270px);
  grid-template-rows: auto minmax(0, 1fr) auto;
  gap: 10px;
  padding: 10px;
  pointer-events: none;
}

.overlay > * {
  pointer-events: auto;
}

.palette {
  grid-column: 1;
  grid-row: 1 / 4;
  align-self: start;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px;
  max-height: 100%;
  overflow-y: auto;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.92);
  box-shadow: 0 0 12px rgba(0, 0, 0, 0.12);
}

.tool {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 108px;
  height: 34px;
  padding: 0 10px;
  border: none;
  border-radius: 10px;
  background: transparent;
  font-weight: 900;
  cursor: pointer;
}

.palette.compact .tool {
  min-width: 0;
}

.tool:hover {
  background: #fff3d6;
}

.tool.active {
  background: #ffd16b;
}

.mark-trails {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.mark-trails polyline {
  fill: none;
  stroke: #e3332c;
  stroke-width: 3;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.75;
}

.mark-trails.add polyline {
  stroke: #9e59ff;
}

.mark-trails.remove polyline {
  stroke: #8c8c8c;
}

.hold-stack {
  position: absolute;
  left: 14px;
  bottom: 22%;
  display: flex;
  flex-direction: column;
  gap: 14px;
  pointer-events: none;
}

.hold {
  pointer-events: auto;
  touch-action: none;
  display: grid;
  place-items: center;
  width: 64px;
  height: 64px;
  border: none;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.95);
  box-shadow: 0 0 14px rgba(0, 0, 0, 0.18);
  color: #333;
  cursor: pointer;
}

.hold svg {
  width: 30px;
  height: 30px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.hold.held {
  color: #fff;
  transform: scale(1.08);
}
.hold.erase.held {
  background: #e3332c;
}
.hold.add.held {
  background: #9e59ff;
}
.hold.remove.held {
  background: #8c8c8c;
}

.topbar {
  grid-column: 2;
  grid-row: 1;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  /* the bar itself is click-through; only its groups take clicks */
  pointer-events: none;
  min-width: 0;
}

.options,
.globals {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.globals {
  grid-column: 3;
  grid-row: 1;
  justify-self: end;
  align-self: start;
  flex-direction: column;
  align-items: flex-end;
  /* only its groups take clicks */
  pointer-events: none;
}

.group,
.part-chip {
  pointer-events: auto;
}

.group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  padding: 4px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.92);
  box-shadow: 0 0 12px rgba(0, 0, 0, 0.12);
}

.caption {
  padding: 0 6px 0 4px;
  font-size: 0.72em;
  font-weight: 900;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #777;
}

.group button,
.group select,
.part-chip {
  height: 30px;
  padding: 0 10px;
  border: none;
  border-radius: 8px;
  background: #f1f1f1;
  font-weight: 900;
  cursor: pointer;
  white-space: nowrap;
}

.group button:hover:not(:disabled),
.group select:hover:not(:disabled) {
  background: #ffe8b3;
}

.group button.active {
  background: #ffd16b;
}

.group button:disabled,
.group select:disabled {
  opacity: 0.5;
  cursor: default;
}

.finger-mode button {
  display: grid;
  place-items: center;
  width: 34px;
  padding: 0;
}

.finger-mode svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.part-chip {
  align-self: center;
  background: #e3d1ff;
  box-shadow: 0 0 12px rgba(0, 0, 0, 0.12);
}

.part-chip:hover {
  background: #d0b3ff;
}

kbd {
  font-family: inherit;
  font-size: 0.72em;
  font-weight: 700;
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.08);
}

.tip-area {
  grid-column: 2;
  grid-row: 3;
  justify-self: start;
  align-self: end;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  max-width: 100%;
  /* click-through except for the popup and button themselves */
  pointer-events: none;
}

.tip-area > * {
  pointer-events: auto;
}

.flash {
  margin: 0;
  max-width: 340px;
  padding: 7px 11px;
  border-radius: 10px;
  background: rgba(40, 46, 56, 0.92);
  color: #fff;
  font-size: 0.82em;
  font-weight: 600;
  line-height: 1.35;
  pointer-events: none;
}

.tip-popup {
  width: min(320px, 100%);
  padding: 10px 12px 12px;
  border-radius: 12px;
  background: #fff;
  box-shadow: 0 4px 18px rgba(0, 0, 0, 0.16);
  font-size: 0.82em;
  line-height: 1.35;
}

.tip-popup header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.tip-popup header strong {
  font-size: 1.05em;
}

.tip-close {
  width: 26px;
  height: 26px;
  padding: 0;
  border-radius: 50%;
  font-size: 1.1em;
  line-height: 1;
}

.tip-popup dl {
  margin: 0;
}

.tip-popup dt {
  margin-top: 6px;
  font-weight: 700;
}

.tip-popup dd {
  margin: 1px 0 0;
  color: #4a5361;
}

.tip-button {
  width: 36px;
  height: 36px;
  padding: 0;
  border-radius: 50%;
  font-size: 1.05em;
  font-weight: 700;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.14);
}

.tip-button.active {
  background: #2b3038;
  color: #fff;
}

.side {
  grid-column: 3;
  grid-row: 2 / 4;
  min-height: 0;
  /* the column is click-through around the panels themselves */
  pointer-events: none;
}
</style>
