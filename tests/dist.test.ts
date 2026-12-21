/**
 * What a consumer installs: the built files, not the source. A bundler may rename
 * a class, so anything that depends on a class name has to be tested here.
 *
 * `npm test` builds first (`pretest`), so dist is never missing or old.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import * as esm from "../dist/index.js";

const cjs = createRequire(import.meta.url)("../dist/index.cjs") as typeof esm;

describe.each([
  ["ESM", esm],
  ["CJS", cjs],
])("built %s: error names", (_, mlm) => {
  const errors = {
    AttributionError: new mlm.AttributionError("m"),
    CorrectionUnauthorized: mlm.CorrectionUnauthorized.for("m"),
    InvalidInput: new mlm.InvalidInput("f", "m"),
    SelfReferral: mlm.SelfReferral.for("m"),
    SponsorCycle: mlm.SponsorCycle.for("m", "s"),
    SponsorImmutable: mlm.SponsorImmutable.for("m", "a", "b"),
    UnknownMember: mlm.UnknownMember.for("m"),
  };

  it.each(Object.entries(errors))("%s", (name, error) => {
    expect(error.name).toBe(name);
    expect(String(error)).toBe(`${name}: ${error.message}`);
  });

  it("covers every error class the package exports", () => {
    const exported = Object.entries(mlm)
      .filter(([, value]) => typeof value === "function" && value.prototype instanceof Error)
      .map(([name]) => name);
    expect(exported.sort()).toEqual(Object.keys(errors).sort());
  });

  it("a subclass of ours keeps its own name", () => {
    class HostError extends mlm.UnknownMember {}
    expect(new HostError("m").name).toBe("HostError");
  });
});
