import { basename, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type HtmlTagDescriptor, type Plugin } from "vite";

const root = import.meta.dirname ?? fileURLToPath(new URL(".", import.meta.url));

/**
 * CSS module class names that depend only on the file and the class, never on the CSS text, so index.html can name
 * them before the build: `{{summary.hero}}` there becomes the class `.hero` of src/summary.module.css.
 */
export function scopedName(name: string, filename: string) {
  const file = relative(root, filename.split("?")[0] ?? filename).replaceAll("\\", "/");
  let hash = 0x811c9dc5;
  for (const char of `${file}:${name}`) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193);
  return `_${name}_${(hash >>> 0).toString(36).slice(0, 5)}`;
}

/** Fills the class placeholders of the static heroes in index.html, in development and in the build. */
export function staticHero(): Plugin {
  return {
    name: "sternway-static-hero",
    transformIndexHtml: {
      order: "pre",
      handler: html => html.replaceAll(/\{\{(\w+)\.(\w+)\}\}/g,
        (_, file: string, name: string) => scopedName(name, join(root, "src", `${file}.module.css`))),
    },
  };
}

/**
 * Nothing blocks the first paint: the entry stylesheet is inlined into index.html, and Geist Sans, the only font the
 * heroes use, is preloaded. Geist Mono loads when a screen uses it, with font-display: swap, so it never competes
 * with the entry chunk. Route styles and scripts load with their own chunk.
 */
export function firstPaint(): Plugin {
  return {
    name: "sternway-first-paint",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html, { bundle }) {
        if (!bundle) return html;
        const tags: HtmlTagDescriptor[] = [];
        let page = html;
        for (const item of Object.values(bundle)) {
          if (item.type !== "asset") continue;
          if (basename(item.fileName).startsWith("Geist-Variable-") && item.fileName.endsWith(".woff2")) {
            tags.push({ tag: "link", injectTo: "head-prepend",
              attrs: { rel: "preload", as: "font", type: "font/woff2", href: `./${item.fileName}`, crossorigin: "" } });
          }
          const link = `<link rel="stylesheet" crossorigin href="./${item.fileName}">`;
          if (item.fileName.endsWith(".css") && page.includes(link)) {
            // The stylesheet lives in assets/, so its relative font URLs move with it.
            const css = String(item.source).replaceAll("url(./", "url(./assets/");
            page = page.replace(link, () => `<style>${css}</style>`);
          }
        }
        return { html: page, tags };
      },
    },
  };
}

/**
 * With module preloading off and one inlined stylesheet, no dynamic import has anything to preload, so Vite's 1 kB
 * preload helper would only wrap each import. The console warms its own route chunks (routes.tsx).
 */
export function plainImports(): Plugin {
  const helper = "\0vite/preload-helper.js";
  return {
    name: "sternway-plain-imports",
    apply: "build",
    enforce: "pre",
    resolveId: id => (id === helper ? helper : undefined),
    load: id => (id === helper ? "export const __vitePreload = load => load();\n" : undefined),
  };
}

export default defineConfig({
  root,
  base: "./",
  plugins: [plainImports(), staticHero(), firstPaint()],
  css: { modules: { generateScopedName: scopedName } },
  // One stylesheet, inlined into index.html by firstPaint(), so no route waits on CSS and the entry needs no CSS
  // loader. Route chunks are warmed by the console itself (routes.tsx), so Vite's preload helper is left out too.
  // Six hash characters are enough to tell builds apart, and the entry names every route chunk.
  build: { reportCompressedSize: true, cssCodeSplit: false, modulePreload: false,
    rolldownOptions: { output: { chunkFileNames: "assets/[name]-[hash:6].js", entryFileNames: "assets/[name]-[hash:6].js" } } },
});
