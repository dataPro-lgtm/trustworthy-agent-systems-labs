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
    approvedPlanDigest: computePlanDigest(input.plan),
    scopes: [...input.scopes].sort(),
    expiresAt: input.expiresAt,
    revokedAt: null,
  };
}

export function validateApproval({ plan, approval, now = new Date() }) {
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
  return currentDigest;
}

export function deriveIdempotencyKey({ plan, approval }) {
  return sha256(
    stableStringify({
      requestId: plan.requestId,
      planDigest: computePlanDigest(plan),
      approvalId: approval.approvalId,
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

  async prepare({ idempotencyKey, planDigest, tool, now }) {
    const records = await this.store.read();
    const existing = records[idempotencyKey];
    if (existing) {
      if (existing.planDigest !== planDigest) {
        throw new TrustEngineError(
          "IDEMPOTENCY_CONFLICT",
          "The idempotency key is already bound to another plan.",
        );
      }
      return existing;
    }
    const record = {
      idempotencyKey,
      planDigest,
      state: "prepared",
      attempts: 1,
      tool,
      result: null,
      createdAt: now.toISOString(),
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
  now = new Date(),
}) {
  const planDigest = validateApproval({ plan, approval, now });
  const idempotencyKey = deriveIdempotencyKey({ plan, approval });
  const existing = await ledger.find(idempotencyKey);
  if (existing?.state === "committed") {
    return {
      state: "committed",
      deduplicated: true,
      idempotencyKey,
      result: existing.result,
    };
  }

  await ledger.prepare({
    idempotencyKey,
    planDigest,
    tool: "refund-service",
    now,
  });
  const result = await tool.execute({
    idempotencyKey,
    params: plan.params,
  });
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
