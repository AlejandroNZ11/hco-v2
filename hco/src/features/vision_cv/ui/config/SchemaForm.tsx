/**
 * Formulario generado a partir del esquema zod de cada módulo (números, sí/no, opciones,
 * listas). Así agregar una regla nueva al esquema la muestra aquí sin tocar la UI.
 */
import type { z } from 'zod';

type AnyObj = Record<string, unknown>;

interface ZDef {
  type: string;
  innerType?: ZodLike;
  element?: ZodLike;
  entries?: Record<string, string>;
  checks?: { _zod?: { def?: { check?: string; value?: number; inclusive?: boolean } } }[];
}
interface ZodLike {
  _zod: { def: ZDef };
}

const unwrap = (s: ZodLike): ZodLike => {
  let cur = s;
  while (['default', 'optional', 'nullable', 'prefault', 'catch'].includes(cur._zod.def.type) && cur._zod.def.innerType) cur = cur._zod.def.innerType;
  return cur;
};

const bounds = (s: ZodLike) => {
  let min: number | undefined;
  let max: number | undefined;
  (s._zod.def.checks ?? []).forEach((c) => {
    const d = c._zod?.def;
    if (d?.check === 'greater_than') min = d.value;
    if (d?.check === 'less_than') max = d.value;
  });
  return { min, max };
};

const UNITS: [RegExp, string][] = [
  [/_ms$/, 'ms'],
  [/_s$/, 's'],
  [/_min$/, 'min'],
  [/_deg$/, '°'],
  [/_m$/, 'm'],
];

export function humanize(key: string) {
  let label = key;
  let unit = '';
  for (const [re, u] of UNITS) {
    if (re.test(key)) {
      unit = u;
      label = key.replace(re, '');
      break;
    }
  }
  label = label.replace(/_/g, ' ');
  return { label: label.charAt(0).toUpperCase() + label.slice(1), unit };
}

export default function SchemaForm({ schema, value, onChange }: { schema: z.ZodObject; value: AnyObj; onChange: (v: AnyObj) => void }) {
  const shape = schema.shape as unknown as Record<string, ZodLike>;
  const set = (k: string, v: unknown) => onChange({ ...value, [k]: v });
  return (
    <div className="vcv-form-grid">
      {Object.entries(shape).map(([key, raw]) => {
        const s = unwrap(raw);
        const t = s._zod.def.type;
        const { label, unit } = humanize(key);
        const v = value[key];
        if (t === 'boolean') {
          return (
            <label key={key} className="vcv-check">
              <input type="checkbox" checked={!!v} onChange={(e) => set(key, e.target.checked)} /> {label}
            </label>
          );
        }
        if (t === 'number') {
          const { min, max } = bounds(s);
          return (
            <label key={key}>
              {label} {unit && <small>({unit})</small>}
              <input
                type="number"
                className="form-control form-control-sm"
                value={Number(v ?? 0)}
                min={min}
                max={max}
                step={Number(v) % 1 !== 0 || (max !== undefined && max <= 1) ? 0.01 : 1}
                onChange={(e) => set(key, e.target.value === '' ? v : Number(e.target.value))}
              />
            </label>
          );
        }
        if (t === 'enum') {
          const opts = Object.values(s._zod.def.entries ?? {});
          return (
            <label key={key}>
              {label}
              <select className="form-select form-select-sm" value={String(v)} onChange={(e) => set(key, e.target.value)}>
                {opts.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            </label>
          );
        }
        if (t === 'array') {
          const el = unwrap(s._zod.def.element!);
          const arr = Array.isArray(v) ? (v as string[]) : [];
          if (el._zod.def.type === 'enum') {
            const opts = Object.values(el._zod.def.entries ?? {});
            return (
              <fieldset key={key} className="vcv-fieldset">
                <legend>{label}</legend>
                {opts.map((o) => (
                  <label key={o} className="vcv-check">
                    <input type="checkbox" checked={arr.includes(o)} onChange={(e) => set(key, e.target.checked ? [...arr, o] : arr.filter((x) => x !== o))} /> {o}
                  </label>
                ))}
              </fieldset>
            );
          }
          return (
            <label key={key}>
              {label} <small>(separado por comas)</small>
              <input
                className="form-control form-control-sm"
                defaultValue={arr.join(', ')}
                onBlur={(e) =>
                  set(
                    key,
                    e.target.value
                      .split(',')
                      .map((x) => x.trim())
                      .filter(Boolean),
                  )
                }
              />
            </label>
          );
        }
        return (
          <label key={key}>
            {label}
            <input className="form-control form-control-sm" value={String(v ?? '')} onChange={(e) => set(key, e.target.value)} />
          </label>
        );
      })}
    </div>
  );
}
