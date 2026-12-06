import { useMemo, useRef } from "react";
import { project } from "../lib/iso";
import { visibleSticker } from "../lib/houseVisibility";
import { artTransform, svgMatrix, type Graphic, type Surface } from "../lib/surfaceGraphics";
import { initialPose, posedSticker, turnOnAxis, type Axis } from "../lib/stickerPose";
import { MeshOverlay, type StartGrip } from "./SurfaceGraphics";

const axes:Axis[]=["x","y","z"];
const colors={x:"#c44442",y:"#38814a",z:"#356ac7"};
type Angles=Record<Axis,number>;
function Rings({pivot,angle,tilt,zoom,g,edit,begin}:{pivot:[number,number,number];zoom:number;angle:number;tilt:number;g:Graphic;
  edit:(id:string,angles:Angles)=>void;begin:()=>void}) {
  const drag=useRef<{axis:Axis;initial:Angles;x:number;y:number;dx:number;dy:number}|null>(null);
  return <g data-editor-only="" data-rotation-rings="" fill="none">
    {axes.map((axis,i)=>{
      const points=Array.from({length:96},(_,k)=>{
        const t=k*Math.PI/48,p:[number,number,number]=[...pivot];
        p[(i+1)%3]+=1.7/zoom*Math.cos(t);p[(i+2)%3]+=1.7/zoom*Math.sin(t);
        return project(...p,angle,tilt);
      });
      const d="M"+points.map(p=>p.x+","+p.y).join("L")+"Z";
      return <g key={axis}><path vectorEffect="non-scaling-stroke" d={d} stroke={colors[axis]} strokeWidth={2} pointerEvents="none"/>
        <path vectorEffect="non-scaling-stroke" d={d} stroke="transparent" strokeWidth={9} pointerEvents="stroke" style={{cursor:"grab"}} data-axis={axis}
          onPointerDown={e=>{
            if(e.button!==0) return;
            const m=e.currentTarget.getScreenCTM();if(!m)return;
            const screen=points.map(p=>new DOMPoint(p.x,p.y).matrixTransform(m));
            const dist=(k:number)=>Math.hypot(screen[k].x-e.clientX,screen[k].y-e.clientY);
            const k=screen.reduce((best,_,j)=>dist(j)<dist(best)?j:best,0);
            const a=screen[(k+95)%96],b=screen[(k+1)%96],dx=b.x-a.x,dy=b.y-a.y,n=dx*dx+dy*dy;
            drag.current={axis,initial:g.pose!,x:e.clientX,y:e.clientY,dx:n>.1?7.5*dx/n:1,dy:n>.1?7.5*dy/n:0};
            begin();e.stopPropagation();e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={e=>{const s=drag.current;if(!s || s.axis!==axis)return;
            e.stopPropagation();edit(g.id,turnOnAxis(s.initial,axis,(e.clientX-s.x)*s.dx+(e.clientY-s.y)*s.dy));}}
          onPointerUp={e=>{if(drag.current)e.stopPropagation();drag.current=null;}}
          onLostPointerCapture={()=>{drag.current=null}}><title>Поворот {axis.toUpperCase()}</title></path></g>;
    })}
  </g>;
}

export function SpatialArtwork({graphics,scene,angle,tilt,zoom,selected,showMesh,start,edit,begin}:{graphics:Graphic[];scene:Surface[];
  angle:number;tilt:number;zoom:number;selected?:string;showMesh:boolean;start?:StartGrip;edit:(id:string,angles:Angles)=>void;begin:()=>void}) {
  const layers=useMemo(()=>graphics.flatMap(g=>{
    if(!g.pose) return [];
    const face=scene.find(f=>f.key===g.pose!.face);
    if(!face)return [];
    const model=posedSticker(g,face,angle,tilt),rings=visibleSticker(model.plane,scene);
    return [{g,...model,rings,depth:project(...model.pivot,angle,tilt).depth}];
  }).sort((a,b)=>a.depth-b.depth),[graphics,scene,angle,tilt]);
  const flat=graphics.find(g=>g.id===selected);
  const preview=flat && {...flat,pose:flat.pose??initialPose(flat)};
  const support=preview && scene.find(f=>f.key===preview.pose.face);
  return <>{layers.map(({g,chart,rings})=><g key={g.id} data-spatial-art={g.id}>
    {rings.length>0 && <><clipPath id={"pose-"+g.id}><path data-art-bounds="" d={rings.map(r=>"M"+r.join("L")+"Z").join(" ")} clipRule="nonzero"/></clipPath>
      <g clipPath={"url(#pose-"+g.id+")"} pointerEvents={start?"visiblePainted":"none"}
        onPointerDown={start?e=>start(e,g,chart,"move"):undefined}>
        <use href={"#print-"+g.id} transform={svgMatrix(chart.multiply(artTransform(g)))}/>
        {showMesh && selected===g.id && start && <MeshOverlay graphic={g} chart={chart} start={start}/>}
      </g></>}
  </g>)}{preview && support && <Rings g={preview} pivot={posedSticker(preview,support,angle,tilt).pivot}
    {...{angle,tilt,zoom,edit,begin}}/>}</>;
}
