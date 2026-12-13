import { CheckCircle2, Gift, ReceiptText, Smartphone, Tag } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { DataTable } from "@/components/data/DataTable";
import { PageHeader } from "@/components/PageHeader";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { Spinner } from "@/components/ui/Spinner";
import { Tabs } from "@/components/ui/Tabs";
import { useQuery } from "@/hooks/useQuery";
import { request } from "@/services/api";
import type { Paged } from "@/types/auth";
import { cn } from "@/utils/cn";
import { errorMessage } from "@/utils/errors";
import { formatDate, labelize } from "@/utils/format";
import { download, PLAN_STATUS_TONE, rupees, useSubmit } from "./shared";

/*
 * Landlord billing on the website (app.saferenttechnologies.com/billing). The Android and iOS apps only show
 * plans; buying, renewing and upgrading happen here with Razorpay. Mobile first: most landlords open these
 * pages from an SMS / WhatsApp / email link on their phone.
 * Deep links: /billing, /billing/plans?group=PG&plan=PG_PRO, /billing/renew?plan=STARTER.
 */

interface MePlan {
  family: string;
  groupLabel: string;
  plan: { code: string; name: string };
  propertyTypes: Array<{ key: string; label: string }> | null;
  status: string;
  live: boolean;
  unitLimit: number | null;
  unitsUsed: number;
  periodMonths: number;
  endsAt: string;
  graceEndsAt: string;
  daysLeft: number;
  graceDaysLeft: number | null;
  cancelAtPeriodEnd: boolean;
}
interface Me {
  plans: MePlan[];
  uncovered: Array<{ typeKey: string; label: string; group: string; count: number }>;
  free: { status: string; listingEndsAt: string | null; firstTenancyUsed: boolean; listingRenewalsLeft: number };
  billingGstin: string | null;
  banner: { type: string; family: string; message: string } | null;
}
interface Period { months: number; pricePaise: number; savePercent: number }
interface CatalogPlan {
  code: string;
  name: string;
  family: string;
  description: string | null;
  sortOrder: number;
  unitLimit: number | null;
  unitLabel: string;
  propertyTypes: Array<{ key: string; label: string }> | null;
  periods: Period[];
  features: Array<{ key: string; label: string; included?: boolean; value?: number }>;
}
interface Catalog { plans: CatalogPlan[]; gstPercent: number }
interface Quote {
  purpose: "NEW" | "RENEW" | "UPGRADE" | "ADDON";
  plan: { code: string; name: string } | null;
  periodMonths: number | null;
  breakup: { listPaise: number; subtotalPaise: number; discountPaise: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; totalPaise: number; savePercent: number };
  startsAt: string | null;
  endsAt: string | null;
  prorated: { remainingDays: number; periodDays: number } | null;
  coupon: { code: string; title: string; discountPaise: number; extraDays: number } | null;
  couponError: { code: string; message: string } | null;
  gstPercent: number;
  intraState: boolean;
}
interface Checkout {
  orderId: string;
  status: string;
  gatewayOrderId: string | null;
  keyId: string | null;
  amount: number;
  currency: string;
  prefill: { name: string; email: string; contact: string };
}
interface HistoryRow { id: string; title: string; status: string; totalPaise: number; refundedPaise: number; paidAt: string | null; createdAt: string; invoice: { id: string; number: string } | null }
interface Referral { code: string; joined: number; rewarded: number; rewardDays: number; referredBy: { rewarded: boolean } | null }

const GROUPS: Array<{ value: string; label: string }> = [
  { value: "RESIDENTIAL", label: "Homes and flats" },
  { value: "PG", label: "PG and hostels" },
  { value: "COMMERCIAL", label: "Commercial" },
  { value: "LAND", label: "Land and plots" },
  { value: "ALL", label: "SafeRent Complete" },
];
const groupLabel = (f: string) => GROUPS.find((g) => g.value === f)?.label ?? labelize(f);
const periodLabel = (m: number) => (m === 1 ? "Monthly" : m === 12 ? "Yearly" : m % 12 === 0 ? `${m / 12} years` : `${m} months`);
const perLabel = (m: number) => (m === 1 ? "month" : m === 12 ? "year" : periodLabel(m).toLowerCase());
const unitWord = (f: string) => (f === "PG" ? "beds" : "units");

function Loading() {
  return <div className="card flex justify-center p-10"><Spinner className="text-brand" /></div>;
}

/* ───────────────────────────── /billing ───────────────────────────── */

export function MyPlanPage() {
  const me = useQuery(() => request<Me>("/billing/me"), []);
  const history = useQuery(() => request<Paged<HistoryRow>>("/billing/history", { query: { pageSize: 50 } }), []);
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const { confirm, dialog } = useConfirm();
  if (me.error) return <Alert kind="error">{me.error}</Alert>;
  if (me.loading || !me.data) return <Loading />;
  const d = me.data;
  const done = async (text: string) => {
    setMsg({ kind: "success", text });
    await me.reload();
  };
  const toggleCancel = (f: MePlan) =>
    confirm({
      title: f.cancelAtPeriodEnd ? "Keep this plan" : "Stop at the end date",
      message: f.cancelAtPeriodEnd ? `${f.plan.name} will continue. You'll get reminders before it ends.` : `${f.plan.name} stays active until ${formatDate(f.endsAt)} and then stops. You won't get renewal reminders.`,
      confirmLabel: f.cancelAtPeriodEnd ? "Keep plan" : "Stop at end date",
      tone: f.cancelAtPeriodEnd ? undefined : "danger",
      onConfirm: async () => {
        await request(`/billing/subscriptions/${f.family}/${f.cancelAtPeriodEnd ? "resume" : "cancel"}`, { method: "POST" });
        await done(f.cancelAtPeriodEnd ? "Your plan will continue." : "Your plan will stop at its end date.");
      },
    });
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title="Plans and billing" description="Your SafeRent plans, payments and invoices." actions={<Link to="/billing/plans"><Button>See plans</Button></Link>} />
      {msg && <Alert kind={msg.kind} className="mb-4">{msg.text}</Alert>}
      {d.banner && <Alert kind={d.banner.type === "EXPIRING" ? "warning" : "error"} className="mb-4">{d.banner.message}</Alert>}
      {d.uncovered.length > 0 && (
        <Alert kind="warning" className="mb-4">
          No plan covers: {d.uncovered.map((u) => `${u.label} (${u.count})`).join(", ")}.{" "}
          <Link className="font-medium underline" to={`/billing/plans?group=${d.uncovered[0]!.group}`}>See plans for them</Link>
        </Alert>
      )}
      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {d.plans.length === 0 && (
          <section className="card p-5 text-sm">
            <p className="font-semibold">No paid plan yet</p>
            <p className="mt-1 text-muted">Pick a plan for your property type, or SafeRent Complete for every type.</p>
            <Link to="/billing/plans"><Button className="mt-3 w-full">See plans</Button></Link>
          </section>
        )}
        {d.plans.map((f) => (
          <section key={f.family} className="card flex flex-col p-5">
            <div className="mb-2 flex items-start justify-between gap-2">
              <div>
                <h2 className="font-semibold">{f.plan.name}</h2>
                <p className="text-xs text-muted">{f.family === "ALL" ? "Every property type" : f.propertyTypes ? f.propertyTypes.map((t) => t.label).join(", ") : groupLabel(f.family)}</p>
              </div>
              <Badge tone={PLAN_STATUS_TONE[f.status]}>{f.status === "GRACE" ? "Ended" : labelize(f.status)}</Badge>
            </div>
            <div className="flex-1 space-y-1 text-sm">
              {f.status === "ACTIVE" && <p>{f.cancelAtPeriodEnd ? "Stops on" : "Ends on"} <b>{formatDate(f.endsAt)}</b> <span className="text-muted">({f.daysLeft} {f.daysLeft === 1 ? "day" : "days"} left)</span></p>}
              {f.status === "GRACE" && <p>Ended {formatDate(f.endsAt)}. Everything works until <b>{formatDate(f.graceEndsAt)}</b>.</p>}
              {f.status === "EXPIRED" && <p>Expired on {formatDate(f.graceEndsAt)}. Paid features are off.</p>}
              <p className="text-muted">{f.unitsUsed}{f.unitLimit ? ` of ${f.unitLimit}` : ""} {unitWord(f.family)} used</p>
              {f.unitLimit != null && (
                <div className="h-2 overflow-hidden rounded-full bg-subtle"><div className={cn("h-full rounded-full", f.unitsUsed >= f.unitLimit ? "bg-danger" : "bg-brand")} style={{ width: `${Math.min(100, (f.unitsUsed / f.unitLimit) * 100)}%` }} /></div>
              )}
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <Link to={`/billing/renew?plan=${f.plan.code}`}><Button className="w-full" size="sm">Renew</Button></Link>
              <Link to={`/billing/plans?group=${f.family}`}><Button className="w-full" size="sm" variant="secondary">Upgrade</Button></Link>
              {f.status === "ACTIVE" && <Button className="col-span-2" size="sm" variant="ghost" onClick={() => toggleCancel(f)}>{f.cancelAtPeriodEnd ? "Keep my plan" : "Stop at end date"}</Button>}
            </div>
          </section>
        ))}
        <section className="card p-5">
          <div className="mb-2 flex items-center justify-between"><h2 className="font-semibold">Free plan</h2><Badge tone={PLAN_STATUS_TONE[d.free.status] ?? "neutral"}>{labelize(d.free.status)}</Badge></div>
          <p className="text-sm text-muted">Your first property is free: its listing{d.free.listingEndsAt ? ` (until ${formatDate(d.free.listingEndsAt)})` : ""} and its first tenancy.</p>
          {d.free.status === "IN_USE" && d.free.listingEndsAt && d.free.listingRenewalsLeft > 0 && !d.free.firstTenancyUsed && (
            <Button size="sm" variant="secondary" className="mt-3" onClick={() => void request("/billing/free-listing/renew", { method: "POST" }).then(() => done("Free listing renewed.")).catch((e) => setMsg({ kind: "error", text: errorMessage(e) }))}>Renew free listing</Button>
          )}
        </section>
      </div>
      <div className="mb-6 grid gap-4 md:grid-cols-3">
        <RedeemCard onDone={done} />
        <GstinCard gstin={d.billingGstin} onDone={done} />
        <ReferralCard />
      </div>
      <Alert kind="info" className="mb-6"><span className="inline-flex items-center gap-1"><Smartphone className="size-4" />Plans you buy here show in the SafeRent app as soon as you open it again.</span></Alert>
      <h2 id="history" className="mb-2 flex items-center gap-2 font-semibold"><ReceiptText className="size-4" />Payments and invoices</h2>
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
          { key: "i", header: "", className: "text-right", render: (h) => h.invoice && <Button size="sm" variant="ghost" onClick={() => void download(`/billing/invoices/${h.invoice!.id}/pdf`, `${h.invoice!.number.replace(/\//g, "_")}.pdf`)}>Invoice</Button> },
        ]}
      />
      {dialog}
    </div>
  );
}

function RedeemCard({ onDone }: { onDone: (m: string) => Promise<void> }) {
  const [code, setCode] = useState("");
  const s = useSubmit();
  return (
    <section className="card p-5">
      <h2 className="mb-2 flex items-center gap-2 font-semibold"><Tag className="size-4" />Redeem a code</h2>
      <p className="mb-3 text-sm text-muted">Codes that give free days or credits. Discount codes go in the payment step.</p>
      {s.error && <Alert kind="error" className="mb-2">{s.error}</Alert>}
      <div className="flex gap-2">
        <Input className="flex-1 uppercase" placeholder="CODE" value={code} onChange={(e) => setCode(e.target.value.toUpperCase().trim())} />
        <Button loading={s.busy} disabled={code.length < 3} onClick={() => void s.submit(async () => { await request("/billing/redeem", { method: "POST", body: { code } }); setCode(""); await onDone("Code applied."); })}>Apply</Button>
      </div>
    </section>
  );
}

function GstinCard({ gstin, onDone }: { gstin: string | null; onDone: (m: string) => Promise<void> }) {
  const [v, setV] = useState(gstin ?? "");
  const s = useSubmit();
  return (
    <section className="card p-5">
      <h2 className="mb-2 font-semibold">GSTIN on invoices</h2>
      <p className="mb-3 text-sm text-muted">Optional. Printed on your future invoices.</p>
      {s.error && <Alert kind="error" className="mb-2">{s.error}</Alert>}
      <div className="flex gap-2">
        <Input className="flex-1 uppercase" maxLength={15} placeholder="22AAAAA0000A1Z5" value={v} onChange={(e) => setV(e.target.value.toUpperCase().trim())} />
        <Button variant="secondary" loading={s.busy} disabled={v === (gstin ?? "")} onClick={() => void s.submit(async () => { await request("/billing/gstin", { method: "PUT", body: { gstin: v || null } }); await onDone(v ? "GSTIN saved." : "GSTIN removed."); })}>Save</Button>
      </div>
    </section>
  );
}

function ReferralCard() {
  const r = useQuery(() => request<Referral>("/billing/referral"), []);
  const [code, setCode] = useState("");
  const s = useSubmit();
  const [ok, setOk] = useState(false);
  if (!r.data) return <section className="card p-5">{r.error ? <Alert kind="error">{r.error}</Alert> : <Spinner className="text-brand" />}</section>;
  return (
    <section className="card p-5">
      <h2 className="mb-2 flex items-center gap-2 font-semibold"><Gift className="size-4" />Invite a landlord</h2>
      <p className="text-sm text-muted">Share your code. When a landlord you invite buys a plan, you both get {r.data.rewardDays} extra days.</p>
      <p className="my-2 text-lg font-bold tracking-wider">{r.data.code}</p>
      <p className="text-xs text-muted">{r.data.joined} joined · {r.data.rewarded} rewarded</p>
      {!r.data.referredBy && !ok && (
        <div className="mt-3">
          {s.error && <Alert kind="error" className="mb-2">{s.error}</Alert>}
          <div className="flex gap-2">
            <Input className="flex-1 uppercase" placeholder="A friend's code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase().trim())} />
            <Button variant="secondary" loading={s.busy} disabled={code.length < 4} onClick={() => void s.submit(async () => { await request("/billing/referral/apply", { method: "POST", body: { code } }); setOk(true); })}>Add</Button>
          </div>
        </div>
      )}
      {ok && <Alert kind="success" className="mt-3">Code added. The reward comes with your first payment.</Alert>}
    </section>
  );
}

/* ──────────────────── /billing/plans and /billing/renew ──────────────────── */

export function BillingPlansPage({ renew = false }: { renew?: boolean }) {
  const [params, setParams] = useSearchParams();
  const catalog = useQuery(() => request<Catalog>("/billing/plans"), []);
  const me = useQuery(() => request<Me>("/billing/me"), []);
  const wantPlan = params.get("plan")?.toUpperCase() ?? null;
  const rawGroup = params.get("group")?.toUpperCase() ?? null;
  const plans = catalog.data?.plans ?? [];
  const families = GROUPS.filter((g) => plans.some((p) => p.family === g.value));
  const fromPlan = wantPlan ? plans.find((p) => p.code === wantPlan)?.family : undefined;
  const group = (rawGroup === "COMPLETE" ? "ALL" : rawGroup) ?? fromPlan ?? families[0]?.value ?? "RESIDENTIAL";
  const [selected, setSelected] = useState<string | null>(wantPlan);
  useEffect(() => setSelected(wantPlan), [wantPlan]);

  if (catalog.error) return <Alert kind="error">{catalog.error}</Alert>;
  if (catalog.loading || !catalog.data) return <Loading />;
  const current = me.data?.plans.find((p) => p.family === group);
  const shown = plans.filter((p) => p.family === group).sort((a, b) => a.sortOrder - b.sortOrder);
  const chosen = plans.find((p) => p.code === selected) ?? null;
  const setGroup = (g: string) => setParams((x) => { x.set("group", g); x.delete("plan"); return x; }, { replace: true });
  if (renew && wantPlan && !plans.some((p) => p.code === wantPlan)) {
    return (
      <div className="mx-auto max-w-3xl">
        <PageHeader title="Renew" />
        <Alert kind="warning">This plan isn't offered any more. <Link className="underline" to="/billing/plans">See the current plans</Link>.</Alert>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title={renew ? "Renew your plan" : "Plans"} description="Prices include everything except GST, which is added at checkout." actions={<Link to="/billing"><Button variant="ghost">My plans</Button></Link>} />
      {families.length > 1 && <Tabs idPrefix="plan-group" className="mb-4" items={families} value={group} onChange={setGroup} />}
      {current && (
        <Alert kind="info" className="mb-4">
          You have {current.plan.name} ({current.status === "ACTIVE" ? `until ${formatDate(current.endsAt)}` : current.status === "GRACE" ? `ended, works until ${formatDate(current.graceEndsAt)}` : "expired"}). Renewing adds the new period after your current end date.
        </Alert>
      )}
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {shown.map((p) => (
          <PlanCard key={p.code} plan={p} current={current?.plan.code === p.code} selected={selected === p.code} onSelect={() => setSelected(p.code)} />
        ))}
      </div>
      {chosen && <Checkout key={chosen.code} plan={chosen} defaultMonths={current?.plan.code === chosen.code ? current.periodMonths : undefined} />}
    </div>
  );
}

function PlanCard({ plan, current, selected, onSelect }: { plan: CatalogPlan; current: boolean; selected: boolean; onSelect: () => void }) {
  const cheapest = [...plan.periods].sort((a, b) => a.pricePaise / a.months - b.pricePaise / b.months)[0];
  return (
    <article className={cn("card flex flex-col p-5 transition", selected && "ring-2 ring-brand")}>
      <div className="mb-1 flex items-start justify-between gap-2">
        <h3 className="text-lg font-semibold">{plan.name}</h3>
        {current && <Badge tone="brand">Your plan</Badge>}
      </div>
      {plan.description && <p className="text-sm text-muted">{plan.description}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {plan.periods.map((x) => (
          <span key={x.months} className="rounded-control bg-subtle px-3 py-1.5 text-sm">
            <b>{rupees(x.pricePaise)}</b> / {perLabel(x.months)}{x.savePercent > 0 && <span className="ml-1 text-success">Save {x.savePercent}%</span>}
          </span>
        ))}
      </div>
      <p className="mt-2 text-xs text-muted">Covers: {plan.family === "ALL" ? "every property type" : plan.propertyTypes ? plan.propertyTypes.map((t) => t.label).join(", ") : `all ${groupLabel(plan.family).toLowerCase()}`}</p>
      <p className="text-xs text-muted">{plan.unitLimit ? `Up to ${plan.unitLimit} ${plan.unitLabel}` : `Unlimited ${plan.unitLabel}`}</p>
      <ul className="mt-3 flex-1 space-y-1 text-sm">
        {plan.features.filter((f) => f.included || (f.value ?? 0) > 0).map((f) => (
          <li key={f.key} className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" />{f.label}{f.value ? `: ${f.value}` : ""}</li>
        ))}
      </ul>
      <Button className="mt-4" variant={selected ? "primary" : "secondary"} onClick={onSelect}>{selected ? "Selected" : cheapest ? `Choose from ${rupees(Math.round(cheapest.pricePaise / cheapest.months))} / month` : "Choose"}</Button>
    </article>
  );
}

interface RazorpayResponse { razorpay_payment_id: string; razorpay_order_id: string; razorpay_signature: string }
type RazorpayCtor = new (options: Record<string, unknown>) => { open: () => void; on: (event: string, cb: (r: { error?: { description?: string } }) => void) => void };

function loadRazorpay(): Promise<RazorpayCtor> {
  const w = window as unknown as { Razorpay?: RazorpayCtor };
  if (w.Razorpay) return Promise.resolve(w.Razorpay);
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.onload = () => (w.Razorpay ? resolve(w.Razorpay) : reject(new Error("Couldn't load Razorpay. Check your connection.")));
    script.onerror = () => reject(new Error("Couldn't load Razorpay. Check your connection."));
    document.body.appendChild(script);
  });
}

function Checkout({ plan, defaultMonths }: { plan: CatalogPlan; defaultMonths?: number }) {
  const navigate = useNavigate();
  const months0 = plan.periods.some((p) => p.months === defaultMonths) ? defaultMonths! : (plan.periods.find((p) => p.months === 12) ?? plan.periods[0])?.months ?? 1;
  const [months, setMonths] = useState(months0);
  const [couponInput, setCouponInput] = useState("");
  const [coupon, setCoupon] = useState("");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [qErr, setQErr] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const [payErr, setPayErr] = useState<string | null>(null);
  const idem = useRef(crypto.randomUUID());
  const ref = useRef<HTMLDivElement>(null);
  const body = useMemo(() => ({ kind: "PLAN" as const, planCode: plan.code, periodMonths: months, ...(coupon ? { couponCode: coupon } : {}) }), [plan.code, months, coupon]);

  useEffect(() => {
    ref.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);
  useEffect(() => {
    let live = true;
    setQErr(null);
    idem.current = crypto.randomUUID();
    request<Quote>("/billing/quote", { method: "POST", body })
      .then((q) => live && setQuote(q))
      .catch((e) => live && (setQuote(null), setQErr(errorMessage(e))));
    return () => {
      live = false;
    };
  }, [body]);

  const pay = async () => {
    setPayErr(null);
    setPaying(true);
    try {
      const c = await request<Checkout>("/billing/checkout", { method: "POST", body, headers: { "Idempotency-Key": idem.current } });
      if (c.status === "PAID") {
        navigate(`/billing/success?order=${c.orderId}`);
        return;
      }
      if (!c.keyId || !c.gatewayOrderId) throw new Error("Online payment isn't available right now. Please try again later.");
      const Razorpay = await loadRazorpay();
      const rz = new Razorpay({
        key: c.keyId,
        order_id: c.gatewayOrderId,
        amount: c.amount,
        currency: c.currency,
        name: "SafeRent",
        description: `${plan.name}, ${periodLabel(months).toLowerCase()}`,
        prefill: c.prefill,
        theme: { color: "#F97316" },
        handler: async (r: RazorpayResponse) => {
          try {
            await request(`/billing/checkout/${c.orderId}/verify`, { method: "POST", body: { razorpayPaymentId: r.razorpay_payment_id, razorpayOrderId: r.razorpay_order_id, razorpaySignature: r.razorpay_signature } });
          } catch {
            // The webhook still activates the plan: the success page waits for it.
          }
          navigate(`/billing/success?order=${c.orderId}`);
        },
        modal: { ondismiss: () => setPaying(false) },
      });
      rz.on("payment.failed", (r) => {
        setPayErr(`Payment failed: ${r.error?.description ?? "please try again"}.`);
        setPaying(false);
      });
      rz.open();
    } catch (e) {
      setPayErr(errorMessage(e));
      setPaying(false);
    }
  };

  const b = quote?.breakup;
  return (
    <section ref={ref} className="card mt-6 scroll-mt-20 p-5">
      <h2 className="mb-3 text-lg font-semibold">{plan.name}</h2>
      <p className="mb-2 text-sm font-medium">Period</p>
      <div className="mb-4 flex flex-wrap gap-2">
        {plan.periods.map((p) => (
          <button key={p.months} type="button" onClick={() => setMonths(p.months)} className={cn("min-h-11 rounded-full border px-4 text-sm", months === p.months ? "border-brand bg-brand-bg font-semibold text-brand-dark" : "border-line")}>
            {periodLabel(p.months)} · {rupees(p.pricePaise)}{p.savePercent > 0 && <span className="ml-1 text-success">Save {p.savePercent}%</span>}
          </button>
        ))}
      </div>
      <div className="mb-4 flex gap-2">
        <Input className="flex-1 uppercase" placeholder="Coupon code (optional)" value={couponInput} onChange={(e) => setCouponInput(e.target.value.toUpperCase().trim())} />
        {coupon ? <Button variant="ghost" onClick={() => { setCoupon(""); setCouponInput(""); }}>Remove</Button> : <Button variant="secondary" disabled={couponInput.length < 3} onClick={() => setCoupon(couponInput)}>Apply</Button>}
      </div>
      {quote?.couponError && <Alert kind="warning" className="mb-3">{quote.couponError.message}</Alert>}
      {quote?.coupon && <Alert kind="success" className="mb-3">{quote.coupon.title || quote.coupon.code} applied{quote.coupon.extraDays ? ` (+${quote.coupon.extraDays} days)` : ""}.</Alert>}
      {qErr && <Alert kind="error" className="mb-3">{qErr}</Alert>}
      {b ? (
        <dl className="mb-4 space-y-1 text-sm">
          <Row label={`${quote!.purpose === "UPGRADE" ? "Upgrade" : quote!.purpose === "RENEW" ? "Renewal" : "Plan"}${quote!.prorated ? ` (${quote!.prorated.remainingDays} of ${quote!.prorated.periodDays} days)` : ""}`} value={rupees(b.subtotalPaise)} />
          {b.discountPaise > 0 && <Row label="Coupon discount (taken off)" value={rupees(b.discountPaise)} className="text-success" />}
          {b.cgstPaise + b.sgstPaise > 0 && <Row label={`CGST + SGST (${quote!.gstPercent}%)`} value={rupees(b.cgstPaise + b.sgstPaise)} />}
          {b.igstPaise > 0 && <Row label={`IGST (${quote!.gstPercent}%)`} value={rupees(b.igstPaise)} />}
          <Row label="Total" value={rupees(b.totalPaise)} className="border-t border-line pt-2 text-base font-semibold" />
          {quote!.endsAt && <p className="pt-1 text-muted">{quote!.startsAt && new Date(quote!.startsAt) > new Date() ? `Starts ${formatDate(quote!.startsAt)}, ` : "Active right away, "}until <b>{formatDate(quote!.endsAt)}</b>.</p>}
        </dl>
      ) : (
        !qErr && <div className="mb-4 flex justify-center"><Spinner className="text-brand" /></div>
      )}
      {payErr && <Alert kind="error" className="mb-3">{payErr}</Alert>}
      <Button className="w-full" size="lg" loading={paying} disabled={!b || !!qErr} onClick={() => void pay()}>
        {b && b.totalPaise === 0 ? "Activate" : `Pay ${b ? rupees(b.totalPaise) : ""}`}
      </Button>
      <p className="mt-2 text-center text-xs text-muted">Secure payment by Razorpay: UPI, cards and net banking.</p>
    </section>
  );
}

function Row({ label, value, className }: { label: string; value: string; className?: string }) {
  return (
    <div className={cn("flex justify-between gap-3", className)}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

/* ─────────────────────────── /billing/success ─────────────────────────── */

interface OrderView { id: string; status: string; planName: string | null; family: string | null; totalPaise: number }

/** After payment: waits for the server (verify or webhook) to activate the plan. */
export function BillingSuccessPage() {
  const [params] = useSearchParams();
  const id = params.get("order");
  const [order, setOrder] = useState<OrderView | null>(null);
  const [plan, setPlan] = useState<MePlan | null>(null);
  const [tries, setTries] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!id) return;
    let live = true;
    const tick = async () => {
      try {
        const o = (await request<{ order: OrderView }>(`/billing/orders/${id}`)).order;
        if (!live) return;
        setOrder(o);
        if (o.status === "PAID") {
          const me = await request<Me>("/billing/me");
          if (live) setPlan(me.plans.find((p) => p.family === o.family) ?? null);
          return;
        }
        if (o.status === "CREATED" && tries < 20) setTimeout(() => live && setTries((t) => t + 1), 3000);
      } catch (e) {
        if (live) setErr(errorMessage(e));
      }
    };
    void tick();
    return () => {
      live = false;
    };
  }, [id, tries]);

  if (!id) return <Alert kind="error">Order not found.</Alert>;
  if (err) return <Alert kind="error">{err}</Alert>;
  const paid = order?.status === "PAID";
  const failed = order && ["FAILED", "EXPIRED", "CANCELLED"].includes(order.status);
  return (
    <div className="mx-auto max-w-lg">
      <section className="card p-6 text-center">
        {paid ? (
          <>
            <CheckCircle2 className="mx-auto mb-3 size-12 text-success" />
            <h1 className="mb-2 text-xl font-semibold">Payment successful</h1>
            <p className="text-sm">{plan ? <>Your plan is active until <b>{formatDate(plan.endsAt)}</b>.</> : "Your purchase is active."} You can go back to the SafeRent app.</p>
            <Link to="/billing"><Button className="mt-5 w-full" variant="secondary">See my plans</Button></Link>
          </>
        ) : failed ? (
          <>
            <h1 className="mb-2 text-xl font-semibold">Payment not completed</h1>
            <p className="text-sm text-muted">No money was taken for this order. You can try again.</p>
            <Link to="/billing/plans"><Button className="mt-5 w-full">Back to plans</Button></Link>
          </>
        ) : (
          <>
            <Spinner className="mx-auto mb-3 text-brand" />
            <h1 className="mb-2 text-xl font-semibold">Confirming your payment</h1>
            <p className="text-sm text-muted">{tries >= 20 ? "This is taking longer than usual. If money was taken, your plan will turn on within a few minutes. You can close this page." : "This usually takes a few seconds."}</p>
          </>
        )}
      </section>
    </div>
  );
}
