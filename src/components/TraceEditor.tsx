import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { Flow } from "../lib/iconFlow";
import { traceImage, type Raster, type TraceSettings } from "../lib/iconTrace";
import { FlowControls } from "./FlowControls";
import { saveSvg } from "../lib/svgExport";

interface Props {
  flow: Flow; setFlow: Dispatch<SetStateAction<Flow>>;
  trace: TraceSettings; setTrace: Dispatch<SetStateAction<TraceSettings>>;
  back: () => void; save: () => void; load: (e: React.ChangeEvent<HTMLInputElement>) => void;
}
export function TraceEditor({ flow, setFlow, trace, setTrace, back, save, load }: Props) {
  const [raster, setRaster] = useState<Raster | null>(null);
  const [error, setError] = useState("");
  const svg = useRef<SVGSVGElement>(null);
  const request = useRef(0);
  const patch = (settings: Partial<TraceSettings>) => setTrace(prev => ({ ...prev, ...settings }));
  useEffect(() => {
    let current = true;
    setRaster(null);
    if (!trace.source) return;
    const img = new Image();
    img.onload = () => {
      if (!current) return;
      const ratio = Math.min(1, 1600 / Math.max(img.naturalWidth,img.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio));
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(img,0,0,canvas.width,canvas.height);
      setRaster({ width: img.naturalWidth, height: img.naturalHeight, pixels: ctx.getImageData(0,0,canvas.width,canvas.height) });
      setError("");
    };
    img.onerror = () => { if(current) setError("Не удалось открыть изображение."); };
    img.src = trace.source;
    return () => { current = false; };
  }, [trace.source]);
  const atoms = useMemo(() => raster ? traceImage(raster, trace, flow) : [],
    [raster, trace.threshold, trace.light, trace.edges, trace.excluded, flow]);
  return <main className="trace-editor">
    <aside className="flow-controls">
      <button onClick={back}>← Город и поток</button>
      <h2>Трассировка</h2>
      <label>Исходное изображение<input type="file" accept="image/png,image/jpeg,image/webp" onChange={e => {
        const file=e.target.files?.[0]; if (!file) return;
        const version=++request.current;
        const reader=new FileReader();
        reader.onload=()=>{if(version===request.current) patch({source:String(reader.result)});};
        reader.onerror=()=>setError("Не удалось прочитать файл."); reader.readAsDataURL(file); e.target.value="";
      }}/></label>
      {error && <p role="alert">{error}</p>}
      <label>Участки <select value={trace.light?"light":"dark"} onChange={e=>patch({light:e.target.value==="light"})}>
        <option value="dark">Тёмные</option><option value="light">Светлые</option></select></label>
      <label>Порог изогелии · {trace.threshold}<input type="range" min="0" max="255" value={trace.threshold} onChange={e=>patch({threshold:+e.target.value})}/></label>
      <label><input type="checkbox" checked={trace.edges} onChange={e=>patch({edges:e.target.checked})}/> Только контур</label>
      <label>Подложка · {Math.round(trace.opacity*100)}%<input type="range" min="0" max="1" step=".05" value={trace.opacity} onChange={e=>patch({opacity:+e.target.value})}/></label>
      <fieldset><legend>Набор для трассировки</legend>{flow.icons.map(icon=><label key={icon.id}>
        <input type="checkbox" checked={!trace.excluded.includes(icon.id)} onChange={e=>patch({excluded:e.target.checked?
          trace.excluded.filter(id=>id!==icon.id):[...trace.excluded,icon.id]})}/>{icon.name}</label>)}</fieldset>
      <FlowControls flow={flow} setFlow={setFlow} pointsMode={false} active={false} finish={()=>{}} libraryOnly/>
      <button disabled={!raster} onClick={()=>{
        if (!svg.current) return;
        const copy=svg.current.cloneNode(true) as SVGSVGElement;
        copy.querySelector(".trace-underlay")?.remove(); saveSvg(copy,"pridel-trace.svg");
      }}>Скачать SVG трассировки</button>
      <button onClick={save}>Сохранить проект</button><label>Загрузить проект<input type="file" accept=".json" onChange={load}/></label>
    </aside>
    <section className="trace-paper">{raster ? <>
      <svg ref={svg} width={raster.width} height={raster.height} viewBox={`0 0 ${raster.width} ${raster.height}`}>
        <defs>{flow.icons.map(i=><image key={i.id} id={"trace-"+i.id} href={i.src} x="-.5" y="-.5" width="1" height="1"/>)}</defs>
        {trace.opacity>0 && <image className="trace-underlay" href={trace.source} width={raster.width} height={raster.height} opacity={trace.opacity}/>}
        {atoms.map((a,i)=><use key={i} href={"#trace-"+a.id} transform={`translate(${a.x} ${a.y}) scale(${a.size})`}/>)}
      </svg><small>{raster.width} × {raster.height} px · {atoms.length} иконок</small>
    </>:<p>Загрузите изображение для трассировки.</p>}</section>
  </main>;
}
