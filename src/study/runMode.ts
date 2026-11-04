/** How the app runs, chosen by the URL: the site root is the user study,
 *  `<root>/test/` is the test mode and `<root>/dataview/` the data viewer.
 *  The `test/` and `dataview/` pages are copies of the root page (see
 *  `vite.config.ts`). */
export type RunMode = "study" | "test" | "viewer";

/** Sub-page name → mode; also used by the build to emit the copies. */
export const MODE_PAGES = { test: "test", dataview: "viewer" } as const;

export function runModeFromPath(pathname: string): RunMode {
  const segments = pathname.replace(/\/index\.html$/, "").split("/").filter(Boolean);
  const last = segments[segments.length - 1];
  return last && Object.hasOwn(MODE_PAGES, last) ? MODE_PAGES[last as keyof typeof MODE_PAGES] : "study";
}
