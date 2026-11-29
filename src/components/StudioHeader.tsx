import type { ReactNode } from "react";

export function StudioHeader({ trace, switchMode }: { trace: boolean; switchMode: () => void }) {
  return <header className="studio-head">
    <h1><span className="studio-mark" aria-hidden="true">П</span>Придел</h1>
    <nav aria-label="Режим редактора">
      <button aria-current={!trace ? "page" : undefined} onClick={!trace ? undefined : switchMode}>Город и поток</button>
      <button aria-current={trace ? "page" : undefined} onClick={trace ? undefined : switchMode}>Трассировка</button>
    </nav>
  </header>;
}

export function InspectorSection({ title, expanded, children }: { title: string; expanded?: boolean; children: ReactNode }) {
  return <details className="inspector-section" open={expanded}>
    <summary>{title}</summary><div className="section-body">{children}</div>
  </details>;
}
