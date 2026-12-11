import console from "node:console";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

async function main(args) {
  if (args.length === 1 && args[0] === "--probe") {
    const browser = await chromium.launch({ timeout: 15_000 });
    await browser.close();
    return 0;
  }
  if (args.length !== 1 && !(args.length === 3 && args[1] === "--lesson")) {
    console.error(
      "Usage: mise run studio:render-check -- <compiled-directory> [--lesson <id>]",
    );
    return 2;
  }

  const vite = await createServer({
    root: fileURLToPath(new URL("../../", import.meta.url)),
    configFile: false,
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false, watch: null },
  });
  try {
    const { runRenderCheck } = await vite.ssrLoadModule(
      "/scripts/studio/render-check.ts",
    );
    const report = await runRenderCheck(args[0], args[2]);
    console.log(JSON.stringify(report, null, 2));
    return report.issues.length === 0 ? 0 : 1;
  } finally {
    await vite.close();
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
}
