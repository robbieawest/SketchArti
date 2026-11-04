import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import { MODE_PAGES } from "./src/study/runMode";

/** `<root>/test/` and `<root>/dataview/` are copies of the root page with
 *  `<base href="../">`, so every relative URL (scripts, models, tutorial
 *  clips — all resolved against `document.baseURI`) still points at the
 *  root. The app reads its mode from the path (`src/study/runMode.ts`). */
function modePages(): Plugin {
  const names = Object.keys(MODE_PAGES);
  const withBase = (html: string, href: string) =>
    html.replace(/<head>/i, `<head>\n    <base href="${href}" />`);
  return {
    name: "mode-pages",
    // dev: the SPA fallback serves index.html for /test/ and /dataview/
    transformIndexHtml(html, ctx) {
      const first = (ctx.originalUrl ?? ctx.path).split(/[?#]/)[0].split("/")[1];
      return ctx.server && names.includes(first) ? withBase(html, "/") : html;
    },
    generateBundle: {
      order: "post", // after vite has emitted index.html
      handler(_, bundle) {
        const index = bundle["index.html"];
        if (index?.type !== "asset") return;
        for (const name of names) {
          this.emitFile({
            type: "asset",
            fileName: `${name}/index.html`,
            source: withBase(String(index.source), "../"),
          });
        }
      },
    },
  };
}

export default defineConfig({
  plugins: [vue(), modePages()],
  // relative asset paths so the build works both locally and when served
  // from a subpath like https://<user>.github.io/SketchArti/
  base: "./",
  test: {
    include: ["src/**/*.{test,spec}.{js,ts,jsx,tsx}"],
  },
});
