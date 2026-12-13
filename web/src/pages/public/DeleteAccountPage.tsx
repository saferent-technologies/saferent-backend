import { CheckCircle2, Smartphone, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { Textarea } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { PhoneField } from "@/components/ui/PhoneField";
import { Spinner } from "@/components/ui/Spinner";
import { useAuth } from "@/hooks/useAuth";
import { useQuery } from "@/hooks/useQuery";
import { request } from "@/services/api";
import { errorMessage } from "@/utils/errors";
import { PATHS } from "@/utils/constants";

/*
 * saferenttechnologies.com/delete-account (public; Google Play Data safety form needs this URL) and the
 * "Delete my account" section for signed in customers (Settings).
 */

const WHAT_HAPPENS = (
  <>
    <h2 className="mb-2 mt-6 font-semibold">What is deleted</h2>
    <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
      <li>Your name, phone number, email, profile photo, date of birth and location.</li>
      <li>ID documents, owner verification photos and saved addresses.</li>
      <li>Your sign in account, notifications and app devices.</li>
      <li>Your listings are taken down. Paid plans stop at their end date and nothing renews.</li>
    </ul>
    <h2 className="mb-2 mt-6 font-semibold">What we must keep</h2>
    <p className="text-sm text-muted">
      Indian tax and rental laws need us to keep payments, invoices, GST records and signed leases for the required years. We keep them without your other personal details and delete them when the
      legal period ends.
    </p>
  </>
);

/** Public page: steps + request form (for people who can't sign in any more). */
export function DeleteAccountPage() {
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [reason, setReason] = useState("");
  const [website, setWebsite] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      await request("/public/account-deletion-requests", { method: "POST", auth: false, body: { phone, ...(email ? { email } : {}), ...(name ? { name } : {}), ...(reason ? { reason } : {}), ...(website ? { website } : {}) } });
      setSent(true);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-10 sm:px-6">
      <h1 className="mb-2 text-2xl font-bold">Delete your SafeRent account</h1>
      <p className="text-muted">You can delete your account and personal data at any time.</p>

      <h2 className="mb-2 mt-6 font-semibold">The quickest way</h2>
      <ol className="list-decimal space-y-1 pl-5 text-sm">
        <li><span className="inline-flex items-center gap-1"><Smartphone className="size-4" />In the SafeRent app: open <b>Profile</b>, then <b>Settings</b>, then <b>Delete account</b>.</span></li>
        <li>Or on the website: <Link className="text-brand-dark underline" to={PATHS.login}>sign in</Link>, open <b>Settings</b> and choose <b>Delete my account</b>.</li>
        <li>If you have an active lease or a payment in progress, finish it first. The app tells you what is left.</li>
      </ol>
      {WHAT_HAPPENS}

      <h2 className="mb-2 mt-8 font-semibold">Can't sign in? Send us a request</h2>
      {sent ? (
        <Alert kind="success" className="mt-2">
          <span className="inline-flex items-center gap-1"><CheckCircle2 className="size-4" />Request received.</span> Our team will call the number you gave to confirm it is you, then delete the account within 30 days.
        </Alert>
      ) : (
        <div className="card space-y-4 p-5">
          {err && <Alert kind="error">{err}</Alert>}
          <PhoneField label="Mobile number on your SafeRent account" value={phone} onChange={setPhone} />
          <Input label="Email (optional)" type="email" value={email} onChange={(e) => setEmail(e.target.value.trim())} />
          <Input label="Your name (optional)" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
          <Textarea label="Anything we should know (optional)" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} />
          {/* Bots fill every field; people never see this one. */}
          <input tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" value={website} onChange={(e) => setWebsite(e.target.value)} />
          <Button className="w-full" loading={busy} disabled={phone.replace(/\D/g, "").length < 10} onClick={() => void submit()}>Send deletion request</Button>
        </div>
      )}
    </div>
  );
}

interface Check { canDelete: boolean; blocker: { code: string; message: string } | null }

/** Settings section for signed in customers: DELETE /me after a typed confirmation. */
export function DeleteMyAccountSection() {
  const check = useQuery(() => request<Check>("/me/deletion-check"), []);
  const { logout } = useAuth();
  const navigate = useNavigate();
  const { confirm, dialog } = useConfirm();
  const [err, setErr] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const run = () =>
    confirm({
      title: "Delete your account",
      message: "This can't be undone. Your personal details are erased and you are signed out.",
      tone: "danger",
      confirmLabel: "Delete my account",
      onConfirm: async () => {
        try {
          await request("/me", { method: "DELETE" });
          await logout().catch(() => undefined);
          navigate(PATHS.home, { replace: true });
        } catch (e) {
          setErr(errorMessage(e));
          await check.reload();
        }
      },
    });
  return (
    <section className="card mt-6 border-danger/30 p-5 sm:p-6">
      <h2 className="mb-1 flex items-center gap-2 font-semibold text-danger"><Trash2 className="size-4" />Delete my account</h2>
      <p className="text-sm text-muted">Erases your personal details and signs you out. Payments, invoices and signed leases are kept as the law requires, without your other details.</p>
      {err && <Alert kind="error" className="mt-3">{err}</Alert>}
      {check.loading ? (
        <Spinner className="mt-3 text-brand" />
      ) : check.data?.blocker ? (
        <Alert kind="warning" className="mt-3">{check.data.blocker.message}</Alert>
      ) : (
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
          <Input className="flex-1" label='Type DELETE to confirm' value={typed} onChange={(e) => setTyped(e.target.value)} />
          <Button variant="danger" disabled={typed.trim().toUpperCase() !== "DELETE"} onClick={run}>Delete my account</Button>
        </div>
      )}
      {dialog}
    </section>
  );
}
