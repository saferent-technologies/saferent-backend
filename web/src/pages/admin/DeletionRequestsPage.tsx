import { useState } from "react";
import { Link } from "react-router";
import { DataTable, Pagination } from "@/components/data/DataTable";
import { PageHeader } from "@/components/PageHeader";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { Tabs } from "@/components/ui/Tabs";
import { useQuery } from "@/hooks/useQuery";
import { request } from "@/services/api";
import type { Paged } from "@/types/auth";
import { errorMessage } from "@/utils/errors";
import { formatTimestamp, labelize } from "@/utils/format";

/** Users > Deletion requests: "delete my account" requests from saferenttechnologies.com/delete-account. */

interface Row {
  id: string;
  phone: string;
  email: string | null;
  name: string | null;
  reason: string | null;
  status: "PENDING" | "IN_PROGRESS" | "DONE" | "REJECTED";
  note: string | null;
  createdAt: string;
  handledAt: string | null;
  userId: string | null;
  user: { id: string; fullName: string; role: string; accountStatus: string } | null;
}
type Status = Row["status"];
const TONE: Record<Status, "warning" | "brand" | "success" | "neutral"> = { PENDING: "warning", IN_PROGRESS: "brand", DONE: "success", REJECTED: "neutral" };

export function DeletionRequestsPage() {
  const [status, setStatus] = useState<Status>("PENDING");
  const [page, setPage] = useState(1);
  const list = useQuery(() => request<Paged<Row>>("/admin/account-deletion-requests", { query: { status, page, pageSize: 25 } }), [status, page]);
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const { confirm, dialog } = useConfirm();
  const act = async (fn: () => Promise<unknown>, text: string) => {
    try {
      await fn();
      setMsg({ kind: "success", text });
    } catch (e) {
      setMsg({ kind: "error", text: errorMessage(e) });
    }
    await list.reload();
  };
  const setTo = (r: Row, to: "IN_PROGRESS" | "REJECTED") =>
    confirm({
      title: to === "REJECTED" ? "Reject request" : "Mark in progress",
      message: to === "REJECTED" ? "Use this when the person couldn't be confirmed. Contact details are reduced to the last 4 digits." : "You are contacting the person to confirm.",
      confirmLabel: to === "REJECTED" ? "Reject" : "Mark in progress",
      tone: to === "REJECTED" ? "danger" : undefined,
      reason: { label: "Note", required: to === "REJECTED", minLength: 5 },
      onConfirm: (note) => act(() => request(`/admin/account-deletion-requests/${r.id}`, { method: "PATCH", body: { status: to, ...(note ? { note } : {}) } }), "Request updated."),
    });
  const complete = (r: Row) =>
    confirm({
      title: r.user ? `Delete ${r.user.fullName}'s account` : "Close request",
      message: r.user ? "Only after you have confirmed the person on a call. Personal details are erased; payments, invoices and signed leases are kept. This can't be undone." : "No account has this phone number. The request is closed as done.",
      confirmLabel: r.user ? "Delete account" : "Mark done",
      tone: "danger",
      reason: { label: "How you confirmed the person", required: true, minLength: 5 },
      onConfirm: (note) => act(() => request(`/admin/account-deletion-requests/${r.id}/complete`, { method: "POST", body: { note } }), r.user ? "Account deleted." : "Request closed."),
    });
  return (
    <>
      <PageHeader title="Deletion requests" description="Requests from saferenttechnologies.com/delete-account. Call the number to confirm the person before deleting." />
      {msg && <Alert kind={msg.kind} className="mb-4">{msg.text}</Alert>}
      <Tabs<Status>
        idPrefix="deletion"
        className="mb-4"
        value={status}
        onChange={(v) => { setStatus(v); setPage(1); }}
        items={[
          { value: "PENDING", label: "New" },
          { value: "IN_PROGRESS", label: "In progress" },
          { value: "DONE", label: "Done" },
          { value: "REJECTED", label: "Rejected" },
        ]}
      />
      <DataTable
        rows={list.data?.items}
        loading={list.loading}
        error={list.error}
        rowKey={(r) => r.id}
        empty="No requests."
        columns={[
          { key: "w", header: "Received", render: (r) => <span className="text-sm">{formatTimestamp(r.createdAt)}</span> },
          { key: "c", header: "Contact", render: (r) => <span className="text-sm"><span className="block font-medium">{r.phone}</span>{r.email && <span className="block text-muted">{r.email}</span>}{r.name && <span className="block text-muted">{r.name}</span>}</span> },
          { key: "a", header: "Account", render: (r) => (r.user ? <Link className="text-brand-dark underline" to={`/users/${r.user.id}`}>{r.user.fullName} ({labelize(r.user.role)})</Link> : <span className="text-muted">No account found</span>) },
          { key: "r", header: "Reason / note", render: (r) => <span className="text-sm">{r.reason}{r.note && <span className="block text-muted">Note: {r.note}</span>}</span> },
          { key: "s", header: "Status", render: (r) => <Badge tone={TONE[r.status]}>{labelize(r.status)}</Badge> },
          {
            key: "x",
            header: "",
            className: "text-right",
            render: (r) =>
              r.status === "DONE" || r.status === "REJECTED" ? null : (
                <span className="flex flex-wrap justify-end gap-1">
                  {r.status === "PENDING" && <Button size="sm" variant="ghost" onClick={() => setTo(r, "IN_PROGRESS")}>In progress</Button>}
                  <Button size="sm" variant="danger" onClick={() => complete(r)}>{r.user ? "Delete account" : "Mark done"}</Button>
                  <Button size="sm" variant="ghost" onClick={() => setTo(r, "REJECTED")}>Reject</Button>
                </span>
              ),
          },
        ]}
      />
      {list.data && <Pagination page={list.data.page} totalPages={list.data.totalPages} total={list.data.total} onPage={setPage} />}
      {dialog}
    </>
  );
}
