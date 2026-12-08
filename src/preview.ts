/**
 * Preview mode — driven by URL parameters, used by the MCP `preview_layer`
 * tool to screenshot layers headlessly. Has no effect without `?preview`.
 *
 *   ?preview                      enable preview mode (skips Overpass, Wikimedia, AIS)
 *   &layers=a.geojson,b.geojson   load only these files and switch them on
 *   &t=30                         start playback layers at 30 s
 *   &view=oblique|top             camera preset (default oblique)
 *   &alpha=-1.57&beta=1.0         camera angles in radians (override preset)
 *   &bbox=W,S,E,N                 frame the camera on this lng/lat box
 *
 * When everything is built and a few frames have rendered, sets
 * window.__previewReady = true.
 */

import type { Scene } from "@babylonjs/core/scene";
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { TerrainMesh } from "./scene/TerrainMesh";

export interface PreviewOptions {
  layers: string[] | null;
  t: number | null;
  view: "oblique" | "top";
  alpha: number | null;
  beta: number | null;
  bbox: [number, number, number, number] | null;
}

function num(v: string | null): number | null {
  if (v === null || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function parsePreview(search = window.location.search): PreviewOptions | null {
  const q = new URLSearchParams(search);
  if (!q.has("preview")) return null;
  const layers = q.get("layers");
  const bbox = q.get("bbox")?.split(",").map(Number);
  return {
    layers: layers ? layers.split(",").map(s => s.trim()).filter(Boolean) : null,
    t: num(q.get("t")),
    view: q.get("view") === "top" ? "top" : "oblique",
    alpha: num(q.get("alpha")),
    beta: num(q.get("beta")),
    bbox: bbox && bbox.length === 4 && bbox.every(Number.isFinite) ? bbox as [number, number, number, number] : null,
  };
}

/** Point the orbit camera at the map (or at opts.bbox) using the requested view. */
export function framePreviewCamera(scene: Scene, terrain: TerrainMesh, getTerrainY: (lat: number, lng: number) => number, opts: PreviewOptions): void {
  const cam = scene.activeCamera;
  if (!(cam instanceof ArcRotateCamera)) return;

  const { minimumWorld: min, maximumWorld: max } = terrain.groundMesh.getBoundingInfo().boundingBox;
  let target = new Vector3((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2);
  let extent = Math.max(max.x - min.x, max.z - min.z);

  if (opts.bbox) {
    const [w, s, e, n] = opts.bbox;
    const a = terrain.latLngToScaledWorld({ lat: s, lng: w, altitude: 0 });
    const b = terrain.latLngToScaledWorld({ lat: n, lng: e, altitude: 0 });
    const cLat = (s + n) / 2, cLng = (w + e) / 2;
    const c = terrain.latLngToScaledWorld({ lat: cLat, lng: cLng, altitude: 0 });
    target = new Vector3(c.x, getTerrainY(cLat, cLng), c.z);
    // 1.4× padding, but never tighter than 15% of the map
    extent = Math.max(Math.abs(b.x - a.x), Math.abs(b.z - a.z), extent * 0.15 / 1.4) * 1.4;
  }

  const fov = cam.fov || 0.8;
  cam.target = target;
  cam.alpha = opts.alpha ?? -Math.PI / 2;
  cam.beta = opts.beta ?? (opts.view === "top" ? 0.0001 : 0.9);
  cam.radius = (extent / 2) / Math.tan(fov / 2) * 1.05;
  cam.lowerRadiusLimit = null as unknown as number;
  cam.upperRadiusLimit = null as unknown as number;
  cam.minZ = cam.radius / 1000;
}

/** Signal readiness after a few rendered frames so textures and labels are on screen. */
export function markPreviewReady(scene: Scene, frames = 10): void {
  let n = 0;
  const obs = scene.onAfterRenderObservable.add(() => {
    if (++n >= frames) {
      scene.onAfterRenderObservable.remove(obs);
      (window as unknown as { __previewReady: boolean }).__previewReady = true;
    }
  });
}
