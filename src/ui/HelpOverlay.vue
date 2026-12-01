<template>
  <PopupFrame title="Help" :closable="true" @close="$emit('close')">
    <!-- touch devices (iPad): gestures instead of keys (TOUCH_MODE.md) -->
    <template v-if="touch">
      <p class="todo">A summary of the gestures. For a step-by-step walkthrough, open the Tutorial. The <strong>?</strong> button in your sketch lists the gestures for the tab you're in.</p>
      <img class="overview" :src="'tutorial/touch/screen.jpg'" alt="The reference on the left, your sketch on the right." />

      <h3>Moving the view (both sides)</h3>
      <table>
        <tr><td>1 finger on empty space</td><td>Orbit (not while drawing)</td></tr>
        <tr><td>2 fingers</td><td>Pan; pinch to zoom</td></tr>
        <tr><td>3 fingers</td><td>Orbit, also while drawing</td></tr>
        <tr><td>Undo / Redo (top right)</td><td>Undo or redo the last change</td></tr>
      </table>

      <h3>Reference (left)</h3>
      <p>
        Toggle part colours and joint arrows at the top. The <em>Motion</em>
        sliders move each joint; <em>Play all</em> moves them all. Drag the
        middle bar to resize the sides; its arrow tab closes the reference and
        opens it again.
      </p>

      <h3>Your sketch (right)</h3>
      <table>
        <tr><td>Draw · pencil</td><td>One finger draws on the sketch plane. An Apple Pencil always draws. Hold the erase button and squiggle over strokes; let go to erase them.</td></tr>
        <tr><td>Draw · hand</td><td>Tap a stroke or grid line to place a position anchor (two anchors: the blue axis runs through both). Hold an axis, the bezel or the centre and drag with another finger to rotate or translate the plane.</td></tr>
        <tr><td>Parts</td><td>Hold + and squiggle over strokes to add them to the active part; hold − to remove them from their part. <strong>New part</strong> is in the Parts panel.</td></tr>
        <tr><td>Exploded view</td><td>Hold a part, then drag outward on empty space with another finger (Draw, Parts or Select). <em>Collapse</em> (top right) returns every part to its place.</td></tr>
        <tr><td>Rigging · hinge icon</td><td>Drag from a parent part to a child part to connect them. Hold an axis and drag the child repeatedly: hinge joint (2 fingers: linear slider). Bezel: linear slider on the plane. Centre: ball joint. Let go of the plane to set the joint. Tap a part to select its joint.</td></tr>
        <tr><td>Rigging · hand</td><td>Place the plane where the joint is (anchors, or hold and drag), as in Draw.</td></tr>
        <tr><td>Posing</td><td>Drag a part: FK on its joint. Hold an ancestor part and drag a descendant: 1 finger FK on its joint, 2 fingers IK through all the joints between them. Hold a plane axis, bezel or centre and drag a part for IK constrained by the plane. Save poses in the Poses panel.</td></tr>
      </table>
    </template>

    <template v-else>
      <p class="todo">A summary of the controls. For a step-by-step walkthrough, open the Tutorial.</p>

      <h3>Moving the view (both sides)</h3>
      <table>
        <tr><td><kbd>Alt</kbd> + drag</td><td>Rotate around the model</td></tr>
        <tr><td><kbd>Space</kbd> + drag</td><td>Pan</td></tr>
        <tr><td>Scroll wheel / right-drag</td><td>Zoom</td></tr>
      </table>

      <h3>Reference model (left)</h3>
      <p>
        Toggle part colours and joint arrows at the top. Use the sliders to
        move each joint, or <em>Play all</em> to see every joint move.
        Circular arrows rotate; straight arrows slide.
      </p>

      <h3>Your sketch (right)</h3>
      <table>
        <tr><td><kbd>D</kbd> Draw</td><td>Drag on the drawing plane. Move/rotate the plane with its gizmo (<kbd>T</kbd>/<kbd>R</kbd>/<kbd>S</kbd>), or face it front/side/top with the buttons. With <em>Snap</em> on, it moves in quarter units and turns in 15° steps.</td></tr>
        <tr><td><kbd>E</kbd> Erase</td><td>Drag over strokes to delete them.</td></tr>
        <tr><td><kbd>V</kbd> Select</td><td>Click a stroke, double-click a part, ctrl+click to add to the selection. Move it with the gizmo.</td></tr>
        <tr><td><kbd>G</kbd> Parts</td><td>Drag through strokes to put them into the active part (Parts panel, shown in this tab). Each part gets its own colour.</td></tr>
        <tr><td><kbd>J</kbd> Rigging</td><td>Drag from a parent part to a child part to connect them. The red arrow is the joint axis: move its pivot (<kbd>T</kbd>), aim it (<kbd>R</kbd>) or pick X/Y/Z from the toolbar. Then arm a motion in the Articulations panel (a circle or arrow shows it) and drag the part through it — circle the mouse around the pivot to turn — how far you move it becomes its range.</td></tr>
        <tr><td><kbd>A</kbd> Posing</td><td>Grab a part and drag it. Rotating joints turn like a knob: circle the mouse around the pivot. Sliding joints follow the mouse. Save poses in the Poses panel.</td></tr>
        <tr><td><kbd>Ctrl</kbd>+<kbd>Z</kbd> / <kbd>Ctrl</kbd>+<kbd>Y</kbd></td><td>Undo / redo</td></tr>
        <tr><td><kbd>Esc</kbd></td><td>Deselect</td></tr>
      </table>
      <p>
        Pressing a tool's key (or clicking its button) again turns it off.
        <em>Explode</em> (in the Parts tab's top bar) spreads the parts
        apart so they are easier to work on; <em>Collapse</em> puts them back. <em>Guide</em> (top right) shows a faint
        outline of the reference model to help with proportions.
      </p>
    </template>
  </PopupFrame>
</template>

<script setup lang="ts">
import PopupFrame from "./PopupFrame.vue";

defineProps<{
  /** Touch device (iPad): gestures instead of keys. */
  touch?: boolean;
}>();
defineEmits<{ close: [] }>();
</script>

<style scoped>
.overview {
  display: block;
  width: 100%;
  height: auto;
  margin: 4px 0 8px;
  border: 1px solid #d0d0d0;
  border-radius: 10px;
}

.todo {
  margin-top: 0;
  color: #777;
  font-style: italic;
}

h3 {
  margin-bottom: 6px;
}

table {
  border-collapse: collapse;
  width: 100%;
}

td {
  padding: 4px 8px 4px 0;
  vertical-align: top;
}

td:first-child {
  white-space: nowrap;
  font-weight: 700;
  width: 1%;
}

kbd {
  font-family: inherit;
  font-size: 0.85em;
  padding: 1px 6px;
  border-radius: 4px;
  background: #eeeeee;
  border: 1px solid #d0d0d0;
}
</style>
