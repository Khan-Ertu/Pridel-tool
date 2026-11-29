import { useState, type Dispatch, type SetStateAction } from "react";
import type { Flow, Icon } from "../lib/iconFlow";

interface Props {
  flow: Flow;
  setFlow: Dispatch<SetStateAction<Flow>>;
  libraryOnly?: boolean;
  pointsMode: boolean;
  active: boolean;
  finish: () => void;
}

export function FlowControls({ flow, setFlow, pointsMode, active, finish, libraryOnly }: Props) {
  const [choice, select] = useState("");
  const [error, setError] = useState("");
  const selected = flow.icons.find(icon => icon.id === choice) ?? flow.icons[0];
  const updateType = (patch: Partial<Icon>) => setFlow(prev => ({ ...prev,
    icons: prev.icons.map(icon => icon.id === selected.id ? { ...icon, ...patch } : icon) }));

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
    <div className="flow-icons">{flow.icons.map(icon => <button key={icon.id} title={icon.name}
      aria-label={icon.name} aria-pressed={icon === selected} onClick={() => select(icon.id)}>
      <img src={icon.src} alt="" /></button>)}</div>
    {selected && <fieldset><legend>{selected.name}</legend>
      <label>Размер этого типа · {selected.scale.toFixed(1)}×
        <input type="range" min=".2" max="4" step=".1" value={selected.scale} onChange={e => updateType({ scale: +e.target.value })} /></label>
      <label><input type="checkbox" checked={selected.orient} onChange={e => updateType({ orient: e.target.checked })} /> По ходу потока</label>
      {selected.orient && <label>Поворот иконки
        <select value={selected.offset} onChange={e => updateType({ offset: +e.target.value })}>
          {[0, 90, 180, -90].map(a => <option key={a} value={a}>{a}°</option>)}</select></label>}
      <button onClick={() => setFlow(prev => ({ ...prev, icons: prev.icons.filter(i => i.id !== selected.id) }))}>Удалить тип</button>
    </fieldset>}
    {([{ key: "density", label: "Плотность", min: 0, max: 200, step: 5, unit: "%" },
       { key: "size", label: "Размер", min: 4, max: 64, step: 1, unit: "" },
       { key: "spread", label: "Разброс размера", min: 0, max: 1, step: .05, unit: "" }] as const).map(s =>
      <label key={s.key}>{s.label} · {flow[s.key]}{s.unit}
        <input type="range" min={s.min} max={s.max} step={s.step} value={flow[s.key]}
          onChange={e => { const value = Number(e.target.value); setFlow(prev => ({ ...prev, [s.key]: value })); }} /></label>)}
    {!libraryOnly && <button disabled={!flow.strokes.length} onClick={() => {
      finish(); setFlow(prev => ({ ...prev, strokes: prev.strokes.slice(0, -1) }));
    }}>Удалить последнюю траекторию</button>}
  </section>;
}
