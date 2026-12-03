import { inputCls } from "@/components/ui";

/** Minutos de inactividad (vacío = no definido). Devuelve el texto tal cual; usa `parseIdle` para enviarlo. */
export function IdleField({ value, onChange, emptyLabel, hint, disabled }: {
  value: string; onChange: (v: string) => void; emptyLabel: string; hint?: string; disabled?: boolean;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-medium text-ink-2">Cierre de sesión por inactividad (minutos)</span>
      <input
        className={`${inputCls} ${disabled ? "bg-surface-muted" : ""}`} type="number" inputMode="numeric" min={1} max={1440} step={1}
        list="idle-presets" value={value} disabled={disabled} placeholder={emptyLabel}
        onChange={(e) => onChange(e.target.value)}
      />
      <datalist id="idle-presets">
        {[5, 10, 15, 30, 60, 120, 240, 480].map((m) => <option key={m} value={m} />)}
      </datalist>
      <span className="mt-1 block text-xs text-ink-3">{hint ?? "Entre 1 y 1440 (24 h). Vacío = sin límite."}</span>
    </label>
  );
}

/** Texto del campo → minutos válidos, null (vacío) o NaN si es inválido. */
export function parseIdle(v: string): number | null {
  const t = v.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isInteger(n) && n >= 1 && n <= 1440 ? n : Number.NaN;
}

export const idleText = (m: number | null | undefined) => (m == null ? "" : String(m));

export function formatIdle(m: number): string {
  return m % 60 === 0 && m >= 60 ? `${m / 60} h` : `${m} min`;
}
