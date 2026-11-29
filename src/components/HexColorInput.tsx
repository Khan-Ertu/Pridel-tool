import { useEffect, useState } from "react";

export function HexColorInput({ label, value, onChange }: {
  label: string; value: string; onChange: (color: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  function apply(text: string, short = false) {
    let hex = text.trim().replace(/^#/, "");
    if (short && /^[0-9a-f]{3}$/i.test(hex)) hex = [...hex].map(c=>c+c).join("");
    if (/^[0-9a-f]{6}$/i.test(hex)) { onChange("#"+hex.toUpperCase()); return true; }
    return false;
  }
  return <span className="hex-control">
    <input type="color" aria-label={label} value={value} onChange={e=>onChange(e.target.value)}/>
    <input type="text" aria-label={label+" HEX"} value={draft} spellCheck={false}
      onChange={e=>{setDraft(e.target.value); apply(e.target.value);}}
      onBlur={()=>{if(!apply(draft,true)) setDraft(value);}}
      onKeyDown={e=>{if(e.key==="Enter") e.currentTarget.blur();}} />
  </span>;
}
