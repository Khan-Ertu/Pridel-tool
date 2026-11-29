import { makeRng } from "./rng";

export type Point = { x: number; y: number };
export type Stroke = { id: string; points: Point[] };
export type Icon = { id: string; name: string; src: string; scale: number; orient: boolean; offset: number };
export type Flow = { icons: Icon[]; strokes: Stroke[]; size: number; spread: number; density: number };

export function initialFlow(): Flow {
  const samples = [
    ["Круг", '<circle cx="12" cy="12" r="11" fill="#6995c7"/>'],
    ["Квадрат", '<rect x="1" y="1" width="22" height="22" fill="#d4f863"/>'],
    ["Стрелка", '<path d="M1 8h12V2l10 10-10 10v-6H1z"/>'],
  ];
  return { size: 12, spread: 0, density: 100, strokes: [], icons: samples.map(([name, body], i) => ({
    name, id: "sample-" + i, scale: 1, orient: i === 2, offset: 0,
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

export function scatter(stroke: Stroke, flow: Flow, obstacles: Obstacle[]) {
  const atoms: { at: Point; icon: Icon; size: number; angle: number }[] = [];
  if (!flow.icons.length || !flow.density) return atoms;
  const rng = makeRng(stroke.id);
  const smallest = Math.min(...flow.icons.map(icon => icon.scale)) * flow.size * (1 - .75 * flow.spread);
  const radius = Math.max(2, smallest / Math.sqrt(2) + 1);
  const anchors = stroke.points.filter(p => !blocked(p, radius, obstacles));
  const step = Math.max(2, flow.size * .46 * 100 / flow.density);
  const place = (p: Point, theta: number) => {
    const icon = rng.pick(flow.icons);
    const size = flow.size * icon.scale * (1 + rng.between(-.75, .75) * flow.spread);
    const jitter = rng.between(-1.5, 1.5) * flow.size;
    const at = { x: p.x - Math.sin(theta) * jitter, y: p.y + Math.cos(theta) * jitter };
    if (!blocked(at, size / Math.sqrt(2) + 1, obstacles))
      atoms.push({ at, icon, size, angle: icon.orient ? theta * 180 / Math.PI + icon.offset : 0 });
  };
  if (anchors.length === 1) place(anchors[0], 0);
  let carry = 0;
  for (let i = 1; i < anchors.length; i++) {
    const route = detour(anchors[i - 1], anchors[i], radius, obstacles);
    for (let j = 1; j < route.length; j++) {
      const a = route[j - 1], b = route[j], len = distance(a, b);
      const theta = Math.atan2(b.y - a.y, b.x - a.x);
      for (; carry < len; carry += step) place({ x: a.x + (b.x - a.x) * carry / len, y: a.y + (b.y - a.y) * carry / len }, theta);
      carry -= len;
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
        s.points.every(p => Number.isFinite(p?.x) && Number.isFinite(p?.y))) ||
      new Set(f.icons.map(i => i.id)).size !== f.icons.length) throw Error("Некорректный поток");
  return f;
}
