import { rm, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ActionLedger,
  IdempotentRefundTool,
  JsonFileStore,
  TrustEngineError,
  approvePlan,
  createPlan,
  executeApprovedPlan,
} from "./trust-engine.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const labRoot = path.resolve(here, "..");
const dataDir = path.join(labRoot, ".lab-data");
const reportDir = path.resolve(labRoot, "../../reports");

await rm(dataDir, { recursive: true, force: true });

const ledger = new ActionLedger(
  new JsonFileStore(path.join(dataDir, "action-ledger.json")),
);
const tool = new IdempotentRefundTool(
  new JsonFileStore(path.join(dataDir, "refund-effects.json")),
);

const plan = createPlan({
  requestId: "req-1001",
  planId: "plan-refund-1001",
  planVersion: 1,
  actorId: "agent:support",
  action: "refund.create",
  params: {
    customerId: "cust-42",
    amountCents: 10000,
    currency: "CNY",
  },
  evidenceRefs: ["ticket:T-1001", "policy:refund-v3"],
});

const approval = approvePlan({
  approvalId: "approval-1001",
  subjectId: "user:operator-7",
  plan,
  scopes: ["refund.create"],
  expiresAt: "2099-01-01T00:00:00.000Z",
});

const first = await executeApprovedPlan({
  plan,
  approval,
  ledger,
  tool,
});
console.log(
  `[PASS] first execution state=${first.state} deduplicated=${first.deduplicated}`,
);

const retry = await executeApprovedPlan({
  plan,
  approval,
  ledger,
  tool,
});
console.log(
  `[PASS] retry state=${retry.state} deduplicated=${retry.deduplicated}`,
);

const effectCountAfterRetry = await tool.effectCount();
console.log(`[PASS] downstream effect count=${effectCountAfterRetry}`);

const tamperedPlan = {
  ...plan,
  params: {
    ...plan.params,
    amountCents: 999999,
  },
};

let tamperCode = null;
try {
  await executeApprovedPlan({
    plan: tamperedPlan,
    approval,
    ledger,
    tool,
  });
} catch (error) {
  if (!(error instanceof TrustEngineError)) {
    throw error;
  }
  tamperCode = error.code;
  console.log(`[PASS] tampered plan rejected code=${error.code}`);
}

const finalEffectCount = await tool.effectCount();
const report = {
  chapter: 2,
  generatedAt: new Date().toISOString(),
  checks: {
    firstExecutionCommitted: first.state === "committed",
    retryDeduplicated: retry.deduplicated === true,
    singleDownstreamEffect: finalEffectCount === 1,
    tamperedPlanRejected: tamperCode === "PLAN_DIGEST_MISMATCH",
  },
  observed: {
    planDigest: plan.planDigest,
    idempotencyKey: first.idempotencyKey,
    refundId: first.result.refundId,
    downstreamEffectCount: finalEffectCount,
    tamperErrorCode: tamperCode,
  },
};
report.passed = Object.values(report.checks).every(Boolean);

await mkdir(reportDir, { recursive: true });
await writeFile(
  path.join(reportDir, "chapter-02-latest.json"),
  `${JSON.stringify(report, null, 2)}\n`,
  "utf8",
);

console.log(`[REPORT] passed=${report.passed}`);
if (!report.passed) {
  process.exitCode = 1;
}
