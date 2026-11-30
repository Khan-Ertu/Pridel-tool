import type { Point } from "./iconFlow";
import { unitSquare } from "./iconHull";

// Clip the eraser segment to the rotated billboard. Only probe its depth mask
// when the pointer actually crosses that icon.
export function touchesIcon(from: Point, to: Point, atom: { at: Point; size: number; angle: number },
  visibleAt?: (point: Point) => boolean, hull: Point[] = unitSquare) {
  if (!hull.length) return false;
  const radians = atom.angle * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians);
  const x = from.x - atom.at.x, y = from.y - atom.at.y;
  const dx = to.x - from.x, dy = to.y - from.y;
  const u = (x*cos+y*sin)/atom.size, v = (y*cos-x*sin)/atom.size;
  const du = (dx*cos+dy*sin)/atom.size, dv = (dy*cos-dx*sin)/atom.size;
  let enter = 0, exit = 1;
  let a = hull[hull.length-1];
  for (const b of hull) {
    const ex = b.x-a.x, ey = b.y-a.y;
    const start = ex*(v-a.y)-ey*(u-a.x), delta = ex*dv-ey*du;
    a = b;
    if (Math.abs(delta) < 1e-10) {
      if (start < 0) return false;
    } else {
      if (delta > 0) enter = Math.max(enter,-start/delta);
      else exit = Math.min(exit,-start/delta);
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
