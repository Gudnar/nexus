"use client";

import type { PlatformPlanView } from "@erp/contracts";
import { Layers, Loader2, Pencil, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Field } from "@/components/field";
import { Modal } from "@/components/modal";
import { btnPrimary, btnSecondary, Card, EmptyState, inputCls } from "@/components/ui";
import { bff, errorText } from "@/lib/client-api";

const cap = (n: number | undefined) => (n === undefined ? <span className="text-ink-3">Ilimitado</span> : n);

/** Planes comerciales: nombre y topes de usuarios y sucursales que se aplican a las empresas que los usan. */
export function PlansManager({ plans }: { plans: PlatformPlanView[] }) {
  const router = useRouter();
  const [editing, setEditing] = useState<PlatformPlanView | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function remove(p: PlatformPlanView) {
    if (!window.confirm(`¿Eliminar el plan «${p.name}»? No se puede deshacer.`)) return;
    setError(null);
    const r = await bff(`/bff/platform/plans/${p.code}`, "DELETE");
    if (!r.ok) return setError(errorText(r));
    router.refresh();
  }

  return (
    <div className="grid gap-4" data-testid="plans">
      {error && <p role="alert" className="rounded-lg bg-danger-soft px-3.5 py-2.5 text-[13px] text-danger">{error}</p>}
      <Card>
        <div className="mb-3 flex items-center justify-between gap-3">
          <p className="text-[13px] text-ink-2">Un plan fija cuántos usuarios y sucursales puede tener una empresa. Sin tope, no hay límite. Los cambios rigen para lo que se cree de ahí en adelante.</p>
          <button className={`${btnPrimary} shrink-0 whitespace-nowrap`} onClick={() => { setError(null); setEditing("new"); }} data-testid="new-plan">Nuevo plan</button>
        </div>
        {plans.length === 0 ? <EmptyState icon={Layers} title="Aún no hay planes" description="Crea uno para poder asignarlo a las empresas." /> : (
          <div className="-mx-5 overflow-x-auto">
            <table className="w-full text-left text-[13px]" data-testid="plan-rows">
              <thead><tr className="h-[42px] border-y border-line text-ink-2"><th className="px-5 font-medium">Plan</th><th className="px-3 text-right font-medium">Usuarios (máx.)</th><th className="px-3 text-right font-medium">Sucursales (máx.)</th><th className="px-3 text-right font-medium">Empresas</th><th className="px-5" /></tr></thead>
              <tbody className="tabular-nums">
                {plans.map((p) => (
                  <tr key={p.code} className="h-[52px] border-b border-line-strong/40 text-body" data-testid={`plan-${p.code}`}>
                    <td className="px-5 font-sans"><span className="font-medium text-ink">{p.name}</span><span className="block text-xs text-ink-3">{p.code}</span></td>
                    <td className="px-3 text-right">{cap(p.limits["maxUsers"])}</td>
                    <td className="px-3 text-right">{cap(p.limits["maxBranches"])}</td>
                    <td className="px-3 text-right">{p.tenants ?? 0}</td>
                    <td className="px-5">
                      <span className="flex justify-end gap-1.5">
                        <button className="grid size-8 place-items-center rounded-md border border-line-strong bg-surface text-ink-2 hover:bg-surface-muted" onClick={() => { setError(null); setEditing(p); }} aria-label={`Editar ${p.name}`} title="Editar"><Pencil className="size-4" aria-hidden /></button>
                        <button className="grid size-8 place-items-center rounded-md border border-line-strong bg-surface text-danger hover:bg-danger-soft disabled:opacity-40" onClick={() => void remove(p)} disabled={(p.tenants ?? 0) > 0} aria-label={`Eliminar ${p.name}`} title={(p.tenants ?? 0) > 0 ? "En uso: pasa sus empresas a otro plan" : "Eliminar"}><Trash2 className="size-4" aria-hidden /></button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Modal open={editing !== null} onClose={() => setEditing(null)} title={editing === "new" ? "Nuevo plan" : "Editar plan"} size="md">
        {editing && <PlanForm plan={editing === "new" ? null : editing} onCancel={() => setEditing(null)} onDone={() => { setEditing(null); router.refresh(); }} />}
      </Modal>
    </div>
  );
}

function PlanForm({ plan, onCancel, onDone }: { plan: PlatformPlanView | null; onCancel: () => void; onDone: () => void }) {
  const [f, setF] = useState({ code: plan?.code ?? "", name: plan?.name ?? "", maxUsers: plan?.limits["maxUsers"]?.toString() ?? "", maxBranches: plan?.limits["maxBranches"]?.toString() ?? "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const num = (s: string) => (s.trim() === "" ? null : Number(s));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const body = { name: f.name, maxUsers: num(f.maxUsers), maxBranches: num(f.maxBranches) };
    const r = plan
      ? await bff(`/bff/platform/plans/${plan.code}`, "PATCH", body)
      : await bff("/bff/platform/plans", "POST", { code: f.code, ...body });
    setBusy(false);
    if (!r.ok) return setError(errorText(r));
    onDone();
  }

  return (
    <form onSubmit={submit} className="grid gap-4" data-testid="plan-form">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nombre"><input className={inputCls} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} minLength={2} maxLength={60} required aria-label="Nombre del plan" /></Field>
        <Field label="Código" hint={plan ? "No se puede cambiar." : "Minúsculas, números y guiones. Ej.: pro"}><input className={`${inputCls} ${plan ? "bg-surface-muted" : ""}`} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toLowerCase() })} disabled={!!plan} required maxLength={30} aria-label="Código del plan" /></Field>
        <Field label="Máx. de usuarios" hint="Vacío = ilimitado."><input className={inputCls} type="number" min={1} step={1} value={f.maxUsers} onChange={(e) => setF({ ...f, maxUsers: e.target.value })} aria-label="Máximo de usuarios" /></Field>
        <Field label="Máx. de sucursales" hint="Vacío = ilimitado."><input className={inputCls} type="number" min={1} step={1} value={f.maxBranches} onChange={(e) => setF({ ...f, maxBranches: e.target.value })} aria-label="Máximo de sucursales" /></Field>
      </div>
      {plan && (plan.tenants ?? 0) > 0 && <p className="rounded-lg bg-info-soft px-3 py-2 text-[12px] text-info">Lo usan {plan.tenants} empresa(s). Una que ya supere el nuevo tope conserva lo que tiene; solo se frena lo nuevo.</p>}
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={btnSecondary} onClick={onCancel}>Cancelar</button>
        <button className={btnPrimary} disabled={busy} data-testid="save-plan">{busy && <Loader2 className="size-4 animate-spin" aria-hidden />}Guardar</button>
      </div>
    </form>
  );
}
