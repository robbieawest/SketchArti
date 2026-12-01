<template>
  <figure class="shot">
    <img :src="src" :alt="`${gesture ?? ''} ${caption}`" loading="lazy" />
    <figcaption>
      <strong v-if="gesture" class="gesture">{{ gesture }}</strong>
      <span>{{ caption }}</span>
    </figcaption>
  </figure>
</template>

<script setup lang="ts">
/** A screenshot of the touch interface, with the gesture it shows and
 *  what happens (the touch tutorial's picture cards). Images live in
 *  public/tutorial/touch/; regenerate with scripts/tutorial-shots/. */
defineProps<{
  /** Page-relative path, e.g. "tutorial/touch/draw.jpg". */
  src: string;
  /** What to do, e.g. "Hold an axis, drag". */
  gesture?: string;
  /** What happens. */
  caption: string;
}>();
</script>

<style scoped>
.shot {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

img {
  display: block;
  width: 100%;
  height: auto;
  box-sizing: border-box;
  border: 1px solid #d0d0d0;
  border-radius: 10px;
  background: #dddddd;
}

figcaption {
  display: flex;
  flex-direction: column;
  gap: 1px;
  font-size: 0.95em;
  line-height: 1.35;
  color: #4a4a4c;
}

.gesture {
  color: #1c1c1e;
}
</style>
