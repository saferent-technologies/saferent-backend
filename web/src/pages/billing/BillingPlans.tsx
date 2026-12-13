import { Plus } from "lucide-react";
import { useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Select, Textarea } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Spinner } from "@/components/ui/Spinner";
import { useAuth } from "@/hooks/useAuth";
import { useQuery } from "@/hooks/useQuery";
import { request } from "@/services/api";
import { formatDate } from "@/utils/format";
import { FEATURE_LABELS, rupees, toPaise, toRupeeText, useSubmit } from "./shared";

interface Period { months: number; pricePaise: number }
interface Version {
  id: string;
  version: number;
  unitLimit: number | null;
  propertyTypes: string[] | null;
  features: Record<string, boolean | number>;
  periods: Period[];
  effectiveFrom: string;
  subscribers: number;
}
interface ChannelPrice { pricePaise: number | null; active: boolean; savePercent: number | null; upcoming: { pricePaise: number; active: boolean; effectiveFrom: string } | null }
interface PeriodChannels {
  months: number;
  webPricePaise: number;
  web: ChannelPrice;
  android: ChannelPrice & { productId: string | null; basePlanId: string | null; storeActive: boolean };
  ios: ChannelPrice & { productId: string | null; storeActive: boolean };
}
interface Plan { code: string; name: string; family: string; description: string | null; isActive: boolean; sortOrder: number; subscribers: number; channels: PeriodChannels[]; current: Version | null; upcoming: Version | null; versions: Version[] }
interface Addon { code: string; name: string; pricePaise: number; isActive: boolean }
interface PlansData { appleProductPrefix: string; gstPercent: number; plans: Plan[]; addons: Addon[]; featureKeys: { boolean: string[]; number: string[] }; groups: Array<{ key: string; label: string }>; propertyTypes: Array<{ key: string; label: string; group: string }> }

export const periodLabel = (m: number) => (m === 1 ? "Monthly" : m === 12 ? "Yearly" : m % 12 === 0 ? `${m / 12} years` : `${m} months`);
const per = (m: number) => (m === 1 ? "month" : m === 12 ? "year" : periodLabel(m).toLowerCase());

export function PlansTab() {
  const { can } = useAuth();
  const { data, loading, error, reload } = useQuery(() => request<PlansData>("/admin/billing/plans"), []);
  const [edit, setEdit] = useState<Plan | "new" | null>(null);
  const [addon, setAddon] = useState<Addon | null>(null);
  const [store, setStore] = useState<Plan | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  if (error) return <Alert kind="error">{error}</Alert>;
  if (loading || !data) return <div className="card flex justify-center p-10"><Spinner className="text-brand" /></div>;
  const manage = can("billing.plans.manage");
  const typeLabel = (k: string) => data.propertyTypes.find((t) => t.key === k)?.label ?? k;
  const families = data.groups.map((g) => [g.key, g.key === "ALL" ? "Complete plans (every property type)" : `${g.label} plans`] as const);
  return (
    <div className="space-y-5">
      {msg && <Alert kind="success">{msg}</Alert>}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <Alert kind="info" className="flex-1">You set each plan's price for every period (for example monthly and yearly). Changing a price or feature saves a new version: landlords already on the plan keep their price until they renew.</Alert>
        {manage && <Button leftIcon={<Plus className="size-4" />} onClick={() => setEdit("new")}>New plan</Button>}
      </div>
      {families.filter(([fam]) => data.plans.some((p) => p.family === fam)).map(([fam, title]) => (
        <section key={fam}>
          <h2 className="mb-3 font-semibold">{title}</h2>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {data.plans.filter((p) => p.family === fam).map((p) => {
              const v = p.current;
              return (
                <article key={p.code} className="card flex flex-col p-5">
                  <div className="mb-1 flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-lg font-semibold">{p.name}</h3>
                      <p className="text-xs text-muted"><span className="font-mono">{p.code}</span> · v{v?.version} · {p.subscribers} landlords · level {p.sortOrder}</p>
                    </div>
                    {!p.isActive && <Badge tone="warning">Hidden</Badge>}
                  </div>
                  {p.description && <p className="text-sm text-muted">{p.description}</p>}
                  {v && (
                    <>
                      <div className="mt-3 flex flex-wrap gap-2">
                        {v.periods.map((x) => <span key={x.months} className="rounded-control bg-subtle px-3 py-1.5 text-sm"><b>{rupees(x.pricePaise)}</b> / {per(x.months)}</span>)}
                      </div>
                      <ChannelSummary plan={p} />
                      <p className="text-xs text-muted">Covers: {v.propertyTypes ? v.propertyTypes.map(typeLabel).join(", ") : fam === "ALL" ? "every property type" : `all ${(data.groups.find((g) => g.key === fam)?.label ?? fam).toLowerCase()}`}</p>
                      <p className="text-xs text-muted">{v.unitLimit ? `Up to ${v.unitLimit} ${fam === "PG" ? "beds" : "units"}` : `Unlimited ${fam === "PG" ? "beds" : "units"}`}</p>
                      <ul className="mt-3 flex-1 space-y-1 text-sm">
                        {Object.entries(v.features).map(([k, val]) => (
                          <li key={k} className={val ? "" : "text-muted line-through"}>{FEATURE_LABELS[k] ?? k}{typeof val === "number" ? `: ${val}` : ""}</li>
                        ))}
                      </ul>
                    </>
                  )}
                  {p.upcoming && <Alert kind="info" className="mt-3">Version {p.upcoming.version} with new prices starts {formatDate(p.upcoming.effectiveFrom)}.</Alert>}
                  {manage && (
                    <div className="mt-4 flex gap-2">
                      <Button variant="secondary" className="flex-1" onClick={() => setEdit(p)}>Edit plan</Button>
                      {v && <Button variant="ghost" onClick={() => setStore(p)}>Channels</Button>}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </section>
      ))}
      <section className="card p-5">
        <h2 className="mb-3 font-semibold">Add-ons</h2>
        <ul className="divide-y divide-line text-sm">
          {data.addons.map((a) => (
            <li key={a.code} className="flex items-center justify-between gap-3 py-2">
              <span>{a.name} {!a.isActive && <Badge tone="warning">Hidden</Badge>}</span>
              <span className="flex items-center gap-3"><b>{rupees(a.pricePaise)}</b>{manage && <Button size="sm" variant="ghost" onClick={() => setAddon(a)}>Edit</Button>}</span>
            </li>
          ))}
        </ul>
      </section>
      {edit && <PlanForm plan={edit === "new" ? null : edit} keys={data.featureKeys} groups={data.groups} types={data.propertyTypes} onClose={() => setEdit(null)} onDone={async (m) => { setEdit(null); setMsg(m); await reload(); }} />}
      {store && <ChannelsForm plan={store} prefix={data.appleProductPrefix} gstPercent={data.gstPercent} onClose={() => setStore(null)} onDone={async (m) => { setStore(null); setMsg(m); await reload(); }} />}
      {addon && <AddonForm addon={addon} onClose={() => setAddon(null)} onDone={async (m) => { setAddon(null); setMsg(m); await reload(); }} />}
    </div>
  );
}

const PERIOD_CHOICES = [1, 3, 6, 12, 24];

function PlanForm({ plan, keys, groups, types, onClose, onDone }: { plan: Plan | null; keys: PlansData["featureKeys"]; groups: PlansData["groups"]; types: PlansData["propertyTypes"]; onClose: () => void; onDone: (m: string) => Promise<void> }) {
  const v = plan ? (plan.upcoming ?? plan.current) : null;
  const [f, setF] = useState({
    code: plan?.code ?? "",
    family: plan?.family ?? "RESIDENTIAL",
    name: plan?.name ?? "",
    description: plan?.description ?? "",
    isActive: plan?.isActive ?? true,
    sortOrder: String(plan?.sortOrder ?? 1),
    unitLimit: v?.unitLimit == null ? "" : String(v.unitLimit),
    allTypes: !v?.propertyTypes,
    types: v?.propertyTypes ?? [],
    features: { ...(v?.features ?? { listing: true, lease_rent_tracking: true }) } as Record<string, boolean | number>,
    effectiveFrom: "",
    reason: "",
  });
  // Period → price in rupees ("" = not offered).
  const [prices, setPrices] = useState<Record<number, string>>(() => {
    const m: Record<number, string> = {};
    for (const x of v?.periods ?? [{ months: 1, pricePaise: 0 }, { months: 12, pricePaise: 0 }]) m[x.months] = x.pricePaise ? toRupeeText(x.pricePaise) : "";
    return m;
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const s = useSubmit();
  const periods = Object.entries(prices).filter(([, r]) => Number(r) > 0).map(([m, r]) => ({ months: Number(m), pricePaise: toPaise(r) }));
  const word = f.family === "PG" ? "beds" : "units";
  const save = () =>
    s.submit(async () => {
      const body = {
        name: f.name,
        description: f.description || null,
        isActive: f.isActive,
        sortOrder: Number(f.sortOrder),
        unitLimit: f.unitLimit ? Number(f.unitLimit) : null,
        propertyTypes: f.allTypes ? null : f.types,
        features: f.features,
        periods,
        reason: f.reason,
      };
      if (plan) {
        const out = await request<{ version: number; newVersion: boolean }>(`/admin/billing/plans/${plan.code}`, { method: "PUT", body: { ...body, ...(f.effectiveFrom ? { effectiveFrom: new Date(`${f.effectiveFrom}T00:00:00+05:30`).toISOString() } : {}) } });
        await onDone(out.newVersion ? `${f.name} saved as version ${out.version}.` : `${f.name} saved.`);
      } else {
        await request("/admin/billing/plans", { method: "POST", body: { ...body, code: f.code, family: f.family } });
        await onDone(`${f.name} created. Landlords can buy it now${f.isActive ? "" : " once you show it"}.`);
      }
    });
  return (
    <Modal open onClose={onClose} size="lg" title={plan ? `Edit ${plan.name}` : "New plan"} description={plan ? "Price, feature and limit changes create a new version." : "Set the prices for each period you want to sell."}>
      <div className="space-y-4">
        {s.error && <Alert kind="error">{s.error}</Alert>}
        <div className="grid gap-3 sm:grid-cols-2">
          {!plan && <Select label="Plan group" value={f.family} onChange={(e) => setF((x) => ({ ...x, family: e.target.value, allTypes: true, types: [] }))} options={groups.map((g) => ({ value: g.key, label: g.key === "ALL" ? "Complete (every property type)" : g.label }))} hint="A landlord can have one plan per group." />}
          {!plan && <Input label="Code" value={f.code} onChange={(e) => setF((x) => ({ ...x, code: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "") }))} maxLength={30} hint="For example PG_PLUS. Can't be changed later." />}
          <Input label="Name (landlords see it)" value={f.name} onChange={set("name")} maxLength={80} />
          <Input label="Level" type="number" min={0} max={100} value={f.sortOrder} onChange={set("sortOrder")} hint="Bigger plan = higher number. Moving up is an upgrade." />
        </div>
        <Textarea label="Description" rows={2} value={f.description} onChange={set("description")} maxLength={500} />
        <fieldset className="rounded-control border border-line p-3">
          <legend className="px-1 text-sm font-medium">Property types this plan covers</legend>
          <Checkbox label={f.family === "ALL" ? "Every property type (recommended for Complete)" : "Every type in this group"} checked={f.allTypes} onChange={(e) => setF((x) => ({ ...x, allTypes: e.target.checked }))} />
          {!f.allTypes && (
            <div className="grid gap-x-4 sm:grid-cols-2">
              {types.filter((t) => f.family === "ALL" || t.group === f.family).map((t) => (
                <Checkbox key={t.key} label={t.label} checked={f.types.includes(t.key)} onChange={(e) => setF((x) => ({ ...x, types: e.target.checked ? [...x.types, t.key] : x.types.filter((k) => k !== t.key) }))} />
              ))}
            </div>
          )}
          <p className="mt-1 text-xs text-muted">Properties of other types are not covered by this plan.</p>
        </fieldset>
        <fieldset className="rounded-control border border-line p-3">
          <legend className="px-1 text-sm font-medium">Prices (₹, before GST). Leave empty to not sell that period.</legend>
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {PERIOD_CHOICES.map((m) => <Input key={m} label={periodLabel(m)} type="number" min={1} value={prices[m] ?? ""} onChange={(e) => setPrices((x) => ({ ...x, [m]: e.target.value }))} />)}
          </div>
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-2">
          <Input label={`Limit (${word}, empty = unlimited)`} type="number" min={1} value={f.unitLimit} onChange={set("unitLimit")} />
          <div className="flex items-end"><Checkbox label="Show this plan to landlords" checked={f.isActive} onChange={(e) => setF((x) => ({ ...x, isActive: e.target.checked }))} /></div>
        </div>
        <fieldset className="rounded-control border border-line p-3">
          <legend className="px-1 text-sm font-medium">Features</legend>
          <div className="mb-2 flex gap-2">
            <Button size="sm" variant="ghost" onClick={() => setF((x) => ({ ...x, features: { ...x.features, ...Object.fromEntries(keys.boolean.map((k) => [k, true])) } }))}>Select all</Button>
          </div>
          <div className="grid gap-x-4 sm:grid-cols-2">
            {keys.boolean.map((k) => <Checkbox key={k} label={FEATURE_LABELS[k] ?? k} checked={!!f.features[k]} onChange={(e) => setF((x) => ({ ...x, features: { ...x.features, [k]: e.target.checked } }))} />)}
          </div>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            {keys.number.map((k) => <Input key={k} label={FEATURE_LABELS[k] ?? k} type="number" min={0} value={String(f.features[k] ?? 0)} onChange={(e) => setF((x) => ({ ...x, features: { ...x.features, [k]: Number(e.target.value) } }))} />)}
          </div>
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-2">
          {plan && <Input label="New prices start on (optional)" type="date" value={f.effectiveFrom} onChange={set("effectiveFrom")} hint="Empty = today" />}
          <Input label="Reason (saved in the audit log)" value={f.reason} onChange={set("reason")} maxLength={500} />
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={s.busy} disabled={f.reason.trim().length < 5 || f.name.trim().length < 2 || periods.length === 0 || (!plan && f.code.length < 2) || (!f.allTypes && f.types.length === 0)} onClick={() => void save()}>{plan ? "Save" : "Create plan"}</Button>
        </div>
      </div>
    </Modal>
  );
}

function AddonForm({ addon, onClose, onDone }: { addon: Addon; onClose: () => void; onDone: (m: string) => Promise<void> }) {
  const [name, setName] = useState(addon.name);
  const [price, setPrice] = useState(toRupeeText(addon.pricePaise));
  const [isActive, setActive] = useState(addon.isActive);
  const [reason, setReason] = useState("");
  const s = useSubmit();
  return (
    <Modal open onClose={onClose} title={`Edit ${addon.name}`}>
      <div className="space-y-4">
        {s.error && <Alert kind="error">{s.error}</Alert>}
        <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} />
        <Input label="Price (₹)" type="number" min={0} value={price} onChange={(e) => setPrice(e.target.value)} />
        <Checkbox label="Available to buy" checked={isActive} onChange={(e) => setActive(e.target.checked)} />
        <Input label="Reason (saved in the audit log)" value={reason} onChange={(e) => setReason(e.target.value)} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={s.busy} disabled={reason.trim().length < 5} onClick={() => void s.submit(async () => { await request(`/admin/billing/addons/${addon.code}`, { method: "PUT", body: { name, pricePaise: toPaise(price), isActive, reason } }); await onDone(`${name} saved.`); })}>Save</Button>
        </div>
      </div>
    </Modal>
  );
}

/** Where each period is sold (card summary). */
function ChannelSummary({ plan }: { plan: Plan }) {
  const on = (f: (c: PeriodChannels) => boolean) => plan.channels.filter(f).map((c) => per(c.months));
  const web = on((c) => c.web.active);
  const android = on((c) => c.android.active && !!c.android.productId && c.android.storeActive);
  const ios = on((c) => c.ios.active && !!c.ios.productId && c.ios.storeActive);
  const line = (label: string, list: string[], none: string) => <p>{label}: {list.length ? list.join(", ") : <span className="text-warning">{none}</span>}</p>;
  return (
    <div className="mt-2 space-y-0.5 text-xs text-muted">
      {line("Web", web, "off")}
      {line("Android (Google Play)", android, "not sold (no Play product)")}
      {line("iPhone (App Store)", ios, "not sold (no App Store product)")}
    </div>
  );
}

interface PlayPrice { planCode: string; months: number; productId: string; basePlanId: string; playPaise: number | null; state: string | null }

/**
 * Billing > Plans > Channels: per period the Web on / off, Android and iOS price (empty = same as web),
 * on / off per channel, Play product + base plan id and App Store product id. Store prices must be set to
 * the channel price plus GST in Play Console / App Store Connect.
 */
function ChannelsForm({ plan, prefix, gstPercent, onClose, onDone }: { plan: Plan; prefix: string; gstPercent: number; onClose: () => void; onDone: (m: string) => Promise<void> }) {
  const [rows, setRows] = useState(() =>
    plan.channels.map((c) => ({
      months: c.months,
      web: c.webPricePaise,
      webActive: c.web.active,
      aPrice: c.android.pricePaise == null ? "" : toRupeeText(c.android.pricePaise),
      aActive: c.android.active,
      aProduct: c.android.productId ?? "",
      aBase: c.android.basePlanId ?? "",
      aStore: c.android.productId ? c.android.storeActive : true,
      iPrice: c.ios.pricePaise == null ? "" : toRupeeText(c.ios.pricePaise),
      iActive: c.ios.active,
      iProduct: c.ios.productId ?? "",
      iStore: c.ios.productId ? c.ios.storeActive : true,
    })),
  );
  const [from, setFrom] = useState("");
  const [reason, setReason] = useState("");
  const s = useSubmit();
  const play = useQuery(() => request<{ configured: boolean; items: PlayPrice[] }>("/admin/billing/plans/google-prices"), []);
  const set = (i: number, patch: Partial<(typeof rows)[number]>) => setRows((x) => x.map((y, j) => (j === i ? { ...y, ...patch } : y)));
  const withGst = (paise: number) => Math.round(paise * (1 + gstPercent / 100));
  const save = () =>
    s.submit(async () => {
      await request(`/admin/billing/plans/${plan.code}/channels`, {
        method: "PUT",
        body: {
          periods: rows.map((r) => ({
            months: r.months,
            web: { active: r.webActive },
            android: { pricePaise: r.aPrice ? toPaise(r.aPrice) : null, active: r.aActive, productId: r.aProduct.trim() || null, basePlanId: r.aBase.trim() || null, storeActive: r.aStore },
            ios: { pricePaise: r.iPrice ? toPaise(r.iPrice) : null, active: r.iActive, productId: r.iProduct.trim() || null, storeActive: r.iStore },
          })),
          ...(from ? { effectiveFrom: new Date(`${from}T00:00:00+05:30`).toISOString() } : {}),
          reason,
        },
      });
      await onDone(`Channels for ${plan.name} saved.`);
    });
  return (
    <Modal open onClose={onClose} size="lg" title={`Channels: ${plan.name}`} description="Prices before GST. Leave Android or iPhone price empty to use the web price. A period is sold in a store only with its store product id.">
      <div className="space-y-4">
        {s.error && <Alert kind="error">{s.error}</Alert>}
        <Alert kind="warning">
          Set the same price plus {gstPercent}% GST in Play Console (base plan price, India) and App Store Connect (price for India). Typical: Android about web + 15%, iPhone web + 15 to 30%, rounded to a store price. Apple prices can't be read here, so check them by hand.
        </Alert>
        {rows.map((r, i) => {
          const pp = play.data?.items.find((x) => x.planCode === plan.code && x.months === r.months);
          const aPaise = r.aPrice ? toPaise(r.aPrice) : r.web;
          const mismatch = pp?.playPaise != null && Math.abs(pp.playPaise - withGst(aPaise)) > 100;
          return (
            <section key={r.months} className="rounded-control border border-line p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">{periodLabel(r.months)}</h3>
                <Checkbox label={`Web: ${rupees(r.web)}`} checked={r.webActive} onChange={(e) => set(i, { webActive: e.target.checked })} />
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-2">
                  <p className="text-sm font-medium">Android (Google Play)</p>
                  <Input label="Price before GST (₹)" type="number" min={0} placeholder={toRupeeText(r.web)} value={r.aPrice} onChange={(e) => set(i, { aPrice: e.target.value })} hint={`Play price with GST: ${rupees(withGst(aPaise))}`} />
                  <div className="grid grid-cols-2 gap-2">
                    <Input label="Play product id" placeholder={plan.code.toLowerCase()} value={r.aProduct} onChange={(e) => set(i, { aProduct: e.target.value.trim() })} />
                    <Input label="Base plan id" placeholder={`prepaid-${r.months}m`} value={r.aBase} onChange={(e) => set(i, { aBase: e.target.value.trim() })} />
                  </div>
                  {!r.aProduct && <Button size="sm" variant="ghost" onClick={() => set(i, { aProduct: plan.code.toLowerCase(), aBase: `prepaid-${r.months}m` })}>Use suggested ids</Button>}
                  <div className="flex flex-wrap gap-4">
                    <Checkbox label="On for Android" checked={r.aActive && r.aStore} onChange={(e) => set(i, { aActive: e.target.checked, aStore: e.target.checked })} />
                  </div>
                  {pp && (pp.playPaise == null ? <Badge tone="warning">Base plan not found in Play</Badge> : mismatch ? <Badge tone="danger">Play price {rupees(pp.playPaise)} doesn't match</Badge> : <Badge tone="success">Play price matches</Badge>)}
                </div>
                <div className="space-y-2">
                  <p className="text-sm font-medium">iPhone (App Store)</p>
                  <Input label="Price before GST (₹)" type="number" min={0} placeholder={toRupeeText(r.web)} value={r.iPrice} onChange={(e) => set(i, { iPrice: e.target.value })} hint={`App Store price with GST: ${rupees(withGst(r.iPrice ? toPaise(r.iPrice) : r.web))}`} />
                  <Input label="App Store product id" className="font-mono" placeholder={`${prefix}.${plan.code.toLowerCase()}.${r.months}m`} value={r.iProduct} onChange={(e) => set(i, { iProduct: e.target.value.trim() })} />
                  {!r.iProduct && <Button size="sm" variant="ghost" onClick={() => set(i, { iProduct: `${prefix}.${plan.code.toLowerCase()}.${r.months}m` })}>Use suggested id</Button>}
                  <Checkbox label="On for iPhone" checked={r.iActive && r.iStore} onChange={(e) => set(i, { iActive: e.target.checked, iStore: e.target.checked })} />
                </div>
              </div>
            </section>
          );
        })}
        {play.data && !play.data.configured && <p className="text-xs text-muted">Add the Google Play service account in Billing &gt; Settings to compare Play prices here.</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Input label="New prices start on (optional)" type="date" value={from} onChange={(e) => setFrom(e.target.value)} hint="Empty = now. Buyers keep what they paid." />
          <Textarea label="Reason (for the audit log)" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} />
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button loading={s.busy} disabled={reason.trim().length < 5} onClick={() => void save()}>Save</Button>
        </div>
      </div>
    </Modal>
  );
}
