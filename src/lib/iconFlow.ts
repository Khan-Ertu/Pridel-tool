import { makeRng } from "./rng";

export type Point = { x: number; y: number };
export type StrokePoint = Point & { z?: number; width?: number };
export type Stroke = { id: string; space?: "screen" | "world"; frame?: {angle: number; tilt: number; altitude: number}; points: StrokePoint[] };
export type Icon = { id: string; name: string; src: string; scale: number; orient: boolean; offset: number; frequency?: number };
const motionDefaults = { altitude: 2, lift: 1.25, thickness: .8, rotation: 0, angleSpread: 30, randomAngle: false, randomSize: true, wave: .45, wavelength: 120 };
export type Flow = typeof motionDefaults & { icons: Icon[]; strokes: Stroke[]; size: number; spread: number; density: number;
  palette?: string[]; typeColors?: Record<string,string> };

export function initialFlow(): Flow {
  const samples = [
    ["Круг", '<circle cx="12" cy="12" r="11" fill="#6995c7"/>'],
    ["Квадрат", '<rect x="1" y="1" width="22" height="22" fill="#d4f863"/>'],
    ["Белый круг", '<circle cx="12" cy="12" r="11" fill="white"/>'],
    ["Ромб", '<path d="M12 0 24 12 12 24 0 12z" fill="#111"/>'],
    ["Треугольник", '<path d="M12 1 24 23H0z" fill="#d85d3d"/>'],
    ["Стрелка в круге", '<circle cx="12" cy="12" r="12" fill="#6995c7"/><path d="M5 10h7V6l7 6-7 6v-4H5z" fill="white"/>'],
    ["Стрелка", '<path d="M1 8h12V2l10 10-10 10v-6H1z"/>'],
  ];
  return { ...motionDefaults, size: 14, spread: .65, density: 100, strokes: [], icons: samples.map(([name, body], i) => ({
    name, id: "sample-" + i, scale: 1, orient: name.startsWith("Стрелка"), offset: 0,
    src: "data:image/svg+xml;charset=utf-8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' + body + '</svg>'),
  })) };
}

export type Obstacle = ReturnType<typeof obstacle>;
export function obstacle(ring: [number, number][]) {
  const xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
  return { ring, left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
}

function blocked(p: Point, radius: number, obstacles: Obstacle[]) {
  return obstacles.some(o => {
    if (p.x + radius < o.left || p.x - radius > o.right || p.y + radius < o.top || p.y - radius > o.bottom) return false;
    let inside = false;
    for (let i = 1; i < o.ring.length; i++) {
      const [x, y] = o.ring[i - 1], [u, v] = o.ring[i];
      const dx = u - x, dy = v - y;
      const t = Math.max(0, Math.min(1, ((p.x - x) * dx + (p.y - y) * dy) / (dx * dx + dy * dy || 1)));
      if (Math.hypot(x + t * dx - p.x, y + t * dy - p.y) <= radius) return true;
      if ((y > p.y) !== (v > p.y) && p.x < x + dx * (p.y - y) / dy) inside = !inside;
    }
    return inside;
  });
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
function clear(a: Point, b: Point, radius: number, obstacles: Obstacle[]) {
  const steps = Math.max(1, Math.ceil(distance(a, b) / Math.max(3, radius)));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    if (blocked({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, radius, obstacles)) return false;
  }
  return true;
}

// Search a free corridor between successive anchors, then remove unnecessary turns.
function detour(a: Point, b: Point, radius: number, obstacles: Obstacle[]): Point[] {
  if (clear(a, b, radius, obstacles)) return [a, b];
  const margin = 3 * radius + 40;
  const left = Math.min(a.x, b.x, ...obstacles.map(o => o.left)) - margin;
  const top = Math.min(a.y, b.y, ...obstacles.map(o => o.top)) - margin;
  const width = Math.max(a.x, b.x, ...obstacles.map(o => o.right)) + margin - left;
  const height = Math.max(a.y, b.y, ...obstacles.map(o => o.bottom)) + margin - top;
  const cell = Math.max(8, radius, width / 240, height / 240);
  const cols = Math.ceil(width / cell) + 1, rows = Math.ceil(height / cell) + 1;
  const point = (n: number) => ({ x: left + (n % cols) * cell, y: top + Math.floor(n / cols) * cell });
  const prev = new Int32Array(cols * rows).fill(-1);
  const start = Math.round((a.y - top) / cell) * cols + Math.round((a.x - left) / cell);
  const queue: number[] = [];
  for (const dy of [-1, 0, 1]) for (const dx of [-1, 0, 1]) {
    const n = start + dy * cols + dx;
    if (n >= 0 && n < prev.length && clear(a, point(n), radius, obstacles)) { prev[n] = n; queue.push(n); }
  }
  for (let head = 0; head < queue.length; head++) {
    const n = queue[head], p = point(n);
    if (distance(p, b) <= cell * 2 && clear(p, b, radius, obstacles)) {
      const reversed = [b, p];
      let k = n;
      while (prev[k] !== k) { k = prev[k]; reversed.push(point(k)); }
      const raw = [...reversed, a].reverse(), result = [a];
      for (let i = 1; i < raw.length - 1; i++) {
        if (!clear(result[result.length - 1], raw[i + 1], radius, obstacles)) result.push(raw[i]);
      }
      return [...result, b];
    }
    for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      const col = n % cols + dx, row = Math.floor(n / cols) + dy;
      if (col < 0 || col >= cols || row < 0 || row >= rows) continue;
      const next = row * cols + col;
      if (prev[next] >= 0 || !clear(p, point(next), radius, obstacles)) continue;
      prev[next] = n; queue.push(next);
    }
  }
  return [];
}

// Interpolate through the guides with continuous tangents; short brush segments need no subdivision.
function streamGuides(points: Stroke["points"], strength: number) {
  if (points.length < 3 || strength === 0) return points;
  const result = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const a = points[i-1], b = points[i];
    const before = points[Math.max(0,i-2)], after = points[Math.min(points.length-1,i+1)];
    const length = distance(a,b);
    const steps = Math.max(1,Math.min(24,Math.ceil(length/16)));
    const tangent = (from: Point, to: Point) => Math.min(.5,length/(distance(from,to)||1));
    const ta = tangent(before,b), tb = tangent(a,after);
    for (let j = 1; j < steps; j++) {
      const t = j/steps, u = 1-t;
      const axis = (key: "x"|"y") => {
        const straight = u*a[key]+t*b[key];
        const curve = u*u*(1+2*t)*a[key]+t*t*(3-2*t)*b[key]+
          t*u*u*ta*(b[key]-before[key])-t*t*u*tb*(after[key]-a[key]);
        return straight + strength*(curve-straight);
      };
      result.push({x:axis("x"), y:axis("y"), width:u*(a.width??60)+t*(b.width??60)});
    }
    result.push(b);
  }
  return result;
}

export function scatter(stroke: Stroke, flow: Flow, obstacles: Obstacle[]) {
  const atoms: { id: string; at: Point; icon: Icon; size: number; angle: number; adjustment: number; z: number; slope: number }[] = [];
  if (!flow.icons.length || !flow.density) return atoms;
  let totalWeight = 0;
  const weights = flow.icons.map(icon => totalWeight += icon.frequency ?? 1);
  if (!totalWeight) return atoms;
  const rng = makeRng(stroke.id);
  const heights = makeRng(stroke.id + "-height");
  const angles = makeRng(stroke.id + "-angles");
  const population = makeRng(stroke.id + "-density");
  const spread = flow.randomSize ? flow.spread : 0;
  // Sample a fixed population along the trajectory. Size affects the rendered
  // footprint, while density reveals a nested subset of the same particles.
  const samplingSize = 14;
  const radius = 2;
  const anchors = stroke.space === "world" ? stroke.points : streamGuides(stroke.points,flow.wave).filter(p => !blocked(p, radius, obstacles));
  const step = samplingSize * .46;
  const phase = rng.between(0, Math.PI * 2);
  let travelled = 0;
  let candidate = 0;
  const place = (p: Point, theta: number, width: number, along: number) => {
    const phaseAt = phase + along * 2 * Math.PI / flow.wavelength;
    const altitudePhase = phaseAt * .5;
    const centerZ = flow.altitude + flow.lift * Math.sin(altitudePhase);
    const slope = flow.lift * Math.PI / flow.wavelength * Math.cos(altitudePhase);
    const pulse = .5 + .5 * Math.sin(phaseAt);
    const envelope = width * (1 - flow.wave * .55 * (1 - pulse));
    const core = flow.wave * envelope * .24 * Math.sin(phaseAt * .5);
    const attempts = Math.max(1, Math.ceil(envelope / samplingSize * (2 + flow.wave * (5*pulse - 1.7))));
    for (let k = 0; k < attempts; k++) {
      const index = candidate++;
      const ticket = rng.next() * totalWeight;
      let low = 0, high = weights.length - 1;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (ticket < weights[mid]) high = mid;
        else low = mid + 1;
      }
      const icon = flow.icons[low];
      const size = flow.size * icon.scale * (1 + rng.between(-.75, .75) * spread);
      const band = rng.next() < .7 ? 1 - .72 * flow.wave : 1;
      const lateral = core + (rng.between(-1, 1) + rng.between(-.35, .35)) * envelope * band / 2;
      const axial = rng.between(-.5, .5) * samplingSize;
      const at = { x: p.x - Math.sin(theta) * lateral + Math.cos(theta) * axial,
        y: p.y + Math.cos(theta) * lateral + Math.sin(theta) * axial };
      // Keep centres outside the silhouette. An icon's outer edge can overhang a facade.
      const adjustment = flow.rotation + (flow.randomAngle ? angles.between(-flow.angleSpread, flow.angleSpread) : 0);
      const angle = adjustment + (icon.orient ? theta * 180 / Math.PI + icon.offset : 0);
      const crossSection = Math.sqrt(Math.max(0, 1 - ((lateral-core) / (envelope*.7)) ** 2));
      const sampleZ = centerZ + heights.between(-1,1) * flow.thickness * crossSection;
      const z = stroke.space === "world" ? sampleZ - flow.altitude : Math.max(0, sampleZ);
      const priority = population.next();
      if ((priority < flow.density / 500 || index === 0) && !blocked(at, 0, obstacles))
        atoms.push({ id: stroke.id + ":" + index, at, icon, size, angle, adjustment, z, slope: stroke.space === "world" || z > 0 ? slope : 0 });
    }
  };
  if (anchors.length === 1) place(anchors[0], 0, anchors[0].width ?? 60, 0);
  let carry = 0;
  for (let i = 1; i < anchors.length; i++) {
    const start = anchors[i - 1], end = anchors[i];
    const route = stroke.space === "world" ? [start,end] : detour(start, end, radius, obstacles);
    const length = route.reduce((sum, p, j) => j ? sum + distance(route[j - 1], p) : 0, 0);
    let passed = 0;
    for (let j = 1; j < route.length; j++) {
      const a = route[j - 1], b = route[j], len = distance(a, b);
      const theta = Math.atan2(b.y - a.y, b.x - a.x);
      for (; carry < len; carry += step) {
        const t = (passed + carry) / length;
        const width = (start.width ?? 60) * (1 - t) + (end.width ?? 60) * t;
        place({ x: a.x + (b.x - a.x) * carry / len, y: a.y + (b.y - a.y) * carry / len }, theta, width, travelled + carry);
      }
      passed += len; travelled += len; carry -= len;
    }
  }
  return atoms;
}
export function readFlow(value: unknown): Flow {
  if (value === undefined) return initialFlow();
  const f = value as Flow;
  const range = (v: number, min: number, max: number) => Number.isFinite(v) && v >= min && v <= max;
  if (!f || !Array.isArray(f.icons) || !Array.isArray(f.strokes) ||
      !range(f.size, 4, 64) || !range(f.density, 0, 200) || !range(f.spread, 0, 1) ||
      !f.icons.every(i => typeof i?.id === "string" && /^[\w-]+$/.test(i.id) && typeof i.name === "string" &&
        typeof i.src === "string" && i.src.startsWith("data:image/svg+xml;charset=utf-8,") &&
        range(i.scale, .2, 4) && (i.frequency === undefined || range(i.frequency, 0, 5)) &&
        typeof i.orient === "boolean" && Number.isFinite(i.offset)) ||
      !f.strokes.every(s => typeof s?.id === "string" && Array.isArray(s.points) &&
        (s.space === undefined || s.space === "screen" || (s.space === "world" &&
          !!s.frame && Number.isFinite(s.frame.angle) && range(s.frame.tilt,.5,5) && Number.isFinite(s.frame.altitude) &&
          s.points.every(p=>Number.isFinite(p?.z)))) &&
        s.points.every(p => Number.isFinite(p?.x) && Number.isFinite(p?.y) && (p.width === undefined || range(p.width, 8, 240)))) ||
      new Set(f.icons.map(i => i.id)).size !== f.icons.length) throw Error("Некорректный поток");
  const restored = { ...motionDefaults, ...f };
  const hex = (v:unknown)=>typeof v==="string" && /^#[0-9a-f]{6}$/i.test(v);
  if (f.palette!==undefined && (!Array.isArray(f.palette) || !f.palette.every(hex)) ||
    f.typeColors!==undefined && (!f.typeColors || typeof f.typeColors!=="object" || Array.isArray(f.typeColors) ||
      !Object.values(f.typeColors).every(hex))) throw Error("Некорректные цвета иконок");
  if (!range(restored.altitude,0,20) || !range(restored.lift,0,10) || !range(restored.thickness,0,6) ||
      !range(restored.rotation,-180,180) || !range(restored.angleSpread,0,180) || !range(restored.wave,0,1) ||
      !range(restored.wavelength,24,400) || typeof restored.randomSize !== "boolean" || typeof restored.randomAngle !== "boolean") throw Error("Некорректные параметры потока");
  return restored;
}
