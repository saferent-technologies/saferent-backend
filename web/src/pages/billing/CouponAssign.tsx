import { FileSpreadsheet, ImagePlus, Search, Trash2, X } from "lucide-react";
import { useRef, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { AuthImage } from "@/components/ui/AuthImage";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { useQuery } from "@/hooks/useQuery";
import { request, upload } from "@/services/api";
import { errorMessage } from "@/utils/errors";
import { phonesFromFile, phonesInText, toIndianPhone } from "@/utils/phoneSheet";
import { useSubmit } from "./shared";

interface Landlord { id: string; fullName: string; phoneNumber: string | null; city: string | null }

/** Coupon picture (sent with the "offer for you" notification). */
export function CouponImage({ couponId, imageUrl, onChange }: { couponId: string; imageUrl: string | null; onChange: () => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.append("image", file);
      await upload(`/admin/billing/coupons/${couponId}/image`, form);
      setVersion((v) => v + 1);
      await onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };
  return (
    <div className="rounded-control border border-line p-3">
      <p className="mb-2 text-sm font-medium">Picture in the notification</p>
      {error && <Alert kind="error" className="mb-2">{error}</Alert>}
      {imageUrl ? <AuthImage key={version} path={`/files/coupons/${couponId}`} alt="Coupon picture" className="mb-2 max-h-48 rounded-control object-contain" /> : <p className="mb-2 text-xs text-muted">No picture. Landlords get a text notification.</p>}
      <input ref={input} type="file" accept="image/jpeg,image/png" className="hidden" onChange={(e) => void pick(e.target.files?.[0])} />
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" loading={busy} leftIcon={<ImagePlus className="size-4" />} onClick={() => input.current?.click()}>{imageUrl ? "Change picture" : "Add picture"}</Button>
        {imageUrl && <Button size="sm" variant="ghost" leftIcon={<Trash2 className="size-4" />} onClick={() => void (async () => { await request(`/admin/billing/coupons/${couponId}/image`, { method: "DELETE" }); await onChange(); })()}>Remove</Button>}
      </div>
      <p className="mt-1 text-xs text-muted">JPG or PNG. Wide pictures (2:1) look best in notifications.</p>
    </div>
  );
}

/** Give an ASSIGNED coupon: phone numbers (typed or from Excel / CSV), landlords from the list, or everyone. */
export function CouponAssign({ couponId, onDone }: { couponId: string; onDone: (message: string) => Promise<void> }) {
  const [phones, setPhones] = useState<string[]>([]);
  const [digits, setDigits] = useState("");
  const [chosen, setChosen] = useState<Landlord[]>([]);
  const [all, setAll] = useState(false);
  const [fileMsg, setFileMsg] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const s = useSubmit();

  const addPhones = (list: string[]) => setPhones((p) => [...new Set([...p, ...list])]);
  // Type 10 digits after +91: the number is added and the box starts again at +91.
  const onDigits = (value: string) => {
    const d = value.replace(/\D/g, "").slice(0, 10);
    if (d.length === 10) {
      const p = toIndianPhone(d);
      if (p) {
        addPhones([p]);
        setDigits("");
        return;
      }
    }
    setDigits(d);
  };
  const onPaste = (text: string) => {
    const list = phonesInText(text);
    if (list.length > 1) {
      addPhones(list);
      setDigits("");
      return true;
    }
    return false;
  };
  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setFileMsg(null);
    try {
      const list = await phonesFromFile(file);
      addPhones(list);
      setFileMsg(list.length ? `${list.length} number${list.length === 1 ? "" : "s"} added from ${file.name}.` : `No mobile numbers found in ${file.name}.`);
    } catch (e) {
      setFileMsg(errorMessage(e));
    } finally {
      if (fileInput.current) fileInput.current.value = "";
    }
  };
  const total = all ? "all" : phones.length + chosen.length;
  const give = () =>
    s.submit(async () => {
      const out = await request<{ added: number; alreadyHad: number; notFound: number; invalid: number }>(`/admin/billing/coupons/${couponId}/assign`, { method: "POST", body: all ? { all: true } : { phones, userIds: chosen.map((c) => c.id) } });
      setPhones([]);
      setChosen([]);
      setAll(false);
      await onDone(`Given to ${out.added} landlord${out.added === 1 ? "" : "s"}.${out.alreadyHad ? ` ${out.alreadyHad} already had it.` : ""}${out.notFound ? ` ${out.notFound} number${out.notFound === 1 ? " isn't" : "s aren't"} SafeRent landlords.` : ""}`);
    });

  return (
    <div className="space-y-3 rounded-control border border-line p-3">
      <p className="text-sm font-medium">Give this coupon</p>
      {s.error && <Alert kind="error">{s.error}</Alert>}
      <Checkbox label="All landlords on SafeRent" checked={all} onChange={(e) => setAll(e.target.checked)} />
      {!all && (
        <>
          <LandlordPicker chosen={chosen} onChange={setChosen} />
          <div>
            <label className="mb-1.5 block text-sm font-medium text-ink-2" htmlFor="coupon-phone">Phone numbers</label>
            <div className="flex gap-2">
              <div className="flex h-11 flex-1 items-center rounded-control border border-line bg-surface focus-within:border-brand focus-within:shadow-focus">
                <span className="select-none pl-3 pr-1 text-sm font-medium text-ink-2">+91</span>
                <input
                  id="coupon-phone"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="10 digit mobile number"
                  value={digits}
                  onChange={(e) => onDigits(e.target.value)}
                  onPaste={(e) => {
                    if (onPaste(e.clipboardData.getData("text"))) e.preventDefault();
                  }}
                  className="h-full min-w-0 flex-1 bg-transparent pr-3 text-base focus:outline-none sm:text-sm"
                />
              </div>
              <input ref={fileInput} type="file" accept=".xlsx,.csv,.txt" className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} />
              <Button variant="secondary" leftIcon={<FileSpreadsheet className="size-4" />} onClick={() => fileInput.current?.click()}>Excel / CSV</Button>
            </div>
            <p className="mt-1 text-xs text-muted">Each number is added as soon as you type 10 digits. You can also paste many numbers, or upload an Excel (.xlsx) or CSV file with a column of numbers.</p>
            {fileMsg && <p className="mt-1 text-xs text-ink-2">{fileMsg}</p>}
          </div>
          {phones.length > 0 && (
            <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
              {phones.map((p) => (
                <span key={p} className="inline-flex items-center gap-1 rounded-full bg-subtle px-2.5 py-1 text-xs">
                  {p}
                  <button type="button" aria-label={`Remove ${p}`} onClick={() => setPhones((x) => x.filter((y) => y !== p))}><X className="size-3" /></button>
                </span>
              ))}
              <button type="button" className="text-xs text-brand-dark hover:underline" onClick={() => setPhones([])}>Clear all</button>
            </div>
          )}
        </>
      )}
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted">{all ? "Every active landlord gets it." : `${total} selected`}</span>
        <Button loading={s.busy} disabled={!all && phones.length + chosen.length === 0} onClick={() => void give()}>Give and notify</Button>
      </div>
    </div>
  );
}

function LandlordPicker({ chosen, onChange }: { chosen: Landlord[]; onChange: (v: Landlord[]) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const timer = useRef<number | null>(null);
  const { data, loading } = useQuery(() => request<{ items: Landlord[] }>("/admin/billing/landlords", { query: { q: term } }), [term], open);
  const toggle = (l: Landlord) => onChange(chosen.some((c) => c.id === l.id) ? chosen.filter((c) => c.id !== l.id) : [...chosen, l]);
  return (
    <div className="relative">
      <span className="mb-1.5 block text-sm font-medium text-ink-2">Choose landlords</span>
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex h-11 w-full items-center justify-between rounded-control border border-line bg-surface px-3 text-left text-sm">
        <span className="truncate">{chosen.length ? chosen.map((c) => c.fullName).join(", ") : <span className="text-muted">Select landlords</span>}</span>
        <span aria-hidden className="text-muted">▾</span>
      </button>
      {open && (
        <div className="absolute z-30 mt-1 w-full rounded-control border border-line bg-surface p-2 shadow-card">
          <div className="relative mb-2">
            <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
            <input
              autoFocus
              value={q}
              placeholder="Search name, phone or email"
              onChange={(e) => {
                setQ(e.target.value);
                if (timer.current) window.clearTimeout(timer.current);
                const v = e.target.value.trim();
                timer.current = window.setTimeout(() => setTerm(v), 300);
              }}
              className="h-10 w-full rounded-control border border-line pl-9 pr-3 text-sm focus:border-brand focus:outline-none"
            />
          </div>
          <div className="max-h-60 overflow-y-auto">
            {loading && !data ? <p className="p-2 text-sm text-muted">Loading…</p> : !data?.items.length ? <p className="p-2 text-sm text-muted">No landlord found.</p> : data.items.map((l) => (
              <Checkbox key={l.id} className="w-full" checked={chosen.some((c) => c.id === l.id)} onChange={() => toggle(l)} label={`${l.fullName}${l.phoneNumber ? ` · ${l.phoneNumber}` : ""}${l.city ? ` · ${l.city}` : ""}`} />
            ))}
          </div>
          <div className="mt-2 flex items-center justify-between border-t border-line pt-2">
            <span className="text-xs text-muted">{chosen.length} chosen{data && data.items.length >= 50 ? ". Showing the first 50, search to find more." : ""}</span>
            <Button size="sm" variant="secondary" onClick={() => setOpen(false)}>Done</Button>
          </div>
        </div>
      )}
      {chosen.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {chosen.map((c) => <Badge key={c.id}>{c.fullName}<button type="button" aria-label={`Remove ${c.fullName}`} onClick={() => toggle(c)}><X className="size-3" /></button></Badge>)}
        </div>
      )}
    </div>
  );
}
