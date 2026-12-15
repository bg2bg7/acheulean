import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const ROOT_DIR = resolve(import.meta.dir, "../..");
const CLIENT_DIR = resolve(ROOT_DIR, "src/client");
const DEFAULT_OUT_DIR = resolve(ROOT_DIR, "dist");

export interface PagesBuildResult {
  readonly outDir: string;
  readonly clientBytes: number;
  readonly workerBytes: number;
  readonly htmlBytes: number;
}

/**
 * Builds the 100% static GitHub Pages bundle (index.html + client.js + worker.js + .nojekyll)
 * for pure WebGPU first-person play with an in-browser 20 Hz simulation Web Worker.
 */
export async function buildPagesBundle(outDir = DEFAULT_OUT_DIR): Promise<PagesBuildResult> {
  mkdirSync(outDir, { recursive: true });

  const [clientRes, workerRes, htmlText] = await Promise.all([
    Bun.build({
      entrypoints: [resolve(CLIENT_DIR, "main.ts")],
      target: "browser",
      format: "esm",
      minify: true,
    }),
    Bun.build({
      entrypoints: [resolve(CLIENT_DIR, "localSimWorker.ts")],
      target: "browser",
      format: "esm",
      minify: true,
    }),
    Bun.file(resolve(CLIENT_DIR, "index.html")).text(),
  ]);

  if (!clientRes.success) {
    throw new Error(`Client build failed:\n${clientRes.logs.map((l) => l.message).join("\n")}`);
  }
  if (!workerRes.success) {
    throw new Error(`Worker build failed:\n${workerRes.logs.map((l) => l.message).join("\n")}`);
  }

  const clientText = await clientRes.outputs[0]!.text();
  const workerText = await workerRes.outputs[0]!.text();

  await Promise.all([
    Bun.write(resolve(outDir, "client.js"), clientText),
    Bun.write(resolve(outDir, "worker.js"), workerText),
    Bun.write(resolve(outDir, "index.html"), htmlText),
    Bun.write(resolve(outDir, ".nojekyll"), ""),
  ]);

  return {
    outDir,
    clientBytes: Buffer.byteLength(clientText),
    workerBytes: Buffer.byteLength(workerText),
    htmlBytes: Buffer.byteLength(htmlText),
  };
}

if (import.meta.main) {
  const res = await buildPagesBundle();
  console.log(
    `[acheulean] Static GitHub Pages bundle written to ${res.outDir}\n` +
    `  index.html: ${(res.htmlBytes / 1024).toFixed(1)} KB\n` +
    `  client.js:  ${(res.clientBytes / 1024).toFixed(1)} KB\n` +
    `  worker.js:  ${(res.workerBytes / 1024).toFixed(1)} KB`,
  );
}
