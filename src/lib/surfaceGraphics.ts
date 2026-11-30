import polygonClipping from "polygon-clipping";
import { project } from "./iso";

type Pair = [number, number];
type Matrix = [number, number, number, number, number, number];
type Vertex = ReturnType<typeof project>;
type Point = { x: number; y: number };
export type MappingMode = "decal" | "wrap" | "anamorphic";
export interface Artwork { name: string; src: string; aspect: number }
export interface Surface {
  key: string; house: string; part: "wall" | "roof"; visible: boolean;
  vertices: Vertex[]; uv: Point[]; screen: Matrix; chart: Matrix; perimeter: number;
}
interface Binding { face: string; chart: Matrix; region?: string }
export interface Graphic {
  scope?: "city";
  id: string; art: Artwork; mode: MappingMode; anchor: string; bindings: Binding[];
  x: number; y: number; width: number; rotation: number; taper: number;
  view: { angle: number; tilt: number };
}
export const matrix = (values: Matrix) => new DOMMatrix(values);
const coefficients = (m: DOMMatrix): Matrix => [m.a, m.b, m.c, m.d, m.e, m.f];
const basis = (o: Point, u: Point, v: Point): Matrix => [u.x - o.x, u.y - o.y, v.x - o.x, v.y - o.y, o.x, o.y];
const area = (m: Matrix) => m[0] * m[3] - m[1] * m[2];
export const svgMatrix = (m: DOMMatrix) => "matrix(" + coefficients(m).join(" ") + ")";
export const coordinates = (m: DOMMatrix, p: Point) => m.transformPoint(p);

// Each face has a stable local frame. Screen and unfolded coordinates share that frame.
export function surfaceMesh(house: string, polygon: Pair[], height: number, peak: Pair, rise: number,
  visibleEdges: number[], angle: number, tilt: number): Surface[] {
  const bottom = polygon.map(([x, y]) => project(x, y, 0, angle, tilt));
  const top = polygon.map(([x, y]) => project(x, y, height, angle, tilt));
  const apex = project(...peak, height + rise, angle, tilt);
  const lengths = polygon.map(([x, y], i) => {
    const [u, v] = polygon[(i + 1) % polygon.length];
    return Math.hypot(x - u, y - v) * 32;
  });
  const perimeter = lengths.reduce((a, b) => a + b, 0);
  let distance = 0;
  const walls: Surface[] = polygon.map((_, i) => {
    const j = (i + 1) % polygon.length;
    distance += lengths[i];
    return {
      key: house + "/wall/" + i, house, part: "wall", visible: visibleEdges.includes(i),
      vertices: [bottom[i], bottom[j], top[j], top[i]], screen: basis(top[j], top[i], bottom[j]),
      uv: [{ x: lengths[i] - distance, y: height * 32 }, { x: -distance, y: height * 32 },
        { x: -distance, y: 0 }, { x: lengths[i] - distance, y: 0 }],
      chart: [lengths[i], 0, 0, height * 32, -distance, 0], perimeter
    };
  });
  if (!rise) {
    // Use a noncollinear third vertex, even when a clipped footprint has redundant edges.
    const [a, b] = polygon;
    let k = 2;
    const uv = ([x, y]: Pair) => ({ x: x * 32, y: y * 32 });
    for (let i = 3; i < polygon.length; i++)
      if (Math.abs(area(basis(uv(a), uv(b), uv(polygon[i])))) > Math.abs(area(basis(uv(a), uv(b), uv(polygon[k]))))) k = i;
    walls.push({
      key: house + "/roof", house, part: "roof", visible: true, vertices: top, uv: polygon.map(uv),
      screen: basis(top[0], top[1], top[k]), chart: basis(uv(a), uv(b), uv(polygon[k])), perimeter: 0
    });
  } else {
    polygon.forEach(([x, y], i) => {
      const j = (i + 1) % polygon.length, [u, v] = polygon[j];
      const len = lengths[i] / 32;
      if (!len) return;
      const along = ((peak[0] - x) * (u - x) + (peak[1] - y) * (v - y)) / len;
      const across = ((peak[1] - y) * (u - x) - (peak[0] - x) * (v - y)) / len;
      const screen = basis(top[i], top[j], apex);
      const peakUV = { x: along * 32, y: Math.hypot(across, rise) * 32 };
      walls.push({
        key: house + "/slope/" + i, house, part: "roof", visible: area(screen) > 1e-6,
        vertices: [top[i], top[j], apex], uv: [{ x: 0, y: 0 }, { x: len * 32, y: 0 }, peakUV],
        screen, chart: [len * 32, 0, peakUV.x, peakUV.y, 0, 0], perimeter: 0
      });
    });
  }
  return walls;
}

// Map an edge in the neighbour's texture plane onto the same physical edge
// in the unfolded decal. Matching both endpoints preserves the motif across the fold.
function joinEdge(a: Point, b: Point, targetA: Point, targetB: Point) {
  const x = b.x - a.x, y = b.y - a.y, lengthSquared = x*x + y*y;
  const dx = targetB.x - targetA.x, dy = targetB.y - targetA.y;
  const c = (dx*x + dy*y) / lengthSquared, s = (dy*x - dx*y) / lengthSquared;
  return new DOMMatrix([c, s, -s, c, targetA.x - c*a.x + s*a.y, targetA.y - s*a.x - c*a.y]);
}

// Only the placement face is serialized for decals. Rebuild its connected net
// from the current mesh so saved decals and newly placed decals behave alike.
export function resolveDecal(graphic: Graphic, scene: Surface[]): Graphic {
  if (graphic.mode !== "decal" || graphic.scope === "city") return graphic;
  const anchor = scene.find(face => face.key === graphic.anchor);
  const saved = graphic.bindings.find(b => b.face === graphic.anchor);
  if (!anchor || !saved) return graphic;
  const house = scene.filter(face => face.house === anchor.house);
  const anchorToSaved = matrix(saved.chart).multiply(matrix(anchor.chart).inverse());
  const transforms = new Map<Surface, DOMMatrix>([[anchor, new DOMMatrix()]]);
  const queue = [anchor];
  for (const parent of queue) {
    const transform = transforms.get(parent)!;
    for (const child of house) {
      if (transforms.has(child)) continue;
      // Keep the facade strip continuous. Attach the roof at the placement wall.
      // For roof placements, unfold the roof first and hang each wall from its eave.
      if (parent.part === "wall" && child.part === "roof" && parent !== anchor) continue;
      if (anchor.part === "wall" && parent.part === "roof" && child.part === "wall") continue;
      if (anchor.part === "roof" && parent.part === "wall") continue;
      for (let i = 0; i < parent.vertices.length; i++) {
        const next = (i + 1) % parent.vertices.length;
        const j = child.vertices.indexOf(parent.vertices[next]);
        if (j < 0) continue;
        const end = (j + 1) % child.vertices.length;
        if (child.vertices[end] !== parent.vertices[i]) continue;
        const a = child.uv[j], b = child.uv[end];
        if (a.x === b.x && a.y === b.y) continue;
        transforms.set(child, joinEdge(a, b, coordinates(transform, parent.uv[next]), coordinates(transform, parent.uv[i])));
        queue.push(child);
        break;
      }
    }
  }
  const bindings = Array.from(transforms, ([face, transform]) => face === anchor ? saved :
    { face: face.key, chart: coefficients(anchorToSaved.multiply(transform).multiply(matrix(face.chart))) });
  return { ...graphic, bindings };
}

function visibleBindings(scene: Surface[]): Binding[] {
  const nearer: { ring: Pair[]; left: number; right: number; top: number; bottom: number }[] = [];
  const result: Binding[] = [];
  for (const face of [...scene].reverse()) {
    if (!face.visible || Math.abs(area(face.screen)) < 1e-6) continue;
    const ring = face.vertices.map(({ x, y }): Pair => [x, y]);
    const xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
    const box = { ring, left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
    const covers = nearer.filter(n => n.left < box.right && n.right > box.left && n.top < box.bottom && n.bottom > box.top);
    const visible = covers.length ? polygonClipping.difference([ring], ...covers.map(n => [n.ring])) : [[ring]];
    nearer.push(box);
    if (!visible.length) continue;
    const local = matrix(face.screen).inverse();
    const region = visible.flatMap(poly => poly.map(loop => "M" + loop.map(([x, y]) => {
      const p = coordinates(local, { x, y }); return p.x + "," + p.y;
    }).join("L") + "Z")).join(" ");
    result.push({ face: face.key, chart: face.screen, region });
  }
  return result;
}

export function projectCityDecal(art: Artwork, scene: Surface[], view: Graphic["view"]): Graphic {
  const bindings = visibleBindings(scene);
  if (!bindings.length) throw Error("Добавьте дом для проекции.");
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const face of scene) {
    if (!face.visible) continue;
    for (const p of face.vertices) {
      bounds.left = Math.min(bounds.left, p.x); bounds.right = Math.max(bounds.right, p.x);
      bounds.top = Math.min(bounds.top, p.y); bounds.bottom = Math.max(bounds.bottom, p.y);
    }
  }
  return { id: crypto.randomUUID(), mode: "decal", scope: "city", art, view, bindings, anchor: bindings[0].face,
    x: (bounds.left + bounds.right)/2, y: (bounds.top + bounds.bottom)/2,
    width: Math.max(bounds.right - bounds.left, (bounds.bottom - bounds.top)*art.aspect), rotation: 0, taper: 0 };
}

export function placeGraphic(art: Artwork, mode: MappingMode, face: Surface, at: Point,
  scene: Surface[], view: Graphic["view"]): Graphic {
  if (mode === "wrap" && face.part !== "wall") throw Error("Для огибания угла выберите стену.");
  const local = coordinates(matrix(face.screen).inverse(), at);
  let bindings: Binding[];
  if (mode === "anamorphic") bindings = visibleBindings(scene);
  else if (mode === "wrap") {
    const origin = face.chart[4] + face.chart[0] * local.x;
    bindings = scene.filter(s => s.house === face.house && s.part === "wall").map(s => {
      const chart: Matrix = [...s.chart];
      chart[4] += Math.round((origin - chart[4] - chart[0] / 2) / face.perimeter) * face.perimeter;
      return { face: s.key, chart };
    });
  } else bindings = [{ face: face.key, chart: face.chart }];
  const anchor = bindings.find(b => b.face === face.key);
  if (!anchor) throw Error("Выберите видимую поверхность здания.");
  const center = coordinates(matrix(anchor.chart), local);
  const screenToChart = matrix(anchor.chart).multiply(matrix(face.screen).inverse());
  const extent = mode === "anamorphic" ? scene.filter(s => s.visible).flatMap(s => s.vertices) :
    face.vertices.map(p => coordinates(screenToChart, p));
  const xs = extent.map(p => p.x), ys = extent.map(p => p.y);
  const span = Math.min(Math.max(...xs) - Math.min(...xs), (Math.max(...ys) - Math.min(...ys)) * art.aspect);
  const fraction = mode === "anamorphic" ? .5 : mode === "wrap" ? 1.25 : .8;
  const width = Math.max(1, Math.min(1000, span * fraction));
  return { id: crypto.randomUUID(), art, mode, anchor: face.key, bindings, x: center.x, y: center.y, width, rotation: 0, taper: 0, view };
}

export const chartToScreen = (face: Surface, binding: Binding) => matrix(face.screen).multiply(matrix(binding.chart).inverse());
export const artTransform = (g: Graphic) => new DOMMatrix().translate(g.x, g.y).rotate(g.rotation)
  .scale(g.width, g.width / g.art.aspect);

export async function importArtwork(file: File): Promise<Artwork> {
  const doc = new DOMParser().parseFromString(await file.text(), "image/svg+xml");
  const root = doc.documentElement;
  if (root.localName !== "svg" || root.namespaceURI !== "http://www.w3.org/2000/svg" || doc.querySelector("parsererror"))
    throw Error("Выберите корректный SVG-файл.");
  const src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(root));
  const img = new Image(); img.src = src;
  await img.decode();
  const vb = root.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
  const aspect = vb?.length === 4 && vb[2] > 0 && vb[3] > 0 ? vb[2] / vb[3] : img.naturalWidth / img.naturalHeight;
  if (!Number.isFinite(aspect) || aspect <= 0) throw Error("Не удалось определить размер SVG.");
  return { name: file.name, src, aspect };
}

export function readGraphics(value: unknown): Graphic[] {
  if (value === undefined) return [];
  const validMatrix = (m: unknown): m is Matrix => Array.isArray(m) && m.length === 6 && m.every(Number.isFinite) && Math.abs(area(m as Matrix)) > 1e-9;
  if (!Array.isArray(value) || !value.every((g: Graphic) => g && typeof g.id === "string" && /^[\w-]+$/.test(g.id) &&
    ["decal", "wrap", "anamorphic"].includes(g.mode) && (g.scope === undefined || (g.scope === "city" && g.mode === "decal")) &&
    g.art?.src?.startsWith("data:image/svg+xml;charset=utf-8,") &&
    typeof g.art.name === "string" && Number.isFinite(g.art.aspect) && g.art.aspect > 0 &&
    [g.x, g.y, g.width, g.rotation, g.taper, g.view?.angle, g.view?.tilt].every(Number.isFinite) && g.width > 0 && Math.abs(g.taper) <= .85 &&
    g.view.tilt >= .5 && g.view.tilt <= 5 && Array.isArray(g.bindings) && g.bindings.some(b => b.face === g.anchor) &&
    g.bindings.every(b => typeof b.face === "string" && validMatrix(b.chart) && (b.region === undefined || typeof b.region === "string"))) ||
    new Set(value.map(g => g.id)).size !== value.length) throw Error("Некорректные данные графики");
  return value;
}
