import type { Point } from "./iconFlow";
import { unitSquare } from "./iconHull";

type Particle = { at: Point; angle: number; size: number; icon: { src: string } };
type Axis = { x: number; y: number; low: number; high: number };

function extent(points: Point[], x: number, y: number) {
  let low = Infinity, high = -Infinity;
  for (const p of points) {
    const d = p.x*x + p.y*y;
    low = Math.min(low,d); high = Math.max(high,d);
  }
  return {low,high};
}

function body(atom: Particle, hull: Point[]) {
  const theta = atom.angle*Math.PI/180, c = atom.size*Math.cos(theta), s = atom.size*Math.sin(theta);
  const points = hull.map(p=>({x:c*p.x-s*p.y, y:s*p.x+c*p.y}));
  const axes: Axis[] = [];
  let previous = points[points.length-1];
  for (const p of points) {
    const dx = p.x-previous.x, dy = p.y-previous.y, length = Math.hypot(dx,dy);
    previous = p;
    if (!length) continue;
    const x = -dy/length, y = dx/length;
    if (!axes.some(a=>Math.abs(a.x*x+a.y*y)>1-1e-10)) axes.push({x,y,...extent(points,x,y)});
  }
  return {points,axes,x:atom.at.x,y:atom.at.y,boxX:extent(points,1,0),boxY:extent(points,0,1)};
}

type Body = ReturnType<typeof body>;

// Allowed centre separations for which the two convex footprints intersect.
function contactAxes(moving: Body, fixed: Body): Axis[] {
  const axes: Axis[] = [];
  for (const a of moving.axes) {
    const b = extent(fixed.points,a.x,a.y);
    axes.push({x:a.x,y:a.y,low:b.low-a.high,high:b.high-a.low});
  }
  for (const b of fixed.axes) {
    if (moving.axes.some(a=>Math.abs(a.x*b.x+a.y*b.y)>1-1e-10)) continue;
    const a = extent(moving.points,b.x,b.y);
    axes.push({x:b.x,y:b.y,low:b.low-a.high,high:b.high-a.low});
  }
  return axes;
}

// If an icon at (x,y) collides, find how far it must slide along dir to clear
// this neighbour. Testing the edge normals also handles containment.
function slideDistance(x: number, y: number, dir: Point, axes: Axis[]) {
  let exit = Infinity;
  for (const axis of axes) {
    const d = x*axis.x + y*axis.y;
    if (d <= axis.low || d >= axis.high) return 0;
    const speed = dir.x*axis.x + dir.y*axis.y;
    if (speed > 1e-9) exit = Math.min(exit,(axis.high-d)/speed);
    if (speed < -1e-9) exit = Math.min(exit,(axis.low-d)/speed);
  }
  return exit;
}

const directions = Array.from({length:8},(_,i)=>({x:Math.cos(i*Math.PI/4),y:Math.sin(i*Math.PI/4)}));

function visitBins(b: Body, x: number, y: number, visit: (key: string)=>void) {
  const cell = 32;
  for (let i=Math.floor((x+b.boxX.low)/cell); i<=Math.floor((x+b.boxX.high)/cell); i++)
    for (let j=Math.floor((y+b.boxY.low)/cell); j<=Math.floor((y+b.boxY.high)/cell); j++)
      visit(i+","+j);
}

// A trace candidate has to stay inside its image mask. Test its ink polygon
// in place against accepted marks, using the same contact axes as the brush.
export class TracePacking {
  private bins = new Map<string,Body[]>();

  reserve(atom:Particle, hull:Point[], fits:(points:Point[],x:number,y:number)=>boolean) {
    if (!hull.length) return false;
    const b=body(atom,hull);
    if (!fits(b.points,b.x,b.y)) return false;
    const keys:string[]=[];
    const neighbours=new Set<Body>();
    visitBins(b,b.x,b.y,key=>{
      keys.push(key);
      for (const other of this.bins.get(key) ?? []) neighbours.add(other);
    });
    for (const other of neighbours) {
      const dx=b.x-other.x, dy=b.y-other.y;
      if (dx+b.boxX.low >= other.boxX.high || dx+b.boxX.high <= other.boxX.low ||
          dy+b.boxY.low >= other.boxY.high || dy+b.boxY.high <= other.boxY.low) continue;
      if (slideDistance(dx,dy,directions[0],contactAxes(b,other))) return false;
    }
    for (const key of keys) {
      const bin=this.bins.get(key);
      if (bin) bin.push(b); else this.bins.set(key,[b]);
    }
    return true;
  }
}

// Resolve projected contacts near each 3D anchor, placing larger bodies first.
// Each search jumps to the edge of a collision and terminates in free space.
export function settleFlow<T extends Particle>(particles: T[], hulls: ReadonlyMap<string, Point[]>) {
  const bins = new Map<string, Body[]>();
  const result = particles.slice();
  const order = particles.map((_,i)=>i).sort((i,j)=>particles[j].size-particles[i].size);
  for (const index of order) {
    const atom = particles[index], hull = hulls.get(atom.icon.src) ?? unitSquare;
    if (!hull.length) continue;
    const b = body(atom,hull);
    const cache = new Map<Body,Axis[]>();
    function jump(x: number, y: number, dir: Point) {
      const seen = new Set<Body>();
      let distance = 0;
      visitBins(b,x,y,key=>{
        for (const other of bins.get(key) ?? []) {
          if (seen.has(other)) continue;
          seen.add(other);
          const dx = x-other.x, dy = y-other.y;
          if (dx+b.boxX.low >= other.boxX.high || dx+b.boxX.high <= other.boxX.low ||
              dy+b.boxY.low >= other.boxY.high || dy+b.boxY.high <= other.boxY.low) continue;
          let axes = cache.get(other);
          if (!axes) { axes=contactAxes(b,other); cache.set(other,axes); }
          distance = Math.max(distance,slideDistance(dx,dy,dir,axes));
        }
      });
      return distance;
    }
    let best = Infinity;
    for (const dir of directions) {
      let distance = 0;
      while (distance < best) {
        const x = atom.at.x+dir.x*distance, y = atom.at.y+dir.y*distance;
        const step = jump(x,y,dir);
        if (!step) { b.x=x; b.y=y; best=distance; break; }
        distance += step + .05;
      }
      if (best === 0) break;
    }
    visitBins(b,b.x,b.y,key=>{
      const bin = bins.get(key);
      if (bin) bin.push(b); else bins.set(key,[b]);
    });
    if (best) result[index] = {...atom,at:{...atom.at,x:b.x,y:b.y}};
  }
  return result;
}
