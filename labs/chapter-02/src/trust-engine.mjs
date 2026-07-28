import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export class TrustEngineError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "TrustEngineError";
    this.code = code;
  }
}

function canonicalize(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalize(value[key])]),
    );
  }
  return value;
}

export function stableStringify(value) {
  return JSON.stringify(canonicalize(value));
}

export function sha256(value) {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

function planMaterial(plan) {
  const { planDigest: _ignored, ...material } = plan;
  return material;
}

export function computePlanDigest(plan) {
  return sha256(stableStringify(planMaterial(plan)));
}

export function createPlan(input) {
  const plan = {
    requestId: input.requestId,
    operationId: input.operationId,
    planId: input.planId,
    planVersion: input.planVersion ?? 1,
    actorId: input.actorId,
    action: input.action,
    params: input.params,
    evidenceRefs: [...(input.evidenceRefs ?? [])].sort(),
  };
  return {
    ...plan,
    planDigest: computePlanDigest(plan),
  };
}

export function approvePlan(input) {
  return {
    approvalId: input.approvalId,
    subjectId: input.subjectId,
    actorId: input.plan.actorId,
    operationId: input.plan.operationId,
    resource: input.resource ?? input.plan.params.customerId,
    approvedPlanDigest: computePlanDigest(input.plan),
    scopes: [...input.scopes].sort(),
    authorityEpoch: input.authorityEpoch ?? 1,
    expiresAt: input.expiresAt,
    revokedAt: null,
  };
}

export function validateApproval({
  plan,
  approval,
  currentAuthorityEpoch,
  now = new Date(),
}) {
  if (!Number.isInteger(currentAuthorityEpoch)) {
    throw new TrustEngineError(
      "AUTHORITY_CONTEXT_REQUIRED",
      "Commit-time authorization requires the current authority epoch.",
    );
  }
  const currentDigest = computePlanDigest(plan);
  if (currentDigest !== approval.approvedPlanDigest) {
    throw new TrustEngineError(
      "PLAN_DIGEST_MISMATCH",
      "The executable plan differs from the version that was approved.",
    );
  }
  if (plan.actorId !== approval.actorId) {
    throw new TrustEngineError(
      "ACTOR_MISMATCH",
      "The acting agent differs from the approved actor.",
    );
  }
  if (plan.operationId !== approval.operationId) {
    throw new TrustEngineError(
      "OPERATION_MISMATCH",
      "The approval is bound to another logical operation.",
    );
  }
  if (plan.params.customerId !== approval.resource) {
    throw new TrustEngineError(
      "RESOURCE_MISMATCH",
      "The target resource differs from the approved resource.",
    );
  }
  if (approval.revokedAt) {
    throw new TrustEngineError("APPROVAL_REVOKED", "The approval has been revoked.");
  }
  if (Date.parse(approval.expiresAt) <= now.getTime()) {
    throw new TrustEngineError("APPROVAL_EXPIRED", "The approval has expired.");
  }
  if (!approval.scopes.includes(plan.action)) {
    throw new TrustEngineError(
      "SCOPE_DENIED",
      `The approval does not grant scope ${plan.action}.`,
    );
  }
  if (approval.authorityEpoch !== currentAuthorityEpoch) {
    throw new TrustEngineError(
      "AUTHORITY_STALE",
      "The authority changed after approval; commit-time reauthorization is required.",
    );
  }
  return currentDigest;
}

export function deriveIdempotencyKey({ plan }) {
  return sha256(
    stableStringify({
      operationId: plan.operationId,
      actorId: plan.actorId,
      action: plan.action,
    }),
  );
}

export class JsonFileStore {
  constructor(filePath) {
    this.filePath = filePath;
  }

  async read() {
    try {
      return JSON.parse(await readFile(this.filePath, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") {
        return {};
      }
      throw error;
    }
  }

  async write(value) {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.tmp`;
    await writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    await rename(tempPath, this.filePath);
  }
}

export class ActionLedger {
  constructor(store) {
    this.store = store;
  }

  async find(idempotencyKey) {
    const records = await this.store.read();
    return records[idempotencyKey] ?? null;
  }

  async prepare({ idempotencyKey, requestFingerprint, tool, now }) {
    const records = await this.store.read();
    const existing = records[idempotencyKey];
    if (existing) {
      if (existing.requestFingerprint !== requestFingerprint) {
        throw new TrustEngineError(
          "IDEMPOTENCY_CONFLICT",
          "The logical operation is already bound to another request payload.",
        );
      }
      records[idempotencyKey] = {
        ...existing,
        attempts: existing.attempts + 1,
        lastAttemptAt: now.toISOString(),
      };
      await this.store.write(records);
      return records[idempotencyKey];
    }
    const record = {
      idempotencyKey,
      requestFingerprint,
      state: "prepared",
      attempts: 1,
      tool,
      result: null,
      createdAt: now.toISOString(),
      lastAttemptAt: now.toISOString(),
      committedAt: null,
    };
    records[idempotencyKey] = record;
    await this.store.write(records);
    return record;
  }

  async commit({ idempotencyKey, result, now }) {
    const records = await this.store.read();
    const record = records[idempotencyKey];
    if (!record) {
      throw new TrustEngineError(
        "ACTION_NOT_PREPARED",
        "Cannot commit an action that has not been prepared.",
      );
    }
    records[idempotencyKey] = {
      ...record,
      state: "committed",
      result,
      committedAt: now.toISOString(),
    };
    await this.store.write(records);
    return records[idempotencyKey];
  }
}

export class IdempotentRefundTool {
  constructor(store) {
    this.store = store;
  }

  async execute({ idempotencyKey, params }) {
    const effects = await this.store.read();
    if (effects[idempotencyKey]) {
      return {
        ...effects[idempotencyKey],
        toolDeduplicated: true,
      };
    }
    const sequence = Object.keys(effects).length + 1;
    const effect = {
      refundId: `refund-${sequence}`,
      customerId: params.customerId,
      amountCents: params.amountCents,
      currency: params.currency,
    };
    effects[idempotencyKey] = effect;
    await this.store.write(effects);
    return {
      ...effect,
      toolDeduplicated: false,
    };
  }

  async effectCount() {
    return Object.keys(await this.store.read()).length;
  }
}

export async function executeApprovedPlan({
  plan,
  approval,
  ledger,
  tool,
  currentAuthorityEpoch,
  faultAfterToolSuccess = false,
  now = new Date(),
}) {
  const requestFingerprint = validateApproval({
    plan,
    approval,
    currentAuthorityEpoch,
    now,
  });
  const idempotencyKey = deriveIdempotencyKey({ plan });

  const prepared = await ledger.prepare({
    idempotencyKey,
    requestFingerprint,
    tool: "refund-service",
    now,
  });
  if (prepared.state === "committed") {
    return {
      state: "committed",
      deduplicated: true,
      idempotencyKey,
      result: prepared.result,
    };
  }

  const result = await tool.execute({
    idempotencyKey,
    params: plan.params,
  });
  if (faultAfterToolSuccess) {
    throw new TrustEngineError(
      "SIMULATED_CRASH_AFTER_TOOL_SUCCESS",
      "The downstream effect committed, but the local Action Ledger did not.",
    );
  }
  await ledger.commit({
    idempotencyKey,
    result,
    now,
  });
  return {
    state: "committed",
    deduplicated: false,
    idempotencyKey,
    result,
  };
}
