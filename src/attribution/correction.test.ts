import { describe, it, expect } from "vitest";
import {
  ArrayAttributionStore,
  CorrectionUnauthorized,
  InvalidInput,
  ReferralProgram,
  SessionHasher,
  SponsorImmutable,
  assertSponsorAssignable,
  policyFrom,
  CODE_DEFAULT_LENGTH,
  type AttributionStore,
  type SponsorCorrectionAuthorizer,
  type SponsorCorrectionRequest,
} from "../index";

/**
 * The audited admin override. Mirrors the PHP package's SponsorCorrectionTest.
 * The shared `mlm/sponsor-correction` table runs in tests/conformance.test.ts.
 */
const AT = new Date("2026-11-04T12:00:00Z");

function correctingProgram(store: AttributionStore, authorize?: SponsorCorrectionAuthorizer) {
  return new ReferralProgram(store, new SessionHasher("test-key"), policyFrom(), () => AT, CODE_DEFAULT_LENGTH, authorize);
}

const sponsoredStore = () => new ArrayAttributionStore().addMember("a").addMember("b").addMember("m", "a");

describe("correctSponsor", () => {
  it("returns the audit row it wrote, stamped by the clock", async () => {
    const store = sponsoredStore();

    const c = await correctingProgram(store, () => true).correctSponsor("m", "b", "ticket 4411", "admin-7");

    expect(c.id).not.toBeNull();
    expect([c.memberId, c.fromSponsorId, c.toSponsorId, c.reason, c.actorId]).toEqual(["m", "a", "b", "ticket 4411", "admin-7"]);
    expect(c.correctedAt.toISOString()).toBe("2026-11-04T12:00:00.000Z");
    expect(await store.sponsorOf("m")).toBe("b");
    expect(await store.sponsorCorrections("m")).toHaveLength(1);
  });

  it("hands the authorizer exactly what is being asked for, and awaits it", async () => {
    let seen: SponsorCorrectionRequest | null = null;
    await correctingProgram(sponsoredStore(), async (r) => {
      seen = r;
      return true;
    }).correctSponsor("m", "b", "  ticket 4411 ", "admin-7");

    expect(seen).toEqual({ memberId: "m", toSponsorId: "b", reason: "ticket 4411", actorId: "admin-7" });
  });

  it("refuses a promise that resolves to something other than true", async () => {
    const store = sponsoredStore();

    await expect(
      correctingProgram(store, (async () => "yes") as unknown as SponsorCorrectionAuthorizer).correctSponsor("m", "b", "ticket 1", "admin-7"),
    ).rejects.toBeInstanceOf(CorrectionUnauthorized);
    expect(await store.sponsorOf("m")).toBe("a");
  });

  it("refuses by default: no authorizer means no correction", async () => {
    const store = sponsoredStore();

    await expect(correctingProgram(store).correctSponsor("m", "b", "ticket 1", "admin-7")).rejects.toBeInstanceOf(CorrectionUnauthorized);
    expect(await store.sponsorOf("m")).toBe("a");
    expect(await store.sponsorCorrections("m")).toEqual([]);
  });

  it("lets an authorizer that throws abort the correction", async () => {
    const store = sponsoredStore();

    await expect(
      correctingProgram(store, () => {
        throw new Error("policy down");
      }).correctSponsor("m", "b", "ticket 1", "admin-7"),
    ).rejects.toThrow("policy down");
    expect(await store.sponsorOf("m")).toBe("a");
  });

  it.each([
    ["reason", "bad \uD800 surrogate", "admin-7"],
    ["actorId", "ticket 1", "admin-\uDC00"],
  ])("refuses a %s that is not valid Unicode", async (field, reason, actor) => {
    const e = await correctingProgram(sponsoredStore(), () => true)
      .correctSponsor("m", "b", reason, actor)
      .catch((x) => x);
    expect(e).toBeInstanceOf(InvalidInput);
    expect((e as InvalidInput).field).toBe(field);
  });

  it("is refused with a clear error when the store cannot record corrections", async () => {
    const inner = sponsoredStore();
    const store: AttributionStore = {
      memberExists: (id) => inner.memberExists(id),
      sponsorOf: (id) => inner.sponsorOf(id),
      assignSponsor: (m, s) => inner.assignSponsor(m, s),
      findCode: (c) => inner.findCode(c),
      saveCode: (c) => inner.saveCode(c),
      revokeCode: (c) => inner.revokeCode(c),
      latestScan: (c, h) => inner.latestScan(c, h),
      saveScan: (s) => inner.saveScan(s),
      candidatesForSession: (h, f, t) => inner.candidatesForSession(h, f, t),
      attributionFor: (m) => inner.attributionFor(m),
      saveAttributionRecord: (a) => inner.saveAttributionRecord(a),
      transaction: (fn) => inner.transaction(fn),
      stats: (g, f, t, x) => inner.stats(g, f, t, x),
      pruneScans: (b) => inner.pruneScans(b),
    };

    await expect(correctingProgram(store, () => true).correctSponsor("m", "b", "ticket 1", "admin-7")).rejects.toThrow("SponsorCorrectionStore");
    expect(await inner.sponsorOf("m")).toBe("a");
  });
});

describe("every normal path stays locked", () => {
  it("still refuses assignSponsor on a set sponsor, before and after a correction", async () => {
    const store = sponsoredStore();
    const program = correctingProgram(store, () => true);

    await expect(program.assignSponsor("m", "b")).rejects.toBeInstanceOf(SponsorImmutable);
    await program.correctSponsor("m", "b", "ticket 1", "admin-7");
    await expect(program.assignSponsor("m", "a")).rejects.toBeInstanceOf(SponsorImmutable);
    expect(await store.sponsorOf("m")).toBe("b");
  });

  it("still refuses a change in the sponsor rules", async () => {
    await expect(assertSponsorAssignable("m", "b", "a", () => null)).rejects.toBeInstanceOf(SponsorImmutable);
  });

  it("still refuses a change in the store itself", async () => {
    const store = sponsoredStore();

    await expect(store.assignSponsor("m", "b")).rejects.toBeInstanceOf(SponsorImmutable);
    expect(await store.sponsorOf("m")).toBe("a");
  });
});

describe("the in-memory store", () => {
  const correction = (from: string, to: string) => ({
    id: null,
    memberId: "m",
    fromSponsorId: from,
    toSponsorId: to,
    reason: "r",
    actorId: "admin-7",
    correctedAt: AT,
  });

  it("applies a correction only while the sponsor is still the one it corrects, writing nothing otherwise", async () => {
    const store = sponsoredStore();

    await expect(store.applySponsorCorrection(correction("b", "a"))).rejects.toBeInstanceOf(SponsorImmutable);
    expect(await store.sponsorOf("m")).toBe("a");
    expect(await store.sponsorCorrections("m")).toEqual([]);
  });

  it("rolls corrections back with the transaction", async () => {
    const store = sponsoredStore();

    await expect(
      store.transaction(async () => {
        await store.applySponsorCorrection(correction("a", "b"));
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await store.sponsorOf("m")).toBe("a");
    expect(await store.sponsorCorrections("m")).toEqual([]);
  });

  it("keeps history oldest first with distinct ids, and hands out copies", async () => {
    const store = sponsoredStore();
    const program = correctingProgram(store, () => true);
    await program.correctSponsor("m", "b", "one", "admin-7");
    await program.correctSponsor("m", "a", "two", "admin-7");

    const rows = await store.sponsorCorrections("m");
    expect(rows.map((c) => c.reason)).toEqual(["one", "two"]);
    expect(rows[0]!.id).not.toBe(rows[1]!.id);

    (rows[0] as { reason: string }).reason = "rewritten";
    expect((await store.sponsorCorrections("m"))[0]!.reason).toBe("one");
  });

  it("offers no update or delete for corrections", () => {
    const names = [
      ...Object.getOwnPropertyNames(ArrayAttributionStore.prototype),
      ...Object.getOwnPropertyNames(ReferralProgram.prototype),
    ].map((n) => n.toLowerCase());

    expect(names.filter((n) => n.includes("correction") && /update|delete|remove|prune/.test(n))).toEqual([]);
  });
});
