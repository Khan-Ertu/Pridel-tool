import earcut from "earcut";
import type { Binding, Matrix, Surface } from "./surfaceGraphics";

type P=[number,number];
type World=[number,number,number];
type Triangle={face:string; uv:P[]; world:World[]; chart:Matrix; adjacent:(Link|undefined)[]};
type Link={triangle:Triangle; edge:number};
type Window=[P,P];
const identity:Matrix=[1,0,0,1,0,0];
const cross=(a:P,b:P,c:P)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
const mix=(a:P,b:P,t:number):P=>[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];
const apply=(m:Matrix,p:P):P=>[m[0]*p[0]+m[2]*p[1]+m[4],m[1]*p[0]+m[3]*p[1]+m[5]];
function multiply(a:Matrix,b:Matrix):Matrix {
  return [a[0]*b[0]+a[2]*b[1],a[1]*b[0]+a[3]*b[1],a[0]*b[2]+a[2]*b[3],a[1]*b[2]+a[3]*b[3],...apply(a,[b[4],b[5]])];
}
function inverse(m:Matrix):Matrix {
  const d=m[0]*m[3]-m[2]*m[1];
  return [m[3]/d,-m[1]/d,-m[2]/d,m[0]/d,(m[2]*m[5]-m[3]*m[4])/d,(m[1]*m[4]-m[0]*m[5])/d];
}

// Join the two physical endpoints with a translation and a unit rotation.
// Intrinsic UV coordinates already measure world lengths at 32 units per tile.
export function hingeTransform(a:P,b:P,targetA:P,targetB:P):Matrix {
  const x=b[0]-a[0],y=b[1]-a[1],u=targetB[0]-targetA[0],v=targetB[1]-targetA[1];
  const n=Math.hypot(x,y)*Math.hypot(u,v);
  const c=(x*u+y*v)/n,s=(x*v-y*u)/n;
  return [c,s,-s,c,targetA[0]-c*a[0]+s*a[1],targetA[1]-s*a[0]-c*a[1]];
}

function halfPlane(poly:P[],dist:(p:P)=>number):P[] {
  const out:P[]=[];
  let a=poly[poly.length-1];
  for (const b of poly) {
    const da=dist(a),db=dist(b);
    if ((da>=0)!==(db>=0)) out.push(mix(a,b,da/(da-db)));
    if (db>=0) out.push(b);
    a=b;
  }
  return out;
}

export function clipToContact(subject:P[],contact:P[]) {
  let result=subject;
  for(let i=0;i<contact.length && result.length;i++) {
    const a=contact[i],b=contact[(i+1)%contact.length];
    result=halfPlane(result,p=>cross(a,b,p));
  }
  return result.length>=3 && Math.abs(area(result))>1e-10 ? result : [];
}

function nearest(p:P,a:P,b:P):P {
  const dx=b[0]-a[0],dy=b[1]-a[1];
  return mix(a,b,Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(dx*dx+dy*dy || 1))));
}
const distance=(a:P,b:P)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const area=(p:P[])=>p.reduce((s,a,i)=>s+cross(p[0],a,p[(i+1)%p.length]),0)/2;
const key=(p:World)=>p.map(v=>Math.round(v*1e7)).join(",");

export function drapeBindings(houses:Surface[][],ground:Surface|undefined,anchor:Surface,at?:{x:number;y:number},range=2048, acrossCity=false):Binding[] {
  if (anchor.part==="ground" && ground && !houses.length)
    return [{face:ground.key,chart:ground.chart}];
  const triangles:Triangle[]=[];
  const edges=new Map<string,Link>();
  function add(face:string,uv:P[],world:World[],chart:Matrix,indices:number[]) {
    // Earcut can omit a straight boundary vertex. Keep that hinge endpoint
    // so the adjoining roof, facade and floor have identical edge segments.
    const used=new Set(indices);
    for (let v=0;v<uv.length;v++) {
      if (used.has(v)) continue;
      for (let k=0;k<indices.length;k+=3) {
        const [i,j,h]=indices.slice(k,k+3);
        for (const [a,b,c] of [[i,j,h],[j,h,i],[h,i,j]]) {
          if (distance(uv[v],uv[a])<1e-8 || distance(uv[v],uv[b])<1e-8 ||
              distance(nearest(uv[v],uv[a],uv[b]),uv[v])>1e-8) continue;
          indices.splice(k,3,a,v,c);indices.push(v,b,c);
          used.add(v);break;
        }
      }
    }
    for (let k=0;k<indices.length;k+=3) {
      const ids=indices.slice(k,k+3);
      const tri:Triangle={face,uv:ids.map(i=>uv[i]),world:ids.map(i=>world[i]),chart,adjacent:[]};
      if (Math.abs(area(tri.uv))<1e-9) continue;
      triangles.push(tri);
      for (let i=0;i<3;i++) {
        const a=key(tri.world[i]),b=key(tri.world[(i+1)%3]);
        const opposite=edges.get(b+";"+a);
        const link={triangle:tri,edge:i};
        if (opposite) {tri.adjacent[i]=opposite;opposite.triangle.adjacent[opposite.edge]=link;}
        edges.set(a+";"+b,link);
      }
    }
  }
  const footprints:World[][]=[];
  for (const house of houses) {
    footprints.push(house.filter(f=>f.part==="wall").map(f=>f.vertices[0].world));
    for (const f of house) {
      const uv=f.uv.map((p):P=>[p.x,p.y]);
      add(f.key,uv,f.vertices.map(v=>v.world),f.chart,earcut(uv.flat()));
    }
  }
  // The field is a generation tool. Continue the floor as far as the sheet
  // can reach, even with an empty field. Holes connect to real wall bases.
  const corners=[...footprints.flat(),...anchor.vertices.map(v=>v.world)];
  if (anchor.part==="ground" && at) {
    const [x,y]=apply(inverse(anchor.screen),[at.x,at.y]);
    if(Number.isFinite(x) && Number.isFinite(y)) corners.push([x,y,0]);
  }
  const margin=range/32+2;
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
  for (const [x,y] of corners) {left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);}
  const outer:World[]=[[left-margin,top-margin,0],[right+margin,top-margin,0],[right+margin,bottom+margin,0],[left-margin,bottom+margin,0]];
  const world=outer.slice(),holes:number[]=[];
  for (const ring of footprints) if (ring.length>=3) {holes.push(world.length);world.push(...ring);}
  const floorUV=world.map(([x,y]):P=>[x*32,y*32]);
  add("ground",floorUV,world,[32,0,0,32,0,0],earcut(floorUV.flat(),holes));

  const starts=triangles.filter(t=>t.face===anchor.key);
  if (!starts.length) return [];
  const center=(tri:Triangle):P=>[tri.uv.reduce((s,p)=>s+p[0]/3,0),tri.uv.reduce((s,p)=>s+p[1]/3,0)];
  const defaultPoint=anchor.vertices.reduce((p,v)=>({x:p.x+v.x/anchor.vertices.length,y:p.y+v.y/anchor.vertices.length}),{x:0,y:0});
  const contact=at??defaultPoint, localContact=apply(multiply(anchor.chart,inverse(anchor.screen)),[contact.x,contact.y]);
  const wanted=localContact.every(Number.isFinite) ? localContact : center(starts[0]);
  let start=starts[0],origin=center(start),best=Infinity;
  for (const tri of starts) {
    const vertices=tri.uv;
    if (vertices.every((a,i)=>cross(a,vertices[(i+1)%3],wanted)>=-1e-8)) {start=tri;origin=wanted;break;}
    for (let i=0;i<3;i++) {
      const q=nearest(wanted,vertices[i],vertices[(i+1)%3]),d=distance(q,wanted);
      if (d<best) {start=tri;origin=q;best=d;}
    }
  }
  origin=mix(origin,center(start),1e-8);
  const output=new Map<string,Binding>();
  // Each outgoing edge admits a disjoint angular interval from the anchor.
  // Only material that actually passes through that edge reaches the neighbor.
  type Visit={tri:Triangle;transform:Matrix;window?:Window;entry?:number;parent?:Visit};
  const queue:Visit[]=[{tri:start,transform:identity}];
  for (let n=0;n<queue.length;n++) {
    const visit=queue[n],{tri,transform,window}=visit;
    const face=tri.uv.map(p=>apply(transform,p));
    const sides=window ? [(p:P)=>cross(origin,window[0],p),(p:P)=>cross(origin,p,window[1])] : [];
    let visible=face;
    for (const side of sides) visible=halfPlane(visible,side);
    if (visible.length<3 || Math.abs(area(visible))<1e-7) continue;
    if (tri.face!=="ground" || ground) {
      const chart=multiply(transform,tri.chart),local=inverse(chart);
      const binding=output.get(tri.face) ?? {face:tri.face,chart,patches:[]};
      binding.patches!.push({chart,polygon:visible.map(p=>apply(local,p))});
      output.set(tri.face,binding);
    }
    for (let i=0;i<3;i++) {
      const next=tri.adjacent[i];
      if (!next || i===visit.entry) continue;
      if (!acrossCity && anchor.part==="ground" && tri.face!=="ground" && next.triangle.face==="ground") continue;
      const a=face[i],b=face[(i+1)%3];
      if (cross(a,b,origin)<=1e-8) continue;
      let lo=0,hi=1;
      for (const side of sides) {
        const da=side(a),db=side(b);
        if (da<0 && db<0) {hi=0;break;}
        if (da<0) lo=Math.max(lo,da/(da-db));
        if (db<0) hi=Math.min(hi,da/(da-db));
      }
      if (hi-lo<1e-9) continue;
      const p=mix(a,b,lo),q=mix(a,b,hi);
      if (distance(origin,nearest(origin,p,q))>range) continue;
      // When a strip closes around a solid it has met its earlier course.
      let ancestor:Visit|undefined=visit;
      while (ancestor && ancestor.tri!==next.triangle) ancestor=ancestor.parent;
      if (ancestor) continue;
      const uv=next.triangle.uv,j=next.edge;
      queue.push({tri:next.triangle,entry:j,parent:visit,window:[p,q],
        transform:hingeTransform(uv[j],uv[(j+1)%3],b,a)});
    }
  }
  return [...output.values()];
}
