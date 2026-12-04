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
import { PLAN_STATUS_TONE, rupees, toPaise, toRupeeText, useSubmit } from "./shared";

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
  createdById: string;
  approvedById: string | null;
  createdAt: string;
}

const value = (c: Coupon) =>
  c.type === "PERCENT" ? `${c.percentOff}% off${c.maxDiscountPaise ? ` (up to ${rupees(c.maxDiscountPaise)})` : ""}` : c.type === "FLAT" ? `${rupees(c.flatOffPaise)} off` : c.type === "EXTRA_DAYS" ? `${c.extraDays} extra days` : c.type === "FREE_PLAN" ? `${c.freePlanCode} free for ${c.freePlanDays} days` : `Free ${c.freeAddons?.map((a) => `${labelize(a.code)} x${a.quantity}`).join(", ")}`;

export function CouponsTab() {
  const { can, profile } = useAuth();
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
                {c.status === "PENDING_APPROVAL" && can("billing.coupons.approve") && c.createdById !== profile?.id && (
                  <Button size="sm" onClick={() => confirm({ title: `Approve ${c.code}`, message: `${value(c)}. It becomes active right away.`, confirmLabel: "Approve", onConfirm: async () => { await request(`/admin/billing/coupons/${c.id}/approve`, { method: "POST", body: {} }); setMsg(`${c.code} approved.`); await reload(); } })}>Approve</Button>
                )}
                {manage && !["EXPIRED", "ARCHIVED"].includes(c.status) && <Button size="sm" variant="secondary" onClick={() => setEditing(c)}>Edit</Button>}
                {manage && c.status === "ACTIVE" && <Button size="sm" variant="ghost" onClick={() => status(c, "PAUSED")}>Pause</Button>}
                {manage && (c.status === "PAUSED" || c.status === "DRAFT") && <Button size="sm" variant="ghost" onClick={() => status(c, "ACTIVE")}>Turn on</Button>}
                {manage && c.status !== "ARCHIVED" && <Button size="sm" variant="ghost" onClick={() => status(c, "ARCHIVED")}>Archive</Button>}
              </span>
            ),
          },
        ]}
      />
      {data && <Pagination page={data.page} totalPages={data.totalPages} total={data.total} onPage={list.setPage} />}
      {editing && <CouponForm coupon={editing === "new" ? null : editing} onClose={() => setEditing(null)} onDone={async (m) => { setEditing(null); setMsg(m); await reload(); }} />}
      {viewing && <CouponDetail coupon={viewing} onClose={() => setViewing(null)} />}
      {dialog}
    </>
  );
}

const dayInput = (iso: string | null | undefined) => (iso ? new Date(iso).toISOString().slice(0, 10) : "");
const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

function CouponForm({ coupon, onClose, onDone }: { coupon: Coupon | null; onClose: () => void; onDone: (m: string) => Promise<void> }) {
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
    segKinds: coupon?.segmentRules?.propertyKinds?.join(", ") ?? "",
    segJoined: String(coupon?.segmentRules?.joinedWithinDays ?? ""),
    segExpired: String(coupon?.segmentRules?.expiredMoreThanDays ?? ""),
    segNeverPaid: coupon?.segmentRules?.neverPaid ?? false,
    validFrom: dayInput(coupon?.validFrom ?? new Date().toISOString()),
    validTo: dayInput(coupon?.validTo ?? new Date(Date.now() + 30 * 86_400_000).toISOString()),
    planCodes: coupon?.planCodes?.join(", ") ?? "",
    periodMonths: coupon?.periodMonths?.join(", ") ?? "",
    addonCodes: coupon?.addonCodes?.join(", ") ?? "",
    minAmount: toRupeeText(coupon?.minAmountPaise ?? 0),
    appliesTo: coupon?.appliesTo ?? "FIRST_PERIOD",
    renewalsCount: String(coupon?.renewalsCount ?? "1"),
    maxTotal: String(coupon?.maxRedemptionsTotal ?? ""),
    maxPerUser: String(coupon?.maxRedemptionsPerUser ?? "1"),
    firstPurchaseOnly: coupon?.firstPurchaseOnly ?? false,
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const s = useSubmit();
  const save = (draft: boolean) =>
    s.submit(async () => {
      const seg = { ...(f.segCities ? { cities: list(f.segCities) } : {}), ...(f.segKinds ? { propertyKinds: list(f.segKinds).map((x) => x.toUpperCase()) } : {}), ...(f.segJoined ? { joinedWithinDays: Number(f.segJoined) } : {}), ...(f.segExpired ? { expiredMoreThanDays: Number(f.segExpired) } : {}), ...(f.segNeverPaid ? { neverPaid: true } : {}) };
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
        planCodes: f.planCodes ? list(f.planCodes).map((x) => x.toUpperCase()) : null,
        periodMonths: f.periodMonths ? list(f.periodMonths).map(Number) : null,
        addonCodes: f.addonCodes ? list(f.addonCodes).map((x) => x.toUpperCase()) : null,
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
    <Modal open onClose={onClose} size="lg" title={coupon ? `Edit ${coupon.code}` : "New coupon"} description={locked ? "This coupon is live: you can change the title, description, end date and limits only." : "Big discounts (over 50%, above the approval limit, or a free plan) need a second person to approve."}>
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
          {f.type === "FREE_PLAN" && <><Select label="Plan" value={f.freePlanCode} onChange={set("freePlanCode")} disabled={locked} options={[{ value: "STARTER", label: "Landlord Starter" }, { value: "PRO", label: "Landlord Pro" }, { value: "PG_STARTER", label: "PG Starter" }, { value: "PG_PRO", label: "PG Pro" }]} /><Input label="Days" type="number" min={1} value={f.freePlanDays} onChange={set("freePlanDays")} disabled={locked} /></>}
          {f.type === "FREE_ADDON" && <><Select label="Add-on" value={f.freeAddonCode} onChange={set("freeAddonCode")} disabled={locked} options={["TENANT_REPORT", "OWNERSHIP_VERIFICATION", "LISTING_BOOST_7", "LISTING_BOOST_15", "LISTING_BOOST_30"].map((v) => ({ value: v, label: labelize(v) }))} /><Input label="Quantity" type="number" min={1} value={f.freeAddonQty} onChange={set("freeAddonQty")} disabled={locked} /></>}
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Select label="Who can use it" value={f.audience} onChange={set("audience")} disabled={locked} options={[{ value: "PUBLIC", label: "Everyone with the code" }, { value: "ASSIGNED", label: "Only chosen landlords" }, { value: "SEGMENT", label: "A segment" }, { value: "REFERRAL", label: "Referral" }]} />
          <Input label="Starts" type="date" value={f.validFrom} onChange={set("validFrom")} disabled={locked} />
          <Input label="Ends" type="date" value={f.validTo} onChange={set("validTo")} />
        </div>
        {f.audience === "SEGMENT" && (
          <div className="grid gap-3 rounded-control border border-line p-3 sm:grid-cols-2">
            <Input label="Cities (comma separated)" value={f.segCities} onChange={set("segCities")} disabled={locked} />
            <Input label="Property kinds (RESIDENTIAL, PG)" value={f.segKinds} onChange={set("segKinds")} disabled={locked} />
            <Input label="Joined within days" type="number" value={f.segJoined} onChange={set("segJoined")} disabled={locked} />
            <Input label="Plan expired more than days ago" type="number" value={f.segExpired} onChange={set("segExpired")} disabled={locked} />
            <Checkbox label="Never paid before" checked={f.segNeverPaid} onChange={(e) => setF((x) => ({ ...x, segNeverPaid: e.target.checked }))} disabled={locked} />
          </div>
        )}
        {f.type !== "FREE_PLAN" && f.type !== "FREE_ADDON" && (
          <div className="grid gap-3 sm:grid-cols-3">
            <Input label="Only plans (optional)" placeholder="PRO, STARTER" value={f.planCodes} onChange={set("planCodes")} disabled={locked} />
            <Input label="Only periods in months (optional)" placeholder="12, 24" value={f.periodMonths} onChange={set("periodMonths")} disabled={locked} />
            <Input label="Only add-ons (optional)" placeholder="TENANT_REPORT" value={f.addonCodes} onChange={set("addonCodes")} disabled={locked} />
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
  totalDiscountPaise: number;
  redemptions: Array<{ id: string; status: string; discountPaise: number; createdAt: string; user: { fullName: string; phoneNumber: string | null } | null }>;
}

function CouponDetail({ coupon, onClose }: { coupon: Coupon; onClose: () => void }) {
  const { can } = useAuth();
  const { data, loading, error, reload } = useQuery(() => request<CouponDetailData>(`/admin/billing/coupons/${coupon.id}`), [coupon.id]);
  const [phones, setPhones] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const s = useSubmit();
  return (
    <Modal open onClose={onClose} size="lg" title={coupon.code} description={`${coupon.title} · ${value(coupon)}`}>
      {error && <Alert kind="error">{error}</Alert>}
      {loading || !data ? <Spinner className="text-brand" /> : (
        <div className="space-y-4 text-sm">
          <div className="grid gap-2 sm:grid-cols-2">
            <p>Created by: <b>{data.createdBy ?? "—"}</b></p>
            <p>Approved by: <b>{data.approvedBy ?? "—"}</b></p>
            <p>Used: <b>{data.coupon.redemptionsCount}{data.coupon.maxRedemptionsTotal ? ` of ${data.coupon.maxRedemptionsTotal}` : ""}</b></p>
            <p>Total discount given: <b>{rupees(data.totalDiscountPaise)}</b></p>
            {coupon.audience === "ASSIGNED" && <p>Assigned to: <b>{data.assigned} landlords</b></p>}
          </div>
          {coupon.audience === "ASSIGNED" && can("billing.coupons.manage") && (
            <div className="rounded-control border border-line p-3">
              {msg && <Alert kind="success" className="mb-2">{msg}</Alert>}
              {s.error && <Alert kind="error" className="mb-2">{s.error}</Alert>}
              <Textarea label="Give to landlords (phone numbers with +91, one per line)" rows={3} value={phones} onChange={(e) => setPhones(e.target.value)} />
              <Button size="sm" className="mt-2" loading={s.busy} disabled={!phones.trim()} onClick={() => void s.submit(async () => { const out = await request<{ assigned: number; notFound: number }>(`/admin/billing/coupons/${coupon.id}/assign`, { method: "POST", body: { phones: phones.split(/[\s,]+/).map((p) => p.trim()).filter(Boolean) } }); setMsg(`Assigned to ${out.assigned}.${out.notFound ? ` ${out.notFound} not found.` : ""}`); setPhones(""); await reload(); })}>Assign and notify</Button>
            </div>
          )}
          <div>
            <h3 className="mb-1 font-semibold">Uses</h3>
            {data.redemptions.length === 0 ? <p className="text-muted">Not used yet.</p> : (
              <ul className="divide-y divide-line">
                {data.redemptions.map((r) => (
                  <li key={r.id} className="flex flex-wrap justify-between gap-2 py-1.5">
                    <span>{r.user?.fullName ?? "Unknown"} <span className="text-muted">{r.user?.phoneNumber}</span></span>
                    <span className="flex items-center gap-2"><span>{r.discountPaise ? rupees(r.discountPaise) : ""}</span><Badge tone={PLAN_STATUS_TONE[r.status]}>{labelize(r.status)}</Badge><span className="text-xs text-muted">{formatTimestamp(r.createdAt)}</span></span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
