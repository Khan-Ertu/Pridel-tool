import earcut from "earcut";
import type { Binding, Matrix, Surface } from "./surfaceGraphics";

type Pair=[number,number];
const cross=(a:Pair,b:Pair,c:Pair)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
const frame=(a:Pair,b:Pair,c:Pair)=>new DOMMatrix([b[0]-a[0],b[1]-a[1],c[0]-a[0],c[1]-a[1],a[0],a[1]]);
const values=(m:DOMMatrix):Matrix=>[m.a,m.b,m.c,m.d,m.e,m.f];

// The eaves and foundation are two shared rings in a single material disk.
// Each facade occupies the strip between them, the roof fills the interior,
// and the ground continues from the foundation in the same coordinates.
export function eaveCoordinates(base:Pair[],height:number,tris:number[]):Pair[] {
  const n=base.length,edges=base.map((a,i)=>{
    const b=base[(i+1)%n],x=b[0]-a[0],y=b[1]-a[1],len=Math.hypot(x,y);
    return {x:-y/len,y:x/len,len};
  });
  const area2=base.reduce((s,p,i)=>s+cross(base[0],p,base[(i+1)%n]),0);
  const radius=area2/edges.reduce((s,e)=>s+e.len,0);
  const inset=height*radius/(height+radius);
  if (base.every((p,i)=>cross(p,base[(i+1)%n],base[(i+2)%n])>=-1e-10)) {
    const cx=base.reduce((s,p)=>s+p[0]/n,0),cy=base.reduce((s,p)=>s+p[1]/n,0);
    const k=radius/(height+radius);
    return base.map(([x,y])=>[cx+k*(x-cx),cy+k*(y-cy)]);
  }
  const moves=edges.map((e,i)=>{
    const p=edges[(i+n-1)%n],d=Math.max(.001,1+e.x*p.x+e.y*p.y);
    return [(e.x+p.x)/d,(e.y+p.y)/d];
  });
  // A narrow concave wing can limit how much material a single wall takes.
  // Positive areas on the entire triangulated disk guarantee no folds in UV.
  for (let step=inset; step>=inset*Number.EPSILON && step>0; step/=2) {
    const inner:Pair[]=base.map(([x,y],i)=>[x+step*moves[i][0],y+step*moves[i][1]]);
    if (!inner.every((p,i)=>{const j=(i+1)%n;return cross(base[i],base[j],inner[j])>0 && cross(base[i],inner[j],p)>0;})) continue;
    if (tris.every((a,i)=>i%3!==0 || cross(inner[a],inner[tris[i+1]],inner[tris[i+2]])>0)) return inner;
  }
  return base;
}

export function drapeBindings(houses:Surface[][],ground:Surface|undefined,anchor:Surface,at?:{x:number;y:number}) {
  const result:Binding[]=[],cuts:Pair[][]=[];
  for (const faces of houses) {
    const walls=faces.filter(f=>f.part==="wall");
    if (!walls.length) continue;
    const base:Pair[]=walls.map(f=>{const [x,y]=f.vertices[0].world;return [x,y];});
    const indices=earcut(base.flat()),inner=eaveCoordinates(base,walls[0].vertices[2].world[2],indices);
    cuts.push(base);
    function roofPoint([x,y]:number[]):Pair {
      const p:Pair=[x,y];
      const corner=base.findIndex(q=>x===q[0] && y===q[1]);
      if (corner>=0) return inner[corner];
      for (let i=0;i<indices.length;i+=3) {
        const [a,b,c]=indices.slice(i,i+3),den=cross(base[a],base[b],base[c]);
        const u=cross(base[a],p,base[c])/den,v=cross(base[a],base[b],p)/den;
        if (u>=-1e-7 && v>=-1e-7 && u+v<=1+1e-7) return [
          inner[a][0]+u*(inner[b][0]-inner[a][0])+v*(inner[c][0]-inner[a][0]),
          inner[a][1]+u*(inner[b][1]-inner[a][1])+v*(inner[c][1]-inner[a][1])];
      }
      throw Error("Вершина крыши находится за пределами основания");
    }
    for (const f of faces) {
      const w=walls.indexOf(f),j=(w+1)%base.length;
      const uv=w>=0 ? [base[w],base[j],inner[j],inner[w]] : f.vertices.map(p=>roofPoint(p.world));
      const inverse=new DOMMatrix(f.chart).inverse();
      const local=f.uv.map(p=>{const q=inverse.transformPoint(p);return [q.x,q.y] as Pair;});
      const triangles=w>=0 ? [0,1,2,0,2,3] : f.vertices.length===3 ? [0,1,2] : indices;
      const patches:NonNullable<Binding["patches"]>=[];
      function add(src:[Pair,Pair,Pair],dst:[Pair,Pair,Pair]) {
        const m=frame(...dst).multiply(frame(...src).inverse());
        patches.push({chart:values(new DOMMatrix().scale(32).multiply(m)),polygon:src});
      }
      for (let i=0;i<triangles.length;i+=3) {
        const [a,b,c]=triangles.slice(i,i+3);
        add([local[a],local[b],local[c]],[uv[a],uv[b],uv[c]]);
      }
      if (!patches.length) continue;
      const planar=patches.every(p=>p.chart.every((v,k)=>Math.abs(v-patches[0].chart[k])<1e-7));
      if (w>=0 && !planar) {
        // Bilinear interpolation distributes corner strain across the facade.
        // One diagonal across a whole wall would put a false crease in type.
        patches.length=0;
        const steps=4;
        function grid(corners:Pair[]) {
          return Array.from({length:(steps+1)**2},(_,i):Pair=>{
            const u=(i%(steps+1))/steps,v=Math.floor(i/(steps+1))/steps;
            const coord=(k:number)=>(1-v)*((1-u)*corners[0][k]+u*corners[1][k])+v*((1-u)*corners[3][k]+u*corners[2][k]);
            return [coord(0),coord(1)];
          });
        }
        const src=grid(local),dst=grid(uv);
        for (let y=0;y<steps;y++) for (let x=0;x<steps;x++) {
          const a=y*(steps+1)+x,b=a+1,d=a+steps+1,c=d+1;
          add([src[a],src[b],src[c]],[dst[a],dst[b],dst[c]]);
          add([src[a],src[c],src[d]],[dst[a],dst[c],dst[d]]);
        }
      }
      const hit=f===anchor && at ? new DOMMatrix(f.screen).inverse().transformPoint(at) : undefined;
      const chosen=hit && patches.find(({polygon:[a,b,c]})=>{
        const p:Pair=[hit.x,hit.y],s=Math.sign(cross(a,b,c));
        return [cross(a,b,p),cross(b,c,p),cross(c,a,p)].every(v=>s*v>=-1e-8);
      });
      const chart=(chosen || patches[0]).chart;
      result.push({face:f.key,chart,...(planar?{}:{patches})});
    }
  }
  if (ground) result.push({face:ground.key,chart:ground.chart,groundCuts:cuts});
  const root=result.find(b=>b.face===anchor.key);
  if (!root) return [];
  const align=new DOMMatrix(anchor.chart).multiply(new DOMMatrix(root.chart).inverse());
  const orient=(m:Matrix)=>values(align.multiply(new DOMMatrix(m)));
  const visible=new Set(houses.flat().filter(f=>f.visible).map(f=>f.key));
  return result.sort((a,b)=>Number(b===root)-Number(a===root) || Number(visible.has(b.face))-Number(visible.has(a.face)))
    .map(b=>({...b,chart:orient(b.chart),patches:b.patches?.map(p=>({...p,chart:orient(p.chart)}))}));
}
