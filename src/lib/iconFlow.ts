import { IconPacking } from "./iconPacking";
import { makeRng } from "./rng";

export type Point = { x: number; y: number };
export type Stroke = { id: string; space?: "screen"; points: (Point & { width?: number })[] };
export type Icon = { id: string; name: string; src: string; scale: number; orient: boolean; offset: number };
export type Flow = { icons: Icon[]; strokes: Stroke[]; size: number; spread: number; density: number };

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
  return { size: 14, spread: .65, density: 100, strokes: [], icons: samples.map(([name, body], i) => ({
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

export function scatter(stroke: Stroke, flow: Flow, obstacles: Obstacle[], packing = new IconPacking()) {
  const atoms: { at: Point; icon: Icon; size: number; angle: number }[] = [];
  if (!flow.icons.length || !flow.density) return atoms;
  const rng = makeRng(stroke.id);
  const smallest = Math.min(...flow.icons.map(icon => icon.scale)) * flow.size * (1 - .75 * flow.spread);
  const radius = Math.max(2, smallest / Math.sqrt(2) + 1);
  const anchors = stroke.points.filter(p => !blocked(p, radius, obstacles));
  const step = Math.max(2, flow.size * .46 * 100 / flow.density);
  const phase = rng.between(0, Math.PI * 2);
  let travelled = 0;
  const place = (p: Point, theta: number, width: number, along: number) => {
    const envelope = width * (.78 + .15 * Math.sin(along / 48 + phase) + .07 * Math.sin(along / 19));
    const attempts = Math.max(1, Math.ceil(envelope / flow.size * 2));
    for (let k = 0; k < attempts; k++) {
      const icon = rng.pick(flow.icons);
      const size = flow.size * icon.scale * (1 + rng.between(-.75, .75) * flow.spread);
      const lateral = (rng.between(-1, 1) + rng.between(-.35, .35)) * envelope / 2;
      const axial = rng.between(-.5, .5) * flow.size;
      const at = { x: p.x - Math.sin(theta) * lateral + Math.cos(theta) * axial,
        y: p.y + Math.cos(theta) * lateral + Math.sin(theta) * axial };
      // Keep centres outside the silhouette. An icon's outer edge can overhang a facade.
      const angle = icon.orient ? theta * 180 / Math.PI + icon.offset : 0;
      if (!blocked(at, 0, obstacles) && packing.reserve(at, size, angle))
        atoms.push({ at, icon, size, angle });
    }
  };
  if (anchors.length === 1) place(anchors[0], 0, anchors[0].width ?? 60, 0);
  let carry = 0;
  for (let i = 1; i < anchors.length; i++) {
    const start = anchors[i - 1], end = anchors[i];
    const route = detour(start, end, radius, obstacles);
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
        range(i.scale, .2, 4) && typeof i.orient === "boolean" && Number.isFinite(i.offset)) ||
      !f.strokes.every(s => typeof s?.id === "string" && Array.isArray(s.points) &&
        s.points.every(p => Number.isFinite(p?.x) && Number.isFinite(p?.y) && (p.width === undefined || range(p.width, 8, 240)))) ||
      new Set(f.icons.map(i => i.id)).size !== f.icons.length) throw Error("Некорректный поток");
  return f;
}
