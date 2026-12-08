/**
 * GeoBoardXR MCP Server
 *
 * Lets Claude build GeoJSON layers for the map in public/data/.
 * Built to scale: data is fetched and transformed *inside this server*,
 * so large datasets never pass through the conversation. Tools return
 * compact summaries, not file contents.
 *
 * Run via: npx tsx mcp/server.ts   (registered in .mcp.json as "geoboardxr")
 * Every file written gets the mcp- prefix (public/data/mcp-*.geojson, gitignored).
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { readdirSync, unlinkSync, existsSync } from "fs";
import { join } from "path";
import {
  DATA_DIR, MCP_PREFIX, getMapContext, listAssets, fetchSource, makeHelpers, runTransform,
  normalise, writeLayer, readLayer, describe, resolveExisting, type SourceSpec, type FC,
} from "./lib.js";
import { preview, closeBrowser } from "./preview.js";

// ── Schema reference ──────────────────────────────────────────────────────────

const SCHEMA = `
GeoBoardXR GeoJSON property reference
======================================
Only Point, LineString and Polygon render. (import_layer splits Multi* automatically.)

TOP LEVEL
  "name"       string          Label on the layer's toggle button
  "playback"   true            Timed presentation mode (Play/Pause/Restart). Timed features are hidden until Play.

POINT properties
  title        string          Billboard label above the pin
  color        #rrggbb         Pin colour. Default green if information set, else yellow
  information  string          Text shown on projection walls when clicked (enables click)
  image        filename/URL    Image shown with information
  video        filename        MP4 shown with information (wins over image)
  3dmodel      filename        GLB replaces the pin
  modelscale   number          Multiplier on auto-fit size (default 1)
  modelrotate  number          Degrees clockwise (default 0)
  startTime / endTime  number  Seconds after Play (playback only)

POLYGON properties
  title, color (default #87cefb), opacity 0–100 (default 70)
  animation    "fire" | "wave"
  startTime / endTime

LINESTRING properties
  title        string          Label at midpoint (for "move": follows the model)
  color        #rrggbb         Default #ff1a1a
  linewidth    metres          Default 3
  lineheight   metres          Default 5. > 3× half-width → vertical wall
  animation    "move"          3dmodel travels the path (requires 3dmodel)
  3dmodel, modelscale, modelrotate
  speed        scene units/s   Default 0.1. scene units = metres × meshScale (see get_map_context)
  startTime / endTime
  coordinates  [lng,lat,alt?]  Altitude (m ASL) only for flying "move" models

PLAYBACK-ONLY POINT ANIMATIONS (coordinates ignored)
  animation "justaudio"        audio, audioVolume 0–1, startTime, endTime
  animation "projection-photo" image on all 4 walls, startTime, endTime
  animation "projection-video" video on all 4 walls, startTime, endTime

SCALE GUIDANCE (the map is one zoom-level tile; call get_map_context for exact numbers)
  The tile is ~14 km across and rendered about 11 scene units wide on a table.
  Features thinner than ~100 m or labels on hundreds of features become unreadable.
  Prefer aggregating to tens of features, not thousands.

COORDINATES: [longitude, latitude]. Polygon rings must close (import_layer closes them).
`;

const TRANSFORM_DOC = `
JavaScript function body (async allowed) that RETURNS a FeatureCollection, a Feature,
or an array of Features. It runs inside the MCP server, so the data never has to be sent through the conversation.
In scope:
  sources   { [id]: parsed data }  json/geojson → object, csv → row objects,
                                   opendap-ascii → { var: number[] }, text → string
  ctx       { bbox:{west,south,east,north}, anchor, meshScale, sizeMetres, sceneUnitsPerMetre }
  h         helpers: inBbox(lng,lat,pad?), point(lng,lat,props), line(coords,props),
            polygon(ring,props), haversine(a,b), lineLengthM(coords), toScene(metres),
            simplify(coords,toleranceM), colorRamp(v,min,max,stops?), groupBy(arr,fn),
            splitByGap(arr,getT,maxGap), columnsToRows(cols), mean(arr), round(v,d),
            isNum(v), date(unixSec), parseCSV(text), parseOpendapAscii(text)
  console.log(...)  → returned in the summary (max 50 lines)
Clipping to the map, Multi* explosion, rounding and validation happen after the transform.
`;

// ── Server ────────────────────────────────────────────────────────────────────

const server = new Server(
  { name: "geoboardxr", version: "2.0.0" },
  { capabilities: { tools: {}, prompts: {} } },
);

const text = (v: unknown) => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 1) }] });
const fail = (msg: string) => ({ content: [{ type: "text", text: msg }], isError: true });

const sourcesSchema = {
  type: "array",
  description: "Data to fetch server-side. Each is parsed and passed to the transform as sources[id].",
  items: {
    type: "object",
    properties: {
      id:      { type: "string" },
      url:     { type: "string" },
      format:  { type: "string", enum: ["json", "geojson", "csv", "text", "opendap-ascii"] },
      headers: { type: "object", description: "Optional request headers" },
      method:  { type: "string", enum: ["GET", "POST"] },
      body:    { type: "string", description: "Request body for POST (e.g. Overpass QL)" },
    },
    required: ["id", "url", "format"],
  },
};

const outputOpts = {
  clip:        { type: "boolean", description: "Drop geometry outside the map tile (default true)" },
  simplifyM:   { type: "number",  description: "Douglas–Peucker tolerance in metres for lines/polygons (default 0 = off)" },
  maxFeatures: { type: "number",  description: "Safety cap (default 5000)" },
};

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "get_map_context",
      description: "Map tile bbox, anchor, size in metres, scene scale, and the layers/models/media available in public/data/. Call before building a layer.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "get_schema",
      description: "GeoBoardXR GeoJSON property reference (feature types, styling, animations, playback, scale guidance).",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "import_layer",
      description:
        "Build a layer from external data without the data passing through the conversation: fetch sources server-side, " +
        "run a JS transform on them, clip to the map, validate, and write public/data/mcp-<filename>. Returns a compact summary. " +
        "Use this for any real dataset (APIs, CSV, GeoJSON, OPeNDAP/THREDDS, Overpass). Use dry_run to inspect first.\n" + TRANSFORM_DOC,
      inputSchema: {
        type: "object",
        properties: {
          filename:  { type: "string", description: "e.g. water-quality.geojson (mcp- prefix added)" },
          sources:   sourcesSchema,
          transform: { type: "string", description: "JS function body returning features. See tool description." },
          dry_run:   { type: "boolean", description: "Run everything but don't write; also returns 3 sample features" },
          ...outputOpts,
        },
        required: ["filename", "sources", "transform"],
      },
    },
    {
      name: "inspect_source",
      description:
        "Fetch a source server-side and return only its shape: top-level keys, array lengths, a few sample records, CSV headers, " +
        "OPeNDAP variable names and ranges. Use this to learn a dataset's structure before writing an import_layer transform.",
      inputSchema: {
        type: "object",
        properties: { source: sourcesSchema.items, samples: { type: "number", description: "Sample records (default 3)" } },
        required: ["source"],
      },
    },
    {
      name: "transform_layer",
      description:
        "Edit an existing layer server-side with a JS transform (e.g. restyle, filter, retime) without reading or resending it. " +
        "In scope: layer (the FeatureCollection), ctx, h. Return the new FeatureCollection/features. Writes to the mcp- version of the file.",
      inputSchema: {
        type: "object",
        properties: {
          filename:  { type: "string" },
          transform: { type: "string" },
          output:    { type: "string", description: "Optional different output filename" },
          dry_run:   { type: "boolean" },
          ...outputOpts,
        },
        required: ["filename", "transform"],
      },
    },
    {
      name: "preview_layer",
      description:
        "Screenshot layers in the running app (headless browser against `npm run dev`) and return the images, " +
        "plus console errors. Use after every import/transform to check legibility, scale and colour before reporting. " +
        "Only the given layers are loaded (Overpass, Wikimedia and AIS are skipped). For playback layers, pass `times` " +
        "to capture several moments. `bbox` zooms the camera to a lng/lat box (e.g. the layer bbox from describe_layer).",
      inputSchema: {
        type: "object",
        properties: {
          layers: { type: "array", items: { type: "string" }, description: "GeoJSON filenames in public/data/ (mcp- prefix resolved automatically)" },
          times:  { type: "array", items: { type: "number" }, description: "Playback seconds to capture, max 6 (default: one shot, no playback)" },
          view:   { type: "string", enum: ["oblique", "top"], description: "Camera preset (default oblique)" },
          alpha:  { type: "number", description: "Orbit angle around the map in radians (default -π/2, looking north)" },
          beta:   { type: "number", description: "Tilt from vertical in radians (top ≈ 0, oblique 0.9)" },
          bbox:   { type: "array", items: { type: "number" }, description: "[west, south, east, north] to frame" },
          width:  { type: "number", description: "Default 1280" },
          height: { type: "number", description: "Default 800" },
        },
        required: ["layers"],
      },
    },
    {
      name: "write_geojson",
      description: "Write a small hand-authored FeatureCollection (a few features). For anything data-driven use import_layer. Saved as mcp-<filename>.",
      inputSchema: {
        type: "object",
        properties: { filename: { type: "string" }, content: { type: "object" } },
        required: ["filename", "content"],
      },
    },
    {
      name: "describe_layer",
      description: "Compact summary of a layer: feature counts, bbox, property keys with sample values, playback length. Prefer over read_geojson.",
      inputSchema: { type: "object", properties: { filename: { type: "string" } }, required: ["filename"] },
    },
    {
      name: "read_geojson",
      description: "Read a layer's raw GeoJSON. Large files are truncated to the first `maxFeatures` features (default 20).",
      inputSchema: {
        type: "object",
        properties: { filename: { type: "string" }, maxFeatures: { type: "number" } },
        required: ["filename"],
      },
    },
    {
      name: "list_geojson",
      description: "List .geojson layers in public/data/ with feature counts.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "delete_geojson",
      description: "Delete an mcp- layer from public/data/. Refuses to delete files the MCP did not create.",
      inputSchema: { type: "object", properties: { filename: { type: "string" } }, required: ["filename"] },
    },
  ],
}));

async function fetchAll(specs: SourceSpec[]) {
  const sources: Record<string, unknown> = {};
  const fetched: Record<string, number> = {};
  await Promise.all(specs.map(async s => {
    const { data, bytes } = await fetchSource(s);
    sources[s.id] = data; fetched[s.id] = bytes;
  }));
  return { sources, fetched };
}

function shapeOf(v: unknown, samples: number, depth = 0): unknown {
  if (Array.isArray(v)) return { array: v.length, sample: v.slice(0, samples).map(x => shapeOf(x, samples, depth + 1)) };
  if (v && typeof v === "object") {
    if (depth > 3) return "{…}";
    const e = Object.entries(v as object);
    return Object.fromEntries(e.slice(0, 40).map(([k, x]) => [k, shapeOf(x, samples, depth + 1)]));
  }
  if (typeof v === "string") return v.length > 120 ? v.slice(0, 120) + "…" : v;
  return v;
}

function finish(raw: unknown, filename: string, args: any, extra: Record<string, unknown>) {
  const ctx = getMapContext();
  const { fc, warnings, dropped } = normalise(raw, ctx, args);
  if (fc.features.length === 0) return fail(JSON.stringify({ error: "No features left after clipping/validation", dropped, warnings, ...extra }, null, 1));
  if (args.dry_run) return text({ dry_run: true, ...describe(fc), dropped, warnings, sampleFeatures: fc.features.slice(0, 3), ...extra });
  const { file } = writeLayer(filename, fc);
  return text({ written: `public/data/${file}`, ...describe(fc, file), dropped, warnings,
    note: "New files appear as a button after restarting `npm run dev`; edits to existing files show on page reload.", ...extra });
}

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name } = req.params;
  const args = (req.params.arguments ?? {}) as any;
  try {
    switch (name) {
      case "get_schema":      return text(SCHEMA);
      case "get_map_context": return text({ ...getMapContext(), assets: listAssets() });

      case "inspect_source": {
        const { data, bytes } = await fetchSource(args.source);
        const n = args.samples ?? 3;
        let shape: unknown;
        if (args.source.format === "opendap-ascii") {
          shape = Object.fromEntries(Object.entries(data as Record<string, number[]>).map(([k, arr]) => {
            const fin = arr.filter(Number.isFinite);
            return [k, { length: arr.length, min: Math.min(...fin), max: Math.max(...fin), first: arr.slice(0, n) }];
          }));
        } else if (args.source.format === "text") {
          shape = { length: (data as string).length, head: (data as string).slice(0, 2000) };
        } else shape = shapeOf(data, n);
        return text({ bytes, shape });
      }

      case "import_layer": {
        const { sources, fetched } = await fetchAll(args.sources);
        const ctx = getMapContext();
        const { result, logs } = await runTransform(args.transform, { sources, ctx, h: makeHelpers(ctx) });
        return finish(result, args.filename, args, { fetchedBytes: fetched, logs });
      }

      case "transform_layer": {
        const layer = readLayer(args.filename);
        const ctx = getMapContext();
        const { result, logs } = await runTransform(args.transform, { layer, ctx, h: makeHelpers(ctx) });
        return finish(result, args.output ?? args.filename, args, { logs });
      }

      case "preview_layer": {
        const layers = (args.layers as string[]).map(resolveExisting);
        const { shots, console: logs, loadMs } = await preview({ ...args, layers, times: args.times?.slice(0, 6) });
        return {
          content: [
            { type: "text", text: JSON.stringify({ layers, loadMs, files: shots.map(s => s.file), console: logs }, null, 1) },
            ...shots.flatMap(s => [
              ...(s.t !== null ? [{ type: "text", text: `t = ${s.t} s` }] : []),
              { type: "image", data: s.png.toString("base64"), mimeType: "image/png" },
            ]),
          ],
        };
      }

      case "write_geojson": {
        return finish(args.content, args.filename, { clip: false, ...args }, {});
      }

      case "describe_layer": {
        const file = resolveExisting(args.filename);
        return text(describe(readLayer(file), file));
      }

      case "read_geojson": {
        const fc = readLayer(args.filename);
        const max = args.maxFeatures ?? 20;
        const truncated = fc.features.length > max;
        return text({ ...fc, features: fc.features.slice(0, max), ...(truncated ? { _truncated: `${fc.features.length - max} more features; use describe_layer` } : {}) });
      }

      case "list_geojson": {
        if (!existsSync(DATA_DIR)) return text("public/data/ not found");
        const files = readdirSync(DATA_DIR).filter(f => f.toLowerCase().endsWith(".geojson"));
        return text(files.map(f => {
          try { const fc = readLayer(f) as FC; return `${f}  (${fc.features.length} features${fc.playback ? ", playback" : ""}${fc.name ? `, "${fc.name}"` : ""})`; }
          catch { return `${f}  (invalid JSON)`; }
        }).join("\n") || "No .geojson files found");
      }

      case "delete_geojson": {
        const file = resolveExisting(args.filename);
        if (!file.startsWith(MCP_PREFIX)) return fail(`Refusing to delete ${file}: not created by the MCP`);
        unlinkSync(join(DATA_DIR, file));
        return text(`Deleted: ${file}`);
      }
    }
    return fail(`Unknown tool: ${name}`);
  } catch (e) {
    return fail(`${name} failed: ${(e as Error).message}`);
  }
});

// ── Prompts ───────────────────────────────────────────────────────────────────

server.setRequestHandler(ListPromptsRequestSchema, async () => ({
  prompts: [{ name: "geoboardxr_context", description: "GeoBoardXR GeoJSON schema and conventions" }],
}));

server.setRequestHandler(GetPromptRequestSchema, async (req) => {
  if (req.params.name === "geoboardxr_context") {
    return { description: "GeoBoardXR GeoJSON schema", messages: [{ role: "user", content: { type: "text", text: SCHEMA + TRANSFORM_DOC } }] };
  }
  throw new Error(`Unknown prompt: ${req.params.name}`);
});

const transport = new StdioServerTransport();
await server.connect(transport);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => { await closeBrowser(); process.exit(0); });
}
process.stdin.on("close", async () => { await closeBrowser(); process.exit(0); });
