import { Download } from "lucide-react";
import { useState } from "react";
import { DataTable, Pagination } from "@/components/data/DataTable";
import { ListToolbar } from "@/components/data/ListToolbar";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Spinner } from "@/components/ui/Spinner";
import { useAuth } from "@/hooks/useAuth";
import { useListParams } from "@/hooks/useListParams";
import { useQuery } from "@/hooks/useQuery";
import { request } from "@/services/api";
import type { Paged } from "@/types/auth";
import { formatDate, formatTimestamp, labelize } from "@/utils/format";
import { download, PLAN_STATUS_TONE, rupees, toPaise, toRupeeText, useSubmit } from "./shared";

interface Payment { id: string; gatewayPaymentId: string | null; method: string | null; status: string; amountPaise: number; refundedPaise: number; failureReason: string | null; refunds: Array<{ id: string; amountPaise: number; status: string; reason: string; createdAt: string }> }
interface OrderRow {
  id: string;
  user: { id: string; fullName: string | null; phoneNumber: string | null };
  purpose: string;
  title: string;
  status: string;
  gateway: string;
  gatewayOrderId: string | null;
  subtotalPaise: number;
  discountPaise: number;
  gstPaise: number;
  totalPaise: number;
  createdAt: string;
  paidAt: string | null;
  invoice: { id: string; number: string } | null;
  payments: Payment[];
}

export function PaymentsTab() {
  const { can } = useAuth();
  const list = useListParams(["status"]);
  const { data, loading, error, reload } = useQuery(() => request<Paged<OrderRow>>("/admin/billing/payments", { query: list.query }), [list.query]);
  const [refundFor, setRefundFor] = useState<{ order: OrderRow; payment: Payment } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <>
      {msg && <Alert kind="success" className="mb-4">{msg}</Alert>}
      <ListToolbar
        search={list.q}
        onSearch={list.setSearch}
        placeholder="Search landlord name, phone, Razorpay order or payment id"
        filters={[{ name: "status", label: "Status", options: ["PAID", "CREATED", "FAILED", "EXPIRED"].map((v) => ({ value: v, label: labelize(v) })) }]}
        values={list.filters}
        onFilter={list.setFilter}
      />
      <DataTable
        rows={data?.items}
        loading={loading}
        error={error}
        rowKey={(o) => o.id}
        empty="No payments yet."
        columns={[
          { key: "who", header: "Landlord", render: (o) => <span><span className="block font-medium">{o.user.fullName ?? "Unknown"}</span><span className="text-xs text-muted">{o.user.phoneNumber}</span></span> },
          { key: "what", header: "What", render: (o) => <span><span className="block">{o.title}</span><span className="text-xs text-muted">{labelize(o.purpose)} · {formatTimestamp(o.createdAt)}</span></span> },
          { key: "amount", header: "Amount", render: (o) => <span><span className="font-semibold">{rupees(o.totalPaise)}</span>{o.discountPaise > 0 && <span className="block text-xs text-muted">Coupon {rupees(o.discountPaise)}</span>}{o.payments.some((p) => p.refundedPaise) && <span className="block text-xs text-warning">Refunded {rupees(o.payments.reduce((a, p) => a + p.refundedPaise, 0))}</span>}</span> },
          { key: "method", header: "Paid by", render: (o) => o.payments.find((p) => p.status !== "FAILED")?.method ?? "—", className: "hidden lg:table-cell" },
          { key: "status", header: "Status", render: (o) => <span className="flex flex-wrap gap-1"><Badge tone={PLAN_STATUS_TONE[o.status]}>{labelize(o.status)}</Badge>{o.payments.flatMap((p) => p.refunds).some((r) => r.status === "PENDING") && <Badge tone="warning">Refund pending</Badge>}</span> },
          {
            key: "act",
            header: "",
            className: "text-right",
            render: (o) => {
              const pay = o.payments.find((p) => (p.status === "CAPTURED" || p.status === "PARTIALLY_REFUNDED") && p.amountPaise > p.refundedPaise);
              return (
                <span className="flex flex-wrap justify-end gap-1">
                  {o.invoice && can("billing.invoices.manage") && <Button size="sm" variant="ghost" onClick={() => void download(`/admin/billing/invoices/${o.invoice!.id}/pdf`, `${o.invoice!.number.replace(/\//g, "-")}.pdf`)}>Invoice</Button>}
                  {pay && can("billing.refunds.manage") && <Button size="sm" variant="secondary" onClick={() => setRefundFor({ order: o, payment: pay })}>Refund</Button>}
                </span>
              );
            },
          },
        ]}
      />
      {data && <Pagination page={data.page} totalPages={data.totalPages} total={data.total} onPage={list.setPage} />}
      {refundFor && <RefundModal order={refundFor.order} payment={refundFor.payment} onClose={() => setRefundFor(null)} onDone={async () => { setRefundFor(null); setMsg("Refund started. It shows as processed once Razorpay confirms."); await reload(); }} />}
    </>
  );
}

interface Eligibility { refundablePaise: number; withinWindow: boolean; featureUsed: boolean; windowEndsAt: string | null; suggestedPaise: number }

function RefundModal({ order, payment, onClose, onDone }: { order: OrderRow; payment: Payment; onClose: () => void; onDone: () => Promise<void> }) {
  const { data, loading, error } = useQuery(() => request<Eligibility>(`/admin/billing/payments/${payment.id}/refund`), [payment.id]);
  const [amount, setAmount] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const s = useSubmit();
  const value = amount ?? toRupeeText(data?.suggestedPaise || data?.refundablePaise || 0);
  return (
    <Modal open onClose={onClose} title="Refund" description={`${order.title} · ${rupees(payment.amountPaise)} paid`}>
      {error && <Alert kind="error">{error}</Alert>}
      {loading || !data ? <Spinner className="text-brand" /> : (
        <div className="space-y-4">
          {s.error && <Alert kind="error">{s.error}</Alert>}
          <Alert kind={data.withinWindow && !data.featureUsed ? "success" : "warning"}>
            {data.withinWindow && !data.featureUsed ? `Inside the refund window (until ${formatDate(data.windowEndsAt)}) and no paid feature used: a full refund is fine.` : `${data.withinWindow ? "" : "Outside the refund window. "}${data.featureUsed ? "Paid features were used. " : ""}Give a partial refund only if it's justified.`}
          </Alert>
          <p className="text-sm">Left to refund: <b>{rupees(data.refundablePaise)}</b>. A full refund ends that plan period.</p>
          <Input label="Amount (₹)" type="number" min={1} value={value} onChange={(e) => setAmount(e.target.value)} />
          <Textarea label="Reason (saved in the audit log)" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button variant="danger" loading={s.busy} disabled={!(Number(value) > 0) || toPaise(value) > data.refundablePaise || reason.trim().length < 5} onClick={() => void s.submit(async () => { await request(`/admin/billing/payments/${payment.id}/refund`, { method: "POST", body: { amountPaise: toPaise(value), reason } }); await onDone(); })}>Refund {rupees(toPaise(value))}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

interface InvoiceRow { id: string; number: string; billedName: string; billedGstin: string | null; placeOfSupply: string | null; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; totalPaise: number; issuedAt: string }

export function InvoicesTab() {
  const list = useListParams(["from", "to"]);
  const { data, loading, error } = useQuery(() => request<Paged<InvoiceRow>>("/admin/billing/invoices", { query: list.query }), [list.query]);
  const s = useSubmit();
  const from = list.filters.from;
  const to = list.filters.to;
  return (
    <>
      <div className="card mb-4 flex flex-col gap-3 p-4 sm:flex-row sm:items-end">
        <Input label="From" type="date" value={from} onChange={(e) => list.setFilter("from", e.target.value)} />
        <Input label="To" type="date" value={to} onChange={(e) => list.setFilter("to", e.target.value)} />
        <Button variant="secondary" leftIcon={<Download className="size-4" />} loading={s.busy} onClick={() => void s.submit(() => download(`/admin/billing/invoices/gst.csv?${new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) }).toString()}`, `saferent-gst-${from || "month"}-${to || "today"}.csv`))}>GST report (CSV)</Button>
      </div>
      {s.error && <Alert kind="error" className="mb-4">{s.error}</Alert>}
      <ListToolbar search={list.q} onSearch={list.setSearch} placeholder="Search invoice number or name" />
      <DataTable
        rows={data?.items}
        loading={loading}
        error={error}
        rowKey={(i) => i.id}
        empty="No invoices in this range."
        columns={[
          { key: "num", header: "Invoice", render: (i) => <span><span className="block font-mono text-xs font-semibold">{i.number}</span><span className="text-xs text-muted">{formatDate(i.issuedAt)}</span></span> },
          { key: "to", header: "Billed to", render: (i) => <span><span className="block">{i.billedName}</span>{i.billedGstin && <span className="text-xs text-muted">GSTIN {i.billedGstin}</span>}</span> },
          { key: "tax", header: "Taxable / GST", render: (i) => <span className="text-xs">{rupees(i.taxablePaise)} + {i.igstPaise ? `IGST ${rupees(i.igstPaise)}` : `CGST ${rupees(i.cgstPaise)} + SGST ${rupees(i.sgstPaise)}`}</span>, className: "hidden lg:table-cell" },
          { key: "total", header: "Total", render: (i) => <b>{rupees(i.totalPaise)}</b> },
          { key: "pdf", header: "", className: "text-right", render: (i) => <Button size="sm" variant="ghost" onClick={() => void download(`/admin/billing/invoices/${i.id}/pdf`, `${i.number.replace(/\//g, "-")}.pdf`)}>PDF</Button> },
        ]}
      />
      {data && <Pagination page={data.page} totalPages={data.totalPages} total={data.total} onPage={list.setPage} />}
    </>
  );
}
