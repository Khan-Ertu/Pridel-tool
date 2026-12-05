import ClipperLib from "clipper-lib";
import type { Surface } from "./surfaceGraphics";

const precision = 10000;
type Paths = ClipperLib.Paths;
type Ring = [number, number][];

function contour(ring: Ring, outer: boolean) {
  const path = ring.map(([x, y]) => ({X: Math.round(x * precision), Y: Math.round(y * precision)}));
  if (ClipperLib.Clipper.Orientation(path) !== outer) path.reverse();
  return path;
}

function combine(subject: Paths, clip: Paths, operation: ClipperLib.ClipType) {
  const engine = new ClipperLib.Clipper();
  engine.AddPaths(subject, ClipperLib.PolyType.ptSubject, true);
  engine.AddPaths(clip, ClipperLib.PolyType.ptClip, true);
  const result: Paths = [];
  engine.Execute(operation, result, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  return result;
}

// Depth on an orthographically projected wall or roof is affine in screen x/y.
function projectedFace(face: Surface) {
  if (!face.visible) return;
  const [a, b, ...rest] = face.vertices;
  if (!b || !rest.length) return;
  const dx = b.x-a.x, dy = b.y-a.y, dz = b.depth-a.depth;
  let determinant = 0, gx = 0, gy = 0;
  for (const c of rest) {
    const cx = c.x-a.x, cy = c.y-a.y, cz = c.depth-a.depth;
    const det = dx*cy-dy*cx;
    if (Math.abs(det) <= Math.max(1e-8, Math.abs(determinant))) continue;
    determinant = det;
    gx = (dz*cy-dy*cz)/det;
    gy = (dx*cz-dz*cx)/det;
  }
  if (!determinant) return;
  const loops = face.groundRings ?? [[face.vertices.map(({x,y}): [number, number] => [x,y])]];
  const paths = loops.flatMap(poly => poly.map((ring,i) => contour(ring, i === 0)));
  return {face, paths, bounds: ClipperLib.JS.BoundsOfPaths(paths),
    depthAt: (p: ClipperLib.IntPoint) => a.depth + gx*(p.X/precision-a.x) + gy*(p.Y/precision-a.y)};
}

type ProjectedFace = NonNullable<ReturnType<typeof projectedFace>>;
type Cover = {front: Surface; paths: Paths};

// A freely rotated sticker can pass through a wall. Compare both planes
// throughout their intersection, including where the depth order changes.
export function visibleSticker(face:Surface, buildings:Surface[]):Ring[] {
  const sheet=projectedFace(face);
  if (!sheet) return [];
  const covers:Paths=[];
  for (const surface of buildings) {
    const wall=projectedFace(surface);
    if (!wall || wall.bounds.left>=sheet.bounds.right || wall.bounds.right<=sheet.bounds.left ||
      wall.bounds.top>=sheet.bounds.bottom || wall.bounds.bottom<=sheet.bounds.top) continue;
    const delta=(p:ClipperLib.IntPoint)=>wall.depthAt(p)-sheet.depthAt(p)-.001;
    const nearer:ClipperLib.Path=[];
    const quad=sheet.paths[0];
    let a=quad[quad.length-1];
    for (const b of quad) {
      const da=delta(a),db=delta(b);
      if ((da>0)!==(db>0)) {
        const t=da/(da-db);
        nearer.push({X:Math.round(a.X+t*(b.X-a.X)),Y:Math.round(a.Y+t*(b.Y-a.Y))});
      }
      if (db>0) nearer.push(b);
      a=b;
    }
    if (nearer.length>=3) covers.push(...combine([nearer],wall.paths,ClipperLib.ClipType.ctIntersection));
  }
  return (covers.length?combine(sheet.paths,covers,ClipperLib.ClipType.ctDifference):sheet.paths).map(toRing);
}

export function frontHouseFace(faces:Surface[],point:{x:number;y:number}) {
  const p={X:Math.round(point.x*precision),Y:Math.round(point.y*precision)};
  let hit:Surface|undefined, depth=-Infinity;
  for (const surface of faces) {
    if (surface.part==="ground") continue;
    const face=projectedFace(surface);
    if (!face || !ClipperLib.Clipper.PointInPolygon(p,face.paths[0])) continue;
    const z=face.depthAt(p);
    if (z>depth) {hit=surface;depth=z;}
  }
  return hit;
}

function overlaps(faces: Surface[], includeSameHouse: boolean) {
  const projected = faces.map(projectedFace).filter((f): f is ProjectedFace => !!f);
  const covers = new Map<Surface, Cover[]>();
  const sweep = projected.slice().sort((a,b) => a.bounds.left-b.bounds.left);
  for (const [i,a] of sweep.entries()) {
    for (let j=i+1; j<sweep.length; j++) {
      const b = sweep[j];
      if (b.bounds.left >= a.bounds.right) break;
      if (b.bounds.top >= a.bounds.bottom || b.bounds.bottom <= a.bounds.top ||
          (!includeSameHouse && a.face.house === b.face.house)) continue;
      const intersection = combine(a.paths, b.paths, ClipperLib.ClipType.ctIntersection);
      const nearerA: Paths = [], nearerB: Paths = [];
      for (const ring of intersection) {
        // Separate solids cannot exchange order inside a connected overlap.
        // Sample away from ties along touching walls and shared eaves.
        let separation = 0;
        for (const p of ring) {
          const delta = a.depthAt(p)-b.depthAt(p);
          if (Math.abs(delta) > Math.abs(separation)) separation = delta;
        }
        if (Math.abs(separation) > 1e-5) (separation > 0 ? nearerA : nearerB).push(ring);
      }
      for (const [behind,front,paths] of [[b,a,nearerA],[a,b,nearerB]] as const) {
        if (!paths.length) continue;
        const list = covers.get(behind.face) ?? [];
        list.push({front:front.face, paths});
        covers.set(behind.face,list);
      }
    }
  }
  return {projected,covers};
}

function remaining(face: ProjectedFace, covers: Cover[]) {
  return covers.length ? combine(face.paths,covers.flatMap(c => c.paths),ClipperLib.ClipType.ctDifference) : face.paths;
}

function toRing(path: ClipperLib.Path): Ring {
  return path.map(({X,Y}) => [X/precision,Y/precision]);
}

export function visibleFaceRegions(faces: Surface[]) {
  const {projected,covers} = overlaps(faces,true);
  return projected.map(f => ({face:f.face, rings:remaining(f,covers.get(f.face) ?? []).map(toRing)}));
}

export function hiddenByEarlierFace(faces:Surface[]) {
  const {projected,covers}=overlaps(faces,true);
  const order=new Map(faces.map((f,i)=>[f,i]));
  const clips=new Map<string,string>();
  for (const f of projected) {
    const earlier=covers.get(f.face)?.filter(c=>order.get(c.front)!<order.get(f.face)!);
    if (earlier?.length) clips.set(f.face.key,remaining(f,earlier).map(p=>"M"+toRing(p).join("L")+"Z").join(" ") || "M0 0Z");
  }
  return clips;
}

export function orderHouses<T extends {key:string; surfaces:Surface[]}>(houses:T[]) {
  const {projected,covers} = overlaps(houses.flatMap(h => h.surfaces),false);
  const waiting = new Map(houses.map(h => [h.key,new Set<string>()]));
  for (const [behind,list] of covers) for (const {front} of list) waiting.get(front.house)!.add(behind.house);
  const drawn = new Set<string>();
  const needsClip = new Set<string>();
  const result: (T & {visibilityClip?:string})[] = [];
  while (drawn.size < houses.length) {
    const pending = houses.filter(h => !drawn.has(h.key));
    const house = pending.find(h => !waiting.get(h.key)!.size) ?? pending[0];
    for (const later of waiting.get(house.key)!) needsClip.add(later);
    let visibilityClip: string | undefined;
    // A cycle (or two interlocking concave footprints) has no whole-house
    // painter order. Clip the later group wherever earlier geometry is closer.
    if (needsClip.has(house.key)) {
      const faces = projected.filter(f => f.face.house === house.key);
      const earlier = (f:ProjectedFace) => (covers.get(f.face) ?? []).filter(c => drawn.has(c.front.house));
      const visible = faces.flatMap(f => remaining(f,earlier(f)));
      const union = combine(visible,[],ClipperLib.ClipType.ctUnion);
      visibilityClip = union.map(p => "M"+toRing(p).join("L")+"Z").join(" ") || "M0 0Z";
    }
    result.push({...house,visibilityClip});
    drawn.add(house.key);
    for (const needs of waiting.values()) needs.delete(house.key);
  }
  return result;
}
