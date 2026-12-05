import { project } from "./iso";
import { artTransform, type Graphic, type Surface } from "./surfaceGraphics";
import { warped } from "./stickerMesh";

type V=[number,number,number];
type Point={x:number;y:number};
export type Axis="x"|"y"|"z";

export function initialPose(g:Graphic):NonNullable<Graphic["pose"]> {
  for (const binding of g.bindings) for (const patch of binding.patches??[]) {
    const p=new DOMMatrix(patch.chart).inverse().transformPoint({x:g.x,y:g.y});
    if (patch.polygon.every(([x,y],i)=>{
      const [u,v]=patch.polygon[(i+1)%patch.polygon.length];
      return (u-x)*(p.y-y)-(v-y)*(p.x-x)>=-1e-8;
    })) return {x:0,y:0,z:0,face:binding.face,chart:patch.chart};
  }
  const b=g.bindings.find(b=>b.face===g.anchor)!;
  return {x:0,y:0,z:0,face:b.face,chart:b.chart};
}

export function rotateWorld(v:V,angles:{x:number;y:number;z:number}):V {
  const [a,b,c]=[angles.x,angles.y,angles.z].map(n=>n*Math.PI/180);
  const x=v[0],y=v[1]*Math.cos(a)-v[2]*Math.sin(a),z=v[1]*Math.sin(a)+v[2]*Math.cos(a);
  const u=x*Math.cos(b)+z*Math.sin(b);
  return [u*Math.cos(c)-y*Math.sin(c),u*Math.sin(c)+y*Math.cos(c),-x*Math.sin(b)+z*Math.cos(b)];
}

// A scene ring turns about a fixed world axis, even after the other two
// rings have been used. Compose rotations before recovering the slider angles.
export function turnOnAxis(start:{x:number;y:number;z:number},axis:Axis,degrees:number) {
  const delta={x:0,y:0,z:0,[axis]:degrees};
  const column=(v:V)=>rotateWorld(rotateWorld(v,start),delta);
  const u=column([1,0,0]),v=column([0,1,0]),w=column([0,0,1]);
  const y=Math.asin(Math.max(-1,Math.min(1,-u[2]))),singular=Math.abs(Math.cos(y))<1e-8;
  const deg=(rad:number)=>rad*180/Math.PI;
  return {x:singular?0:deg(Math.atan2(v[2],w[2])),y:deg(y),
    z:deg(singular?Math.atan2(-v[0],v[1]):Math.atan2(u[1],u[0]))};
}

export function posedSticker(g:Graphic,face:Surface,angle:number,tilt:number) {
  const pose=g.pose!;
  const local=new DOMMatrix(pose.chart).inverse();
  let world=(p:Point):V=>[p.x,p.y,0];
  if (face.part!=="ground") {
    const basis=new DOMMatrix(face.chart).inverse();
    const points=face.uv.map(p=>basis.transformPoint(p)),[a,b]=points;
    let k=2,det=0;
    for(let i=2;i<points.length;i++){
      const c=points[i],d=(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
      if(Math.abs(d)>Math.abs(det)){det=d;k=i;}
    }
    const c=points[k],tri=new DOMMatrix([b.x-a.x,b.y-a.y,c.x-a.x,c.y-a.y,a.x,a.y]).inverse();
    const [o,u,v]=[0,1,k].map(i=>face.vertices[i].world);
    world=p=>{
      const q=tri.transformPoint(p);
      return o.map((n,j)=>n+q.x*(u[j]-n)+q.y*(v[j]-n)) as V;
    };
  }
  const pivot=world(local.transformPoint({x:g.x,y:g.y}));
  function at(p:Point) {
    const source=world(local.transformPoint(p));
    const offset=rotateWorld(source.map((v,k)=>v-pivot[k]) as V,pose);
    const xyz=pivot.map((v,k)=>v+offset[k]) as V;
    return {...project(...xyz,angle,tilt),world:xyz};
  }
  const o=at({x:g.x,y:g.y}),u=at({x:g.x+1,y:g.y}),v=at({x:g.x,y:g.y+1});
  const chart=new DOMMatrix([u.x-o.x,u.y-o.y,v.x-o.x,v.y-o.y,o.x,o.y]).translate(-g.x,-g.y);
  const art=artTransform(g);
  const vertices=[[-.5,-.5],[.5,-.5],[.5,.5],[-.5,.5]].map(([x,y])=>at(art.transformPoint(warped(x,y,g.taper))));
  const plane:Surface={key:g.id,house:g.id,part:"roof",visible:true,vertices,uv:[],chart:[1,0,0,1,0,0],screen:[chart.a,chart.b,chart.c,chart.d,chart.e,chart.f]};
  // Recover the heading of the rotated baseline in the support plane.
  const p1=at(art.transformPoint({x:1,y:0})).world;
  const vx=world(local.transformPoint({x:g.x+1,y:g.y})).map((n,k)=>n-pivot[k]);
  const vy=world(local.transformPoint({x:g.x,y:g.y+1})).map((n,k)=>n-pivot[k]);
  const direction=p1.map((n,k)=>n-pivot[k]),dot=(a:number[],b:number[])=>a.reduce((s,n,i)=>s+n*b[i],0);
  const xx=dot(vx,vx),yy=dot(vy,vy),xy=dot(vx,vy),dx=dot(direction,vx),dy=dot(direction,vy);
  const ax=dx*yy-dy*xy,ay=dy*xx-dx*xy;
  return {pivot,chart,plane,heading:Math.hypot(ax,ay)>1e-12 ? Math.atan2(ay,ax)*180/Math.PI : g.rotation};
}
