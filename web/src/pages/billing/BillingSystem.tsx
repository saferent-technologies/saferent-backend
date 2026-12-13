import { useState } from "react";
import { DataTable, Pagination } from "@/components/data/DataTable";
import { ListToolbar } from "@/components/data/ListToolbar";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { PasswordInput } from "@/components/ui/PasswordInput";
import { Spinner } from "@/components/ui/Spinner";
import { useAuth } from "@/hooks/useAuth";
import { useListParams } from "@/hooks/useListParams";
import { useQuery } from "@/hooks/useQuery";
import { request } from "@/services/api";
import type { Paged } from "@/types/auth";
import { formatTimestamp, labelize } from "@/utils/format";
import { PLAN_STATUS_TONE, rupees, toPaise, toRupeeText, useSubmit } from "./shared";

interface Settings {
  gst_percent: number;
  grace_days: number;
  reminder_days: number[];
  refund_window_days: number;
  free_pg_months: number;
  free_pg_beds: number;
  free_listing_days: number;
  free_listing_renewals: number;
  invoice_prefix: string;
  company_name: string;
  company_address: string;
  company_gstin: string;
  company_state: string;
  sac_code: string;
  approval_limit_paise: number;
  order_expiry_minutes: number;
  support_extend_limit_days: number;
  sales_trial_limit_days: number;
  referral_reward_days: number;
  enforce: boolean;
  apple_bundle_id: string;
  apple_environments: Array<"Production" | "Sandbox">;
  apple_fee_percent: number;
  apple_product_prefix: string;
  google_package_name: string;
  google_fee_percent: number;
  google_rtdn_audience: string;
  google_rtdn_email: string;
  android_price_uplift_percent: number;
  ios_price_uplift_percent: number;
  reminder_channels: { sms: boolean; whatsapp: boolean; email: boolean };
  sms_templates: Partial<Record<ReminderKey, string>>;
  whatsapp_templates: Partial<Record<ReminderKey, string>>;
}
type ReminderKey = "PLAN_RENEW_REMINDER" | "PLAN_GRACE" | "PLAN_EXPIRED" | "FREE_ENDING";
const REMINDER_KEYS: Array<[ReminderKey, string]> = [
  ["PLAN_RENEW_REMINDER", "Plan ends soon (15, 7, 1 days and end day)"],
  ["PLAN_GRACE", "Plan ended, in grace"],
  ["PLAN_EXPIRED", "Plan expired"],
  ["FREE_ENDING", "Free listing ends soon"],
];
interface AppleInfo { issuerId: string | null; keyId: string | null; privateKeySet: boolean; rootCertificates: Array<{ subject: string; validTo: string; fingerprint: string }>; notificationsUrl: string }
interface GoogleInfo { serviceAccount: { email: string; source: "PORTAL" | "ENV" } | null; rtdnUrl: string }
interface SettingsData { google: GoogleInfo; apple: AppleInfo; settings: Settings; razorpay: { source: "PORTAL" | "ENV" | null; keyIdMasked: string | null; mode: "TEST" | "LIVE" | null; secretSet: boolean; webhookSecretSet: boolean; webhookUrl: string } }

const NUMBER_FIELDS: Array<[keyof Settings, string]> = [
  ["gst_percent", "GST %"],
  ["grace_days", "Grace days after a plan ends"],
  ["refund_window_days", "Refund window (days)"],
  ["free_listing_days", "Free listing days"],
  ["free_listing_renewals", "Free listing renewals"],
  ["free_pg_months", "Free PG months"],
  ["free_pg_beds", "Free PG beds"],
  ["order_expiry_minutes", "Unpaid order expiry (minutes)"],
  ["support_extend_limit_days", "Support can extend up to (days)"],
  ["sales_trial_limit_days", "Sales trials up to (days)"],
  ["referral_reward_days", "Referral reward (days)"],
  ["android_price_uplift_percent", "New plans: Android price = web + %"],
  ["ios_price_uplift_percent", "New plans: iPhone price = web + %"],
];
const TEXT_FIELDS: Array<[keyof Settings, string]> = [
  ["company_name", "Company name (on invoices)"],
  ["company_address", "Company address"],
  ["company_gstin", "Company GSTIN"],
  ["company_state", "GST registered state"],
  ["invoice_prefix", "Invoice prefix"],
  ["sac_code", "SAC code"],
];

export function SettingsTab() {
  const { can } = useAuth();
  const { data, loading, error, reload } = useQuery(() => request<SettingsData>("/admin/billing/settings"), []);
  const { confirm, dialog } = useConfirm();
  const [msg, setMsg] = useState<string | null>(null);
  if (error) return <Alert kind="error">{error}</Alert>;
  if (loading || !data) return <div className="card flex justify-center p-10"><Spinner className="text-brand" /></div>;
  const manage = can("billing.settings.manage");
  const s = data.settings;
  const toggleEnforce = () =>
    confirm({
      title: s.enforce ? "Turn plan limits OFF" : "Turn plan limits ON",
      message: s.enforce ? "Landlords will no longer be blocked and hidden listings show again." : "Landlords without a plan get a 402 'Plan required' answer for paid features, and listings without a plan or free days are hidden from search. Make sure the apps handle 402 first.",
      tone: s.enforce ? "primary" : "danger",
      confirmLabel: s.enforce ? "Turn OFF" : "Turn ON",
      reason: { label: "Reason", required: true, minLength: 5 },
      onConfirm: async (reason) => {
        await request("/admin/billing/settings", { method: "PUT", body: { enforce: !s.enforce, reason } });
        setMsg(`Plan limits are ${s.enforce ? "OFF" : "ON"}.`);
        await reload();
      },
    });
  return (
    <div className="space-y-5">
      {msg && <Alert kind="success">{msg}</Alert>}
      <section className="card flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-semibold">Plan limits (enforcement)</h2>
          <p className="text-sm text-muted">{s.enforce ? "ON: paid features are blocked with 402 for landlords without the right plan." : "OFF: nobody is blocked. Billing still works and free property tracking keeps running."}</p>
        </div>
        <div className="flex items-center gap-3">
          <Badge tone={s.enforce ? "success" : "warning"}>{s.enforce ? "ON" : "OFF"}</Badge>
          {manage && <Button variant={s.enforce ? "secondary" : "primary"} onClick={toggleEnforce}>{s.enforce ? "Turn OFF" : "Turn ON"}</Button>}
        </div>
      </section>
      <RazorpayCard data={data.razorpay} manage={manage} onDone={async (m) => { setMsg(m); await reload(); }} />
      <GoogleCard data={data.google} settings={s} manage={manage} onDone={async (m) => { setMsg(m); await reload(); }} />
      <AppleCard data={data.apple} settings={s} manage={manage} onDone={async (m) => { setMsg(m); await reload(); }} />
      <OutsideRemindersCard settings={s} manage={manage} onDone={async (m) => { setMsg(m); await reload(); }} />
      <SettingsForm settings={s} manage={manage} onDone={async (m) => { setMsg(m); await reload(); }} />
      {manage && <ReconcileCard />}
      {dialog}
    </div>
  );
}

function RazorpayCard({ data, manage, onDone }: { data: SettingsData["razorpay"]; manage: boolean; onDone: (m: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [keyId, setKeyId] = useState("");
  const [keySecret, setKeySecret] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [reason, setReason] = useState("");
  const s = useSubmit();
  const { confirm, dialog } = useConfirm();
  return (
    <section className="card p-5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-semibold">Razorpay</h2>
          <p className="text-sm text-muted">{data.secretSet ? `Key ${data.keyIdMasked} from ${data.source === "PORTAL" ? "this portal" : "server .env"}.` : "Not set up. Landlords can't pay yet."} Webhook URL: <code className="text-xs">{`<your API address>${data.webhookUrl}`}</code></p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data.mode && <Badge tone={data.mode === "LIVE" ? "success" : "warning"}>{data.mode}</Badge>}
          <Badge tone={data.webhookSecretSet ? "success" : "danger"}>Webhook secret {data.webhookSecretSet ? "set" : "missing"}</Badge>
          {manage && <Button size="sm" variant="secondary" onClick={() => setOpen((x) => !x)}>{open ? "Close" : "Change keys"}</Button>}
          {manage && data.source === "PORTAL" && <Button size="sm" variant="ghost" onClick={() => confirm({ title: "Remove portal keys", message: "The keys in server .env will be used instead (if any).", tone: "danger", confirmLabel: "Remove", reason: { label: "Reason", required: true, minLength: 5 }, onConfirm: async (r) => { await request("/admin/billing/settings/razorpay", { method: "DELETE", body: { reason: r } }); await onDone("Portal keys removed."); } })}>Remove</Button>}
        </div>
      </div>
      {open && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {s.error && <Alert kind="error" className="sm:col-span-2">{s.error}</Alert>}
          <Input label="Key id" placeholder="rzp_live_..." value={keyId} onChange={(e) => setKeyId(e.target.value.trim())} autoComplete="off" />
          <PasswordInput label="Key secret (leave empty to keep)" value={keySecret} onChange={(e) => setKeySecret(e.target.value)} autoComplete="new-password" />
          <PasswordInput label="Webhook secret (leave empty to keep)" value={webhookSecret} onChange={(e) => setWebhookSecret(e.target.value)} autoComplete="new-password" />
          <Input label="Reason (saved in the audit log)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <p className="text-xs text-muted sm:col-span-2">Secrets are encrypted on the server and never shown again.</p>
          <div className="sm:col-span-2">
            <Button loading={s.busy} disabled={!keyId || reason.trim().length < 5} onClick={() => void s.submit(async () => { await request("/admin/billing/settings/razorpay", { method: "PUT", body: { keyId, ...(keySecret ? { keySecret } : {}), ...(webhookSecret ? { webhookSecret } : {}), reason } }); setOpen(false); setKeySecret(""); setWebhookSecret(""); await onDone("Razorpay keys saved."); })}>Save keys</Button>
          </div>
        </div>
      )}
      {dialog}
    </section>
  );
}

/** Android: Google Play Billing with user choice billing (package, fee, RTDN, service account key). */
function GoogleCard({ data, settings, manage, onDone }: { data: GoogleInfo; settings: Settings; manage: boolean; onDone: (m: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ pkg: settings.google_package_name, fee: String(settings.google_fee_percent), aud: settings.google_rtdn_audience, email: settings.google_rtdn_email, key: "", reason: "" });
  const s = useSubmit();
  const save = () =>
    s.submit(async () => {
      await request("/admin/billing/settings", { method: "PUT", body: { google_package_name: f.pkg.trim(), google_fee_percent: Number(f.fee), google_rtdn_audience: f.aud.trim(), google_rtdn_email: f.email.trim(), reason: f.reason } });
      if (f.key.trim()) await request("/admin/billing/settings/google", { method: "PUT", body: { serviceAccountJson: f.key.trim(), reason: f.reason } });
      setOpen(false);
      setF((x) => ({ ...x, key: "", reason: "" }));
      await onDone("Google Play settings saved.");
    });
  return (
    <section className="card p-5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-semibold">Google Play (Android purchases)</h2>
          <p className="text-sm text-muted">
            Package <code className="text-xs">{settings.google_package_name}</code> · Play fee {settings.google_fee_percent}% (Razorpay on the choice screen {Math.max(0, settings.google_fee_percent - 4)}%). RTDN push URL:{" "}
            <code className="text-xs">{`<your API address>${data.rtdnUrl}`}</code>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={data.serviceAccount ? "success" : "danger"}>{data.serviceAccount ? `Key: ${data.serviceAccount.email} (${data.serviceAccount.source === "PORTAL" ? "portal" : ".env"})` : "Service account missing"}</Badge>
          <Badge tone={settings.google_rtdn_audience && settings.google_rtdn_email ? "success" : "warning"}>RTDN {settings.google_rtdn_audience && settings.google_rtdn_email ? "set" : "not set"}</Badge>
          {manage && <Button size="sm" variant="secondary" onClick={() => setOpen((x) => !x)}>{open ? "Close" : "Change"}</Button>}
        </div>
      </div>
      {!data.serviceAccount && <Alert kind="warning" className="mt-3">Android purchases can't be checked or acknowledged until the service account key is added. Unacknowledged purchases are refunded by Google after 3 days.</Alert>}
      {open && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {s.error && <Alert kind="error" className="sm:col-span-2">{s.error}</Alert>}
          <Input label="Android package name" value={f.pkg} onChange={(e) => setF((x) => ({ ...x, pkg: e.target.value }))} />
          <Input label="Play service fee %" type="number" min={0} max={30} value={f.fee} onChange={(e) => setF((x) => ({ ...x, fee: e.target.value }))} hint="15 for subscriptions. Razorpay on the choice screen is 4 points lower." />
          <Input label="RTDN audience (the https push URL)" value={f.aud} onChange={(e) => setF((x) => ({ ...x, aud: e.target.value }))} hint="Same as the audience set on the Pub/Sub push subscription." />
          <Input label="Push service account email" value={f.email} onChange={(e) => setF((x) => ({ ...x, email: e.target.value }))} />
          <label className="sm:col-span-2 text-sm">
            <span className="mb-1 block font-medium">Service account key (JSON){data.serviceAccount ? ", leave empty to keep" : ""}</span>
            <textarea className="input min-h-24 w-full font-mono text-xs" value={f.key} onChange={(e) => setF((x) => ({ ...x, key: e.target.value }))} autoComplete="off" spellCheck={false} />
          </label>
          <Input className="sm:col-span-2" label="Reason (saved in the audit log)" value={f.reason} onChange={(e) => setF((x) => ({ ...x, reason: e.target.value }))} />
          <p className="text-xs text-muted sm:col-span-2">The key is encrypted on the server and never shown again.</p>
          <div className="sm:col-span-2">
            <Button loading={s.busy} disabled={f.reason.trim().length < 5 || !f.pkg.trim()} onClick={() => void save()}>Save</Button>
          </div>
        </div>
      )}
    </section>
  );
}

/** iPhone purchases (Apple In App Purchase): bundle, environments, Apple fee and the App Store Connect key. */
function AppleCard({ data, settings, manage, onDone }: { data: AppleInfo; settings: Settings; manage: boolean; onDone: (m: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ bundle: settings.apple_bundle_id, envs: settings.apple_environments, fee: String(settings.apple_fee_percent), issuerId: "", keyId: "", privateKey: "", reason: "" });
  const s = useSubmit();
  const save = () =>
    s.submit(async () => {
      await request("/admin/billing/settings", { method: "PUT", body: { apple_bundle_id: f.bundle.trim(), apple_environments: f.envs, apple_fee_percent: Number(f.fee), reason: f.reason } });
      if (f.issuerId || f.keyId || f.privateKey) {
        await request("/admin/billing/settings/apple", { method: "PUT", body: { ...(f.issuerId ? { issuerId: f.issuerId.trim() } : {}), ...(f.keyId ? { keyId: f.keyId.trim() } : {}), ...(f.privateKey ? { privateKey: f.privateKey.trim() } : {}), reason: f.reason } });
      }
      setOpen(false);
      setF((x) => ({ ...x, privateKey: "", reason: "" }));
      await onDone("App Store settings saved.");
    });
  const toggleEnv = (e: "Production" | "Sandbox") => setF((x) => ({ ...x, envs: x.envs.includes(e) ? x.envs.filter((y) => y !== e) : [...x.envs, e] }));
  const roots = data.rootCertificates.length > 0;
  return (
    <section className="card p-5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-semibold">App Store (iPhone purchases)</h2>
          <p className="text-sm text-muted">
            Bundle <code className="text-xs">{settings.apple_bundle_id}</code> · {settings.apple_environments.join(" and ")} · Apple fee {settings.apple_fee_percent}%. Server notifications URL: <code className="text-xs">{`<your API address>${data.notificationsUrl}`}</code>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={roots ? "success" : "danger"}>{roots ? "Apple root certificate installed" : "Apple root certificate missing"}</Badge>
          <Badge tone={data.privateKeySet ? "success" : "warning"}>API key {data.privateKeySet ? "set" : "not set"}</Badge>
          {manage && <Button size="sm" variant="secondary" onClick={() => setOpen((x) => !x)}>{open ? "Close" : "Change"}</Button>}
        </div>
      </div>
      {!roots && <Alert kind="warning" className="mt-3">iPhone purchases can't be verified until AppleRootCA-G3.cer is placed in server/assets/apple on the server.</Alert>}
      {roots && <p className="mt-2 text-xs text-muted">{data.rootCertificates.map((c) => `Root valid until ${c.validTo}`).join(" · ")}</p>}
      {open && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {s.error && <Alert kind="error" className="sm:col-span-2">{s.error}</Alert>}
          <Input label="Bundle id" value={f.bundle} onChange={(e) => setF((x) => ({ ...x, bundle: e.target.value }))} />
          <Input label="Apple fee %" type="number" min={0} max={50} value={f.fee} onChange={(e) => setF((x) => ({ ...x, fee: e.target.value }))} hint="15 with the Small Business Program, otherwise 30." />
          <div className="sm:col-span-2 flex flex-wrap gap-4 text-sm">
            <span className="text-muted">Accept purchases from:</span>
            {(["Production", "Sandbox"] as const).map((e) => (
              <label key={e} className="flex items-center gap-2"><input type="checkbox" checked={f.envs.includes(e)} onChange={() => toggleEnv(e)} />{e === "Sandbox" ? "Sandbox (test)" : "Production"}</label>
            ))}
          </div>
          <Input label={`Issuer id ${data.issuerId ? "(set, leave empty to keep)" : ""}`} value={f.issuerId} onChange={(e) => setF((x) => ({ ...x, issuerId: e.target.value }))} autoComplete="off" />
          <Input label={`Key id ${data.keyId ? `(now ${data.keyId})` : ""}`} value={f.keyId} onChange={(e) => setF((x) => ({ ...x, keyId: e.target.value }))} autoComplete="off" />
          <label className="sm:col-span-2 text-sm">
            <span className="mb-1 block font-medium">Private key (.p8 contents){data.privateKeySet ? ", leave empty to keep" : ""}</span>
            <textarea className="input min-h-24 w-full font-mono text-xs" value={f.privateKey} onChange={(e) => setF((x) => ({ ...x, privateKey: e.target.value }))} autoComplete="off" spellCheck={false} />
          </label>
          <Input className="sm:col-span-2" label="Reason (saved in the audit log)" value={f.reason} onChange={(e) => setF((x) => ({ ...x, reason: e.target.value }))} />
          <p className="text-xs text-muted sm:col-span-2">The private key is encrypted on the server and never shown again.</p>
          <div className="sm:col-span-2">
            <Button loading={s.busy} disabled={f.reason.trim().length < 5 || f.envs.length === 0 || !f.bundle.trim()} onClick={() => void save()}>Save</Button>
          </div>
        </div>
      )}
    </section>
  );
}

/** SMS / WhatsApp / email reminders with the website renew link (outside the apps). */
function OutsideRemindersCard({ settings, manage, onDone }: { settings: Settings; manage: boolean; onDone: (m: string) => Promise<void> }) {
  const [ch, setCh] = useState(settings.reminder_channels ?? { sms: true, whatsapp: true, email: true });
  const [sms, setSms] = useState<Partial<Record<ReminderKey, string>>>(settings.sms_templates ?? {});
  const [wa, setWa] = useState<Partial<Record<ReminderKey, string>>>(settings.whatsapp_templates ?? {});
  const [reason, setReason] = useState("");
  const s = useSubmit();
  const save = () =>
    s.submit(async () => {
      await request("/admin/billing/settings", { method: "PUT", body: { reminder_channels: ch, sms_templates: sms, whatsapp_templates: wa, reason } });
      setReason("");
      await onDone("Reminder settings saved.");
    });
  return (
    <section className="card p-5">
      <h2 className="font-semibold">Reminders outside the app</h2>
      <p className="mb-3 text-sm text-muted">
        On the same days as the app reminders, landlords also get an SMS or WhatsApp message and an email with the website renew link
        (app.saferenttechnologies.com/billing/renew?plan=CODE). Sent between 10 AM and 8 PM. WhatsApp only to landlords who allowed it; email only to verified addresses.
        Template variables, in order: plan name, when (for example "in 7 days" or a date), link.
      </p>
      {s.error && <Alert kind="error" className="mb-3">{s.error}</Alert>}
      <div className="mb-3 flex flex-wrap gap-4 text-sm">
        {(["whatsapp", "sms", "email"] as const).map((k) => (
          <label key={k} className="flex items-center gap-2"><input type="checkbox" disabled={!manage} checked={ch[k]} onChange={(e) => setCh((x) => ({ ...x, [k]: e.target.checked }))} />{k === "sms" ? "SMS (when WhatsApp isn't sent)" : k === "whatsapp" ? "WhatsApp" : "Email"}</label>
        ))}
      </div>
      <div className="space-y-3">
        {REMINDER_KEYS.map(([k, label]) => (
          <div key={k} className="grid gap-2 sm:grid-cols-[1fr_1fr_1fr] sm:items-end">
            <p className="text-sm font-medium">{label}</p>
            <Input label="MSG91 template id" value={sms[k] ?? ""} disabled={!manage} onChange={(e) => setSms((x) => ({ ...x, [k]: e.target.value.trim() }))} />
            <Input label="WhatsApp template name" value={wa[k] ?? ""} disabled={!manage} onChange={(e) => setWa((x) => ({ ...x, [k]: e.target.value.trim() }))} />
          </div>
        ))}
      </div>
      {manage && (
        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-end">
          <Input className="flex-1" label="Reason (saved in the audit log)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <Button loading={s.busy} disabled={reason.trim().length < 5} onClick={() => void save()}>Save</Button>
        </div>
      )}
    </section>
  );
}

function SettingsForm({ settings, manage, onDone }: { settings: Settings; manage: boolean; onDone: (m: string) => Promise<void> }) {
  const [f, setF] = useState<Record<string, string>>(() => ({
    ...Object.fromEntries(NUMBER_FIELDS.map(([k]) => [k, String(settings[k])])),
    ...Object.fromEntries(TEXT_FIELDS.map(([k]) => [k, String(settings[k] ?? "")])),
    reminder_days: settings.reminder_days.join(", "),
    approval_limit: toRupeeText(settings.approval_limit_paise),
    reason: "",
  }));
  const s = useSubmit();
  const save = () =>
    s.submit(async () => {
      const body: Record<string, unknown> = { reason: f.reason };
      for (const [k] of NUMBER_FIELDS) body[k] = Number(f[k]);
      for (const [k] of TEXT_FIELDS) body[k] = f[k]!.trim();
      body.reminder_days = f.reminder_days!.split(",").map((x) => Number(x.trim())).filter((x) => Number.isFinite(x));
      body.approval_limit_paise = toPaise(f.approval_limit!);
      await request("/admin/billing/settings", { method: "PUT", body });
      setF((x) => ({ ...x, reason: "" }));
      await onDone("Billing settings saved.");
    });
  return (
    <section className="card p-5">
      <h2 className="mb-3 font-semibold">Billing settings</h2>
      {s.error && <Alert kind="error" className="mb-3">{s.error}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {NUMBER_FIELDS.map(([k, label]) => <Input key={k} label={label} type="number" min={0} value={f[k]} disabled={!manage} onChange={(e) => setF((x) => ({ ...x, [k]: e.target.value }))} />)}
        <Input label="Renewal reminders (days before)" value={f.reminder_days} disabled={!manage} onChange={(e) => setF((x) => ({ ...x, reminder_days: e.target.value }))} hint="Example: 15, 7, 1, 0" />
        <Input label={`Coupon approval above (₹)`} type="number" min={0} value={f.approval_limit} disabled={!manage} onChange={(e) => setF((x) => ({ ...x, approval_limit: e.target.value }))} hint={`Now ${rupees(settings.approval_limit_paise)}`} />
        {TEXT_FIELDS.map(([k, label]) => <Input key={k} label={label} value={f[k]} disabled={!manage} onChange={(e) => setF((x) => ({ ...x, [k]: e.target.value }))} />)}
      </div>
      {manage && (
        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-end">
          <Input label="Reason (saved in the audit log)" value={f.reason} onChange={(e) => setF((x) => ({ ...x, reason: e.target.value }))} />
          <Button loading={s.busy} disabled={(f.reason ?? "").trim().length < 5} onClick={() => void save()}>Save settings</Button>
        </div>
      )}
    </section>
  );
}

function ReconcileCard() {
  const s = useSubmit();
  const [result, setResult] = useState<string | null>(null);
  return (
    <section className="card flex flex-col gap-2 p-5 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <h2 className="font-semibold">Check with Razorpay now</h2>
        <p className="text-sm text-muted">Runs every hour on its own. Picks up payments and refunds whose webhook was missed.</p>
        {result && <p className="mt-1 text-sm text-success">{result}</p>}
        {s.error && <p className="mt-1 text-sm text-danger">{s.error}</p>}
      </div>
      <Button variant="secondary" loading={s.busy} onClick={() => void s.submit(async () => { const out = await request<{ orders: number; refunds: number }>("/admin/billing/reconcile", { method: "POST" }); setResult(`${out.orders} payments and ${out.refunds} refunds updated.`); })}>Run now</Button>
    </section>
  );
}

interface WebhookRow { id: string; eventId: string; type: string; status: string; signatureOk: boolean; attempts: number; error: string | null; createdAt: string; processedAt: string | null }

export function WebhooksTab() {
  const list = useListParams(["status"]);
  const { data, loading, error } = useQuery(() => request<Paged<WebhookRow>>("/admin/billing/webhooks", { query: list.query }), [list.query]);
  return (
    <>
      <ListToolbar filters={[{ name: "status", label: "Status", options: ["RECEIVED", "PROCESSED", "IGNORED", "FAILED"].map((v) => ({ value: v, label: labelize(v) })) }]} values={list.filters} onFilter={list.setFilter} />
      <DataTable
        rows={data?.items}
        loading={loading}
        error={error}
        rowKey={(w) => w.id}
        empty="No webhook events yet."
        columns={[
          { key: "type", header: "Event", render: (w) => <span><span className="block font-mono text-xs">{w.type}</span><span className="text-xs text-muted">{formatTimestamp(w.createdAt)}</span></span> },
          { key: "status", header: "Status", render: (w) => <Badge tone={PLAN_STATUS_TONE[w.status]}>{labelize(w.status)}</Badge> },
          { key: "tries", header: "Tries", render: (w) => w.attempts },
          { key: "err", header: "Error", render: (w) => <span className="text-xs text-danger">{w.error ?? ""}</span> },
        ]}
      />
      {data && <Pagination page={data.page} totalPages={data.totalPages} total={data.total} onPage={list.setPage} />}
    </>
  );
}

interface AuditRow { id: string; staffName: string | null; action: string; entity: string; entityId: string | null; before: unknown; after: unknown; reason: string | null; createdAt: string }

export function AuditTab() {
  const list = useListParams(["entity"]);
  const { data, loading, error } = useQuery(() => request<Paged<AuditRow>>("/admin/billing/audit", { query: list.query }), [list.query]);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <ListToolbar filters={[{ name: "entity", label: "Area", options: ["plan", "addon", "coupon", "subscription", "free_slot", "payment", "settings"].map((v) => ({ value: v, label: labelize(v) })) }]} values={list.filters} onFilter={list.setFilter} />
      <DataTable
        rows={data?.items}
        loading={loading}
        error={error}
        rowKey={(a) => a.id}
        empty="No staff changes yet."
        onRowClick={(a) => setOpen(open === a.id ? null : a.id)}
        columns={[
          { key: "when", header: "When", render: (a) => <span className="text-xs">{formatTimestamp(a.createdAt)}</span> },
          { key: "who", header: "Staff", render: (a) => a.staffName ?? "—" },
          { key: "what", header: "Action", render: (a) => <span><span className="block font-medium">{labelize(a.action)}</span>{a.reason && <span className="text-xs text-muted">{a.reason}</span>}{open === a.id && <pre className="mt-2 max-w-xl overflow-x-auto whitespace-pre-wrap rounded bg-subtle p-2 text-[11px]">{JSON.stringify({ before: a.before, after: a.after }, null, 2)}</pre>}</span> },
        ]}
      />
      {data && <Pagination page={data.page} totalPages={data.totalPages} total={data.total} onPage={list.setPage} />}
    </>
  );
}
