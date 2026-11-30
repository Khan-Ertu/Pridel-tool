import type { Dispatch, SetStateAction } from "react";
import type { Flow, Icon } from "../lib/iconFlow";
import { HexColorInput } from "./HexColorInput";

export function cityVariantId(id:string,color:string) {
  return "atom-"+id+(color ? "-"+color.slice(1) : "");
}

export function CityInkControls({flow,setFlow,icon}:{
  flow:Flow; setFlow:Dispatch<SetStateAction<Flow>>; icon?:Icon;
}) {
  const palette = flow.palette ?? [];
  if (icon) {
    const override=flow.typeColors?.[icon.id];
    return <div className="type-ink"><div>Цвет этого типа <HexColorInput label="Цвет этого типа"
      value={override ?? palette[0] ?? "#171817"} onChange={color=>setFlow(f=>({...f,typeColors:{...f.typeColors,[icon.id]:color}}))}/></div>
      <button disabled={!override} onClick={()=>setFlow(f=>{
        const colors={...f.typeColors}; delete colors[icon.id]; return {...f,typeColors:colors};
      })}>Сбросить цвет типа</button></div>;
  }
  return <div className="ink-palette"><h4>Палитра всех иконок</h4>
    <div className="house-swatches">{palette.map((color,i)=><div key={i} className="house-swatch">
      <HexColorInput label={`Цвет потока ${i+1}`} value={color} onChange={value=>setFlow(f=>({...f,palette:f.palette?.map((c,j)=>i===j?value:c)}))}/>
      <button aria-label={`Удалить цвет потока ${i+1}`} onClick={()=>setFlow(f=>({...f,palette:f.palette?.filter((_,j)=>i!==j)}))}>×</button>
    </div>)}</div>
    <button onClick={()=>setFlow(f=>({...f,palette:[...(f.palette??[]),f.palette?.length?"#AB9DDB":"#171817"]}))}>Добавить цвет потока</button>
    {Object.keys(flow.typeColors??{}).length>0 && <button onClick={()=>setFlow(f=>({...f,typeColors:{}}))}>Общая палитра для всех типов</button>}
    {palette.length>0 && <button onClick={()=>setFlow(f=>({...f,palette:[],typeColors:{}}))}>Вернуть цвета SVG</button>}
  </div>;
}
