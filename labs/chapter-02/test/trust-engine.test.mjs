import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  ActionLedger,
  IdempotentRefundTool,
  JsonFileStore,
  TrustEngineError,
  approvePlan,
  computePlanDigest,
  createPlan,
  executeApprovedPlan,
} from "../src/trust-engine.mjs";

async function fixture() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "chapter-02-"));
  const ledger = new ActionLedger(
    new JsonFileStore(path.join(dir, "action-ledger.json")),
  );
  const tool = new IdempotentRefundTool(
    new JsonFileStore(path.join(dir, "refund-effects.json")),
  );
  const plan = createPlan({
    requestId: "req-test",
    operationId: "refund:order-O-2026-042",
    planId: "plan-test",
    actorId: "agent:support",
    action: "refund.create",
    params: {
      customerId: "cust-42",
      amountCents: 10000,
      currency: "CNY",
    },
    evidenceRefs: ["policy:refund-v3", "ticket:T-1001"],
  });
  const approval = approvePlan({
    approvalId: "approval-test",
    subjectId: "user:operator",
    plan,
    scopes: ["refund.create"],
    authorityEpoch: 7,
    expiresAt: "2099-01-01T00:00:00.000Z",
  });
  return {
    dir,
    ledger,
    tool,
    plan,
    approval,
    currentAuthorityEpoch: 7,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

test("plan digest is stable across object key order", () => {
  const left = {
    planId: "p1",
    params: { amount: 10, currency: "CNY" },
  };
  const right = {
    params: { currency: "CNY", amount: 10 },
    planId: "p1",
  };
  assert.equal(computePlanDigest(left), computePlanDigest(right));
});

test("approved plan commits successfully", async (t) => {
  const f = await fixture();
  t.after(f.cleanup);
  const result = await executeApprovedPlan(f);
  assert.equal(result.state, "committed");
  assert.equal(result.deduplicated, false);
  assert.equal(await f.tool.effectCount(), 1);
});

test("retry returns the committed result without a second effect", async (t) => {
  const f = await fixture();
  t.after(f.cleanup);
  const first = await executeApprovedPlan(f);
  const retry = await executeApprovedPlan(f);
  assert.equal(retry.deduplicated, true);
  assert.equal(retry.result.refundId, first.result.refundId);
  assert.equal(await f.tool.effectCount(), 1);
});

test("crash after tool success is recovered without a second effect", async (t) => {
  const f = await fixture();
  t.after(f.cleanup);
  await assert.rejects(
    executeApprovedPlan({
      ...f,
      faultAfterToolSuccess: true,
    }),
    (error) =>
      error instanceof TrustEngineError &&
      error.code === "SIMULATED_CRASH_AFTER_TOOL_SUCCESS",
  );
  assert.equal(await f.tool.effectCount(), 1);

  const recovered = await executeApprovedPlan(f);
  assert.equal(recovered.state, "committed");
  assert.equal(recovered.result.toolDeduplicated, true);
  assert.equal(await f.tool.effectCount(), 1);
});

test("approval rejects parameter mutation after approval", async (t) => {
  const f = await fixture();
  t.after(f.cleanup);
  const tamperedPlan = {
    ...f.plan,
    params: {
      ...f.plan.params,
      amountCents: 999999,
    },
  };
  await assert.rejects(
    executeApprovedPlan({
      ...f,
      plan: tamperedPlan,
    }),
    (error) =>
      error instanceof TrustEngineError &&
      error.code === "PLAN_DIGEST_MISMATCH",
  );
  assert.equal(await f.tool.effectCount(), 0);
});

test("expired approval is denied", async (t) => {
  const f = await fixture();
  t.after(f.cleanup);
  f.approval.expiresAt = "2000-01-01T00:00:00.000Z";
  await assert.rejects(
    executeApprovedPlan(f),
    (error) =>
      error instanceof TrustEngineError && error.code === "APPROVAL_EXPIRED",
  );
});

test("revoked approval is denied", async (t) => {
  const f = await fixture();
  t.after(f.cleanup);
  f.approval.revokedAt = "2026-07-28T00:00:00.000Z";
  await assert.rejects(
    executeApprovedPlan(f),
    (error) =>
      error instanceof TrustEngineError && error.code === "APPROVAL_REVOKED",
  );
});

test("approval for another actor is denied", async (t) => {
  const f = await fixture();
  t.after(f.cleanup);
  f.approval.actorId = "agent:other";
  await assert.rejects(
    executeApprovedPlan(f),
    (error) =>
      error instanceof TrustEngineError && error.code === "ACTOR_MISMATCH",
  );
});

test("missing action scope is denied", async (t) => {
  const f = await fixture();
  t.after(f.cleanup);
  f.approval.scopes = ["ticket.read"];
  await assert.rejects(
    executeApprovedPlan(f),
    (error) =>
      error instanceof TrustEngineError && error.code === "SCOPE_DENIED",
  );
});

test("approval becomes stale when the authority epoch changes", async (t) => {
  const f = await fixture();
  t.after(f.cleanup);
  await assert.rejects(
    executeApprovedPlan({
      ...f,
      currentAuthorityEpoch: 8,
    }),
    (error) =>
      error instanceof TrustEngineError && error.code === "AUTHORITY_STALE",
  );
  assert.equal(await f.tool.effectCount(), 0);
});

test("missing commit-time authority context fails closed", async (t) => {
  const f = await fixture();
  t.after(f.cleanup);
  const { currentAuthorityEpoch: _omitted, ...withoutAuthorityContext } = f;
  await assert.rejects(
    executeApprovedPlan(withoutAuthorityContext),
    (error) =>
      error instanceof TrustEngineError &&
      error.code === "AUTHORITY_CONTEXT_REQUIRED",
  );
  assert.equal(await f.tool.effectCount(), 0);
});

test("same operation id with a different approved payload is a conflict", async (t) => {
  const f = await fixture();
  t.after(f.cleanup);
  await executeApprovedPlan(f);

  const revisedPlan = createPlan({
    ...f.plan,
    planVersion: 2,
    params: {
      ...f.plan.params,
      amountCents: 999999,
    },
  });
  const revisedApproval = approvePlan({
    approvalId: "approval-revised",
    subjectId: "user:operator",
    plan: revisedPlan,
    scopes: ["refund.create"],
    authorityEpoch: 7,
    expiresAt: "2099-01-01T00:00:00.000Z",
  });

  await assert.rejects(
    executeApprovedPlan({
      ...f,
      plan: revisedPlan,
      approval: revisedApproval,
    }),
    (error) =>
      error instanceof TrustEngineError &&
      error.code === "IDEMPOTENCY_CONFLICT",
  );
  assert.equal(await f.tool.effectCount(), 1);
});
