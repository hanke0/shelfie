import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "path";

/** pdf.js 运行时按需请求的数据：CJK 字符映射、标准字体、图像解码器 */
function pdfjsAssets(): Plugin {
  const root = path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  const files = new Map(
    ["cmaps", "standard_fonts", "wasm", "iccs"].flatMap((dir) =>
      fs
        .readdirSync(path.join(root, dir))
        .map((name): [string, string] => [`${dir}/${name}`, path.join(root, dir, name)]),
    ),
  );
  return {
    name: "pdfjs-assets",
    configureServer(server) {
      server.middlewares.use("/pdfjs", (req, res, next) => {
        const file = files.get((req.url ?? "").split("?")[0].slice(1));
        if (!file) return next();
        if (file.endsWith(".wasm")) res.setHeader("Content-Type", "application/wasm");
        fs.createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const [name, file] of files) {
        this.emitFile({ type: "asset", fileName: `pdfjs/${name}`, source: fs.readFileSync(file) });
      }
    },
  };
}

/** foliate-js 自带一份 pdf.js；PDF 由 pdfjs-dist 渲染，避免将其打进产物 */
function omitFoliatePdf(): Plugin {
  const stub = "\0foliate-pdf-stub";
  return {
    name: "omit-foliate-pdf",
    enforce: "pre",
    resolveId(source, importer) {
      return source === "./pdf.js" && importer?.includes("/foliate-js/") ? stub : null;
    },
    load(id) {
      return id === stub ? "export const makePDF = undefined;" : null;
    },
  };
}

export default defineConfig({
  plugins: [react(), pdfjsAssets(), omitFoliatePdf()],
  optimizeDeps: {
    exclude: ["foliate-js"],
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
    },
  },
  server: {
    port: 5173,
    host: true,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://localhost:8080",
        changeOrigin: true,
      },
    },
  },
});
