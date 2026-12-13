import { useState } from "react";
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
  revenueByChannel: Record<"WEB" | "ANDROID_PLAY" | "ANDROID_RAZORPAY" | "IOS", { orders: number; paidPaise: number; feePaise: number; gstPaise: number; netPaise: number }>;
}

const CHANNEL_LABELS: Array<[keyof Dashboard["revenueByChannel"], string]> = [
  ["WEB", "Web (Razorpay)"],
  ["ANDROID_PLAY", "Android (Google Play)"],
  ["ANDROID_RAZORPAY", "Android (Razorpay, choice screen)"],
  ["IOS", "iPhone (App Store)"],
];

interface GoogleReport {
  month: string;
  playFeePercent: number;
  alternativeFeePercent: number;
  play: { orders: number; paidPaise: number; feePaise: number; gstPaise: number };
  userChoice: { orders: number; paidPaise: number; preTaxPaise: number; serviceFeePaise: number; reported: number; waitingToReport: number; refundsReported: number; refundsWaiting: number };
}

/** Revenue by channel (this month) and the monthly Google report (Play + user choice billing). */
function ChannelRevenue({ data }: { data: Dashboard }) {
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const g = useQuery(() => request<GoogleReport>("/admin/billing/google-report", { query: { month } }), [month]);
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <section className="card p-5">
        <h2 className="mb-3 font-semibold">Revenue by channel (this month)</h2>
        <table className="w-full text-sm">
          <thead className="text-left text-xs uppercase text-muted"><tr><th className="py-2">Channel</th><th>Paid</th><th>Fee</th><th>GST</th><th>Net</th></tr></thead>
          <tbody className="divide-y divide-line">
            {CHANNEL_LABELS.map(([k, label]) => {
              const r = data.revenueByChannel?.[k];
              return <tr key={k}><td className="py-2"><span className="font-medium">{label}</span><span className="block text-xs text-muted">{r?.orders ?? 0} payments</span></td><td>{rupees(r?.paidPaise)}</td><td>{rupees(r?.feePaise)}</td><td>{rupees(r?.gstPaise)}</td><td className="font-semibold">{rupees(r?.netPaise)}</td></tr>;
            })}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-muted">Net = paid minus store or service fee minus GST.</p>
      </section>
      <section className="card p-5">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="font-semibold">Google report</h2>
          <input type="month" className="input w-40" value={month} onChange={(e) => setMonth(e.target.value)} />
        </div>
        {g.error ? <Alert kind="error">{g.error}</Alert> : !g.data ? <Spinner className="text-brand" /> : (
          <div className="space-y-3 text-sm">
            <div>
              <p className="font-medium">Google Play Billing ({g.data.playFeePercent}% fee)</p>
              <p className="text-muted">{g.data.play.orders} purchases · paid {rupees(g.data.play.paidPaise)} · fee {rupees(g.data.play.feePaise)}</p>
            </div>
            <div>
              <p className="font-medium">Razorpay picked on the choice screen ({g.data.alternativeFeePercent}% service fee)</p>
              <p className="text-muted">{g.data.userChoice.orders} payments · paid {rupees(g.data.userChoice.paidPaise)} · before GST {rupees(g.data.userChoice.preTaxPaise)} · service fee {rupees(g.data.userChoice.serviceFeePaise)}</p>
              <p className="text-muted">Reported to Google: {g.data.userChoice.reported}. Waiting: {g.data.userChoice.waitingToReport}. Refunds reported: {g.data.userChoice.refundsReported}, waiting {g.data.userChoice.refundsWaiting}.</p>
              {g.data.userChoice.waitingToReport > 0 && <Alert kind="warning" className="mt-2">Google needs each payment reported within 24 hours. The server retries every few minutes; check the Google Play key in Settings if this stays above 0.</Alert>}
            </div>
          </div>
        )}
      </section>
    </div>
  );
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
      <ChannelRevenue data={data} />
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
