/**
 * Headless screenshots of the running dev server in preview mode
 * (see src/preview.ts for the URL parameters the app understands).
 */

import { existsSync, readdirSync, mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { homedir } from "os";
import { chromium, type Browser } from "playwright-core";
import { ROOT } from "./lib.js";

export const PREVIEW_DIR = join(ROOT, "mcp/previews"); // gitignored
const DEFAULT_URL = process.env.GEOBOARD_URL ?? "https://localhost:5173/";

/** Find a Chromium-family browser: $GEOBOARD_BROWSER, Playwright's cache, then common installs. */
export function findBrowser(): string {
  const env = process.env.GEOBOARD_BROWSER;
  if (env && existsSync(env)) return env;

  const cache = [
    join(homedir(), "Library/Caches/ms-playwright"),
    join(homedir(), ".cache/ms-playwright"),
    join(homedir(), "AppData/Local/ms-playwright"),
  ];
  for (const dir of cache) {
    if (!existsSync(dir)) continue;
    for (const v of readdirSync(dir).filter(d => /^chromium-\d+$/.test(d)).sort().reverse()) {
      for (const rel of [
        "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        "chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
        "chrome-linux/chrome", "chrome-linux64/chrome", "chrome-win/chrome.exe", "chrome-win64/chrome.exe",
      ]) {
        const p = join(dir, v, rel);
        if (existsSync(p)) return p;
      }
    }
  }
  for (const p of [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
  ]) if (existsSync(p)) return p;
  throw new Error("No Chromium-based browser found. Set GEOBOARD_BROWSER to a Chrome/Chromium executable.");
}

export interface PreviewRequest {
  layers: string[];
  times?: number[];            // playback seconds; one screenshot per time
  view?: "oblique" | "top";
  alpha?: number;
  beta?: number;
  bbox?: [number, number, number, number];
  width?: number;
  height?: number;
  url?: string;
  timeoutMs?: number;
}

export interface PreviewShot { t: number | null; file: string; png: Buffer }

let browserP: Promise<Browser> | null = null;
function getBrowser(): Promise<Browser> {
  browserP ??= chromium.launch({
    executablePath: findBrowser(),
    headless: true,
    args: ["--ignore-certificate-errors", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"],
  }).catch(e => { browserP = null; throw e; });
  return browserP;
}

export async function preview(req: PreviewRequest): Promise<{ shots: PreviewShot[]; console: string[]; loadMs: number }> {
  const base = req.url ?? DEFAULT_URL;
  const times = req.times?.length ? req.times : [null];
  const browser = await getBrowser();
  const ctx = await browser.newContext({
    viewport: { width: req.width ?? 1280, height: req.height ?? 800 },
    ignoreHTTPSErrors: true,
  });
  const logs: string[] = [];
  const shots: PreviewShot[] = [];
  mkdirSync(PREVIEW_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  let loadMs = 0;

  try {
    for (const t of times) {
      const q = new URLSearchParams({ preview: "1", layers: req.layers.join(",") });
      if (t !== null) q.set("t", String(t));
      if (req.view) q.set("view", req.view);
      if (req.alpha !== undefined) q.set("alpha", String(req.alpha));
      if (req.beta !== undefined) q.set("beta", String(req.beta));
      if (req.bbox) q.set("bbox", req.bbox.join(","));

      const page = await ctx.newPage();
      page.on("console", m => {
        const type = m.type();
        const txt = m.text();
        // Keep errors/warnings and layer build logs; drop render noise
        if ((type === "error" || type === "warning" || /GeoJSON|Toggle|Failed|not found/i.test(txt)) && !/GL Driver|GPU stall/.test(txt) && logs.length < 60) {
          logs.push(`[${type}] ${txt.slice(0, 300)}`);
        }
      });
      page.on("pageerror", e => logs.push(`[pageerror] ${e.message.slice(0, 300)}`));

      const t0 = Date.now();
      try {
        await page.goto(`${base}?${q}`, { waitUntil: "domcontentloaded", timeout: 30_000 });
      } catch (e) {
        throw new Error(`Could not open ${base} — is \`npm run dev\` running? (${(e as Error).message.split("\n")[0]})`);
      }
      await page.waitForFunction(() => (window as any).__previewReady === true, null, { timeout: req.timeoutMs ?? 120_000 });
      loadMs = Math.max(loadMs, Date.now() - t0);
      // Let GLB models, billboards and the first playback frames settle
      await page.waitForTimeout(t !== null ? 1500 : 800);

      const png = await page.locator("canvas").first().screenshot({ type: "png" });
      const file = join(PREVIEW_DIR, `${stamp}${t !== null ? `-t${t}` : ""}.png`);
      writeFileSync(file, png);
      shots.push({ t, file, png });
      await page.close();
    }
  } finally {
    await ctx.close();
  }
  return { shots, console: [...new Set(logs)], loadMs };
}

export async function closeBrowser() {
  if (browserP) { const b = await browserP.catch(() => null); browserP = null; await b?.close(); }
}
