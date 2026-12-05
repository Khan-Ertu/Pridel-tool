export type MeshPoint={x:number;y:number};
const steps=4;
const nodes:MeshPoint[]=Array.from({length:(steps+1)**2},(_,i)=>({x:i%(steps+1)/steps-.5,y:Math.floor(i/(steps+1))/steps-.5}));
export const stickerNodes:ReadonlyArray<MeshPoint>=nodes;
export const triangles:number[][]=[];
for (let row=0;row<steps;row++) for (let col=0;col<steps;col++) {
  const a=row*(steps+1)+col,b=a+1,d=a+steps+1,c=d+1;
  triangles.push([a,b,c],[a,c,d]);
}

export const movablePin=(i:number)=>Math.abs(nodes[i].x)<.5 && Math.abs(nodes[i].y)<.5;
export function validPins(p:MeshPoint[]) {
  if (!Array.isArray(p) || p.length!==nodes.length || !p.every((v,i)=>v && Number.isFinite(v.x) && Number.isFinite(v.y) &&
    (movablePin(i) ? Math.abs(v.x)<.5 && Math.abs(v.y)<.5 : v.x===nodes[i].x && v.y===nodes[i].y))) return false;
  return triangles.every(([i,j,k])=>{
    const a=p[i],b=p[j],c=p[k];return (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x)>.0001;
  });
}
export function warped(x:number,y:number,t:number):MeshPoint {
  const w=1+2*t*y;
  return {x:x*(1-t*t)/w,y:(y+t/2)/w};
}
export function unwarp(p:MeshPoint,t:number):MeshPoint {
  const y=(p.y-t/2)/(1-2*t*p.y);
  return {x:p.x*(1+2*t*y)/(1-t*t),y};
}

// Positive triangle areas plus a fixed boundary give a one-to-one deformation.
// Clamp at the first contact rather than letting an inverted cell repeat ink.
export function movePin(original:ReadonlyArray<MeshPoint>,index:number,target:MeshPoint) {
  const next=original.slice(),start=original[index];
  let low=0,high=1;
  for (let i=0;i<16;i++) {
    const t=i===0 ? 1 : (low+high)/2;
    next[index]={x:start.x+(target.x-start.x)*t,y:start.y+(target.y-start.y)*t};
    if (validPins(next)) {low=t;if (t===1) return next;} else high=t;
  }
  next[index]={x:start.x+(target.x-start.x)*low,y:start.y+(target.y-start.y)*low};
  return next;
}
