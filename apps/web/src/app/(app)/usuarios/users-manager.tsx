"use client";

import { formatIdle, IdleField, idleText, parseIdle } from "./idle-field";
import type { BranchDetail, InvitationSummary, MemberSummary, PasswordResetLinkResult, RoleSummary, ScheduleSummary } from "@erp/contracts";
import { isNoEmail } from "@erp/contracts";
import { Loader2, Mail, MailPlus, UserRound, Users } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent, type ReactNode } from "react";
import { BranchAccessPicker, toAccessPayload, type AccessValue } from "@/components/branch-access-picker";
import { ChangePasswordButton } from "@/components/change-password";
import { Modal } from "@/components/modal";
import { InviteLinkResult } from "@/components/invite-link-result";
import { ResetLinkResult } from "@/components/reset-link-result";
import { btnPrimary, btnSecondary, Card, EmptyState, inputCls, StatusBadge } from "@/components/ui";
import { bff, errorText, type ApiResult } from "@/lib/client-api";
import { STATUS_LABELS } from "@/lib/labels";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-medium text-ink-2">{label}</span>
      {children}
    </label>
  );
}

interface Props {
  members: MemberSummary[];
  invitations: InvitationSummary[];
  roles: RoleSummary[];
  branches: BranchDetail[];
  schedules: ScheduleSummary[];
  myPermissions: string[];
  canManage: boolean;
  canGrantAll: boolean;
  canChangeOwnPassword: boolean;
}

const dateFmt = new Intl.DateTimeFormat("es-BO", { dateStyle: "medium", timeZone: "America/La_Paz" });

export function UsersManager({ members, invitations, roles, branches, schedules, myPermissions, canManage, canGrantAll, canChangeOwnPassword }: Props) {
  const router = useRouter();
  const [tab, setTab] = useState<"users" | "invitations">("users");
  const [inviting, setInviting] = useState(false);
  const [inviteLink, setInviteLink] = useState<{ url: string; name: string; username: string | null; email: string | null } | null>(null);
  const [editing, setEditing] = useState<MemberSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Solo se ofrecen roles que quien administra puede otorgar (la API lo exige igualmente).
  const mine = new Set(myPermissions);
  const assignable = roles.filter((r) => r.permissions.every((p) => mine.has(p)));

  const [resetLink, setResetLink] = useState<PasswordResetLinkResult | null>(null);
  async function resetPassword(m: MemberSummary) {
    if (!window.confirm(`¿Restablecer la contraseña de ${m.name}? Se genera un enlace de un solo uso para que ella o él cree una nueva; la actual sigue funcionando hasta entonces.`)) return;
    setBusy(m.membershipId); setError(null); setNotice(null);
    const r = await bff<PasswordResetLinkResult>(`/bff/api/admin/users/${m.membershipId}/password-reset`, "POST");
    setBusy(null);
    if (!r.ok) return setError(errorText(r));
    setResetLink(r.data);
  }

  /** Reenvía la invitación por correo; si el correo no sale (o no tiene correo) muestra el enlace nuevo, como en «restablecer contraseña». */
  async function resend(i: InvitationSummary) {
    if (i.noEmail && !window.confirm(`¿Generar un enlace nuevo para ${i.name}? El enlace anterior dejará de funcionar.`)) return;
    setBusy(i.id); setError(null); setNotice(null);
    const r = await bff<{ inviteUrl: string | null; emailSent: boolean | null }>(`/bff/api/admin/invitations/${i.id}/resend`, "POST");
    setBusy(null);
    if (!r.ok) return setError(errorText(r));
    router.refresh();
    if (r.data.inviteUrl) setInviteLink({ url: r.data.inviteUrl, name: i.noEmail ? i.name ?? "" : i.email, username: i.noEmail ? i.username : null, email: i.noEmail ? null : i.email });
    else setNotice(`Reenviamos la invitación a ${i.email}.`);
  }

  async function act(key: string, call: () => Promise<ApiResult>, ok?: string) {
    setBusy(key);
    setError(null);
    setNotice(null);
    const r = await call();
    setBusy(null);
    if (r.ok) {
      if (ok) setNotice(ok);
      router.refresh();
    } else setError(errorText(r));
  }

  return (
    <>
      {error && <p role="alert" className="mb-4 rounded-lg bg-danger-soft px-4 py-2.5 text-[13px] text-danger">{error}</p>}
      {notice && <p role="status" className="mb-4 rounded-lg bg-success-soft px-4 py-2.5 text-[13px] text-success">{notice}</p>}

      <Card>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div role="tablist" aria-label="Vista" className="flex gap-1 rounded-lg bg-neutral-soft p-1">
            {([["users", `Usuarios (${members.length})`], ["invitations", `Invitaciones (${invitations.length})`]] as const).map(([id, label]) => (
              <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
                className={`rounded-md px-3.5 py-1.5 text-[13px] font-medium ${tab === id ? "bg-surface text-ink shadow-card" : "text-ink-2 hover:text-ink"}`}>
                {label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canChangeOwnPassword && <ChangePasswordButton />}
            {canManage && (
              <button className={btnPrimary} onClick={() => setInviting(true)}>
                <MailPlus className="size-4" aria-hidden /> Invitar usuario
              </button>
            )}
          </div>
        </div>

        {tab === "users" ? (
          members.length === 0 ? (
            <EmptyState icon={Users} title="Sin usuarios" />
          ) : (
            <div className="-mx-5 overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead>
                  <tr className="h-[42px] border-y border-line text-ink-2">
                    <th className="px-5 font-medium">Usuario</th>
                    <th className="px-3 font-medium">Rol</th>
                    <th className="px-3 font-medium">Sucursales</th>
                    <th className="px-3 font-medium">Estado</th>
                    {canManage && <th className="px-5 text-right font-medium">Acciones</th>}
                  </tr>
                </thead>
                <tbody>
                  {members.map((m) => (
                    <tr key={m.membershipId} className="h-[60px] border-b border-line-strong/40 text-body last:border-0 hover:bg-surface-muted">
                      <td className="px-5">
                        <p className="font-medium text-ink">
                          {m.name} {m.isYou && <span className="ml-1 text-xs font-normal text-ink-3">(tú)</span>}
                        </p>
                        <p className="text-xs text-ink-2">{isNoEmail(m.email) ? "Sin correo" : m.email}{m.username ? ` · @${m.username}` : ""}</p>
                      </td>
                      <td className="px-3">{m.role?.name ?? <span className="text-ink-3">Sin rol</span>}</td>
                      <td className="px-3">
                        {m.allBranches ? <StatusBadge tone="info">Todas</StatusBadge> : (
                          <span className="flex flex-wrap gap-1">{m.branches.map((b) => <StatusBadge key={b.branchId}>{b.code}</StatusBadge>)}</span>
                        )}
                      </td>
                      <td className="px-3">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <StatusBadge tone={m.status === "ACTIVE" ? "success" : "warning"}>{STATUS_LABELS[m.status]}</StatusBadge>
                          {m.mfaEnabled && <StatusBadge tone="info">MFA</StatusBadge>}
                          {m.schedule && <StatusBadge tone="warning">Horario: {m.schedule.name}</StatusBadge>}
                          {m.effectiveIdleMinutes != null && <StatusBadge tone="neutral">Inactividad: {formatIdle(m.effectiveIdleMinutes)}</StatusBadge>}
                          {!m.effectiveCanChangePassword && <StatusBadge tone="warning">Sin cambio de contraseña</StatusBadge>}
                        </span>
                      </td>
                      {canManage && (
                        <td className="px-5">
                          <div className="flex justify-end gap-2">
                            {m.isYou ? (
                              <span className="text-xs text-ink-3">Tu acceso lo gestiona otra persona</span>
                            ) : (
                              <>
                                <button className={`${btnSecondary} h-8 px-3`} onClick={() => setEditing(m)}>Editar acceso</button>
                                {m.status === "ACTIVE" && <button className={`${btnSecondary} h-8 px-3`} disabled={busy === m.membershipId} onClick={() => resetPassword(m)} aria-label={`Restablecer contraseña de ${m.name}`}>Restablecer contraseña</button>}
                                <button className={`${btnSecondary} h-8 px-3`} disabled={busy === m.membershipId}
                                  onClick={() => act(m.membershipId, () => bff(`/bff/api/admin/users/${m.membershipId}`, "PATCH", { status: m.status === "ACTIVE" ? "SUSPENDED" : "ACTIVE" }),
                                    m.status === "ACTIVE" ? `${m.name} fue suspendido y sus sesiones se cerraron.` : `${m.name} fue reactivado.`)}>
                                  {busy === m.membershipId && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
                                  {m.status === "ACTIVE" ? "Suspender" : "Reactivar"}
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : invitations.length === 0 ? (
          <EmptyState icon={MailPlus} title="No hay invitaciones pendientes" description="Las invitaciones aceptadas pasan a la lista de usuarios." />
        ) : (
          <div className="-mx-5 overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="h-[42px] border-y border-line text-ink-2">
                  <th className="px-5 font-medium">Correo</th>
                  <th className="px-3 font-medium">Rol</th>
                  <th className="px-3 font-medium">Sucursales</th>
                  <th className="px-3 font-medium">Vence</th>
                  {canManage && <th className="px-5 text-right font-medium">Acciones</th>}
                </tr>
              </thead>
              <tbody>
                {invitations.map((i) => (
                  <tr key={i.id} className="h-[56px] border-b border-line-strong/40 text-body last:border-0 hover:bg-surface-muted">
                    <td className="px-5 font-medium text-ink">{i.noEmail ? <>{i.name}<span className="block text-xs font-normal text-ink-2">Sin correo · @{i.username}</span></> : i.email}</td>
                    <td className="px-3">{i.role.name}</td>
                    <td className="px-3">{i.allBranches ? <StatusBadge tone="info">Todas</StatusBadge> : i.branchCodes.join(", ")}</td>
                    <td className="px-3">
                      {i.state === "EXPIRED" ? <StatusBadge tone="danger">Vencida</StatusBadge> : dateFmt.format(new Date(i.expiresAt))}
                    </td>
                    {canManage && (
                      <td className="px-5">
                        <div className="flex justify-end gap-2">
                          <button className={`${btnSecondary} h-8 px-3`} disabled={busy === i.id}
                            onClick={() => resend(i)}>
                            {i.noEmail ? "Nuevo enlace" : "Reenviar"}
                          </button>
                          <button className={`${btnSecondary} h-8 px-3`} disabled={busy === i.id}
                            onClick={() => act(i.id, () => bff(`/bff/api/admin/invitations/${i.id}`, "DELETE"), "Invitación revocada.")}>
                            Revocar
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal open={resetLink !== null} onClose={() => setResetLink(null)} title="Restablecer contraseña">{resetLink && <ResetLinkResult r={resetLink} onClose={() => setResetLink(null)} />}</Modal>
      <Modal open={inviteLink !== null} onClose={() => setInviteLink(null)} title="Enlace de activación">
        {inviteLink && <InviteLinkResult url={inviteLink.url} name={inviteLink.name} username={inviteLink.username} email={inviteLink.email} onClose={() => setInviteLink(null)} />}
      </Modal>
      <Modal open={inviting} onClose={() => setInviting(false)} title="Invitar usuario" size="lg">
        {inviting && (
          <InviteForm roles={assignable} branches={branches} canGrantAll={canGrantAll}
            onDone={(r) => {
              setInviting(false); setTab("invitations"); router.refresh();
              if (r.inviteUrl) setInviteLink({ url: r.inviteUrl, name: r.noEmail ? r.name ?? "" : r.email, username: r.noEmail ? r.username : null, email: r.noEmail ? null : r.email });
              else setNotice("Invitación enviada por correo.");
            }}
            onCancel={() => setInviting(false)} />
        )}
      </Modal>

      <Modal open={editing !== null} onClose={() => setEditing(null)} title={editing ? `Acceso de ${editing.name}` : ""} size="lg">
        {editing && (
          <EditForm member={editing} roles={assignable} branches={branches} schedules={schedules} canGrantAll={canGrantAll}
            onDone={() => { setEditing(null); router.refresh(); }} onCancel={() => setEditing(null)} />
        )}
      </Modal>
    </>
  );
}

function initialAccess(m?: MemberSummary): AccessValue {
  return {
    allBranches: m?.allBranches ?? false,
    branches: Object.fromEntries((m?.branches ?? []).map((b) => [b.branchId, b.accessLevel])),
  };
}

function InviteForm({
  roles, branches, canGrantAll, onDone, onCancel,
}: { roles: RoleSummary[]; branches: BranchDetail[]; canGrantAll: boolean; onDone: (r: InvitationSummary) => void; onCancel: () => void }) {
  const [mode, setMode] = useState<"EMAIL" | "LINK">("EMAIL");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [roleId, setRoleId] = useState(roles.find((r) => !r.isSystemTemplate || r.code !== "admin")?.id ?? roles[0]?.id ?? "");
  const [access, setAccess] = useState<AccessValue>(initialAccess());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const payload = toAccessPayload(access);
    if (!payload.allBranches && payload.branches.length === 0) return setError("Elige al menos una sucursal o acceso a todas.");
    setBusy(true);
    const r = await bff<InvitationSummary>("/bff/api/admin/invitations", "POST", mode === "EMAIL" ? { mode, email, roleId, ...payload } : { mode, name, username: username.trim().toLowerCase(), roleId, ...payload });
    setBusy(false);
    if (r.ok) return onDone(r.data);
    if ((r.data as { code?: string }).code === "USERNAME_TAKEN") return setError("Ese usuario de acceso ya está en uso. Elige otro.");
    setError(r.status === 400 ? (mode === "EMAIL" ? "Revisa el correo y los datos." : "Revisa los datos: el usuario admite letras, números, punto, guion y guion bajo (3 a 32 caracteres).") : errorText(r));
  }

  return (
    <form onSubmit={submit} className="grid gap-5">
      <fieldset className="grid gap-2 sm:grid-cols-2" aria-label="Cómo se activa el usuario">
        {([["EMAIL", "Por correo", "Le enviamos un enlace por correo para que cree su cuenta.", Mail], ["LINK", "Sin correo", "Para quien no usa correo: te damos un enlace para entregárselo (WhatsApp, en persona).", UserRound]] as const).map(([v, t, d, Icon]) => (
          <label key={v} className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 ${mode === v ? "border-brand bg-brand-soft" : "border-line-strong"}`}>
            <input type="radio" name="invite-mode" className="mt-1 accent-brand" checked={mode === v} onChange={() => setMode(v)} />
            <span><span className="flex items-center gap-1.5 text-[14px] font-medium text-ink"><Icon className="size-4" aria-hidden />{t}</span><span className="mt-0.5 block text-xs text-ink-2">{d}</span></span>
          </label>
        ))}
      </fieldset>
      {mode === "EMAIL" ? (
        <>
          <p className="text-ink-2">Enviaremos un enlace por correo (vigente 7 días) para que la persona cree su cuenta o confirme la que ya tiene.</p>
          <Field label="Correo electrónico">
            <input className={inputCls} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus autoCapitalize="none" />
          </Field>
        </>
      ) : (
        <>
          <p className="text-ink-2">No se envía ningún correo. Definas aquí su nombre y su usuario de acceso; luego recibirás un enlace de un solo uso (vigente 7 días) para que esa persona cree su contraseña.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Nombre completo"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} autoFocus autoComplete="off" /></Field>
            <Field label="Usuario de acceso"><input className={inputCls} value={username} onChange={(e) => setUsername(e.target.value)} required minLength={3} maxLength={32} autoCapitalize="none" autoComplete="off" spellCheck={false} placeholder="Ej.: rosa.quispe" /></Field>
          </div>
        </>
      )}
      <Field label="Rol">
        <select className={inputCls} value={roleId} onChange={(e) => setRoleId(e.target.value)} required>
          {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </Field>
      <BranchAccessPicker branches={branches} value={access} onChange={setAccess} canGrantAll={canGrantAll} />
      {error && <p role="alert" className="rounded-lg bg-danger-soft px-3.5 py-2.5 text-[13px] text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={btnSecondary} onClick={onCancel}>Cancelar</button>
        <button className={btnPrimary} disabled={busy || !roleId}>{busy && <Loader2 className="size-4 animate-spin" aria-hidden />} {mode === "EMAIL" ? "Enviar invitación" : "Crear y generar enlace"}</button>
      </div>
    </form>
  );
}

function EditForm({
  member, roles, branches, schedules, canGrantAll, onDone, onCancel,
}: { member: MemberSummary; roles: RoleSummary[]; branches: BranchDetail[]; schedules: ScheduleSummary[]; canGrantAll: boolean; onDone: () => void; onCancel: () => void }) {
  const [roleId, setRoleId] = useState(member.role?.id ?? "");
  const [scheduleId, setScheduleId] = useState(member.schedule?.id ?? "");
  const [idle, setIdle] = useState(idleText(member.idleTimeoutMinutes));
  const [pwd, setPwd] = useState(member.canChangePassword == null ? "" : member.canChangePassword ? "yes" : "no");
  const [access, setAccess] = useState<AccessValue>(initialAccess(member));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Si su rol actual no es asignable por mí, no puedo cambiarlo (se mantiene).
  const roleOptions = member.role && !roles.some((r) => r.id === member.role!.id) ? [{ id: member.role.id, name: member.role.name } as RoleSummary, ...roles] : roles;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const payload = toAccessPayload(access);
    if (!payload.allBranches && payload.branches.length === 0) return setError("Elige al menos una sucursal o acceso a todas.");
    const idleMinutes = parseIdle(idle);
    if (Number.isNaN(idleMinutes)) return setError("La inactividad debe ser un número entero de minutos entre 1 y 1440.");
    const pwdValue = pwd === "" ? null : pwd === "yes";
    setBusy(true);
    const r = await bff(`/bff/api/admin/users/${member.membershipId}`, "PATCH", {
      ...(idleMinutes !== member.idleTimeoutMinutes ? { idleTimeoutMinutes: idleMinutes } : {}),
      ...(pwdValue !== member.canChangePassword ? { canChangePassword: pwdValue } : {}),
      ...(roleId && roleId !== member.role?.id ? { roleId } : {}), ...payload,
      ...(scheduleId !== (member.schedule?.id ?? "") ? { scheduleId: scheduleId || null } : {}),
    });
    setBusy(false);
    if (r.ok) return onDone();
    setError(errorText(r));
  }

  return (
    <form onSubmit={submit} className="grid gap-5">
      <p className="text-ink-2">{isNoEmail(member.email) ? "Sin correo" : member.email}{member.username ? ` · @${member.username}` : ""}</p>
      <Field label="Rol">
        <select className={inputCls} value={roleId} onChange={(e) => setRoleId(e.target.value)}>
          {roleOptions.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </Field>
      <Field label="Horario de acceso">
        <select className={inputCls} value={scheduleId} onChange={(e) => setScheduleId(e.target.value)}>
          <option value="">Sin restricción horaria</option>
          {schedules.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </Field>
      <IdleField value={idle} onChange={setIdle}
        emptyLabel={member.effectiveIdleMinutes != null ? `Según su rol: ${formatIdle(member.effectiveIdleMinutes)}` : "Según su rol (sin límite)"}
        hint="Vacío = rige el tiempo de su rol. Un valor aquí tiene prioridad sobre el del rol." />
      <Field label="Cambio de su propia contraseña">
        <select className={inputCls} value={pwd} onChange={(e) => setPwd(e.target.value)}>
          <option value="">Según su rol</option>
          <option value="yes">Permitido</option>
          <option value="no">No permitido</option>
        </select>
        <span className="mt-1 block text-xs text-ink-3">Los administradores siempre pueden. Una excepción aquí tiene prioridad sobre la de su rol.</span>
      </Field>
      <BranchAccessPicker branches={branches} value={access} onChange={setAccess} canGrantAll={canGrantAll} />
      {error && <p role="alert" className="rounded-lg bg-danger-soft px-3.5 py-2.5 text-[13px] text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={btnSecondary} onClick={onCancel}>Cancelar</button>
        <button className={btnPrimary} disabled={busy}>{busy && <Loader2 className="size-4 animate-spin" aria-hidden />} Guardar cambios</button>
      </div>
    </form>
  );
}

