import { useState, type Dispatch, type SetStateAction } from "react";
import type { Flow, Icon } from "../lib/iconFlow";

interface Props {
  flow: Flow;
  setFlow: Dispatch<SetStateAction<Flow>>;
  libraryOnly?: boolean;
  typeEditor?: (icon: Icon) => React.ReactNode;
  previewSrc?: (icon:Icon)=>string;
  allEditor?: React.ReactNode;
  pointsMode: boolean;
  active: boolean;
  finish: () => void;
}

export function FlowControls({ flow, setFlow, pointsMode, active, finish, libraryOnly, typeEditor, allEditor, previewSrc }: Props) {
  const [choice, select] = useState("");
  const [error, setError] = useState("");
  const selected = flow.icons.find(icon => icon.id === choice);
  const updateType = (patch: Partial<Icon>) => setFlow(prev => ({ ...prev,
    icons: prev.icons.map(icon => icon.id === selected?.id ? { ...icon, ...patch } : icon) }));

  function range(key: "size"|"spread"|"density"|"rotation"|"angleSpread"|"wave"|"wavelength", label: string, min:number, max:number, step:number, display:string, disabled=false) {
    return <label className="flow-range">{label}<output>{display}</output>
      <input type="range" min={min} max={max} step={step} value={flow[key]} disabled={disabled}
        onChange={e=>{const value=Number(e.target.value);setFlow(prev=>({...prev,[key]:value}));}}/></label>;
  }

  async function upload(files: File[]) {
    const icons: Icon[] = [], failed: string[] = [];
    for (const file of files) {
      try {
        const source = await file.text();
        const doc = new DOMParser().parseFromString(source, "image/svg+xml");
        if (doc.documentElement.localName !== "svg" || doc.querySelector("parsererror")) throw Error();
        icons.push({ id: crypto.randomUUID(), name: file.name, scale: 1, orient: false, offset: 0,
          src: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(source) });
      } catch { failed.push(file.name); }
    }
    setError(failed.length ? "Не удалось прочитать SVG: " + failed.join(", ") : "");
    if (icons.length) {
      setFlow(prev => ({ ...prev, icons: [...prev.icons, ...icons] }));
      select(icons[0].id);
    }
  }

  return <section className="flow-controls">
    <h4>{libraryOnly ? "Иконки и размер" : "Поток иконок"}</h4>
    {!libraryOnly && <p>{pointsMode ? "Ставьте точки по ходу потока. Их можно размещать за границами поля." : "Проведите кистью по сцене, чтобы нарисовать поток."}</p>}
    {pointsMode && <button disabled={!active} onClick={finish}>Завершить траекторию</button>}
    <label>Добавить SVG <input type="file" accept=".svg,image/svg+xml" multiple onChange={e => {
      const files = Array.from(e.target.files ?? []); e.target.value = ""; void upload(files);
    }} /></label>
    {error && <p role="alert">{error}</p>}
    {range("density","Плотность композиции",0,200,1,flow.density+"%")}
    <div className="flow-icons"><button aria-pressed={!selected} onClick={()=>select("")}>Все иконки</button>{flow.icons.map(icon => <button key={icon.id} title={icon.name}
      aria-label={icon.name} aria-pressed={icon === selected} onClick={() => select(icon.id)}>
      <img src={previewSrc?.(icon) ?? icon.src} alt="" /></button>)}</div>
    {!selected && <fieldset><legend>Вся композиция</legend>
      {allEditor}
      {libraryOnly && range("size","Размер элементов",4,64,.14,(flow.size/14).toFixed(2)+"×")}
      <label><input type="checkbox" checked={flow.randomSize} onChange={()=>setFlow(p=>({...p,randomSize:!p.randomSize}))}/> Разброс размера</label>
      {range("spread","Амплитуда размера",0,1,.01,"±"+Math.round(flow.spread*75)+"%",!flow.randomSize)}
      {range("rotation","Угол поворота",-180,180,1,flow.rotation+"°")}
      <label><input type="checkbox" checked={flow.randomAngle} onChange={()=>setFlow(p=>({...p,randomAngle:!p.randomAngle}))}/> Разброс угла</label>
      {range("angleSpread","Амплитуда угла",0,180,1,"±"+flow.angleSpread+"°",!flow.randomAngle)}
      {!libraryOnly && <>
        {range("wave","Выраженность волны",0,1,.01,Math.round(flow.wave*100)+"%")}
        {range("wavelength","Длина волны",24,400,1,flow.wavelength+"")}
      </>}
    </fieldset>}
    {selected && <fieldset><legend>{selected.name}</legend>
      {typeEditor?.(selected)}
      {!libraryOnly && <label className="flow-range">Частота появления
        <output>{(selected.frequency ?? 1).toLocaleString("ru-RU")}×</output>
        <input aria-label="Частота появления" type="range" min="0" max="5" step=".1" value={selected.frequency ?? 1}
          onChange={e=>updateType({frequency:Number(e.target.value)})}/>
        <small>0× скрывает тип. При 2× он выпадает вдвое чаще типа с 1×.</small>
      </label>}
      <label>Размер этого типа · {selected.scale.toFixed(1)}×
        <input type="range" min=".2" max="4" step=".1" value={selected.scale} onChange={e => updateType({ scale: +e.target.value })} /></label>
      {!libraryOnly && <label><input type="checkbox" checked={selected.orient} onChange={e => updateType({ orient: e.target.checked })} /> По ходу потока</label>}
      {!libraryOnly && selected.orient && <label>Поворот иконки
        <select value={selected.offset} onChange={e => updateType({ offset: +e.target.value })}>
          {[0, 90, 180, -90].map(a => <option key={a} value={a}>{a}°</option>)}</select></label>}
      <button onClick={() => setFlow(prev => ({ ...prev, icons: prev.icons.filter(i => i.id !== selected.id) }))}>Удалить тип</button>
    </fieldset>}
    {!libraryOnly && <button disabled={!flow.strokes.length} onClick={() => {
      finish(); setFlow(prev => ({ ...prev, strokes: prev.strokes.slice(0, -1) }));
    }}>Удалить последнюю траекторию</button>}
  </section>;
}
