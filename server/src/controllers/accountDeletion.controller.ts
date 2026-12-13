import type { Request, Response } from "express";
import { z } from "zod";
import { REASONS } from "../config/constants";
import { maskedPhone } from "../lib/accountDeletion";
import { logActivity } from "../lib/activity";
import { requestMeta } from "../lib/audit";
import { fail } from "../lib/errors";
import { paged, pagination } from "../lib/http";
import { prisma } from "../lib/prisma";
import { consumeRateLimit } from "../lib/rateLimit";
import { parseInput } from "../lib/validation";
import { me } from "../middleware/auth";
import { DeletionBlocked, deletionBlockerFor, eraseAccount } from "../services/accountDeletion";
import { normalizePhone } from "../services/billing/admin";

/*
 * Account deletion (Apple and Google require it).
 *   DELETE /me                                   signed in user deletes their own account
 *   GET    /me/deletion-check                    what blocks it (for the confirm screen)
 *   POST   /public/account-deletion-requests     public form on saferenttechnologies.com/delete-account
 *   GET    /admin/account-deletion-requests      staff list (users.delete)
 *   PATCH  /admin/account-deletion-requests/:id  status / note
 *   POST   /admin/account-deletion-requests/:id/complete  erase the matched account, then DONE
 */

function blocked(e: unknown): never {
  if (e instanceof DeletionBlocked) fail("already-exists", REASONS.ACCOUNT_DELETION_BLOCKED, e.blocker.message, { code: e.blocker.code });
  throw e;
}

/** DELETE /api/v1/me → { deleted: true }. 409 ACCOUNT_DELETION_BLOCKED when something must be closed first. */
export async function deleteMe(req: Request, res: Response): Promise<void> {
  const u = me(req);
  await consumeRateLimit(`account-delete:${u.id}`, 5, 60 * 60_000);
  try {
    await eraseAccount(u.id, { by: "SELF", ...requestMeta(req) });
  } catch (e) {
    blocked(e);
  }
  res.locals.message = "Your account is deleted";
  res.json({ deleted: true });
}

/** GET /api/v1/me/deletion-check → { canDelete, blocker: { code, message } | null } */
export async function deletionCheck(req: Request, res: Response): Promise<void> {
  const b = await deletionBlockerFor(me(req).id);
  res.json({ canDelete: !b, blocker: b });
}

const publicSchema = z
  .object({
    phone: z.string().trim().min(10).max(20),
    email: z.string().trim().max(254).email().optional().or(z.literal("")),
    name: z.string().trim().max(120).optional(),
    reason: z.string().trim().max(500).optional(),
    /** Honeypot: must stay empty. */
    website: z.string().max(0).optional(),
  })
  .strict();

/** POST /api/v1/public/account-deletion-requests (no login). Always answers the same, found or not. */
export async function publicRequest(req: Request, res: Response): Promise<void> {
  await consumeRateLimit(`deletion-request:${req.ip ?? "unknown"}`, 5, 60 * 60_000);
  const input = parseInput(publicSchema, req.body);
  const phone = normalizePhone(input.phone);
  if (!phone) fail("invalid-argument", REASONS.INVALID_INPUT, "Enter the mobile number you use for SafeRent.");
  if (!input.website) {
    const open = await prisma.accountDeletionRequest.findFirst({ where: { phone, status: { in: ["PENDING", "IN_PROGRESS"] } }, select: { id: true } });
    if (!open) {
      const user = await prisma.user.findFirst({ where: { phoneNumber: phone, accountStatus: { not: "DELETED" } }, select: { id: true } });
      const row = await prisma.accountDeletionRequest.create({ data: { phone, email: input.email || null, name: input.name || null, reason: input.reason || null, userId: user?.id ?? null } });
      console.info("[account] deletion request", { requestId: row.id, matched: !!user });
    }
  }
  res.status(201);
  res.locals.message = "Request received";
  res.json({ received: true });
}

const STATUSES = ["PENDING", "IN_PROGRESS", "DONE", "REJECTED"] as const;

/** GET /api/v1/admin/account-deletion-requests?status= */
export async function adminList(req: Request, res: Response): Promise<void> {
  const p = pagination(req);
  const status = typeof req.query.status === "string" && (STATUSES as readonly string[]).includes(req.query.status) ? req.query.status : undefined;
  const where = status ? { status } : {};
  const [rows, total] = await Promise.all([prisma.accountDeletionRequest.findMany({ where, orderBy: { createdAt: "desc" }, skip: p.skip, take: p.take }), prisma.accountDeletionRequest.count({ where })]);
  const users = await prisma.user.findMany({ where: { id: { in: rows.map((r) => r.userId).filter((x): x is string => !!x) } }, select: { id: true, fullName: true, role: true, accountStatus: true } });
  res.json(paged(rows.map((r) => ({ ...r, user: users.find((u) => u.id === r.userId) ?? null })), total, p));
}

const patchSchema = z.object({ status: z.enum(["PENDING", "IN_PROGRESS", "REJECTED"]), note: z.string().trim().max(500).optional() }).strict();

/** PATCH /api/v1/admin/account-deletion-requests/:id  (DONE only through /complete) */
export async function adminUpdate(req: Request, res: Response): Promise<void> {
  const input = parseInput(patchSchema, req.body);
  const row = await prisma.accountDeletionRequest.findUnique({ where: { id: String(req.params.id) } });
  if (!row) fail("not-found", REASONS.NOT_FOUND, "Request not found.");
  if (row.status === "DONE") fail("failed-precondition", REASONS.INVALID_STATE, "This request is already done.");
  const closing = input.status === "REJECTED";
  const updated = await prisma.accountDeletionRequest.update({
    where: { id: row.id },
    data: { status: input.status, note: input.note ?? row.note, handledById: me(req).id, handledAt: new Date(), ...(closing ? { phone: maskedPhone(row.phone), email: null, name: null } : {}) },
  });
  await logActivity(req, "account_deletion_request.update", "account_deletion_request", row.id, { from: row.status, to: input.status });
  res.json(updated);
}

/** POST /api/v1/admin/account-deletion-requests/:id/complete  { note } — after confirming the person. */
export async function adminComplete(req: Request, res: Response): Promise<void> {
  const { note } = parseInput(z.object({ note: z.string().trim().min(5).max(500) }).strict(), req.body);
  const row = await prisma.accountDeletionRequest.findUnique({ where: { id: String(req.params.id) } });
  if (!row) fail("not-found", REASONS.NOT_FOUND, "Request not found.");
  if (row.status === "DONE") fail("failed-precondition", REASONS.INVALID_STATE, "This request is already done.");
  const staff = me(req);
  if (row.userId) {
    try {
      await eraseAccount(row.userId, { by: "STAFF", staffId: staff.id, ...requestMeta(req) });
    } catch (e) {
      blocked(e);
    }
  }
  const updated = await prisma.accountDeletionRequest.update({ where: { id: row.id }, data: { status: "DONE", note, handledById: staff.id, handledAt: new Date(), phone: maskedPhone(row.phone), email: null, name: null } });
  await logActivity(req, "account_deletion_request.complete", "account_deletion_request", row.id, { userId: row.userId });
  res.locals.message = row.userId ? "Account deleted" : "Marked as done (no account was found)";
  res.json(updated);
}
