import { scatter, type Stroke, type Flow } from "./iconFlow";
import { brushPoint, TILE_W, type WorldPoint } from "./iso";

const pixelsPerUnit = TILE_W / Math.SQRT2;
const length = (v: WorldPoint) => Math.hypot(v.x, v.y, v.z);
const scaled = (v: WorldPoint, k: number) => ({ x: v.x*k, y: v.y*k, z: v.z*k });
const cross = (a: WorldPoint, b: WorldPoint) => ({
  x: a.y*b.z-a.z*b.y, y: a.z*b.x-a.x*b.z, z: a.x*b.y-a.y*b.x,
});
const offset = (a: WorldPoint, v: WorldPoint, k: number) => ({
  x: a.x+v.x*k, y: a.y+v.y*k, z: a.z+v.z*k,
});

export function spatialAtoms(stroke: Stroke, flow: Flow) {
  const frame = stroke.frame!;
  const normal = brushPoint(0,0,1,frame.angle,frame.tilt,0);
  const right = brushPoint(pixelsPerUnit,0,0,frame.angle,frame.tilt,0);
  let distance = 0;
  const path = stroke.points.map((p, i) => {
    const world = {x:p.x, y:p.y, z:p.z! + flow.altitude - frame.altitude};
    const next = stroke.points[i+1];
    const delta = next ? {x:next.x-p.x, y:next.y-p.y, z:next.z!-p.z!} : right;
    const span = length(delta);
    const tangent = span > 1e-8 ? scaled(delta,1/span) : right;
    let side = cross(normal,tangent);
    if (length(side) < .001) side = cross(right,tangent);
    side = scaled(side,1/length(side));
    const segment = {world,tangent,side,up:cross(tangent,side),start:distance,width:p.width};
    if (next) distance += span*pixelsPerUnit;
    return segment;
  });
  // Scatter on a ribbon measured along the 3D curve, then fold it back along
  // the captured centreline. Even segments pointing into the screen have length.
  const ribbon = {...stroke,points:path.map(s=>({x:s.start,y:0,width:s.width}))};
  return scatter(ribbon,flow,[]).map(atom=>{
    const along = Math.max(0,Math.min(distance,atom.at.x));
    let low = 0, high = Math.max(0,path.length-2);
    while (low < high) {
      const mid = Math.ceil((low+high)/2);
      if (path[mid].start <= along) low = mid; else high = mid-1;
    }
    const s = path[low];
    const center = offset(s.world,s.tangent,(along-s.start)/pixelsPerUnit);
    const world = offset(offset(center,s.side,atom.at.y/pixelsPerUnit),s.up,atom.z);
    const ahead = offset(offset(world,s.tangent,1/pixelsPerUnit),s.up,atom.slope);
    return {...atom,world,ahead};
  });
}
