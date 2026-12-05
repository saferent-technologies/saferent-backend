import { ArrowLeft, Search } from "lucide-react";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { DataTable, Pagination } from "@/components/data/DataTable";
import { ListToolbar } from "@/components/data/ListToolbar";
import { PageHeader } from "@/components/PageHeader";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { Select, Textarea } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Spinner } from "@/components/ui/Spinner";
import { useAuth } from "@/hooks/useAuth";
import { useListParams } from "@/hooks/useListParams";
import { useQuery } from "@/hooks/useQuery";
import { usePortal } from "@/routes/portal";
import { request } from "@/services/api";
import type { Paged } from "@/types/auth";
import { formatDate, formatTimestamp, labelize } from "@/utils/format";
import { download, GROUP_LABELS, PLAN_STATUS_TONE, rupees, useSubmit } from "./shared";

interface SubRow {
  id: string;
  user: { id: string; fullName: string | null; phoneNumber: string | null };
  family: string;
  planCode: string | null;
  planName: string | null;
  version: number | null;
  status: string;
  startsAt: string;
  endsAt: string;
  graceEndsAt: string;
  source: string;
  cancelAtPeriodEnd: boolean;
}

export function LandlordsTab() {
  const list = useListParams(["status", "family"]);
  const { path } = usePortal();
  const navigate = useNavigate();
  const { data, loading, error } = useQuery(() => request<Paged<SubRow>>("/admin/billing/subscriptions", { query: list.query }), [list.query]);
  return (
    <>
      <FindLandlord onOpen={(id) => navigate(path(`/admin/billing/landlords/${id}`))} />
      <ListToolbar
        search={list.q}
        onSearch={list.setSearch}
        placeholder="Search landlords with a plan by name, phone or email"
        filters={[
          { name: "status", label: "Status", options: ["ACTIVE", "GRACE", "EXPIRED", "CANCELLED"].map((v) => ({ value: v, label: labelize(v) })) },
          { name: "family", label: "Group", options: [{ value: "RESIDENTIAL", label: "Homes and flats" }, { value: "PG", label: "PG and hostels" }, { value: "COMMERCIAL", label: "Commercial" }, { value: "LAND", label: "Land and plots" }, { value: "ALL", label: "Complete" }] },
        ]}
        values={list.filters}
        onFilter={list.setFilter}
      />
      <DataTable
        rows={data?.items}
        loading={loading}
        error={error}
        rowKey={(r) => r.id}
        empty="No plans yet."
        onRowClick={(r) => navigate(path(`/admin/billing/landlords/${r.user.id}`))}
        columns={[
          { key: "who", header: "Landlord", render: (r) => <span><span className="block font-medium">{r.user.fullName ?? "Unknown"}</span><span className="text-xs text-muted">{r.user.phoneNumber}</span></span> },
          { key: "plan", header: "Plan", render: (r) => <span>{r.planName ?? r.planCode} <span className="text-xs text-muted">v{r.version}</span>{r.source !== "PAID" && <Badge className="ml-1">{labelize(r.source)}</Badge>}</span> },
          { key: "ends", header: "Ends", render: (r) => <span>{formatDate(r.endsAt)}{r.cancelAtPeriodEnd && <span className="block text-xs text-muted">Won't renew</span>}</span> },
          { key: "status", header: "Status", render: (r) => <Badge tone={PLAN_STATUS_TONE[r.status]}>{labelize(r.status)}</Badge> },
        ]}
      />
      {data && <Pagination page={data.page} totalPages={data.totalPages} total={data.total} onPage={list.setPage} />}
    </>
  );
}

/** Any landlord (also those without a plan) for trials and free slot resets. */
function FindLandlord({ onOpen }: { onOpen: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const { data, loading } = useQuery(() => request<{ items: Array<{ id: string; fullName: string; phoneNumber: string | null; city: string | null; plans: Array<{ family: string; status: string }> }> }>("/admin/billing/landlords", { query: { q: term } }), [term], term.length >= 3);
  return (
    <div className="card mb-4 p-4">
      <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); setTerm(q.trim()); }}>
        <Input aria-label="Find a landlord" placeholder="Find any landlord by name, phone or email (for trials)" value={q} onChange={(e) => setQ(e.target.value)} leftIcon={<Search className="size-4" />} />
        <Button type="submit" variant="secondary" disabled={q.trim().length < 3}>Find</Button>
      </form>
      {term.length >= 3 && (
        <div className="mt-3">
          {loading ? <Spinner className="text-brand" /> : !data?.items.length ? <p className="text-sm text-muted">No landlord found.</p> : (
            <ul className="divide-y divide-line">
              {data.items.map((u) => (
                <li key={u.id}>
                  <button type="button" onClick={() => onOpen(u.id)} className="flex w-full items-center justify-between gap-3 px-1 py-2 text-left text-sm hover:bg-subtle">
                    <span><span className="font-medium">{u.fullName}</span> <span className="text-muted">{u.phoneNumber}{u.city ? `, ${u.city}` : ""}</span></span>
                    <span className="flex gap-1">{u.plans.length ? u.plans.map((p) => <Badge key={p.family} tone={PLAN_STATUS_TONE[p.status]}>{GROUP_LABELS[p.family] ?? p.family} {labelize(p.status)}</Badge>) : <Badge>No plan</Badge>}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

interface FamilyState {
  family: string;
  groupLabel: string;
  plan: { code: string; name: string };
  propertyTypes: Array<{ key: string; label: string }> | null;
  live: boolean;
  status: string;
  occupied: number;
  unitLimit: number | null;
  unitsUsed: number;
  periodMonths: number | null;
  startsAt: string | null;
  endsAt: string | null;
  graceEndsAt: string | null;
  daysLeft: number | null;
  cancelAtPeriodEnd: boolean;
  scheduledChange: { planCode: string } | null;
  source: string | null;
}
interface CustomerDetail {
  user: { id: string; fullName: string; phoneNumber: string | null; email: string | null; createdAt: string; city: string | null };
  billing: { enforcement: boolean; plans: FamilyState[]; uncovered: Array<{ typeKey: string; label: string; count: number }>; free: { status: string; kind: string | null; listingEndsAt: string | null; listingRenewalsLeft: number; firstTenancyUsed: boolean; usedUpReason: string | null }; balances: Array<{ addonCode: string; quantity: number }>; billingGstin: string | null };
  events: Array<{ id: string; type: string; data: Record<string, unknown> | null; actorType: string; createdAt: string }>;
  orders: Array<{ id: string; purpose: string; status: string; title: string; totalPaise: number; createdAt: string; paidAt: string | null; payments: Array<{ id: string; method: string | null; status: string; amountPaise: number; refundedPaise: number }>; invoice: { id: string; number: string } | null }>;
  freeSlots: Array<{ id: string; status: string; kind: string | null; createdAt: string; usedUpReason: string | null; resetReason: string | null }>;
}

export function LandlordBillingPage() {
  const { userId = "" } = useParams();
  const { can } = useAuth();
  const { path } = usePortal();
  const navigate = useNavigate();
  const { data, loading, error, reload } = useQuery(() => request<CustomerDetail>(`/admin/billing/customers/${userId}`), [userId]);
  const [modal, setModal] = useState<null | { kind: "extend" | "trial" | "cancel"; family?: string }>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();
  const done = async (m: string) => { setModal(null); setMsg(m); await reload(); };
  const canExtend = can("billing.subscriptions.extend") || can("billing.subscriptions.manage");
  const canTrial = can("billing.trials.grant") || can("billing.subscriptions.manage");

  if (error) return <Alert kind="error">{error}</Alert>;
  if (loading || !data) return <div className="card flex justify-center p-10"><Spinner className="text-brand" /></div>;
  const free = data.billing.free;
  return (
    <>
      <Button variant="ghost" size="sm" leftIcon={<ArrowLeft className="size-4" />} onClick={() => navigate(path("/admin/billing?tab=landlords"))}>Billing</Button>
      <PageHeader title={data.user.fullName} description={`${data.user.phoneNumber ?? ""}${data.user.email ? ` · ${data.user.email}` : ""} · Joined ${formatDate(data.user.createdAt)}`} actions={canTrial && <Button onClick={() => setModal({ kind: "trial" })}>Grant trial</Button>} />
      {msg && <Alert kind="success" className="mb-4">{msg}</Alert>}
      {data.billing.uncovered.length > 0 && <Alert kind="warning" className="mb-4">Not covered by any plan: {data.billing.uncovered.map((u) => `${u.label} (${u.count})`).join(", ")}.</Alert>}
      <div className="grid gap-4 lg:grid-cols-3">
        {data.billing.plans.length === 0 && <section className="card p-5 text-sm text-muted">No plan yet.</section>}
        {data.billing.plans.map((f) => (
          <section key={f.family} className="card p-5">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="font-semibold">{f.groupLabel}</h2>
              <Badge tone={PLAN_STATUS_TONE[f.status]}>{labelize(f.status)}</Badge>
            </div>
            {f.plan ? (
              <dl className="space-y-1 text-sm">
                <Item k="Plan" v={`${f.plan.name}${f.source && f.source !== "PAID" ? ` (${labelize(f.source)})` : ""}`} />
                <Item k="Period" v={`${formatDate(f.startsAt)} to ${formatDate(f.endsAt)}`} />
                {f.status === "GRACE" && <Item k="Grace until" v={formatDate(f.graceEndsAt)} />}
                <Item k="Covers" v={f.propertyTypes ? f.propertyTypes.map((t) => t.label).join(", ") : f.family === "ALL" ? "Every property type" : `All ${f.groupLabel.toLowerCase()}`} />
                <Item k={f.family === "PG" ? "Beds" : "Units"} v={`${f.unitsUsed}${f.unitLimit ? ` of ${f.unitLimit}` : ""} (${f.occupied} rented)`} />
                {f.cancelAtPeriodEnd && <Item k="Renewal" v="Cancelled at end date" />}
                {f.scheduledChange && <Item k="Next plan" v={f.scheduledChange.planCode} />}
              </dl>
            ) : null}
            <div className="mt-3 flex flex-wrap gap-2">
              {f.plan && f.status !== "CANCELLED" && canExtend && <Button size="sm" variant="secondary" onClick={() => setModal({ kind: "extend", family: f.family })}>Extend</Button>}
              {f.plan && (f.status === "ACTIVE" || f.status === "GRACE") && can("billing.subscriptions.manage") && <Button size="sm" variant="ghost" onClick={() => setModal({ kind: "cancel", family: f.family })}>Cancel</Button>}
            </div>
          </section>
        ))}
        <section className="card p-5">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-semibold">Free property</h2>
            <Badge tone={PLAN_STATUS_TONE[free.status] ?? "neutral"}>{labelize(free.status)}</Badge>
          </div>
          <dl className="space-y-1 text-sm">
            {free.kind && <Item k="Kind" v={free.kind === "PG_BEDS" ? "PG beds" : "One unit"} />}
            {free.listingEndsAt && <Item k="Free listing until" v={formatDate(free.listingEndsAt)} />}
            <Item k="First tenancy" v={free.firstTenancyUsed ? "Started" : "Not yet"} />
            {free.usedUpReason && <Item k="Used up" v={labelize(free.usedUpReason)} />}
          </dl>
          {can("billing.free_slots.reset") && (free.status === "IN_USE" || free.status === "USED_UP" || free.status === "USED_ON_ANOTHER_ACCOUNT") && (
            <Button size="sm" variant="secondary" className="mt-3" onClick={() => confirm({ title: "Reset free property", message: "The landlord's next new property can use the free plan again. Use this only for a genuine mistake.", confirmLabel: "Reset", tone: "danger", reason: { label: "Reason", required: true, minLength: 5 }, onConfirm: async (reason) => { await request(`/admin/billing/customers/${userId}/free-slot/reset`, { method: "POST", body: { reason } }); setMsg("Free property chance reset."); await reload(); } })}>Reset free property</Button>
          )}
          {data.billing.balances.length > 0 && <p className="mt-3 text-xs text-muted">Credits: {data.billing.balances.map((b) => `${labelize(b.addonCode)} ${b.quantity}`).join(", ")}</p>}
          {data.billing.billingGstin && <p className="mt-1 text-xs text-muted">GSTIN on invoices: {data.billing.billingGstin}</p>}
        </section>
      </div>

      <h2 className="mb-2 mt-6 font-semibold">Payments</h2>
      <DataTable
        rows={data.orders}
        rowKey={(o) => o.id}
        empty="No payments."
        columns={[
          { key: "what", header: "What", render: (o) => <span><span className="block font-medium">{o.title}</span><span className="text-xs text-muted">{labelize(o.purpose)} · {formatTimestamp(o.createdAt)}</span></span> },
          { key: "amount", header: "Amount", render: (o) => <span>{rupees(o.totalPaise)}{o.payments.some((p) => p.refundedPaise) && <span className="block text-xs text-warning">Refunded {rupees(o.payments.reduce((a, p) => a + p.refundedPaise, 0))}</span>}</span> },
          { key: "status", header: "Status", render: (o) => <Badge tone={PLAN_STATUS_TONE[o.status]}>{labelize(o.status)}</Badge> },
          { key: "inv", header: "Invoice", render: (o) => (o.invoice && can("billing.invoices.manage") ? <Button size="sm" variant="link" onClick={() => void download(`/admin/billing/invoices/${o.invoice!.id}/pdf`, `${o.invoice!.number.replace(/\//g, "-")}.pdf`)}>{o.invoice.number}</Button> : o.invoice?.number ?? "—") },
        ]}
      />

      <h2 className="mb-2 mt-6 font-semibold">History</h2>
      <div className="card divide-y divide-line">
        {data.events.length === 0 && <p className="p-4 text-sm text-muted">Nothing yet.</p>}
        {data.events.map((e) => (
          <div key={e.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
            <span><span className="font-medium">{labelize(e.type)}</span>{e.data && typeof e.data.reason === "string" && <span className="text-muted">: {e.data.reason}</span>}{e.data && typeof e.data.days === "number" && <span className="text-muted"> ({e.data.days} days)</span>}</span>
            <span className="text-xs text-muted">{labelize(e.actorType)} · {formatTimestamp(e.createdAt)}</span>
          </div>
        ))}
      </div>

      {modal?.kind === "extend" && <ExtendModal userId={userId} family={modal.family!} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === "trial" && <TrialModal userId={userId} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === "cancel" && <CancelModal userId={userId} family={modal.family!} onClose={() => setModal(null)} onDone={done} />}
      {dialog}
    </>
  );
}

const Item = ({ k, v }: { k: string; v: string }) => (
  <div className="flex justify-between gap-3"><dt className="text-muted">{k}</dt><dd className="text-right font-medium">{v}</dd></div>
);

function ExtendModal({ userId, family, onClose, onDone }: { userId: string; family: string; onClose: () => void; onDone: (m: string) => Promise<void> }) {
  const [days, setDays] = useState("7");
  const [reason, setReason] = useState("");
  const s = useSubmit();
  return (
    <Modal open onClose={onClose} title="Extend plan" description="Live plans extend from their end date; expired plans restart today.">
      <div className="space-y-4">
        {s.error && <Alert kind="error">{s.error}</Alert>}
        <Input label="Days" type="number" min={1} max={365} value={days} onChange={(e) => setDays(e.target.value)} />
        <Textarea label="Reason (saved in the audit log)" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={s.busy} disabled={!(Number(days) > 0) || reason.trim().length < 5} onClick={() => void s.submit(async () => { await request(`/admin/billing/customers/${userId}/extend`, { method: "POST", body: { family, days: Number(days), reason } }); await onDone(`Extended by ${days} days.`); })}>Extend</Button>
        </div>
      </div>
    </Modal>
  );
}

function TrialModal({ userId, onClose, onDone }: { userId: string; onClose: () => void; onDone: (m: string) => Promise<void> }) {
  const { can } = useAuth();
  const plans = useQuery(() => request<{ plans: Array<{ code: string; name: string; family: string; isActive: boolean }> }>("/admin/billing/plans"), []);
  const [planCode, setPlan] = useState("PRO");
  const [days, setDays] = useState("14");
  const [complimentary, setComp] = useState(false);
  const [reason, setReason] = useState("");
  const s = useSubmit();
  return (
    <Modal open onClose={onClose} title="Grant a plan" description="Trials have a day limit for sales. Complimentary plans need the manage subscriptions permission.">
      <div className="space-y-4">
        {s.error && <Alert kind="error">{s.error}</Alert>}
        <Select label="Plan" value={planCode} onChange={(e) => setPlan(e.target.value)} options={(plans.data?.plans ?? []).filter((p) => p.isActive).map((p) => ({ value: p.code, label: `${p.name} (${GROUP_LABELS[p.family] ?? p.family})` }))} />
        <Input label="Days" type="number" min={1} value={days} onChange={(e) => setDays(e.target.value)} />
        {can("billing.subscriptions.manage") && <Checkbox label="Complimentary (not a trial, no day limit)" checked={complimentary} onChange={(e) => setComp(e.target.checked)} />}
        <Textarea label="Reason (saved in the audit log)" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={s.busy} disabled={!(Number(days) > 0) || reason.trim().length < 5} onClick={() => void s.submit(async () => { await request(`/admin/billing/customers/${userId}/trial`, { method: "POST", body: { planCode, days: Number(days), complimentary, reason } }); await onDone(complimentary ? "Complimentary plan added." : "Trial started."); })}>Grant</Button>
        </div>
      </div>
    </Modal>
  );
}

function CancelModal({ userId, family, onClose, onDone }: { userId: string; family: string; onClose: () => void; onDone: (m: string) => Promise<void> }) {
  const [immediate, setImmediate] = useState(false);
  const [reason, setReason] = useState("");
  const s = useSubmit();
  return (
    <Modal open onClose={onClose} title="Cancel plan" description="No money is returned here. Use Payments and refunds for a refund.">
      <div className="space-y-4">
        {s.error && <Alert kind="error">{s.error}</Alert>}
        <Checkbox label="End it now (otherwise it ends on its end date)" checked={immediate} onChange={(e) => setImmediate(e.target.checked)} />
        <Textarea label="Reason (saved in the audit log)" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Back</Button>
          <Button variant="danger" loading={s.busy} disabled={reason.trim().length < 5} onClick={() => void s.submit(async () => { await request(`/admin/billing/customers/${userId}/cancel`, { method: "POST", body: { family, immediate, reason } }); await onDone(immediate ? "Plan cancelled." : "Plan will end on its end date."); })}>Cancel plan</Button>
        </div>
      </div>
    </Modal>
  );
}
