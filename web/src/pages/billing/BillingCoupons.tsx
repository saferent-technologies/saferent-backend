import { Plus } from "lucide-react";
import { useState } from "react";
import { DataTable, Pagination } from "@/components/data/DataTable";
import { ListToolbar } from "@/components/data/ListToolbar";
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
import { request } from "@/services/api";
import type { Paged } from "@/types/auth";
import { formatDate, formatTimestamp, labelize } from "@/utils/format";
import { CouponAssign, CouponImage } from "./CouponAssign";
import { download, GROUP_LABELS, PLAN_STATUS_TONE, rupees, toPaise, toRupeeText, useSubmit } from "./shared";

export interface Coupon {
  id: string;
  code: string;
  title: string;
  description: string | null;
  type: "PERCENT" | "FLAT" | "EXTRA_DAYS" | "FREE_PLAN" | "FREE_ADDON";
  percentOff: number | null;
  maxDiscountPaise: number | null;
  flatOffPaise: number | null;
  extraDays: number | null;
  freePlanCode: string | null;
  freePlanDays: number | null;
  freeAddons: Array<{ code: string; quantity: number }> | null;
  audience: "ASSIGNED" | "SEGMENT" | "PUBLIC" | "REFERRAL";
  segmentRules: { propertyKinds?: string[]; cities?: string[]; joinedWithinDays?: number; expiredMoreThanDays?: number; neverPaid?: boolean } | null;
  validFrom: string;
  validTo: string;
  status: string;
  planCodes: string[] | null;
  periodMonths: number[] | null;
  addonCodes: string[] | null;
  minAmountPaise: number;
  appliesTo: "FIRST_PERIOD" | "N_RENEWALS";
  renewalsCount: number | null;
  maxRedemptionsTotal: number | null;
  maxRedemptionsPerUser: number;
  firstPurchaseOnly: boolean;
  redemptionsCount: number;
  imageUrl: string | null;
  createdById: string;
  approvedById: string | null;
  createdAt: string;
}

const value = (c: Coupon) =>
  c.type === "PERCENT" ? `${c.percentOff}% off${c.maxDiscountPaise ? ` (up to ${rupees(c.maxDiscountPaise)})` : ""}` : c.type === "FLAT" ? `${rupees(c.flatOffPaise)} off` : c.type === "EXTRA_DAYS" ? `${c.extraDays} extra days` : c.type === "FREE_PLAN" ? `${c.freePlanCode} free for ${c.freePlanDays} days` : `Free ${c.freeAddons?.map((a) => `${labelize(a.code)} x${a.quantity}`).join(", ")}`;

export function CouponsTab() {
  const { can, profile, roles } = useAuth();
  const superAdmin = roles.some((r) => r.key === "SUPER_ADMIN");
  const list = useListParams(["status", "audience"]);
  const { data, loading, error, reload } = useQuery(() => request<Paged<Coupon>>("/admin/billing/coupons", { query: list.query }), [list.query]);
  const [editing, setEditing] = useState<Coupon | "new" | null>(null);
  const [viewing, setViewing] = useState<Coupon | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();
  const manage = can("billing.coupons.manage");
  const status = (c: Coupon, to: "ACTIVE" | "PAUSED" | "ARCHIVED") =>
    confirm({ title: `${labelize(to === "ACTIVE" ? "activate" : to === "PAUSED" ? "pause" : "archive")} ${c.code}`, message: to === "ARCHIVED" ? "Archived coupons can't be used or edited again." : to === "PAUSED" ? "Landlords can't use it until you turn it on again." : "Landlords can use it right away.", tone: to === "ARCHIVED" ? "danger" : "primary", confirmLabel: "Confirm", onConfirm: async () => { await request(`/admin/billing/coupons/${c.id}/status`, { method: "POST", body: { status: to } }); setMsg(`${c.code} updated.`); await reload(); } });

  return (
    <>
      {msg && <Alert kind="success" className="mb-4">{msg}</Alert>}
      <ListToolbar
        search={list.q}
        onSearch={list.setSearch}
        placeholder="Search code or title"
        filters={[
          { name: "status", label: "Status", options: ["PENDING_APPROVAL", "ACTIVE", "PAUSED", "DRAFT", "EXPIRED", "ARCHIVED"].map((v) => ({ value: v, label: labelize(v) })) },
          { name: "audience", label: "Who", options: [{ value: "PUBLIC", label: "Everyone" }, { value: "ASSIGNED", label: "Chosen landlords" }, { value: "SEGMENT", label: "A segment" }, { value: "REFERRAL", label: "Referral" }] },
        ]}
        values={list.filters}
        onFilter={list.setFilter}
        actions={manage && <Button leftIcon={<Plus className="size-4" />} onClick={() => setEditing("new")}>New coupon</Button>}
      />
      <DataTable
        rows={data?.items}
        loading={loading}
        error={error}
        rowKey={(c) => c.id}
        empty="No coupons yet."
        onRowClick={(c) => setViewing(c)}
        columns={[
          { key: "code", header: "Code", render: (c) => <span><span className="block font-mono font-semibold">{c.code}</span><span className="text-xs text-muted">{c.title}</span></span> },
          { key: "value", header: "Offer", render: (c) => value(c) },
          { key: "who", header: "Who", render: (c) => labelize(c.audience), className: "hidden lg:table-cell" },
          { key: "valid", header: "Valid", render: (c) => <span className="text-xs">{formatDate(c.validFrom)} to {formatDate(c.validTo)}</span>, className: "hidden lg:table-cell" },
          { key: "used", header: "Used", render: (c) => `${c.redemptionsCount}${c.maxRedemptionsTotal ? ` / ${c.maxRedemptionsTotal}` : ""}` },
          { key: "status", header: "Status", render: (c) => <Badge tone={PLAN_STATUS_TONE[c.status]}>{labelize(c.status)}</Badge> },
          {
            key: "act",
            header: "",
            className: "text-right",
            render: (c) => (
              <span className="flex flex-wrap justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                {c.status === "PENDING_APPROVAL" && can("billing.coupons.approve") && (c.createdById !== profile?.id || superAdmin) && (
                  <>
                    <Button size="sm" onClick={() => confirm({ title: `Approve ${c.code}`, message: `${value(c)}. It becomes active right away.`, confirmLabel: "Approve", onConfirm: async () => { await request(`/admin/billing/coupons/${c.id}/approve`, { method: "POST", body: {} }); setMsg(`${c.code} approved and active.`); await reload(); } })}>Approve</Button>
                    <Button size="sm" variant="ghost" onClick={() => confirm({ title: `Send back ${c.code}`, message: "It goes back to the creator as a draft.", tone: "danger", confirmLabel: "Send back", reason: { label: "Reason (the creator sees it)", required: true, minLength: 5 }, onConfirm: async (reason) => { await request(`/admin/billing/coupons/${c.id}/reject`, { method: "POST", body: { reason } }); setMsg(`${c.code} sent back.`); await reload(); } })}>Reject</Button>
                  </>
                )}
                {c.status === "PENDING_APPROVAL" && c.createdById === profile?.id && !superAdmin && <Badge tone="warning">Waiting for another approver</Badge>}
                {manage && !["EXPIRED", "ARCHIVED"].includes(c.status) && <Button size="sm" variant="secondary" onClick={() => setEditing(c)}>Edit</Button>}
                {manage && c.status === "ACTIVE" && <Button size="sm" variant="ghost" onClick={() => status(c, "PAUSED")}>Pause</Button>}
                {manage && (c.status === "PAUSED" || c.status === "DRAFT") && <Button size="sm" variant="ghost" onClick={() => status(c, "ACTIVE")}>Turn on</Button>}
                {manage && c.status !== "ARCHIVED" && <Button size="sm" variant="ghost" onClick={() => status(c, "ARCHIVED")}>Archive</Button>}
                {manage && c.redemptionsCount === 0 && (
                  <Button size="sm" variant="ghost" className="text-danger" onClick={() => confirm({ title: `Delete ${c.code}`, message: "The coupon is removed for good, along with who it was given to. Coupons that were already used can't be deleted (archive them instead).", tone: "danger", confirmLabel: "Delete", reason: { label: "Reason (saved in the audit log)", required: true, minLength: 5 }, onConfirm: async (reason) => { await request(`/admin/billing/coupons/${c.id}`, { method: "DELETE", body: { reason } }); setMsg(`${c.code} deleted.`); await reload(); } })}>Delete</Button>
                )}
              </span>
            ),
          },
        ]}
      />
      {data && <Pagination page={data.page} totalPages={data.totalPages} total={data.total} onPage={list.setPage} />}
      {editing && <CouponForm superAdmin={superAdmin} coupon={editing === "new" ? null : editing} onClose={() => setEditing(null)} onDone={async (m) => { setEditing(null); setMsg(m); await reload(); }} />}
      {viewing && <CouponDetail coupon={viewing} onClose={() => setViewing(null)} />}
      {dialog}
    </>
  );
}

const GROUP_OPTIONS = ["RESIDENTIAL", "PG", "COMMERCIAL", "LAND"].map((v) => ({ value: v, label: GROUP_LABELS[v] ?? v }));
const PERIOD_OPTIONS = [1, 3, 6, 12, 24].map((m) => ({ value: String(m), label: m === 1 ? "Monthly" : m === 12 ? "Yearly" : m === 24 ? "2 years" : `${m} months` }));

/** Multi choice dropdown: shows the chosen items, opens a list of checkboxes. */
function PickList({ label, options, values, onChange, disabled, emptyLabel = "None" }: { label: string; options: Array<{ value: string; label: string }>; values: string[]; onChange: (v: string[]) => void; disabled?: boolean; emptyLabel?: string }) {
  const chosen = options.filter((o) => values.includes(o.value)).map((o) => o.label);
  return (
    <div className="w-full">
      <span className="mb-1.5 block text-sm font-medium text-ink-2">{label}</span>
      <details className={`group relative ${disabled ? "pointer-events-none opacity-60" : ""}`}>
        <summary className="flex h-12 cursor-pointer list-none items-center justify-between gap-2 rounded-control border border-line bg-surface px-3.5 text-sm">
          <span className="truncate">{chosen.length ? chosen.join(", ") : <span className="text-muted">{emptyLabel}</span>}</span>
          <span aria-hidden className="text-muted">▾</span>
        </summary>
        <div className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-control border border-line bg-surface p-2 shadow-card">
          {options.length === 0 && <p className="p-2 text-sm text-muted">Loading…</p>}
          {options.map((o) => (
            <Checkbox key={o.value} className="w-full" label={o.label} checked={values.includes(o.value)} onChange={(e) => onChange(e.target.checked ? [...values, o.value] : values.filter((v) => v !== o.value))} />
          ))}
          {values.length > 0 && <button type="button" className="mt-1 text-xs text-brand-dark hover:underline" onClick={() => onChange([])}>Clear</button>}
        </div>
      </details>
    </div>
  );
}

const dayInput = (iso: string | null | undefined) => (iso ? new Date(iso).toISOString().slice(0, 10) : "");
const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

function CouponForm({ coupon, superAdmin, onClose, onDone }: { coupon: Coupon | null; superAdmin: boolean; onClose: () => void; onDone: (m: string) => Promise<void> }) {
  const active = coupon?.status === "ACTIVE";
  const [f, setF] = useState({
    code: coupon?.code ?? "",
    title: coupon?.title ?? "",
    description: coupon?.description ?? "",
    type: coupon?.type ?? "PERCENT",
    percentOff: String(coupon?.percentOff ?? "10"),
    maxDiscount: toRupeeText(coupon?.maxDiscountPaise),
    flatOff: toRupeeText(coupon?.flatOffPaise),
    extraDays: String(coupon?.extraDays ?? "30"),
    freePlanCode: coupon?.freePlanCode ?? "PRO",
    freePlanDays: String(coupon?.freePlanDays ?? "30"),
    freeAddonCode: coupon?.freeAddons?.[0]?.code ?? "TENANT_REPORT",
    freeAddonQty: String(coupon?.freeAddons?.[0]?.quantity ?? "1"),
    audience: coupon?.audience ?? "PUBLIC",
    segCities: coupon?.segmentRules?.cities?.join(", ") ?? "",
    segJoined: String(coupon?.segmentRules?.joinedWithinDays ?? ""),
    segExpired: String(coupon?.segmentRules?.expiredMoreThanDays ?? ""),
    segNeverPaid: coupon?.segmentRules?.neverPaid ?? false,
    validFrom: dayInput(coupon?.validFrom ?? new Date().toISOString()),
    validTo: dayInput(coupon?.validTo ?? new Date(Date.now() + 30 * 86_400_000).toISOString()),
    planCodes: coupon?.planCodes ?? ([] as string[]),
    periodMonths: (coupon?.periodMonths ?? []).map(String),
    addonCodes: coupon?.addonCodes ?? ([] as string[]),
    segKindList: (coupon?.segmentRules?.propertyKinds ?? []) as string[],
    minAmount: toRupeeText(coupon?.minAmountPaise ?? 0),
    appliesTo: coupon?.appliesTo ?? "FIRST_PERIOD",
    renewalsCount: String(coupon?.renewalsCount ?? "1"),
    maxTotal: String(coupon?.maxRedemptionsTotal ?? ""),
    maxPerUser: String(coupon?.maxRedemptionsPerUser ?? "1"),
    firstPurchaseOnly: coupon?.firstPurchaseOnly ?? false,
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const s = useSubmit();
  const catalog = useQuery(() => request<{ plans: Array<{ code: string; name: string; family: string; isActive: boolean }>; addons: Array<{ code: string; name: string; isActive: boolean }> }>("/admin/billing/plans"), []);
  const planOptions = (catalog.data?.plans ?? []).map((p) => ({ value: p.code, label: `${p.name} (${GROUP_LABELS[p.family] ?? p.family})${p.isActive ? "" : " (hidden)"}` }));
  const addonOptions = (catalog.data?.addons ?? []).map((a) => ({ value: a.code, label: `${a.name}${a.isActive ? "" : " (hidden)"}` }));
  const save = (draft: boolean) =>
    s.submit(async () => {
      const seg = { ...(f.segCities ? { cities: list(f.segCities) } : {}), ...(f.segKindList.length ? { propertyKinds: f.segKindList } : {}), ...(f.segJoined ? { joinedWithinDays: Number(f.segJoined) } : {}), ...(f.segExpired ? { expiredMoreThanDays: Number(f.segExpired) } : {}), ...(f.segNeverPaid ? { neverPaid: true } : {}) };
      const body = {
        code: f.code,
        title: f.title,
        description: f.description || null,
        type: f.type,
        percentOff: f.type === "PERCENT" ? Number(f.percentOff) : null,
        maxDiscountPaise: f.type === "PERCENT" && f.maxDiscount ? toPaise(f.maxDiscount) : null,
        flatOffPaise: f.type === "FLAT" ? toPaise(f.flatOff) : null,
        extraDays: f.type === "EXTRA_DAYS" ? Number(f.extraDays) : null,
        freePlanCode: f.type === "FREE_PLAN" ? f.freePlanCode : null,
        freePlanDays: f.type === "FREE_PLAN" ? Number(f.freePlanDays) : null,
        freeAddons: f.type === "FREE_ADDON" ? [{ code: f.freeAddonCode, quantity: Number(f.freeAddonQty) }] : null,
        audience: f.audience,
        segmentRules: f.audience === "SEGMENT" ? seg : null,
        validFrom: new Date(`${f.validFrom}T00:00:00+05:30`).toISOString(),
        validTo: new Date(`${f.validTo}T23:59:59+05:30`).toISOString(),
        planCodes: f.planCodes.length ? f.planCodes : null,
        periodMonths: f.periodMonths.length ? f.periodMonths.map(Number) : null,
        addonCodes: f.addonCodes.length ? f.addonCodes : null,
        minAmountPaise: toPaise(f.minAmount),
        appliesTo: f.appliesTo,
        renewalsCount: f.appliesTo === "N_RENEWALS" ? Number(f.renewalsCount) : null,
        maxRedemptionsTotal: f.maxTotal ? Number(f.maxTotal) : null,
        maxRedemptionsPerUser: Number(f.maxPerUser || 1),
        firstPurchaseOnly: f.firstPurchaseOnly,
        saveAsDraft: draft,
      };
      const out = coupon ? await request<Coupon>(`/admin/billing/coupons/${coupon.id}`, { method: "PUT", body }) : await request<Coupon>("/admin/billing/coupons", { method: "POST", body });
      await onDone(out.status === "PENDING_APPROVAL" ? `${out.code} saved. Another person with approval rights must approve it.` : `${out.code} saved (${labelize(out.status)}).`);
    });
  const locked = active; // live coupons: only title, description, end date and limits
  return (
    <Modal open onClose={onClose} size="lg" title={coupon ? `Edit ${coupon.code}` : "New coupon"} description={locked ? "This coupon is live: you can change the title, description, end date and limits only." : superAdmin ? "You're Super Admin: big coupons you save go live at once (recorded as approved by you)." : "Big discounts (over 50%, above the approval limit, or a free plan) need approval from a Super Admin or Finance Admin."}>
      <div className="space-y-4">
        {s.error && <Alert kind="error">{s.error}</Alert>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Input label="Code" value={f.code} onChange={(e) => setF((x) => ({ ...x, code: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") }))} disabled={!!coupon} maxLength={20} hint="4 to 20 letters or numbers" />
          <Input label="Title (landlords see it)" value={f.title} onChange={set("title")} maxLength={80} />
        </div>
        <Textarea label="Description (optional)" rows={2} value={f.description} onChange={set("description")} maxLength={300} />
        <div className="grid gap-3 sm:grid-cols-3">
          <Select label="Type" value={f.type} onChange={set("type")} disabled={locked} options={[{ value: "PERCENT", label: "Percent off" }, { value: "FLAT", label: "Flat amount off" }, { value: "EXTRA_DAYS", label: "Extra days" }, { value: "FREE_PLAN", label: "Free plan (no payment)" }, { value: "FREE_ADDON", label: "Free add-on (no payment)" }]} />
          {f.type === "PERCENT" && <><Input label="Percent off" type="number" min={1} max={100} value={f.percentOff} onChange={set("percentOff")} disabled={locked} /><Input label="Max discount (₹, optional)" type="number" min={0} value={f.maxDiscount} onChange={set("maxDiscount")} disabled={locked} /></>}
          {f.type === "FLAT" && <Input label="Amount off (₹)" type="number" min={1} value={f.flatOff} onChange={set("flatOff")} disabled={locked} />}
          {f.type === "EXTRA_DAYS" && <Input label="Extra days" type="number" min={1} value={f.extraDays} onChange={set("extraDays")} disabled={locked} />}
          {f.type === "FREE_PLAN" && <><Select label="Plan" value={f.freePlanCode} onChange={set("freePlanCode")} disabled={locked} options={planOptions} /><Input label="Days" type="number" min={1} value={f.freePlanDays} onChange={set("freePlanDays")} disabled={locked} /></>}
          {f.type === "FREE_ADDON" && <><Select label="Add-on" value={f.freeAddonCode} onChange={set("freeAddonCode")} disabled={locked} options={addonOptions} /><Input label="Quantity" type="number" min={1} value={f.freeAddonQty} onChange={set("freeAddonQty")} disabled={locked} /></>}
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Select label="Who can use it" value={f.audience} onChange={set("audience")} disabled={locked} options={[{ value: "PUBLIC", label: "Everyone with the code" }, { value: "ASSIGNED", label: "Only chosen landlords" }, { value: "SEGMENT", label: "A segment" }, { value: "REFERRAL", label: "Referral" }]} />
          <Input label="Starts" type="date" value={f.validFrom} onChange={set("validFrom")} disabled={locked} />
          <Input label="Ends" type="date" value={f.validTo} onChange={set("validTo")} />
        </div>
        {f.audience === "SEGMENT" && (
          <div className="grid gap-3 rounded-control border border-line p-3 sm:grid-cols-2">
            <Input label="Cities (comma separated)" value={f.segCities} onChange={set("segCities")} disabled={locked} />
            <PickList label="Landlords who have (any of)" options={GROUP_OPTIONS} values={f.segKindList} disabled={locked} onChange={(v) => setF((x) => ({ ...x, segKindList: v }))} />
            <Input label="Joined within days" type="number" value={f.segJoined} onChange={set("segJoined")} disabled={locked} />
            <Input label="Plan expired more than days ago" type="number" value={f.segExpired} onChange={set("segExpired")} disabled={locked} />
            <Checkbox label="Never paid before" checked={f.segNeverPaid} onChange={(e) => setF((x) => ({ ...x, segNeverPaid: e.target.checked }))} disabled={locked} />
          </div>
        )}
        {f.type !== "FREE_PLAN" && f.type !== "FREE_ADDON" && (
          <div className="grid gap-3 sm:grid-cols-3">
            <PickList label="Works on plans" emptyLabel="Any plan" options={planOptions} values={f.planCodes} disabled={locked} onChange={(v) => setF((x) => ({ ...x, planCodes: v }))} />
            <PickList label="Works on periods" emptyLabel="Any period" options={PERIOD_OPTIONS} values={f.periodMonths} disabled={locked} onChange={(v) => setF((x) => ({ ...x, periodMonths: v }))} />
            <PickList label="Works on add-ons" emptyLabel="No add-ons" options={addonOptions} values={f.addonCodes} disabled={locked} onChange={(v) => setF((x) => ({ ...x, addonCodes: v }))} />
            <Input label="Minimum order (₹)" type="number" min={0} value={f.minAmount} onChange={set("minAmount")} disabled={locked} />
            <Select label="Applies to" value={f.appliesTo} onChange={set("appliesTo")} disabled={locked} options={[{ value: "FIRST_PERIOD", label: "First purchase / period" }, { value: "N_RENEWALS", label: "Renewals" }]} />
            {f.appliesTo === "N_RENEWALS" && <Input label="Number of renewals" type="number" min={1} value={f.renewalsCount} onChange={set("renewalsCount")} disabled={locked} />}
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-3">
          <Input label="Total uses (empty = no limit)" type="number" min={1} value={f.maxTotal} onChange={set("maxTotal")} />
          <Input label="Uses per landlord" type="number" min={1} max={10} value={f.maxPerUser} onChange={set("maxPerUser")} />
          <Checkbox label="First purchase only" checked={f.firstPurchaseOnly} onChange={(e) => setF((x) => ({ ...x, firstPurchaseOnly: e.target.checked }))} disabled={locked} />
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          {!locked && <Button variant="ghost" loading={s.busy} onClick={() => void save(true)}>Save as draft</Button>}
          <Button loading={s.busy} disabled={f.code.length < 4 || f.title.trim().length < 2} onClick={() => void save(false)}>{locked ? "Save" : "Save and turn on"}</Button>
        </div>
      </div>
    </Modal>
  );
}

interface CouponDetailData {
  coupon: Coupon;
  createdBy: string | null;
  approvedBy: string | null;
  assigned: number;
  usedCount: number;
  totalDiscountPaise: number;
  redemptions: Array<{
    id: string;
    status: "REDEEMED" | "RESERVED" | "RELEASED";
    discountPaise: number;
    createdAt: string;
    usedAt: string | null;
    user: { id: string; fullName: string; phoneNumber: string | null };
    order: { id: string; purpose: string; title: string; pricePaise: number; paidPaise: number; status: string; invoice: { id: string; number: string } | null } | null;
    redeemedWithoutPayment: boolean;
  }>;
  assignments: Array<{ user: { id: string; fullName: string; phoneNumber: string | null }; givenAt: string; notifiedAt: string | null; used: boolean }>;
}

const USE_LABEL: Record<string, string> = { REDEEMED: "Used", RESERVED: "In checkout now", RELEASED: "Checkout not finished" };

function CouponDetail({ coupon, onClose }: { coupon: Coupon; onClose: () => void }) {
  const { can } = useAuth();
  const { data, loading, error, reload } = useQuery(() => request<CouponDetailData>(`/admin/billing/coupons/${coupon.id}`), [coupon.id]);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <Modal open onClose={onClose} size="lg" title={coupon.code} description={`${coupon.title} · ${value(coupon)}`}>
      {error && <Alert kind="error">{error}</Alert>}
      {loading || !data ? <Spinner className="text-brand" /> : (
        <div className="space-y-4 text-sm">
          <div className="grid gap-2 sm:grid-cols-2">
            <p>Created by: <b>{data.createdBy ?? "—"}</b></p>
            <p>Approved by: <b>{data.approvedBy ?? "—"}</b></p>
            <p>Used: <b>{data.usedCount}{data.coupon.maxRedemptionsTotal ? ` of ${data.coupon.maxRedemptionsTotal}` : ""}</b></p>
            <p>Total discount given: <b>{rupees(data.totalDiscountPaise)}</b></p>
            {coupon.audience === "ASSIGNED" && <p>Assigned to: <b>{data.assigned} landlords</b></p>}
          </div>
          {msg && <Alert kind="success">{msg}</Alert>}
          {can("billing.coupons.manage") && <CouponImage couponId={coupon.id} imageUrl={data.coupon.imageUrl} onChange={reload} />}
          {coupon.audience === "ASSIGNED" && can("billing.coupons.manage") && (
            <>
              {data.coupon.status !== "ACTIVE" && <Alert kind="info">Landlords are notified when this coupon becomes active.</Alert>}
              <CouponAssign couponId={coupon.id} onDone={async (m) => { setMsg(m); await reload(); }} />
            </>
          )}
          <div>
            <h3 className="mb-2 font-semibold">Who used it</h3>
            {data.redemptions.length === 0 ? <p className="text-muted">Not used yet.</p> : (
              <div className="overflow-x-auto rounded-control border border-line">
                <table className="w-full text-left text-xs sm:text-sm">
                  <thead className="bg-subtle/60 text-xs uppercase text-muted">
                    <tr><th className="px-3 py-2">Landlord</th><th className="px-3 py-2">When</th><th className="px-3 py-2">Bought</th><th className="px-3 py-2">Discount</th><th className="px-3 py-2">Status</th></tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {data.redemptions.map((r) => (
                      <tr key={r.id} className={r.status === "RELEASED" ? "text-muted" : ""}>
                        <td className="px-3 py-2"><span className="block font-medium">{r.user.fullName}</span><span className="text-xs text-muted">{r.user.phoneNumber}</span></td>
                        <td className="whitespace-nowrap px-3 py-2">{formatTimestamp(r.usedAt ?? r.createdAt)}</td>
                        <td className="px-3 py-2">
                          {r.order ? (
                            <>
                              <span className="block">{r.order.title}</span>
                              <span className="text-xs text-muted">{rupees(r.order.pricePaise)} price, paid {rupees(r.order.paidPaise)} with GST</span>
                              {r.order.invoice && can("billing.invoices.manage") && <button type="button" className="block text-xs text-brand-dark hover:underline" onClick={() => void download(`/admin/billing/invoices/${r.order!.invoice!.id}/pdf`, `${r.order!.invoice!.number.replace(/\//g, "-")}.pdf`)}>{r.order.invoice.number}</button>}
                            </>
                          ) : r.redeemedWithoutPayment ? <span>Redeemed without payment</span> : "—"}
                        </td>
                        <td className="px-3 py-2">{r.discountPaise ? rupees(r.discountPaise) : "—"}</td>
                        <td className="px-3 py-2"><Badge tone={PLAN_STATUS_TONE[r.status]}>{USE_LABEL[r.status] ?? labelize(r.status)}</Badge></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {data.redemptions.some((r) => r.status === "RELEASED") && <p className="mt-1 text-xs text-muted">"Checkout not finished" means the landlord applied the code but didn't pay. It isn't counted as a use.</p>}
          </div>
          {coupon.audience === "ASSIGNED" && (
            <div>
              <h3 className="mb-2 font-semibold">Given to ({data.assigned})</h3>
              {data.assignments.length === 0 ? <p className="text-muted">Not given to anyone yet.</p> : (
                <ul className="max-h-64 divide-y divide-line overflow-y-auto rounded-control border border-line">
                  {data.assignments.map((a) => (
                    <li key={a.user.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                      <span><span className="font-medium">{a.user.fullName}</span> <span className="text-xs text-muted">{a.user.phoneNumber}</span></span>
                      <span className="flex items-center gap-2 text-xs text-muted">
                        <span>Given {formatTimestamp(a.givenAt)}</span>
                        <Badge tone={a.notifiedAt ? "brand" : "neutral"}>{a.notifiedAt ? "Notified" : "Not notified yet"}</Badge>
                        {a.used && <Badge tone="success">Used</Badge>}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {data.assigned > data.assignments.length && <p className="mt-1 text-xs text-muted">Showing the latest {data.assignments.length}.</p>}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
