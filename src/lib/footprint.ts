import polygonClipping from "polygon-clipping";
import earcut from "earcut";

type Ring = [number,number][];

export function simpleFootprint(points:Ring) {
  if (!Array.isArray(points) || points.length<3 ||
      !points.every(p=>Array.isArray(p) && p.length===2 && p.every(Number.isFinite))) return false;
  const turn=(a:Ring[number],b:Ring[number],c:Ring[number])=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
  const n=points.length;
  let area=0;
  for (let i=0;i<n;i++) {
    const a=points[i],b=points[(i+1)%n],c=points[(i+2)%n];
    area+=a[0]*b[1]-a[1]*b[0];
    if (Math.hypot(a[0]-b[0],a[1]-b[1])<1e-6) return false;
    if (Math.abs(turn(a,b,c))<1e-9 && (a[0]-b[0])*(c[0]-b[0])+(a[1]-b[1])*(c[1]-b[1])>0) return false;
    for (let j=i+2;j<n;j++) {
      if (i===0 && j===n-1) continue;
      const c=points[j],d=points[(j+1)%n];
      if ([0,1].some(k=>Math.max(a[k],b[k])<Math.min(c[k],d[k]) || Math.max(c[k],d[k])<Math.min(a[k],b[k]))) continue;
      if (turn(a,b,c)*turn(a,b,d)<=0 && turn(c,d,a)*turn(c,d,b)<=0) return false;
    }
  }
  return Math.abs(area)>1e-6;
}

// The extrusion renderer accepts simple rings. A lot completely surrounding
// a reserved island is split along a line through the interior of that hole.
export function freeFootprints(lot:Ring,reserved:Ring[]):Ring[] {
  const simple:Ring[]=[];
  function split(poly:Ring[]) {
    if (poly.length===1) {simple.push(poly[0].slice(0,-1));return;}
    const hole=poly[1].slice(0,-1), tri=earcut(hole.flat());
    const x=(hole[tri[0]][0]+hole[tri[1]][0]+hole[tri[2]][0])/3;
    const xs=poly[0].map(p=>p[0]),ys=poly[0].map(p=>p[1]);
    const y0=Math.min(...ys)-1,y1=Math.max(...ys)+1;
    for (const [l,r] of [[Math.min(...xs)-1,x],[x,Math.max(...xs)+1]]) {
      const box:Ring=[[l,y0],[r,y0],[r,y1],[l,y1]];
      for (const piece of polygonClipping.intersection(poly,[box])) split(piece);
    }
  }
  for (const poly of polygonClipping.difference([lot],...reserved.map(r=>[r]))) split(poly);
  return simple;
}

// Sweep a disk along the actual perimeter, including re-entrant pen corners.
export function streetEnvelope(ring:Ring, width:number):Ring[] {
  const pieces:Ring[]=[ring];
  ring.forEach(([x,y],i)=>{
    const [u,v]=ring[(i+1)%ring.length],length=Math.hypot(u-x,v-y);
    if (!length) return;
    const nx=(v-y)*width/length,ny=(x-u)*width/length;
    pieces.push([[x+nx,y+ny],[u+nx,v+ny],[u-nx,v-ny],[x-nx,y-ny]]);
    pieces.push(Array.from({length:16},(_,j)=>[x+width*Math.cos(j*Math.PI/8),y+width*Math.sin(j*Math.PI/8)]));
  });
  // Snap coincident disk/edge endpoints before boolean operations.
  const rings=pieces.map(r=>r.map(([x,y]):Ring[number]=>[Math.round(x*1e7)/1e7,Math.round(y*1e7)/1e7]));
  return polygonClipping.union([rings[0]],...rings.slice(1).map(r=>[r])).map(p=>p[0].slice(0,-1));
}
