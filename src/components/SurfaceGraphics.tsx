import { stickerNodes, movablePin, warped, triangles } from "../lib/stickerMesh";
import { createSurfaceAtlas } from "../lib/surfaceAtlas";
import { useId, useState } from "react";
import { initialPose } from "../lib/stickerPose";
import { clipToContact } from "../lib/drapeSheet";
import {
  artTransform, chartToScreen, coordinates, svgMatrix, type Artwork, type Graphic,
  type MappingMode, type Surface
} from "../lib/surfaceGraphics";

export const modes: Record<MappingMode, string> = { wrap: "Огибание плоскостей", anamorphic: "Анаморфоза" };
export const stickerMode = (g:Graphic):MappingMode => g.mode==="decal" ? (g.scope==="city" ? "anamorphic" : "wrap") : g.mode;
export const stickerCity = (g:Graphic) => g.scope==="city" || (!g.scope && g.mode==="anamorphic");
export type Grip = "move" | "scale" | "rotate" | number;
export type StartGrip = (e: React.PointerEvent, graphic: Graphic, chart: DOMMatrix, grip: Grip) => void;
type Point = { x: number; y: number };

function meshVertices(g:Graphic) {
  return (g.pins??stickerNodes).map(p=>warped(p.x,p.y,g.taper));
}

function warpedTiles(g:Graphic) {
  const dst=meshVertices(g);
  const frame=([o,a,b]:Point[])=>new DOMMatrix([a.x-o.x,a.y-o.y,b.x-o.x,b.y-o.y,o.x,o.y]);
  return triangles.map((indices,i)=>{
    const source=indices.map(k=>stickerNodes[k]);
    const transform=frame(indices.map(k=>dst[k])).multiply(frame(source).inverse());
    const id="tile-"+g.id+"-"+i;
    return <g key={id} transform={svgMatrix(transform)}>
      <clipPath id={id}><polygon points={source.map(p=>p.x+","+p.y).join(" ")}/></clipPath>
      <use href={"#source-"+g.id} clipPath={"url(#"+id+")"}/>
    </g>;
  });
}

export function MeshOverlay({graphic:g,chart,start}:{graphic:Graphic;chart:DOMMatrix;start:StartGrip}) {
  const transform=chart.multiply(artTransform(g));
  const points=meshVertices(g).map(p=>transform.transformPoint(p));
  const lines=triangles.map(t=>"M"+t.map(i=>points[i].x+","+points[i].y).join("L")+"Z").join(" ");
  return <g data-editor-only="" data-sticker-mesh={g.id}>
    <path d={lines} fill="none" stroke="#3153b6" strokeWidth={1} vectorEffect="non-scaling-stroke" pointerEvents="none"/>
    {points.map((p,i)=>movablePin(i) && <circle key={i} data-pin={i} cx={p.x} cy={p.y} r={4}
      fill="white" stroke="#3153b6" style={{cursor:"move"}} onPointerDown={e=>start(e,g,chart,i)}>
      <title>Тянуть узел сетки</title></circle>)}
  </g>;
}

export function ArtworkDefs({ graphics }: { graphics: Graphic[] }) {
  return <defs>{graphics.map(g => <g key={g.id}>
    <image id={"source-" + g.id} x={-.5} y={-.5} width={1} height={1} href={g.art.src} preserveAspectRatio="none" />
    <g id={"print-" + g.id}>{g.taper || g.pins ? warpedTiles(g) : <use href={"#source-" + g.id} />}</g>
  </g>)}</defs>;
}

// Adjacent SVG clips are antialiased independently. Give the earlier patch
// a one-pixel underprint only along its internal edges. The outer face clip
// still owns the silhouette. Use the same vector geometry in exported PDFs.
function seamUnderprint(poly:number[][],later:{polygon:number[][]}[],screen:DOMMatrix) {
  const strips:string[]=[];
  for (let i=0;i<poly.length;i++) {
    const a=poly[i],b=poly[(i+1)%poly.length];
    const ux=b[0]-a[0],uy=b[1]-a[1],norm=ux*ux+uy*uy;
    if(norm<1e-16)continue;
    const p=screen.transformPoint({x:a[0],y:a[1]}),q=screen.transformPoint({x:b[0],y:b[1]});
    const dx=q.x-p.x,dy=q.y-p.y,length=Math.hypot(dx,dy);
    if (length<.001) continue;
    const x=-dy/length,y=dx/length;
    const parallel=(v:number[])=>Math.abs(ux*(v[1]-a[1])-uy*(v[0]-a[0]))<1e-8*Math.sqrt(norm);
    const along=(v:number[])=>((v[0]-a[0])*ux+(v[1]-a[1])*uy)/norm;
    for (const {polygon} of later) for(let j=0;j<polygon.length;j++) {
      const c=polygon[j],d=polygon[(j+1)%polygon.length];
      if(!parallel(c) || !parallel(d))continue;
      const lo=Math.max(0,along(d)),hi=Math.min(1,along(c));
      if(hi-lo<1e-8)continue;
      const l=p.x+lo*dx,t=p.y+lo*dy,r=p.x+hi*dx,v=p.y+hi*dy;
      strips.push([[l+x,t+y],[l-x,t-y],[r-x,v-y],[r+x,v+y]].join(" "));
    }
  }
  return strips;
}

export function SurfacePrint({ face, graphics, start, meshId, frameId }: { face: Surface; graphics: Graphic[]; meshId?:string; frameId?:string; start?: StartGrip }) {
  const faceClip = useId();
  const targets = graphics.flatMap(g => {
    if(g.pose)return [];
    const index = g.bindings.findIndex(b => b.face === face.key);
    return index < 0 || (g.reach!==undefined && index>=g.reach) ? [] : [{ g, binding: g.bindings[index], index }];
  });
  if (!targets.length) return null;
  return <g clipPath={face.part==="ground" ? undefined : "url(#" + faceClip + ")"}>
    <clipPath id={faceClip}><polygon points={face.vertices.map(p => p.x + "," + p.y).join(" ")} /></clipPath>
    {targets.flatMap(({ g, binding, index }) => (binding.patches ?? [{chart:binding.chart,polygon:undefined}]).map((patch,k) => {
      const id = "print-clip-" + g.id + "-" + index+"-"+k;
      if (patch.polygon) {
        const toArt=artTransform(g).inverse().multiply(new DOMMatrix(patch.chart));
        const pts=patch.polygon.map(([x,y])=>toArt.transformPoint({x,y}));
        const extent=(1+Math.abs(g.taper))/2;
        if (pts.every(p=>p.x< -extent) || pts.every(p=>p.x>extent) ||
            pts.every(p=>p.y<-.5) || pts.every(p=>p.y>.5)) return null;
      }
      const region=patch.polygon ? "M"+patch.polygon.join("L")+"Z" : binding.region;
      const chart = chartToScreen(face, {...binding,chart:patch.chart});
      const transform=chart.multiply(artTransform(g));
      const print=<><use href={"#print-"+g.id} transform={svgMatrix(transform)}/>
        {meshId===g.id && start && <MeshOverlay graphic={g} chart={chart} start={start}/>}
        {frameId===g.id && start && stickerMode(g)==="wrap" && <GraphicGizmo graphic={g} face={face} start={start} override={chart}/>}</>;
      let groundPath:string|undefined;
      if (face.part==="ground") {
        const local=new DOMMatrix(face.screen).inverse().multiply(transform);
        const quad=[[-.5,-.5],[.5,-.5],[.5,.5],[-.5,.5]].map(([x,y]):[number,number]=>{
          const p=coordinates(local,warped(x,y,g.taper)); return [p.x,p.y];
        });
        const claim=createSurfaceAtlas();
        if (binding.groundCuts?.length) claim(binding.groundCuts.map(r=>[r]));
        const contact=patch.polygon ? clipToContact(quad,patch.polygon) : quad;
        if(!contact.length)return null;
        const free=claim([[contact]]) ?? [contact];
        if (!free.length) return null;
        const screen=new DOMMatrix(face.screen);
        groundPath=free.map(ring=>"M"+ring.map(([x,y])=>{const p=screen.transformPoint({x,y});return p.x+","+p.y;}).join("L")+"Z").join(" ");
      }
      return <g key={id} data-graphic={g.id} clipPath={region ? "url(#" + id + ")" : undefined}
        pointerEvents={start ? "visiblePainted" : "none"}
        onPointerDown={start ? e => start(e, g, chart, "move") : undefined}>
        {region && <clipPath id={id}>
          <path d={region} clipRule="evenodd" transform={svgMatrix(new DOMMatrix(face.screen))} />
          {patch.polygon && seamUnderprint(patch.polygon,binding.patches!.slice(k+1),new DOMMatrix(face.screen))
            .map((points,i)=><polygon key={i} points={points}/>)}
        </clipPath>}
        {groundPath && <clipPath id={id+"-ground"}><path data-ground-bounds="" d={groundPath} clipRule="evenodd"/></clipPath>}
        {groundPath ? <g clipPath={"url(#"+id+"-ground)"}>{print}</g> : print}
      </g>;
    }))}</g>;
}

export function GraphicGizmo({ graphic: g, face, start, override }: { graphic: Graphic; face: Surface; start: StartGrip; override?:DOMMatrix }) {
  const binding = g.bindings.find(b => b.face === face.key)!;
  const chart = override ?? chartToScreen(face, binding), m = chart.multiply(artTransform(g));
  const frame = [[-.5, -.5], [.5, -.5], [.5, .5], [-.5, .5]].map(([x, y]) => coordinates(m, warped(x, y, g.taper)));
  const center = coordinates(chart, { x: g.x, y: g.y });
  const top = coordinates(m, { x: 0, y: -.5 });
  const length = Math.hypot(top.x - center.x, top.y - center.y) || 1;
  const turn = { x: top.x + 18 * (top.x - center.x) / length, y: top.y + 18 * (top.y - center.y) / length };
  const grips: [Grip, Point, string][] = [["move", center, "Переместить"], ["scale", frame[2], "Масштабировать"], ["rotate", turn, "Вращать"]];
  return <g data-editor-only="" data-gizmo="" stroke="#3153b6" fill="white">
    <polygon points={frame.map(p => p.x + "," + p.y).join(" ")} fill="none" strokeDasharray="5 3" pointerEvents="none" />
    <path d={`M${top.x},${top.y}L${turn.x},${turn.y}`} pointerEvents="none" />
    {grips.map(([kind, p, label]) => <circle key={kind} data-grip={kind} cx={p.x} cy={p.y} r={6}
      style={{ cursor: kind === "scale" ? "nwse-resize" : kind === "rotate" ? "grab" : "move" }}
      onPointerDown={e => start(e, g, chart, kind)}><title>{label}</title></circle>)}
  </g>;
}

export function GraphicPanel({ placementAngles,setPlacementAngles,lay,showMesh,setShowMesh,mode, setMode, cityScope, setCityScope, includeGround, setIncludeGround, applyCity, reproject, pending, choose, upload, error, graphics, selected, select, edit, remove, restore, undoStart, hasHouses }: {
  placementAngles:Record<"x"|"y"|"z",number>; setPlacementAngles:(angles:Record<"x"|"y"|"z",number>)=>void;
  lay:()=>void;
  showMesh:boolean; setShowMesh:(on:boolean)=>void;
  includeGround:boolean; setIncludeGround:(on:boolean)=>void; reproject:()=>void; hasHouses: boolean;
  cityScope: boolean; setCityScope: (city: boolean) => void; applyCity: (art: Artwork) => void;
  mode: MappingMode; setMode: (m: MappingMode) => void; pending: Artwork | null; choose: (art: Artwork | null) => void;
  upload: (file: File) => void; error: string; graphics: Graphic[]; selected?: Graphic; select: (id: string) => void;
  edit: (patch: Partial<Graphic>) => void; remove: () => void; restore: () => void; undoStart: () => void;
}) {
  const [text, setText] = useState("");
  function useText() {
    const content = text.trim(); if (!content) return;
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.font = "bold 100px Arial";
    const width = Math.ceil(ctx.measureText(content).width) + 16;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 " + width + " 132");
    const label = document.createElementNS(svg.namespaceURI, "text");
    label.setAttribute("x", "8"); label.setAttribute("y", "100"); label.setAttribute("fill", "#191b1a");
    label.setAttribute("font-family", "Arial,sans-serif"); label.setAttribute("font-size", "100"); label.setAttribute("font-weight", "bold");
    label.textContent = content; svg.append(label);
    choose({ name: content, aspect: width / 132, src: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg)) });
  }
  const angles=pending?placementAngles:selected?.pose;
  return <section className="flow-controls surface-panel"><h4>Графика на зданиях</h4>
    {(pending || selected) && <fieldset><legend>{pending?.name??selected?.art.name}</legend>
      <h4>Вращение в пространстве</h4>
      <p>Поверните лист кольцами на сцене или задайте углы. Затем уложите его на поверхность.</p>
      {(["x","y","z"] as const).map(axis=><label key={axis} className="flow-range">Ось {axis.toUpperCase()} <output>{Math.round(angles?.[axis]??0)}°</output>
        <input aria-label={"Поворот "+axis.toUpperCase()} type="range" min="-180" max="180" step="1" value={angles?.[axis]??0}
          onPointerDown={undoStart} onKeyDown={e=>{if(!e.repeat)undoStart()}}
          onChange={e=>{const value=Number(e.target.value);
            if(pending)setPlacementAngles({...placementAngles,[axis]:value});
            else if(selected)edit({pose:{...(selected.pose??initialPose(selected)),[axis]:value}});}}/></label>)}
      {selected && !pending && <button onClick={()=>{undoStart();if(selected.pose)lay();else edit({pose:initialPose(selected)})}}>
        {selected.pose?"Уложить на поверхность":"Свободное вращение"}</button>}
    </fieldset>}
    <label>Способ проекции наклейки<select value={mode} onChange={e => setMode(e.target.value as MappingMode)}>
      {Object.entries(modes).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label>
    <p>{mode==="wrap" ? "Рисунок переходит через рёбра между стенами и крышей." :
      "С этого ракурса фрагменты на видимых поверхностях складываются в одно изображение."}</p>
    <label>Область наклейки<select value={cityScope ? "city" : "house"} onChange={e=>setCityScope(e.target.value==="city")}>
      <option value="house">Один дом</option><option value="city">Весь город</option></select></label>
    <label><input type="checkbox" checked={includeGround} onChange={e=>setIncludeGround(e.target.checked)}/> Проецировать также на землю</label>
    <label>Загрузить изображение<input type="file" accept=".svg,.png,.jpg,.jpeg,.webp,image/svg+xml,image/png,image/jpeg,image/webp" onChange={e => {
      const file = e.target.files?.[0]; e.target.value = ""; if (file) upload(file);
    }} /></label>
    <form onSubmit={e => { e.preventDefault(); useText() }}><input aria-label="Надпись" placeholder="Введите надпись" value={text} onChange={e => setText(e.target.value)} />
      <button disabled={!text.trim()}>Разместить текст</button></form>
    <p role="status">{pending ? cityScope ? "Выберите ракурс и разместите наклейку на городе." :
      (includeGround?"Нажмите на землю, стену или крышу":"Нажмите на стену или крышу")+" для размещения «"+pending.name+"»." : "Перетащите SVG, PNG, JPEG или WebP на сцену."}</p>
    {pending && cityScope && <button disabled={!hasHouses && !includeGround} onClick={()=>applyCity(pending)}>Спроецировать на весь город</button>}
    {pending && <button onClick={() => choose(null)}>Отменить размещение</button>}
    {error && <p role="alert">{error}</p>}
    {!!graphics.length && <label>Размещённая графика<select value={selected?.id ?? ""} onChange={e => select(e.target.value)}>
      <option value="" disabled>Выберите объект</option>
      {graphics.map((g, i) => <option key={g.id} value={g.id}>{i + 1}. {g.art.name} · {stickerCity(g) ? "Весь город" : "Один дом"} · {modes[stickerMode(g)]}</option>)}</select></label>}
    {selected && !pending && <fieldset><legend>{modes[stickerMode(selected)]}</legend>
      {stickerMode(selected)==="wrap" && <label className="flow-range">Охват поверхностей
        <output>{Math.min(selected.reach??Infinity,selected.bindings.length)} / {selected.bindings.length}</output>
        <input type="range" min={1} max={selected.bindings.length} step={1} value={Math.min(selected.reach??Infinity,selected.bindings.length)}
          onPointerDown={undoStart} onKeyDown={e=>{if(!e.repeat)undoStart()}}
          onChange={e=>{const n=Number(e.target.value);edit({reach:n===selected.bindings.length?undefined:n})}}/>
      </label>}
      <label><input type="checkbox" checked={showMesh} onChange={e=>setShowMesh(e.target.checked)}/> Сетка деформации</label>
      {showMesh && <p>Тяните внутренние узлы, чтобы изменить рисунок на поверхности.</p>}
      {showMesh && selected.pins && <button onClick={()=>{undoStart();edit({pins:undefined})}}>Сбросить сетку</button>}
      {!showMesh && <p>Тяните центр для перемещения, угол для масштаба и верхнюю ручку для поворота.</p>}
      {([["width", "Ширина рисунка", 1, Math.max(1000, selected.width), 1], ["rotation", "Поворот, °", -180, 180, 1],
      ["taper", "Перспективное сужение", -.85, .85, .01]] as const).map(([key, label, min, max, step]) =>
        <label className="flow-range" key={key}>{label}<output>{Number(selected[key].toFixed(2))}</output>
          <input type="range" min={min} max={max} step={step} value={selected[key]} onPointerDown={undoStart}
            onKeyDown={e => { if (!e.repeat) undoStart() }} onChange={e => edit({ [key]: Number(e.target.value) })} /></label>)}
      <button onClick={reproject}>Применить проекцию к выбранной наклейке</button>
      {(selected.mode === "anamorphic" || selected.scope==="city") && <button onClick={restore}>Вернуться к ракурсу проекции</button>}
      <button onClick={() => choose(selected.art)}>Разместить ещё</button><button onClick={remove}>Удалить графику</button>
    </fieldset>}
  </section>;
}
