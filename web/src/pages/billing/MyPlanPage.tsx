import { Smartphone } from "lucide-react";
import { DataTable } from "@/components/data/DataTable";
import { PageHeader } from "@/components/PageHeader";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { useQuery } from "@/hooks/useQuery";
import { request } from "@/services/api";
import type { Paged } from "@/types/auth";
import { formatDate, labelize } from "@/utils/format";
import { download, PLAN_STATUS_TONE, rupees } from "./shared";

interface Me {
  plans: Array<{ family: string; groupLabel: string; propertyTypes: Array<{ key: string; label: string }> | null; plan: { code: string; name: string }; status: string; occupied: number; unitLimit: number | null; unitsUsed: number; endsAt: string | null; daysLeft: number | null; cancelAtPeriodEnd: boolean }>;
  uncovered: Array<{ typeKey: string; label: string; count: number }>;
  free: { status: string; listingEndsAt: string | null; firstTenancyUsed: boolean };
  banner: { type: string; message: string } | null;
}
interface HistoryRow { id: string; title: string; status: string; totalPaise: number; refundedPaise: number; paidAt: string | null; createdAt: string; invoice: { id: string; number: string } | null }

/** Landlord web view of their SafeRent plan. Buying and renewing happen in the app. */
export function MyPlanPage() {
  const me = useQuery(() => request<Me>("/billing/me"), []);
  const history = useQuery(() => request<Paged<HistoryRow>>("/billing/history", { query: { pageSize: 50 } }), []);
  if (me.error) return <Alert kind="error">{me.error}</Alert>;
  if (me.loading || !me.data) return <div className="card flex justify-center p-10"><Spinner className="text-brand" /></div>;
  const d = me.data;
  return (
    <>
      <PageHeader title="My plan" description="Your SafeRent plan, payments and invoices." />
      {d.banner && <Alert kind={d.banner.type === "EXPIRING" ? "warning" : "error"} className="mb-4">{d.banner.message}</Alert>}
      {d.uncovered.length > 0 && <Alert kind="warning" className="mb-4">No plan covers: {d.uncovered.map((u) => `${u.label} (${u.count})`).join(", ")}. Choose a plan for them, or SafeRent Complete, in the app.</Alert>}
      <Alert kind="info" className="mb-4"><span className="inline-flex items-center gap-1"><Smartphone className="size-4" />Buy, renew or upgrade a plan in the SafeRent app.</span></Alert>
      <div className="mb-6 grid gap-4 md:grid-cols-3">
        {d.plans.length === 0 && <section className="card p-5 text-sm text-muted">You don't have a plan yet.</section>}
        {d.plans.map((f) => (
          <section key={f.family} className="card p-5">
            <div className="mb-2 flex items-center justify-between"><h2 className="font-semibold">{f.plan.name}</h2><Badge tone={PLAN_STATUS_TONE[f.status]}>{labelize(f.status)}</Badge></div>
            <div className="space-y-1 text-sm">
              <p className="text-muted">Covers: {f.propertyTypes ? f.propertyTypes.map((t) => t.label).join(", ") : f.groupLabel}</p>
              <p className="text-muted">{f.cancelAtPeriodEnd ? "Ends" : "Renew by"} {formatDate(f.endsAt)}{f.daysLeft != null ? ` (${f.daysLeft} days left)` : ""}</p>
              <p className="text-muted">{`${f.unitsUsed}${f.unitLimit ? ` of ${f.unitLimit}` : ""} ${f.family === "PG" ? "beds" : "units"}`}</p>
            </div>
          </section>
        ))}
        <section className="card p-5">
          <div className="mb-2 flex items-center justify-between"><h2 className="font-semibold">Free property</h2><Badge tone={PLAN_STATUS_TONE[d.free.status] ?? "neutral"}>{labelize(d.free.status)}</Badge></div>
          <p className="text-sm text-muted">Your first property is free: its listing{d.free.listingEndsAt ? ` (until ${formatDate(d.free.listingEndsAt)})` : ""} and its first tenancy.</p>
        </section>
      </div>
      <h2 className="mb-2 font-semibold">Payments</h2>
      <DataTable
        rows={history.data?.items}
        loading={history.loading}
        error={history.error}
        rowKey={(h) => h.id}
        empty="No payments yet."
        columns={[
          { key: "t", header: "What", render: (h) => <span><span className="block font-medium">{h.title}</span><span className="text-xs text-muted">{formatDate(h.paidAt ?? h.createdAt)}</span></span> },
          { key: "a", header: "Amount", render: (h) => <span>{rupees(h.totalPaise)}{h.refundedPaise > 0 && <span className="block text-xs text-warning">Refunded {rupees(h.refundedPaise)}</span>}</span> },
          { key: "s", header: "Status", render: (h) => <Badge tone={PLAN_STATUS_TONE[h.status]}>{labelize(h.status)}</Badge> },
          { key: "i", header: "", className: "text-right", render: (h) => h.invoice && <Button size="sm" variant="ghost" onClick={() => void download(`/billing/invoices/${h.invoice!.id}/pdf`, `${h.invoice!.number.replace(/\//g, "-")}.pdf`)}>Invoice</Button> },
        ]}
      />
    </>
  );
}
