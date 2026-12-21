import { fileURLToPath } from "node:url";
import { defineConfig, type HtmlTagDescriptor, type Plugin } from "vite";

/**
 * Nothing blocks the first paint: the entry stylesheet is inlined into index.html, and the two Geist files the
 * first screen uses are preloaded. Route styles and scripts load with their own chunk.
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
          if (item.fileName.endsWith(".woff2")) {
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
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "./",
  plugins: [plainImports(), firstPaint()],
  // One stylesheet, inlined into index.html by firstPaint(), so no route waits on CSS and the entry needs no CSS
  // loader. Route chunks are warmed by the console itself (routes.tsx), so Vite's preload helper is left out too.
  // Six hash characters are enough to tell builds apart, and the entry names every route chunk.
  build: { reportCompressedSize: true, cssCodeSplit: false, modulePreload: false,
    rolldownOptions: { output: { chunkFileNames: "assets/[name]-[hash:6].js", entryFileNames: "assets/[name]-[hash:6].js" } } },
});
