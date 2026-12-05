import earcut from "earcut";
import type { District } from "../types";

type Pair = [number, number];
type Point = { x:number; y:number };
export type Lot = { district:District; polygon:Pair[]; pieceIdx:number };
type Body = { id:string; rings:Pair[][]; left:number; right:number; top:number; bottom:number };

function shift(body:Body, x:number, y:number):Body {
  return {...body, left:body.left+x,right:body.right+x,top:body.top+y,bottom:body.bottom+y,
    rings:body.rings.map(r=>r.map(([a,b])=>[a+x,b+y]))};
}
type Axis={x:number;y:number;low:number;high:number};
const convexParts=new WeakMap<Body,Pair[][]>();
function parts(body:Body) {
  let result=convexParts.get(body);
  if (!result) {
    result=body.rings.flatMap(ring=>{
      let positive=false,negative=false;
      for(let i=0;i<ring.length;i++) {
        const a=ring[i],b=ring[(i+1)%ring.length],c=ring[(i+2)%ring.length];
        const turn=(b[0]-a[0])*(c[1]-b[1])-(b[1]-a[1])*(c[0]-b[0]);
        positive ||= turn>0; negative ||= turn<0;
      }
      if (!positive || !negative) return [ring];
      const indices=earcut(ring.flat()),triangles:Pair[][]=[];
      for(let i=0;i<indices.length;i+=3) triangles.push(indices.slice(i,i+3).map(j=>ring[j]));
      return triangles;
    });
    convexParts.set(body,result);
  }
  return result;
}

// Each convex pair gives a set of intervals for translations that would
// overlap it. Separating axes use the actual wall normals, including oblique walls.
function constraints(a:Pair[],b:Pair[]) {
  const axes:Axis[]=[];
  for(const ring of [a,b]) for(let i=0;i<ring.length;i++) {
    const p=ring[i],q=ring[(i+1)%ring.length],dx=q[0]-p[0],dy=q[1]-p[1],length=Math.hypot(dx,dy);
    if (!length) continue;
    const x=-dy/length,y=dx/length;
    if (axes.some(n=>Math.abs(n.x*x+n.y*y)>1-1e-12)) continue;
    const av=a.map(p=>p[0]*x+p[1]*y), bv=b.map(p=>p[0]*x+p[1]*y);
    axes.push({x,y,low:Math.min(...bv)-Math.max(...av),high:Math.max(...bv)-Math.min(...av)});
  }
  return axes;
}

function contacts(a:Body,b:Body):Axis[][] {
  if (a.right<=b.left || b.right<=a.left || a.bottom<=b.top || b.bottom<=a.top) return [];
  const result:Axis[][]=[];
  for (const r of parts(a)) for (const s of parts(b)) {
    const axes=constraints(r,s);
    if (axes.length>=2 && axes.every(n=>n.low<0 && n.high>0)) result.push(axes);
  }
  return result;
}

// A fast drag can cross an entire neighbour between pointer events. During
// this edit reserve the swept footprint, then release it at the next event.
function sweptBody(body:Body, dx:number, dy:number):Body {
  if (!dx && !dy) return body;
  const start=shift(body,-dx,-dy);
  const rings=[...start.rings,...body.rings];
  body.rings.forEach((ring,k)=>ring.forEach((a,i)=>{
    const j=(i+1)%ring.length,b=ring[j];
    if (Math.abs((b[0]-a[0])*dy-(b[1]-a[1])*dx)>1e-10)
      rings.push([a,b,start.rings[k][j],start.rings[k][i]]);
  }));
  return {...body,rings,left:Math.min(start.left,body.left),right:Math.max(start.right,body.right),
    top:Math.min(start.top,body.top),bottom:Math.max(start.bottom,body.bottom)};
}

// Place the edited footprint first. A contacted building translates as a rigid
// body. Each search step clears one blocker, including for multipart lots.
export function layoutBuildings(lots:Lot[], districts:District[], priority?:string, motion?:Point) {
  const groups=new Map<string,Lot[]>();
  for (const lot of lots) {
    const group=groups.get(lot.district.id) ?? [];
    group.push(lot); groups.set(lot.district.id,group);
  }
  const footprints=new Map<string,Body>();
  for (const d of districts) {
    const group=groups.get(d.id);
    if (!group) continue;
    const points=group.flatMap(l=>l.polygon);
    const xs=points.map(p=>p[0]), ys=points.map(p=>p[1]);
    const l=Math.min(...xs),r=Math.max(...xs),t=Math.min(...ys),b=Math.max(...ys);
    const cx=(l+r)/2,cy=(t+b)/2,sx=d.widthScale??1,sy=d.depthScale??1;
    const x=d.offset?.x??0,y=d.offset?.y??0;
    footprints.set(d.id,{id:d.id,left:cx+(l-cx)*sx+x,right:cx+(r-cx)*sx+x,
      top:cy+(t-cy)*sy+y,bottom:cy+(b-cy)*sy+y,
      rings:group.map(lot=>lot.polygon.map(([a,b])=>[cx+(a-cx)*sx+x,cy+(b-cy)*sy+y]))});
  }
  const order=[...footprints.values()], fixed:Body[]=[];
  const priorityOf=new Map(districts.map(d=>[d.id,d.locked?2:d.drawn?1:0]));
  order.sort((a,b)=>priorityOf.get(b.id)!-priorityOf.get(a.id)!);
  const edited=priority && footprints.get(priority);
  if (edited) {
    const distance=(b:Body)=>Math.hypot(b.left+b.right-edited.left-edited.right,b.top+b.bottom-edited.top-edited.bottom);
    order.sort((a,b)=>Number(b===edited)-Number(a===edited) || distance(a)-distance(b));
  }
  const offsets=new Map<string,Point>();
  for (const body of order) {
    if (body===edited && motion) {fixed.push(sweptBody(body,motion.x,motion.y));continue;}
    const blocked=fixed.flatMap(b=>contacts(body,b));
    if (!blocked.length) {fixed.push(body);continue;}
    const source=edited || fixed[0];
    const dx=body.left+body.right-source.left-source.right, dy=body.top+body.bottom-source.top-source.bottom;
    const dirs:Pair[]=[[1,0],[-1,0],[0,1],[0,-1]];
    for (const axes of blocked) for (const {x,y} of axes)
      if (!dirs.some(([u,v])=>Math.abs(x*u+y*v)>1-1e-10)) dirs.push([x,y],[-x,-y]);
    dirs.sort((a,b)=>(b[0]-a[0])*dx+(b[1]-a[1])*dy);
    let best=Infinity, placed=body;
    for (const [ux,uy] of dirs) {
      let hits=blocked,distance=0;
      while (hits.length) {
        let step=0;
        for (const axes of hits) {
          let exit=Infinity;
          for (const {x,y,low,high} of axes) {
            const speed=x*ux+y*uy;
            if (speed>1e-12) exit=Math.min(exit,high/speed);
            if (speed< -1e-12) exit=Math.min(exit,low/speed);
          }
          step=Math.max(step,exit);
        }
        distance+=step+.00001;
        if (distance>=best) break;
        const candidate=shift(body,ux*distance,uy*distance);
        hits=fixed.flatMap(b=>contacts(candidate,b));
        if (!hits.length) {best=distance;placed=candidate;}
      }
    }
    fixed.push(placed);
    footprints.set(body.id,placed);
    offsets.set(body.id,{x:placed.left-body.left,y:placed.top-body.top});
  }
  const buildings=districts.flatMap(d=>(groups.get(d.id)??[]).map((lot,i)=>({
    ...lot,district:d,polygon:footprints.get(d.id)!.rings[i]})));
  return {buildings,offsets};
}
