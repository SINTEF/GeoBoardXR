/**
 * Core logic for the GeoBoardXR MCP server, kept separate from the MCP
 * transport so it can be tested directly (see mcp/selftest.ts).
 *
 * Design rule: data never has to pass through the model. The server fetches,
 * transforms, clips, validates and writes; tools return short summaries.
 */

import { readFileSync, writeFileSync, readdirSync, existsSync, statSync } from "fs";
import { join, resolve, basename } from "path";
import vm from "node:vm";

export const ROOT       = resolve(process.cwd());
export const DATA_DIR   = join(ROOT, "public/data");
export const MCP_PREFIX = "mcp-"; // every file this server writes; gitignored

const MAX_FETCH_BYTES = 300 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 180_000;
const TRANSFORM_TIMEOUT_MS = 60_000;

// ── Map context (read from the app so it never goes stale) ────────────────────

export interface MapContext {
  anchor: { lat: number; lng: number; zoom: number };
  meshScale: number;
  bbox: { west: number; south: number; east: number; north: number };
  sizeMetres: { ew: number; ns: number };
  sceneUnitsPerMetre: number;
}

export function getMapContext(): MapContext {
  const main = readFileSync(join(ROOT, "src/main.ts"), "utf-8");
  const a = main.match(/const\s+ANCHOR\s*=\s*\{\s*lat:\s*([-\d.]+),\s*lng:\s*([-\d.]+),\s*zoom:\s*(\d+)/);
  const s = main.match(/const\s+MESH_SCALE\s*=\s*([\d.]+)/);
  if (!a || !s) throw new Error("Could not read ANCHOR / MESH_SCALE from src/main.ts");
  const lat = +a[1], lng = +a[2], zoom = +a[3], meshScale = +s[1];
  const n = 2 ** zoom;
  const tx = Math.floor(((lng + 180) / 360) * n);
  const r = (lat * Math.PI) / 180;
  const ty = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
  const tlat = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  const bbox = { west: (tx / n) * 360 - 180, east: ((tx + 1) / n) * 360 - 180, north: tlat(ty), south: tlat(ty + 1) };
  const midLat = (bbox.north + bbox.south) / 2;
  return {
    anchor: { lat, lng, zoom },
    meshScale,
    bbox,
    sizeMetres: {
      ew: Math.round((bbox.east - bbox.west) * 111_320 * Math.cos((midLat * Math.PI) / 180)),
      ns: Math.round((bbox.north - bbox.south) * 110_574),
    },
    sceneUnitsPerMetre: meshScale,
  };
}

export function listAssets() {
  const files = existsSync(DATA_DIR) ? readdirSync(DATA_DIR) : [];
  const by = (re: RegExp) => files.filter(f => re.test(f));
  return {
    layers: by(/\.geojson$/i),
    models: by(/\.glb$/i),
    images: by(/\.(jpe?g|png|webp|gif|svg)$/i),
    videos: by(/\.mp4$/i),
    audio:  by(/\.(mp3|wav|ogg)$/i),
  };
}

// ── Fetching & parsing ────────────────────────────────────────────────────────

export type SourceFormat = "json" | "geojson" | "csv" | "text" | "opendap-ascii";

export interface SourceSpec {
  id: string;
  url: string;
  format: SourceFormat;
  headers?: Record<string, string>;
  method?: "GET" | "POST";
  body?: string;
}

export async function fetchSource(src: SourceSpec): Promise<{ data: unknown; bytes: number }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(src.url, {
      method: src.method ?? "GET",
      headers: { "User-Agent": "geoboardxr-mcp/1.0", ...(src.headers ?? {}) },
      body: src.body,
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText} for ${src.url}`);
    const len = Number(res.headers.get("content-length") ?? 0);
    if (len > MAX_FETCH_BYTES) throw new Error(`Response too large (${len} bytes) for ${src.url}`);
    const text = await res.text();
    if (text.length > MAX_FETCH_BYTES) throw new Error(`Response too large for ${src.url}`);
    return { data: parseText(text, src.format), bytes: text.length };
  } finally {
    clearTimeout(timer);
  }
}

export function parseText(text: string, format: SourceFormat): unknown {
  switch (format) {
    case "json":
    case "geojson":       return JSON.parse(text);
    case "csv":           return parseCSV(text);
    case "opendap-ascii": return parseOpendapAscii(text);
    case "text":          return text;
  }
}

/** RFC-4180-ish CSV → array of objects keyed by header. Numeric strings become numbers. */
export function parseCSV(text: string, delimiter?: string): Record<string, string | number>[] {
  const firstLine = text.slice(0, text.indexOf("\n") >>> 0);
  const d = delimiter ?? ([",", ";", "\t"].map(c => [c, firstLine.split(c).length] as const).sort((a, b) => b[1] - a[1])[0][0]);
  const rows: string[][] = [];
  let row: string[] = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === d) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  const [head, ...body] = rows;
  return body.map(r => Object.fromEntries(head.map((h, i) => {
    const v = r[i] ?? "";
    const num = v.trim() !== "" && !isNaN(Number(v)) ? Number(v) : v;
    return [h.trim(), num];
  })));
}

/** OPeNDAP .ascii response (THREDDS etc.) → { varName: number[] }. */
export function parseOpendapAscii(text: string): Record<string, number[]> {
  const sep = text.indexOf("---------------------------------------------");
  const body = sep >= 0 ? text.slice(sep).split("\n").slice(1).join("\n") : text;
  const out: Record<string, number[]> = {};
  let cur: string | null = null;
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^([\w.]+)\[\d+\]$/);
    if (m) { cur = m[1].split(".").pop()!; continue; }
    if (cur) { out[cur] = line.split(",").map(v => Number(v.trim())); cur = null; }
  }
  return out;
}

// ── Helpers exposed to transforms ─────────────────────────────────────────────

type Pos = [number, number] | [number, number, number];

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function haversine(a: Pos, b: Pos): number {
  const R = 6371000, t = Math.PI / 180;
  const dLat = (b[1] - a[1]) * t, dLng = (b[0] - a[0]) * t;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * t) * Math.cos(b[1] * t) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Douglas–Peucker on lng/lat, tolerance in metres (approximate, fine at tile scale). */
function simplify(coords: Pos[], toleranceM: number): Pos[] {
  if (coords.length < 3 || toleranceM <= 0) return coords;
  const lat0 = coords[0][1] * Math.PI / 180;
  const xy = coords.map(c => [c[0] * 111_320 * Math.cos(lat0), c[1] * 110_574]);
  const keep = new Uint8Array(coords.length); keep[0] = keep[coords.length - 1] = 1;
  const stack: [number, number][] = [[0, coords.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let maxD = 0, idx = -1;
    const [x1, y1] = xy[s], [x2, y2] = xy[e];
    const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1;
    for (let i = s + 1; i < e; i++) {
      const d = Math.abs(dy * xy[i][0] - dx * xy[i][1] + x2 * y1 - y2 * x1) / L;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > toleranceM && idx > 0) { keep[idx] = 1; stack.push([s, idx], [idx, e]); }
  }
  return coords.filter((_, i) => keep[i]);
}

function hexToRgb(h: string) { const x = h.replace("#", ""); return [0, 2, 4].map(i => parseInt(x.slice(i, i + 2), 16)); }

/** Linear colour ramp. stops: array of hex colours, evenly spaced between min and max. */
function colorRamp(value: number, min: number, max: number, stops: string[] = ["#313695", "#74add1", "#ffffbf", "#f46d43", "#a50026"]): string {
  const s = Math.max(0, Math.min(1, (value - min) / ((max - min) || 1))) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(s)), f = s - i;
  const a = hexToRgb(stops[i]), b = hexToRgb(stops[i + 1]);
  return "#" + a.map((v, k) => Math.round(v + (b[k] - v) * f).toString(16).padStart(2, "0")).join("");
}

function groupBy<T>(items: T[], key: (t: T) => string): Record<string, T[]> {
  const out: Record<string, T[]> = {};
  for (const it of items) (out[key(it)] ??= []).push(it);
  return out;
}

/** Split a time-ordered list into runs wherever the gap exceeds maxGap. */
function splitByGap<T>(items: T[], getT: (t: T) => number, maxGap: number): T[][] {
  const out: T[][] = [];
  for (const it of items) {
    const last = out[out.length - 1];
    if (!last || getT(it) - getT(last[last.length - 1]) > maxGap) out.push([it]);
    else last.push(it);
  }
  return out;
}

/** Columnar { a: [], b: [] } → row objects [{a, b}, ...]. */
function columnsToRows(cols: Record<string, unknown[]>): Record<string, unknown>[] {
  const keys = Object.keys(cols);
  const n = Math.max(...keys.map(k => cols[k].length));
  return Array.from({ length: n }, (_, i) => Object.fromEntries(keys.map(k => [k, cols[k][i]])));
}

const mean = (xs: number[]) => { const v = xs.filter(isNum); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN; };
const round = (v: number, d = 0) => Math.round(v * 10 ** d) / 10 ** d;

export function makeHelpers(ctx: MapContext) {
  const { bbox } = ctx;
  const inBbox = (lng: number, lat: number, padDeg = 0) =>
    lng >= bbox.west - padDeg && lng <= bbox.east + padDeg && lat >= bbox.south - padDeg && lat <= bbox.north + padDeg;
  return {
    inBbox, haversine, simplify, colorRamp, groupBy, splitByGap, columnsToRows, mean, round, isNum,
    parseCSV, parseOpendapAscii,
    lineLengthM: (c: Pos[]) => c.slice(1).reduce((s, p, i) => s + haversine(c[i], p), 0),
    /** Scene units for a distance in metres (use for "move" speed / endTime maths). */
    toScene: (metres: number) => metres * ctx.meshScale,
    point:   (lng: number, lat: number, properties: object = {}) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lng, lat] }, properties }),
    line:    (coordinates: Pos[], properties: object = {}) => ({ type: "Feature", geometry: { type: "LineString", coordinates }, properties }),
    polygon: (ring: Pos[], properties: object = {}) => {
      const r = [...ring];
      const [f, l] = [r[0], r[r.length - 1]];
      if (f[0] !== l[0] || f[1] !== l[1]) r.push(f);
      return { type: "Feature", geometry: { type: "Polygon", coordinates: [r] }, properties };
    },
    date: (unixSeconds: number) => new Date(unixSeconds * 1000).toISOString().slice(0, 10),
  };
}

// ── Transform sandbox ─────────────────────────────────────────────────────────
// NOTE: node:vm is isolation for convenience, not a security boundary. This
// server only runs locally for the developer, who already has shell access.

export async function runTransform(code: string, input: Record<string, unknown>): Promise<{ result: unknown; logs: string[] }> {
  const logs: string[] = [];
  const log = (...a: unknown[]) => { if (logs.length < 50) logs.push(a.map(x => typeof x === "string" ? x : JSON.stringify(x)?.slice(0, 500)).join(" ")); };
  const sandbox = { ...input, console: { log, warn: log, error: log }, JSON, Math, Date, Number, String, Array, Object, Set, Map, isNaN, isFinite, parseFloat, parseInt };
  const wrapped = `(async () => { ${code}\n })()`;
  const promise = vm.runInNewContext(wrapped, sandbox, { timeout: TRANSFORM_TIMEOUT_MS, filename: "transform.js" }) as Promise<unknown>;
  let timer: NodeJS.Timeout | undefined;
  const result = await Promise.race([
    promise,
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("Transform timed out")), TRANSFORM_TIMEOUT_MS); }),
  ]).finally(() => clearTimeout(timer));
  return { result, logs };
}

// ── Normalise, clip, validate ─────────────────────────────────────────────────

export interface Feature { type: "Feature"; geometry: { type: string; coordinates: any }; properties: Record<string, any> }
export interface FC { type: "FeatureCollection"; name?: string; playback?: boolean; features: Feature[] }

export interface NormaliseOptions { clip?: boolean; simplifyM?: number; maxFeatures?: number; decimals?: number }

export function normalise(raw: unknown, ctx: MapContext, opts: NormaliseOptions = {}): { fc: FC; warnings: string[]; dropped: Record<string, number> } {
  const { clip = true, simplifyM = 0, maxFeatures = 5000, decimals = 6 } = opts;
  const warnings: string[] = [];
  const dropped: Record<string, number> = {};
  const drop = (why: string) => { dropped[why] = (dropped[why] ?? 0) + 1; };
  const h = makeHelpers(ctx);

  let fc: FC;
  if (Array.isArray(raw)) fc = { type: "FeatureCollection", features: raw as Feature[] };
  else if (raw && typeof raw === "object" && (raw as any).type === "FeatureCollection") fc = { ...(raw as FC) };
  else if (raw && typeof raw === "object" && (raw as any).type === "Feature") fc = { type: "FeatureCollection", features: [raw as Feature] };
  else throw new Error("Transform must return a FeatureCollection, a Feature, or an array of Features");

  const rd = (c: number[]) => c.map((v, i) => (i < 2 ? round(v, decimals) : v));
  const out: Feature[] = [];

  for (const f of fc.features ?? []) {
    if (!f || !f.geometry) { drop("no geometry"); continue; }
    const props = { ...(f.properties ?? {}) };
    const g = f.geometry;
    // Explode Multi* — the app only renders single geometries
    const parts: { type: string; coordinates: any }[] =
      g.type === "MultiPoint"      ? g.coordinates.map((c: any) => ({ type: "Point", coordinates: c })) :
      g.type === "MultiLineString" ? g.coordinates.map((c: any) => ({ type: "LineString", coordinates: c })) :
      g.type === "MultiPolygon"    ? g.coordinates.map((c: any) => ({ type: "Polygon", coordinates: c })) :
      g.type === "GeometryCollection" ? (g as any).geometries : [g];

    for (const p of parts) {
      if (p.type === "Point") {
        const [lng, lat] = p.coordinates ?? [];
        if (!isNum(lng) || !isNum(lat)) { drop("invalid coordinates"); continue; }
        if (clip && !h.inBbox(lng, lat)) { drop("outside map"); continue; }
        out.push({ type: "Feature", geometry: { type: "Point", coordinates: rd(p.coordinates) }, properties: props });
      } else if (p.type === "LineString") {
        let c = (p.coordinates ?? []).filter((x: any) => isNum(x?.[0]) && isNum(x?.[1]));
        if (clip) c = c.filter((x: Pos) => h.inBbox(x[0], x[1], 0.002));
        if (simplifyM) c = simplify(c, simplifyM);
        if (c.length < 2) { drop(clip ? "outside map" : "too few points"); continue; }
        out.push({ type: "Feature", geometry: { type: "LineString", coordinates: c.map(rd) }, properties: props });
      } else if (p.type === "Polygon") {
        const rings = (p.coordinates ?? []).map((r: Pos[]) => (simplifyM ? simplify(r, simplifyM) : r));
        const outer = rings[0] ?? [];
        if (outer.length < 4) { drop("too few points"); continue; }
        if (clip && !outer.some((x: Pos) => h.inBbox(x[0], x[1]))) { drop("outside map"); continue; }
        const closed = rings.map((r: Pos[]) => {
          const [a, b] = [r[0], r[r.length - 1]];
          return a[0] === b[0] && a[1] === b[1] ? r : [...r, a];
        });
        out.push({ type: "Feature", geometry: { type: "Polygon", coordinates: closed.map((r: Pos[]) => r.map(rd)) }, properties: props });
      } else drop(`unsupported geometry ${p.type}`);
    }
  }

  if (out.length > maxFeatures) {
    warnings.push(`Truncated ${out.length} features to maxFeatures=${maxFeatures}. Aggregate or filter in the transform instead.`);
    out.length = maxFeatures;
  }
  const playback = fc.playback ?? out.some(f => f.properties.startTime !== undefined || f.properties.endTime !== undefined);
  if (!fc.playback && playback) warnings.push(`Features have startTime/endTime, so "playback": true was set.`);

  for (const f of out) {
    const p = f.properties;
    if (p.color && !/^#[0-9a-f]{6}$/i.test(p.color)) warnings.push(`Invalid color "${p.color}" (needs #rrggbb)`);
    for (const k of ["3dmodel", "image", "video", "audio"]) {
      if (typeof p[k] === "string" && !/^https?:/.test(p[k]) && !existsSync(join(DATA_DIR, p[k]))) {
        warnings.push(`${k} "${p[k]}" not found in public/data/`);
      }
    }
    if (p.animation === "move" && !p["3dmodel"]) warnings.push(`"move" line without 3dmodel will not animate`);
  }

  return {
    fc: { type: "FeatureCollection", ...(fc.name ? { name: fc.name } : {}), ...(playback ? { playback: true } : {}), features: out },
    warnings: [...new Set(warnings)].slice(0, 20),
    dropped,
  };
}

// ── Files ─────────────────────────────────────────────────────────────────────

export function outputName(filename: string): string {
  let f = basename(filename);
  if (!f.toLowerCase().endsWith(".geojson")) f += ".geojson";
  return f.startsWith(MCP_PREFIX) ? f : MCP_PREFIX + f;
}

export function resolveExisting(filename: string): string {
  const f = basename(filename);
  for (const cand of [f, MCP_PREFIX + f]) if (existsSync(join(DATA_DIR, cand))) return cand;
  throw new Error(`File not found in public/data/: ${f}`);
}

export function writeLayer(filename: string, fc: FC): { file: string; bytes: number } {
  const file = outputName(filename);
  const json = JSON.stringify(fc, null, 1);
  writeFileSync(join(DATA_DIR, file), json, "utf-8");
  return { file, bytes: json.length };
}

export function readLayer(filename: string): FC {
  return JSON.parse(readFileSync(join(DATA_DIR, resolveExisting(filename)), "utf-8"));
}

/** Compact description of a layer, so large files never need to be read in full. */
export function describe(fc: FC, file?: string) {
  const types: Record<string, number> = {};
  const keys: Record<string, Set<string>> = {};
  let W = Infinity, S = Infinity, E = -Infinity, N = -Infinity, tMax = 0;
  const visit = (c: any) => {
    if (typeof c[0] === "number") { W = Math.min(W, c[0]); E = Math.max(E, c[0]); S = Math.min(S, c[1]); N = Math.max(N, c[1]); }
    else c.forEach(visit);
  };
  for (const f of fc.features) {
    types[f.geometry.type] = (types[f.geometry.type] ?? 0) + 1;
    visit(f.geometry.coordinates);
    for (const [k, v] of Object.entries(f.properties ?? {})) {
      (keys[k] ??= new Set());
      if (keys[k].size < 4) keys[k].add(typeof v === "string" ? v.slice(0, 40) : JSON.stringify(v));
    }
    if (isNum(f.properties?.endTime)) tMax = Math.max(tMax, f.properties.endTime);
  }
  return {
    ...(file ? { file, bytes: statSync(join(DATA_DIR, file)).size } : {}),
    name: fc.name, playback: !!fc.playback,
    features: fc.features.length, geometryTypes: types,
    bbox: fc.features.length ? [W, S, E, N].map(v => round(v, 5)) : null,
    ...(fc.playback ? { playbackSeconds: tMax } : {}),
    properties: Object.fromEntries(Object.entries(keys).map(([k, s]) => [k, [...s]])),
  };
}
