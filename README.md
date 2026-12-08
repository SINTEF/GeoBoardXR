# GeoBoardXR — VR Terrain & Data Viewer

An interactive tabletop-scale VR terrain viewer built with BabylonJS and Mapbox terrain data, with full WebXR support for VR headsets. Drop GeoJSON files into `public/data/` to visualise points, polygons, and lines on the terrain with animations, labels, and interactive info panels.

**VR and AR are supported** via the WebXR API. VR has been tested and is fully functional. AR works via WebXR passthrough but has not been tested or fine-tuned — proper surface anchoring, scaling, and occlusion are planned future work.

Tested on: Brave desktop, Meta Quest 2 and 3.

---

## Screenshots & Video

▶ [Video log](https://xrlab.no/geoboardxr/video/)

| | |
|---|---|
| ![Tabletop view 1](https://xrlab.no/geoboardxr/photo/tabletop1.png) | ![Tabletop view 2](https://xrlab.no/geoboardxr/photo/tabletop2.png) |
| ![Overview 1](https://xrlab.no/geoboardxr/photo/overview1.png) | ![Overview 2](https://xrlab.no/geoboardxr/photo/overview2.png) |
| ![Navigation](https://xrlab.no/geoboardxr/photo/navigation.png) | ![Animation](https://xrlab.no/geoboardxr/photo/animation.png) |
| ![3D model icon](https://xrlab.no/geoboardxr/photo/3dmodelicon.png) | ![Boats LIVE](https://xrlab.no/geoboardxr/photo/boats.png) |
| ![Photos](https://xrlab.no/geoboardxr/photo/photos.png) | ![GeoJSON-driven animations](https://xrlab.no/geoboardxr/photo/animations.png) |

---

## Features

- **Terrain** — real elevation from Mapbox Terrain-RGB DEM tiles, refined by Kartverket 50cm DTM where available. Adaptive mesh simplification via Martini RTIN.
- **Satellite texture** — Mapbox satellite imagery draped over the terrain.
- **OSM layers** — buildings (colour-coded by type), roads, and place labels fetched from OpenStreetMap via Overpass API, cached in `localStorage` for 7 days.
- **GeoJSON data layers** — drop any `.geojson` file into `public/data/` and it is automatically loaded and assigned a toggle button. Supports:
  - **Points** — stick + bubble pins, optional 3D GLB model, click-to-show info on projection walls
  - **Polygons** — coloured fill, fire particle animation, or wave animation
  - **Lines** — flat ribbons or vertical walls with labels
- **Playback / timed presentations** — mark a GeoJSON file with `"playback": true` to turn it into a timed spatial story. Play/pause and restart controls appear above its layer toggle. Any feature (pin, polygon, line, fire zone, wave area) can carry `startTime`/`endTime` to appear and vanish at precise moments. Dedicated playback-only animations: a 3D model that travels a LineString path (`move`), ambient audio cues (`justaudio`), and full-wall image or video projections (`projection-photo`, `projection-video`). Fully authored in GeoJSON — no timeline editor or video tooling required.
- **Wikimedia Commons photos** — geotagged photos near the terrain tile are fetched from the Wikimedia Commons API and placed as 3D camera icons on the terrain surface. Clicking an icon shows the photo and metadata on the projection walls.
- **Country-specific API gating** — a `COUNTRY` constant in `main.ts` controls which country-specific layers and APIs are loaded for the current scene. Set it to the target country (e.g. `"norway"`) and only the APIs relevant to that region are activated. Global APIs (OSM, Wikimedia Commons) always load regardless of `COUNTRY`. This makes it straightforward to adapt the app to a different geographic region without leaving unused API calls or credential requirements active.
- **Live AIS vessels (Norway)** — real-time vessel positions from the [BarentsWatch Live AIS API](https://developer.barentswatch.no/) are rendered as animated 3D boat models on the terrain. Clicking a vessel shows its name, type, speed, heading, and other AIS data on the projection walls. Requires BarentsWatch API credentials in `.env`. Country-gated via the `COUNTRY` constant in `main.ts`.
- **Toggle buttons** — physical 3D buttons placed around the table edge, one per layer per side. Button width auto-fits the label text.
- **WebXR** — VR and AR modes, teleportation locomotion, pointer selection, compatible with any OpenXR headset (Quest, Vive, Index, etc.).
- **Caching & performance** — OSM data is cached in `localStorage` to avoid redundant API calls. The terrain mesh uses adaptive simplification (Martini RTIN) to keep polygon count low, making it viable on mobile GPUs.

**Datasets, APIs, and related visualizations have been previously tested on the open-source [GeoBed3D](https://github.com/SINTEF/GeoBed3D) testbed, developed by the [HCI group](https://www.sintef.no/en/digital/departments/sustainable-communication-technologies/human-computer-interaction/) - SINTEF Digital.**

---

## Getting Started

### Prerequisites

- Node.js 18+
- A [Mapbox access token](https://docs.mapbox.com/help/dive-deeper/access-tokens/)

### Setup

```sh
npm install
cp .env.example .env
# Edit .env and replace pk.your_token_here with your actual token
npm run dev
```

Open the URL shown in the terminal (default `https://localhost:5173`). HTTPS is required for WebXR — the dev server uses a self-signed certificate via `@vitejs/plugin-basic-ssl`.

### Build

```sh
npm run build
# Production output is in dist/
```

Deploy the contents of `dist/` to any static web host. Update the `base` path in `vite.config.ts` to match your server subdirectory before building.

---

## Testing on a VR/AR Headset from a Local Dev Server

WebXR requires HTTPS. The dev server already serves over HTTPS on your local machine, but your headset needs to reach it over your local network.

### Using your local IP (Wi-Fi)

Find your machine's local IP address:

```sh
# macOS / Linux
ipconfig getifaddr en0

# Windows
ipconfig   # look for IPv4 Address under your Wi-Fi adapter
```

Then open `https://192.168.x.x:5173` in the Quest browser (or any headset browser). You will get a certificate warning — tap **Advanced → Proceed** to continue. This is expected with a self-signed cert on a local server.

### Meta Quest — USB link (most reliable)

Connecting via USB avoids Wi-Fi latency and certificate issues on Quest:

```sh
# Requires Android SDK Platform Tools (adb)
adb devices                        # confirm Quest is connected and authorised
adb reverse tcp:5173 tcp:5173      # forward the port to the headset
# Then open https://localhost:5173 in the Quest browser
```

With `adb reverse`, the Quest resolves `localhost:5173` directly to your machine — no IP needed, cert warning may not appear.

---

## WebXR / VR + AR Headsets

When a compatible headset is detected, an **Enter VR** (or **Enter AR**) button appears in the bottom-right corner.

### Meta Quest (standalone)

1. Open the app URL in the Quest browser.
2. Press **Enter VR** or **Enter AR**.
3. Use the left thumbstick to aim the teleportation arc; release to teleport.
4. Point at 3D buttons or info pins and press the trigger to interact.

### PC-tethered headsets (HTC Vive, Valve Index, Pimax, HP Reverb, …)

GeoBoardXR works with any headset that exposes an OpenXR runtime on Windows:

1. Start **SteamVR** (Vive, Index) or your headset's OpenXR runtime.
2. Open **Chrome** or **Edge** on the PC and navigate to the app URL.
3. Press **Enter VR** — the scene loads directly into the headset.
4. Controls map automatically via WebXR Input Profiles:
   - Vive wands: touch trackpad to aim, press to teleport.
   - Thumbstick controllers: push forward to aim, release to teleport.

### Browser emulation (no headset)

Install the [Immersive Web Emulator](https://chrome.google.com/webstore/detail/immersive-web-emulator/cgffilbpcibhmcfbgggfhfolhkfbhmik) extension, open DevTools → **WebXR** tab.

---

## GeoJSON Data Layers

Place any `.geojson` FeatureCollection in `public/data/`. It is picked up automatically on next server start. See [`public/data/geojson-guide.html`](public/data/geojson-guide.html) for full property documentation.

### Quick reference

**FeatureCollection**
```json
{
  "type": "FeatureCollection",
  "name": "My Layer",
  "features": [ ... ]
}
```
The `name` field becomes the toggle button label.

**Point**
```json
{
  "type": "Feature",
  "geometry": { "type": "Point", "coordinates": [lng, lat] },
  "properties": {
    "title": "Label text",
    "color": "#ff0000",
    "information": "Text shown on walls when clicked.\nNewlines supported.",
    "image": "photo.jpg",
    "video": "clip.mp4",
    "3dmodel": "model.glb",
    "modelscale": 2.0,
    "modelrotate": 90
  }
}
```
- Infopoints (with `information`) default to green `#23d110` and turn grayish-white when selected.
- `video` and `image` are mutually exclusive — `video` takes priority. Videos play on two of the projection walls with a click-to-play/pause control; selecting a different infopoint resets playback to the beginning.
- GLB files, images, and videos all go in `public/data/` alongside the GeoJSON.
- `modelscale` multiplies the default auto-fit scale of the GLB (default `1`). Use values above `1` to enlarge, below `1` to shrink.
- `modelrotate` rotates the GLB around the vertical axis in degrees, clockwise, compass-style (0 = original orientation, 90 = turned to face East, 180 = flipped, 270 = facing West). Default `0`.

**Polygon**
```json
{
  "type": "Feature",
  "geometry": { "type": "Polygon", "coordinates": [[ [lng,lat], ... ]] },
  "properties": {
    "title": "Zone name",
    "color": "#0044ff",
    "opacity": 70,
    "animation": "fire",
    "startTime": 10,
    "endTime": 40
  }
}
```
`animation` accepts `"fire"` (particle effect) or `"wave"` (animated water mesh) — polygons only. When an animation is active the polygon fill is hidden and replaced by the animation. `startTime`/`endTime` work for all polygon types (including fire and wave) in playback files.

**LineString**
```json
{
  "type": "Feature",
  "geometry": { "type": "LineString", "coordinates": [[ [lng,lat], ... ]] },
  "properties": {
    "title": "Route name",
    "color": "#ff6600",
    "linewidth": 4,
    "lineheight": 12
  }
}
```
A tall `lineheight` relative to `linewidth` renders as a vertical wall; otherwise the line is a flat ribbon on the terrain.

**LineString — moving model (playback)**
```json
{
  "type": "Feature",
  "geometry": {
    "type": "LineString",
    "coordinates": [ [lng,lat], [lng,lat,altMetres], ... ]
  },
  "properties": {
    "animation": "move",
    "3dmodel": "ship.glb",
    "modelscale": 1.5,
    "modelrotate": 0,
    "speed": 0.1,
    "title": "MS Nordstjernen",
    "color": "#ffcc00",
    "startTime": 0,
    "endTime": 60
  }
}
```
Add a third coordinate value (metres above sea level) for flying models; omit it for surface-draped models (ships, cars). `title` creates a floating label that follows the model; `color` sets its colour.

**Playback-only Point animations**
```json
{ "properties": { "animation": "justaudio",        "audio": "narration.mp3", "startTime": 0 } }
{ "properties": { "animation": "projection-photo",  "image": "slide.jpg",    "startTime": 10, "endTime": 25 } }
{ "properties": { "animation": "projection-video",  "video": "flyover.mp4",  "startTime": 30 } }
```
These use Point geometry (coordinates ignored). `justaudio` plays an audio file; `projection-photo` and `projection-video` fill all four projection walls.

---

## Building Layers with AI (MCP Server)

`mcp/` contains an [MCP](https://modelcontextprotocol.io/) server that lets an AI assistant such as Claude Code build GeoJSON layers for the map. You ask for something like *"make a 3D heatmap of population"*. The assistant then finds the data and writes a layer, then screenshots the result to check it.

The server is designed so that data never has to pass through the conversation. It downloads, transforms, clips and validates data itself and returns short summaries. That keeps large datasets fast and accurate.

### Setup

The server is registered in [`.mcp.json`](.mcp.json) and starts automatically when Claude Code opens the project (approve it when asked). To run it manually:

```bash
npm run mcp
```

Previews need `npm run dev` running and a Chromium-based browser. The server uses Playwright's cached Chromium, Chrome, Chromium, Brave or Edge, whichever it finds first. Set `GEOBOARD_BROWSER` to a browser executable to choose one. Set `GEOBOARD_URL` if the dev server isn't at `https://localhost:5173/`.

After changing anything in `mcp/`, restart the server (`/mcp` → **geoboardxr** → **Reconnect** in Claude Code) so the assistant gets the new tools.

### Tools

| Tool | What it does |
|---|---|
| `get_map_context` | Map tile bounds, size in metres, scene scale, and the models/images/audio available in `public/data/` (read from `src/main.ts`, so it follows `ANCHOR`) |
| `get_schema` | The GeoJSON property reference plus guidance on scale and legibility |
| `inspect_source` | Fetches a URL and returns only its structure and a few sample records, to understand a new dataset |
| `import_layer` | Fetches one or more sources (JSON, GeoJSON, CSV, text, OPeNDAP ASCII; GET or POST), runs a short JavaScript transform on them, then clips to the map, splits Multi* geometries, validates and writes the layer. `dry_run` checks without writing |
| `transform_layer` | Edits an existing layer with a JavaScript transform (restyle, filter, retime) without re-fetching or resending it |
| `preview_layer` | Screenshots layers in the running app, optionally at playback times, from a chosen angle or zoomed to a bounding box, and returns the images plus console errors |
| `describe_layer` | Compact summary of a layer: feature counts, bounds, property values, playback length |
| `list_geojson` / `read_geojson` | List layers; read one (large files are truncated) |
| `write_geojson` | Write a small hand-made layer |
| `delete_geojson` | Delete a layer the MCP created (refuses other files) |

Transforms run inside the server with access to the fetched data (`sources`), the map context (`ctx`) and helpers (`h`): `inBbox`, `point`/`line`/`polygon` builders, `colorRamp`, `simplify`, `haversine`, `lineLengthM`, `toScene`, `groupBy`, `splitByGap`, `columnsToRows`, `mean`, `round`, `date`, `parseCSV`, `parseOpendapAscii`. After the transform, the server:
- drops geometry outside the map tile (unless `clip: false`)
- splits MultiPoint/MultiLineString/MultiPolygon into single features, since the app only renders singles
- closes polygon rings and rounds coordinates
- warns about invalid colours, missing model/media files and `move` lines without a model
- sets `playback: true` when features have timing
- caps the layer at 5,000 features (`maxFeatures`)

The transforms use `node:vm`, which separates them from the server code but is not a security sandbox. The server is meant to run locally for the developer only.

### Output files

- Every file the server writes is saved as `public/data/mcp-<name>.geojson`. These are treated as test output and are **gitignored**. Rename a file (drop the `mcp-` prefix) to keep it in the repo.
- New files get a toggle button after restarting `npm run dev`. Edits to existing files appear on page reload.
- Preview screenshots are saved in `mcp/previews/` (gitignored).

### Preview mode

`preview_layer` uses a URL-driven preview mode in the app (see [`src/preview.ts`](src/preview.ts)), which you can also open by hand:

```
https://localhost:5173/?preview&layers=mcp-population-heatmap.geojson&view=oblique
```

| Parameter | Effect |
|---|---|
| `preview` | Enables preview mode: skips Overpass (buildings, roads, labels), Wikimedia and AIS, and hides debug overlays |
| `layers=a.geojson,b.geojson` | Loads only these files and switches them on (works before the manifest has picked up new files) |
| `t=30` | Starts playback layers at 30 seconds |
| `view=oblique\|top` | Camera preset |
| `alpha=…&beta=…` | Camera orbit angle and tilt in radians |
| `bbox=W,S,E,N` | Frames the camera on this longitude/latitude box |

The app sets `window.__previewReady = true` once the layers are built and rendered. Without `?preview` the app behaves as normal.

---

## Buildings Colour Legend

See [`public/data/buildings-legend.html`](public/data/buildings-legend.html) for the full colour legend. Summary:

| Colour | Type |
|---|---|
| 🔵 Blue `#60a5fa` | Residential |
| 🟠 Orange `#fb923c` | Commercial |
| 🟢 Green `#34d399` | Office |
| 🔴 Red `#f87171` | Industrial |
| ⚫ Slate `#94a3b8` | Garage |
| 🟡 Amber `#fbbf24` | Education |
| 🩷 Pink `#f472b6` | Hospital |
| 🟣 Purple `#e879f9` | Religious |
| 🩵 Teal `#2dd4bf` | Hotel |
| 💜 Violet `#a78bfa` | Stadium |
| ⬜ Light `#cbd5e1` | Other |

---

## Caching & Performance

OSM buildings, roads, and place labels are fetched once from the [Overpass API](https://overpass-api.de/) and cached in `localStorage` for **7 days**, saving API calls and reducing load time on repeat visits. The terrain mesh is built with Martini RTIN adaptive simplification — triangle count scales with the `MAX_ERROR` constant in `main.ts`, keeping the scene lightweight enough for standalone mobile GPUs (tested on Meta Quest 2 and 3).

To force a full data refresh:

```js
localStorage.clear()  // run in the browser console
```

The cache key includes tile coordinates, so changing the map area (`ANCHOR` in `main.ts`) automatically fetches fresh data for the new location.

---

## Architecture

```
src/
├── main.ts                          # composition root — wires all layers together
├── preview.ts                       # ?preview URL mode used by the MCP preview tool
├── data/
│   ├── types.ts                     # shared types (LatLngAltLike, TerrainData, …)
│   ├── geo.ts                       # pure coordinate math, no BabylonJS dependency
│   ├── TerrainBuilder.ts            # Martini RTIN mesh builder
│   ├── adapters/
│   │   ├── mapboxTerrainAdapter.ts  # Mapbox DEM tile fetch + decode
│   │   └── kartverketElevationAdapter.ts  # Kartverket DTM (Norwegian hi-res DEM)
│   └── loaders/
│       ├── geojsonLoader.ts         # GeoJSON FeatureCollection parser
│       ├── osmBuildingLoader.ts     # Overpass API — buildings (localStorage cache)
│       ├── osmRoadLoader.ts         # Overpass API — roads   (localStorage cache)
│       ├── osmPlaceLoader.ts        # Overpass API — places  (localStorage cache)
│       ├── aisLoader.ts             # BarentsWatch Live AIS API — vessel positions
│       └── wikimediaLoader.ts       # Wikimedia Commons — geotagged photos
├── scene/
│   ├── SceneManager.ts              # BabylonJS engine + scene factory
│   ├── TerrainMesh.ts               # terrain mesh + lat/lng ↔ world coord API
│   ├── BuildingLayer.ts             # OSM building extrusions, merged by type
│   ├── RoadLayer.ts                 # OSM road ribbons
│   ├── PlaceLabels.ts               # OSM place name billboards
│   ├── GeoJSONPointLayer.ts         # pins, GLB models, click-to-info
│   ├── GeoJSONPolygonLayer.ts       # filled polygons, fire, wave
│   ├── GeoJSONLineLayer.ts          # road/wall ribbons with labels
│   ├── GeoJSONMoveLayer.ts          # playback: GLB model travelling a path
│   ├── GeoJSONAudioLayer.ts         # playback: timed audio cues (justaudio)
│   ├── GeoJSONProjectionLayer.ts    # playback: timed wall projections (photo/video)
│   ├── PlaybackController.ts        # play/pause/restart state + elapsed time
│   ├── playbackTiming.ts            # registerTimedVisibility helper
│   ├── BoatLayer.ts                 # live AIS vessel models + click-to-info
│   ├── WikimediaLayer.ts            # geotagged photo icons + click-to-show
│   ├── ToggleButtons.ts             # 3D toggle buttons around table edge
│   ├── ProjectionWalls.ts           # info display panels (text + image + video)
│   ├── Table.ts                     # physical table mesh
│   ├── Room.ts                      # room environment
│   └── billboardUtils.ts            # camera-facing label plane helper
└── xr/
    └── XRManager.ts                 # WebXRDefaultExperience setup

mcp/
├── server.ts                        # MCP server — tool definitions and handlers
├── lib.ts                           # fetching, parsing, transform runtime, clipping, validation
└── preview.ts                       # headless-browser screenshots of preview mode
```

**Layer rule:** `src/data/` never imports BabylonJS. All BabylonJS usage is confined to `src/scene/` and `src/xr/`. Adapters are wired together only in `main.ts`.

---

## Tech Stack

| Library | Version | Role |
|---|---|---|
| [Vite](https://vite.dev/) | 7 | Build tool + dev server |
| [TypeScript](https://www.typescriptlang.org/) | 5.9 | Language |
| [BabylonJS](https://www.babylonjs.com/) | 8 | 3D engine + WebXR |
| [Mapbox](https://docs.mapbox.com/) | — | DEM + satellite tiles |
| [@mapbox/martini](https://github.com/mapbox/martini) | 0.2 | Adaptive mesh simplification |
| [earcut](https://github.com/mapbox/earcut) | 3 | Polygon triangulation |
| [geotiff](https://github.com/geotiffjs/geotiff) | 3 | GeoTIFF parsing |
| [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) | 1 | MCP server for AI-built layers |
| [playwright-core](https://playwright.dev/) | — | Headless screenshots for layer previews (dev only) |

---

## Future Work

Contributions are welcome. Open an issue to discuss before starting:

- **Region switching robustness (continuous)** — thorough testing of geographic region switching to surface and resolve edge cases, race conditions, and loading bugs across terrain, OSM, and data layers
- ~~**Overpass API resilience** — OSM data (buildings, roads, place labels) is fetched from the public `overpass-api.de` endpoint, which has no availability guarantees. Adding fallback rotation across community mirrors (`overpass.kumi.systems`, `overpass.openstreetmap.ru`) would make the first-load experience significantly more reliable~~
- **AR tuning** — AR mode works via WebXR passthrough but needs calibration for table-scale placement and occlusion on different devices
- **Bathymetry & ocean terrain** — integrate seafloor elevation data and ocean current / water column datasets as dedicated layers
- **Fuzzy cognitive maps** — visualise FCM nodes and weighted edges as an interactive 3D graph layer on the terrain (see [Sofia Håbrekke's fork](https://github.com/sofiahabrekke/GeoBoardXR) for an implementation)
- **Avatars & multi-user** — shared presence in the same geographic space, with avatar representation and synchronised layer toggles
- ~~**Video projection** — play video content on the projection walls in the scene, alongside images and text~~
- **Live data integration (continuous)** — connect to external APIs to stream real-time data (sensor feeds, live ocean data, ~~boat traffic~~, etc.)
- ~~**Spatial narrative engine** — a GeoJSON-driven playback system that turns a FeatureCollection into a timed, audio-visual presentation. A scene that plays out like a guided spatial story, fully authored in GeoJSON with no timeline editor or video tooling required~~
- **CMS / API layer** — a backend content and data management layer, enabling organisations to publish, version, and serve geospatial datasets directly to the platform (Sanity.io? Pocketbase?)
- **AI-assisted content curation** (started: see [Building Layers with AI](#building-layers-with-ai-mcp-server)) — use an LLM to help authors generate, summarise, and organise GeoJSON layer content and playback narratives; natural-language querying of geospatial datasets to surface relevant features automatically

---

## License

[GNU Affero General Public License v3.0](LICENSE) — © 2026 SINTEF

You may use, modify, and distribute this software under the terms of AGPL-3.0. If you run a modified version as a networked service, you must make the source available to users of that service.

---

## Acknowledgements
 
This application was developed in the [RESIST EU project](https://cordis.europa.eu/project/id/101093968) (grant agreement no. 101093968). GeoBoardXR is a development stage on the path toward the [OceanModel](https://github.com/SINTEF/oceanwebxrmodel) application - an interactive VR ocean and terrain model of the Vesterålen archipelago in northern Norway, developed under WP3 (Vesterålen regional partners: Vesterålen Regionråd, Lofotr Næringsdrift AS, and Andfjord Salmon AS). The architecture, XR interaction patterns, and data layer system built here are part of the OceanModel application. Developed by [Maria Emine Nylund](mailto:maria.nylund@sintef.no), [Ophelia Prillard](mailto:ophelia.prillard@sintef.no), and [Costas Boletsis](mailto:konstantinos.boletsis@sintef.no) at [SINTEF](https://www.sintef.no) (HCI group) and [XR Lab Norway](https://www.xrlab.no).