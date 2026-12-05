import { AlertTriangle, BadgePercent, CalendarClock, CreditCard, IndianRupee, Receipt, ShieldCheck, Users } from "lucide-react";
import { useSearchParams } from "react-router";
import { PageHeader } from "@/components/PageHeader";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Spinner } from "@/components/ui/Spinner";
import { StatCard } from "@/components/ui/StatCard";
import { Tabs } from "@/components/ui/Tabs";
import { useAuth } from "@/hooks/useAuth";
import { useQuery } from "@/hooks/useQuery";
import { request } from "@/services/api";
import { CouponsTab } from "./BillingCoupons";
import { LandlordsTab } from "./BillingLandlords";
import { InvoicesTab, PaymentsTab } from "./BillingPayments";
import { PlansTab } from "./BillingPlans";
import { AuditTab, SettingsTab, WebhooksTab } from "./BillingSystem";
import { GROUP_LABELS, rupees } from "./shared";

type Tab = "dashboard" | "landlords" | "coupons" | "plans" | "payments" | "invoices" | "webhooks" | "settings" | "audit";

/** Landlord plans (billing) for SafeRent staff. Each tab shows only with its permission; the API checks again. */
export function BillingAdminPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const tabs = (
    [
      { value: "dashboard", label: "Dashboard", show: can("billing.view") },
      { value: "landlords", label: "Landlords", show: can("billing.view") },
      { value: "coupons", label: "Coupons", show: can("billing.coupons.manage") || can("billing.coupons.approve") },
      { value: "plans", label: "Plans and prices", show: can("billing.view") },
      { value: "payments", label: "Payments and refunds", show: can("billing.view") },
      { value: "invoices", label: "Invoices and GST", show: can("billing.invoices.manage") },
      { value: "webhooks", label: "Webhooks", show: can("billing.audit.view") || can("billing.settings.manage") },
      { value: "settings", label: "Settings", show: can("billing.view") },
      { value: "audit", label: "Audit log", show: can("billing.audit.view") },
    ] as const
  ).filter((t) => t.show);
  const requested = params.get("tab") as Tab | null;
  const tab: Tab = tabs.find((t) => t.value === requested)?.value ?? tabs[0]?.value ?? "dashboard";
  const setTab = (v: Tab) => setParams({ tab: v }, { replace: true });

  return (
    <>
      <PageHeader title="Billing" description="Landlord plans, coupons, payments and invoices. Every staff change is saved in the billing audit log." />
      <Tabs<Tab> idPrefix="bill" className="mb-5" value={tab} onChange={setTab} items={tabs.map((t) => ({ value: t.value, label: t.label }))} />
      {tab === "dashboard" && <DashboardTab onOpen={setTab} />}
      {tab === "landlords" && <LandlordsTab />}
      {tab === "coupons" && <CouponsTab />}
      {tab === "plans" && <PlansTab />}
      {tab === "payments" && <PaymentsTab />}
      {tab === "invoices" && <InvoicesTab />}
      {tab === "webhooks" && <WebhooksTab />}
      {tab === "settings" && <SettingsTab />}
      {tab === "audit" && <AuditTab />}
    </>
  );
}

interface Dashboard {
  enforcement: boolean;
  gateway: { configured: boolean; mode: "TEST" | "LIVE" | null; webhookSecretSet: boolean };
  revenue: { thisMonthPaise: number; thisMonthTaxablePaise: number; thisMonthOrders: number; lastMonthPaise: number; lastMonthOrders: number; refundsThisMonthPaise: number; refundsThisMonth: number; newPaidThisMonth: number };
  plans: Array<{ code: string; name: string; family: string; active: number; grace: number }>;
  renewals: { next7Days: number; next30Days: number; inGrace: number; expiredLast30Days: number };
  attention: { failedPayments24h: number; pendingRefunds: number; webhookFailures24h: number };
  freeSlotsInUse: number;
}

function DashboardTab({ onOpen }: { onOpen: (t: Tab) => void }) {
  const { data, loading, error } = useQuery(() => request<Dashboard>("/admin/billing/dashboard"), []);
  if (error) return <Alert kind="error">{error}</Alert>;
  if (loading || !data) return <div className="card flex justify-center p-10"><Spinner className="text-brand" /></div>;
  const totalLive = data.plans.reduce((a, p) => a + p.active + p.grace, 0);
  const attention = data.attention.failedPayments24h + data.attention.pendingRefunds + data.attention.webhookFailures24h;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2">
        <Badge tone={data.enforcement ? "success" : "warning"}>Plan limits: {data.enforcement ? "ON (402 blocks)" : "OFF (nothing blocked)"}</Badge>
        <Badge tone={data.gateway.configured ? (data.gateway.mode === "LIVE" ? "success" : "warning") : "danger"}>Razorpay: {data.gateway.configured ? data.gateway.mode : "not set up"}</Badge>
        {data.gateway.configured && !data.gateway.webhookSecretSet && <Badge tone="danger">Webhook secret missing</Badge>}
      </div>
      {!data.gateway.configured && <Alert kind="warning">Landlords can't pay yet. Add the Razorpay keys in Settings.</Alert>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Revenue this month" value={rupees(data.revenue.thisMonthPaise)} icon={IndianRupee} tone="brand" hint={`${data.revenue.thisMonthOrders} payments. Last month ${rupees(data.revenue.lastMonthPaise)}`} />
        <StatCard label="Live plans" value={totalLive} icon={Users} tone="success" hint={`${data.revenue.newPaidThisMonth} new paid this month`} />
        <StatCard label="Renewals due in 7 days" value={data.renewals.next7Days} icon={CalendarClock} tone="warning" hint={`${data.renewals.next30Days} in 30 days. ${data.renewals.inGrace} in grace`} />
        <StatCard label="Refunds this month" value={rupees(data.revenue.refundsThisMonthPaise)} icon={Receipt} tone="neutral" hint={`${data.revenue.refundsThisMonth} refunds`} />
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <section className="card p-5">
          <h2 className="mb-3 flex items-center gap-2 font-semibold"><CreditCard className="size-4 text-brand" />Plans</h2>
          {data.plans.length === 0 ? <p className="text-sm text-muted">No live plans yet.</p> : (
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase text-muted"><tr><th className="py-2">Plan</th><th>Active</th><th>Grace</th></tr></thead>
              <tbody className="divide-y divide-line">
                {data.plans.map((p) => <tr key={p.code}><td className="py-2 font-medium">{p.name} <span className="text-xs text-muted">{GROUP_LABELS[p.family] ?? p.family}</span></td><td>{p.active}</td><td>{p.grace}</td></tr>)}
              </tbody>
            </table>
          )}
          <p className="mt-3 text-xs text-muted">Free properties in use: {data.freeSlotsInUse}. Plans expired in the last 30 days: {data.renewals.expiredLast30Days}.</p>
        </section>
        <section className="card p-5">
          <h2 className="mb-3 flex items-center gap-2 font-semibold">{attention ? <AlertTriangle className="size-4 text-warning" /> : <ShieldCheck className="size-4 text-success" />}Needs attention</h2>
          <ul className="space-y-2 text-sm">
            <Row label="Failed payments (24 hours)" value={data.attention.failedPayments24h} onClick={() => onOpen("payments")} />
            <Row label="Refunds waiting for Razorpay" value={data.attention.pendingRefunds} onClick={() => onOpen("payments")} />
            <Row label="Webhook failures (24 hours)" value={data.attention.webhookFailures24h} onClick={() => onOpen("webhooks")} />
            <Row label="Plans in grace" value={data.renewals.inGrace} onClick={() => onOpen("landlords")} />
          </ul>
          <p className="mt-3 flex items-center gap-1 text-xs text-muted"><BadgePercent className="size-3.5" />Coupons waiting for approval are in the Coupons tab.</p>
        </section>
      </div>
    </div>
  );
}

function Row({ label, value, onClick }: { label: string; value: number; onClick: () => void }) {
  return (
    <li>
      <button type="button" onClick={onClick} className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left hover:bg-subtle">
        <span>{label}</span>
        <Badge tone={value ? "warning" : "neutral"}>{value}</Badge>
      </button>
    </li>
  );
}
