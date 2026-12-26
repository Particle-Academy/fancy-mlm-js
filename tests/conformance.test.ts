import { readFileSync } from "node:fs";

import {
  formatSummary,
  listSuites,
  loadSuite,
  runTable,
  suiteVersion,
  type ConformanceCase,
} from "@particle-academy/fancy-conformance";
import { describe, expect, it } from "vitest";

import {
  ArrayAttributionStore,
  ArrayMemberRepository,
  AttributionError,
  CODE_DEFAULT_LENGTH,
  CollectingRewardSink,
  CompensationPlan,
  InvalidInput,
  ReferralEngine,
  ReferralProgram,
  SessionHasher,
  amountAsInt,
  decideAttribution,
  normalizeCode,
  policyFrom,
  scopeKey,
  treeFor,
  type ReferralCode,
  type RewardComputation,
  type Scan,
  type SponsorCorrectionAuthorizer,
} from "../src/index";

/**
 * The shared `mlm/*` tables. particle-academy/fancy-mlm (PHP) runs the same rows
 * from the same files, so a rule the two disagree on is a red row on one side.
 * Read from the INSTALLED package, never a sibling checkout.
 */

/** Moved deliberately, with the range in package.json. A pin that follows disk asserts nothing. */
const PINNED_SUITE_VERSION = "0.71.0";

const SUITES: Record<string, { rows: number; run: (c: ConformanceCase) => unknown }> = {
  "mlm/compensation": { rows: 50, run: compensation },
  "mlm/referral-attribution": { rows: 52, run: attribution },
  "mlm/sponsor-correction": { rows: 23, run: correction },
};

type Any = any; // rows are JSON

const at = (iso: string | null): Date | null => (iso === null ? null : new Date(iso));

function compensation(c: ConformanceCase): unknown {
  const input = c.input as Any;
  if (c.fn === "amountAsInt") return amountAsInt({ amount: input.amount } as RewardComputation);

  const plan = CompensationPlan.fromJSON(input.plan);
  if (c.fn === "plan") return { ...plan.toJSON(), frontlineCap: treeFor(plan).frontlineCap(plan) };

  const sink = new CollectingRewardSink();
  const rewards = new ReferralEngine(plan, new ArrayMemberRepository(input.members), sink).distribute(
    input.originMemberId,
    input.baseAmount,
  );
  expect(sink.paid).toEqual(rewards);
  return rewards.map(({ context: _, ...reward }) => reward);
}

async function refusable(fn: () => unknown): Promise<unknown> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof InvalidInput) return { refused: e.field };
    throw e;
  }
}

async function attribution(c: ConformanceCase): Promise<unknown> {
  const input = c.input as Any;
  switch (c.fn) {
    case "hashSession":
      return refusable(async () => ({ hash: await new SessionHasher(input.key).hash(input.sessionId) }));
    case "scopeKey":
      return refusable(() => ({ key: scopeKey(input.scope) }));
    case "normalizeCode":
      return { code: normalizeCode(input.code) };
    case "decide": {
      const candidates: Array<[Scan, ReferralCode]> = input.candidates.map((x: Any) => [
        { id: x.scanId, code: x.code, memberId: x.codeMemberId, scope: x.scope, sessionHash: "h", scannedAt: at(x.scannedAt)!, context: {} },
        { code: x.code, memberId: x.codeMemberId, scope: x.scope, status: x.status, expiresAt: at(x.expiresAt) },
      ]);
      const d = await decideAttribution(
        candidates,
        input.memberId,
        at(input.signupAt)!,
        policyFrom(input.policy),
        (id) => input.sponsors[id] ?? null,
      );
      return { attributed: d.attributed, sponsorMemberId: d.sponsorMemberId, code: d.code, scanId: d.scanId, reason: d.reason };
    }
    case "scanSequence": {
      const store = new ArrayAttributionStore();
      for (const x of input.codes) await store.saveCode({ ...x, expiresAt: at(x.expiresAt) });
      const program = new ReferralProgram(store, new SessionHasher("fixture-key"), policyFrom({ dedupeSeconds: input.dedupeSeconds }));
      const results: string[] = [];
      for (const step of input.steps) {
        results.push((await program.recordScan(step.code, step.sessionId, {}, at(step.at)!)).status);
      }
      return { results };
    }
    case "stats": {
      const store = new ArrayAttributionStore();
      for (const s of input.scans) await store.saveScan({ ...s, id: null, scannedAt: at(s.scannedAt)!, context: {} });
      for (const a of input.attributions) await store.saveAttributionRecord({ ...a, attributedAt: at(a.attributedAt)! });
      return { rows: await store.stats(input.groupBy, at(input.from)!, at(input.to)!, input.filter) };
    }
  }
  throw new Error(`case ${c.id} calls unimplemented fn ${String(c.fn)}`);
}

const AUTHORIZERS: Record<string, SponsorCorrectionAuthorizer | undefined> = {
  absent: undefined,
  allow: () => true,
  deny: () => false,
  truthy: (() => 1) as unknown as SponsorCorrectionAuthorizer,
};

async function correction(c: ConformanceCase): Promise<unknown> {
  const input = c.input as Any;
  const store = new ArrayAttributionStore();
  for (const [id, sponsor] of Object.entries<string | null>(input.members)) store.addMember(id, sponsor);
  const program = new ReferralProgram(
    store,
    new SessionHasher("fixture-key"),
    policyFrom(),
    () => new Date("2026-11-04T12:00:00Z"),
    CODE_DEFAULT_LENGTH,
    AUTHORIZERS[input.authorize],
  );

  const outcomes: string[] = [];
  for (const step of input.steps) {
    try {
      await program.correctSponsor(step.memberId, step.toSponsorId, step.reason, step.actorId);
      outcomes.push("corrected");
    } catch (e) {
      if (e instanceof InvalidInput) outcomes.push(`refused:${e.field}`);
      else if (e instanceof AttributionError) outcomes.push(e.name);
      else throw e;
    }
  }

  const sponsors: Record<string, string | null> = {};
  const audit: unknown[] = [];
  for (const id of Object.keys(input.members)) {
    sponsors[id] = await store.sponsorOf(id);
    for (const { memberId, fromSponsorId, toSponsorId, reason, actorId } of await store.sponsorCorrections(id)) {
      audit.push({ memberId, fromSponsorId, toSponsorId, reason, actorId });
    }
  }
  return { outcomes, sponsors, audit };
}

it("runs the pinned suite version", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  expect(pkg.devDependencies["@particle-academy/fancy-conformance"]).toBe(`^${PINNED_SUITE_VERSION}`);
  expect(suiteVersion()).toBe(PINNED_SUITE_VERSION);
});

it("covers every mlm suite there is", () => {
  expect(listSuites().filter((s) => s.startsWith("mlm/"))).toEqual(Object.keys(SUITES));
});

describe("agrees with", () => {
  for (const [suite, { rows, run }] of Object.entries(SUITES)) {
    it(suite, async () => {
      // runTable is synchronous and most of this package is not, so every row
      // is answered first. A row that throws must fail as that row.
      const answers = new Map<string, () => unknown>();
      for (const c of loadSuite(suite).cases) {
        try {
          const value = await run(c);
          answers.set(c.id, () => value);
        } catch (e) {
          answers.set(c.id, () => {
            throw e;
          });
        }
      }
      const summary = runTable(suite, (c) => answers.get(c.id)!(), { language: "node" });
      console.info(`\n${formatSummary(summary)}`); // pass or fail: silence reads as coverage
      expect(summary.ok, formatSummary(summary)).toBe(true);
      expect(summary.passed).toBe(rows);
      expect(summary.skipped).toBe(0);
    });
  }
});
