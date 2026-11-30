import type { Point } from "./iconFlow";

interface Box extends Point { half: number; cos: number; sin: number }

// Clip the eraser segment to the rotated billboard. Only probe its depth mask
// when the pointer actually crosses that icon.
export function touchesIcon(from: Point, to: Point, atom: { at: Point; size: number; angle: number },
  visibleAt?: (point: Point) => boolean) {
  const radians = atom.angle * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians);
  const x = from.x - atom.at.x, y = from.y - atom.at.y;
  const dx = to.x - from.x, dy = to.y - from.y, half = atom.size / 2;
  let enter = 0, exit = 1;
  for (const [start, delta] of [[x*cos+y*sin, dx*cos+dy*sin], [y*cos-x*sin, dy*cos-dx*sin]]) {
    if (Math.abs(delta) < 1e-10) {
      if (Math.abs(start) > half) return false;
    } else {
      const a = (-half-start)/delta, b = (half-start)/delta;
      enter = Math.max(enter, Math.min(a,b)); exit = Math.min(exit, Math.max(a,b));
      if (enter > exit) return false;
    }
  }
  if (!visibleAt) return true;
  const steps = Math.max(1, Math.ceil((exit-enter)*Math.hypot(dx,dy)/2));
  for (let i = 0; i <= steps; i++) {
    const t = enter + (exit-enter)*i/steps;
    if (visibleAt({ x: from.x + dx*t, y: from.y + dy*t })) return true;
  }
  return false;
}

// Separating axes of both rotated squares. Non-square SVG artwork fits inside its square.
function intersects(a: Box, b: Box) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const projection = Math.abs(a.cos*b.cos + a.sin*b.sin) + Math.abs(a.sin*b.cos - a.cos*b.sin);
  return Math.abs(dx*a.cos + dy*a.sin) < a.half + b.half*projection &&
    Math.abs(dy*a.cos - dx*a.sin) < a.half + b.half*projection &&
    Math.abs(dx*b.cos + dy*b.sin) < b.half + a.half*projection &&
    Math.abs(dy*b.cos - dx*b.sin) < b.half + a.half*projection;
}

export class IconPacking {
  private bins = new Map<string, Box[]>();

  reserve(p: Point, size: number, angle = 0) {
    const radians = angle*Math.PI/180;
    const box = { ...p, half: size/2 + .25, cos: Math.cos(radians), sin: Math.sin(radians) };
    const radius = box.half * (Math.abs(box.cos) + Math.abs(box.sin));
    const left = Math.floor((p.x-radius)/32), right = Math.floor((p.x+radius)/32);
    const top = Math.floor((p.y-radius)/32), bottom = Math.floor((p.y+radius)/32);
    const keys: string[] = [];
    for (let x = left; x <= right; x++) for (let y = top; y <= bottom; y++) {
      const key = x + "," + y;
      if (this.bins.get(key)?.some(other => intersects(box, other))) return false;
      keys.push(key);
    }
    for (const key of keys) {
      const bucket = this.bins.get(key);
      if (bucket) bucket.push(box); else this.bins.set(key, [box]);
    }
    return true;
  }
}
