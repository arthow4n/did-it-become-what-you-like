import { test } from "vitest";
import {
  auditDependencies,
  classifyAdvisories,
  dependencyVersions,
} from "../audit-dependencies.ts";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

const known = {
  title: "deepmerge prototype poisoning",
  url: "https://github.com/advisories/GHSA-gcqx-w48m-w2h4",
  severity: "low",
};

test("dependency audit extracts scoped, unscoped, and nested versions", () => {
  const versions = dependencyVersions({
    packages: {
      "": {},
      "node_modules/@scope/library": { version: "1.2.3" },
      "node_modules/library": { version: "4.5.6" },
      "node_modules/under_score": { version: "1.0.0" },
      "node_modules/under_score/node_modules/library": { version: "4.5.6" },
    },
  });
  assert(versions["@scope/library"]?.[0] === "1.2.3", "Scoped version missing");
  assert(
    versions.under_score?.[0] === "1.0.0",
    "Package names may contain underscores",
  );
  assert(versions.library?.join() === "4.5.6", "Versions must be deduplicated");
});

test("dependency audit blocks every reported advisory", () => {
  const findings = classifyAdvisories({
    deepmerge: [known],
    other: [{ ...known, severity: "high" }],
  });
  assert(findings.length === 2, "All severities must block deployment");
});

test("dependency audit submits every locked package and fails closed on unavailable or malformed responses", async () => {
  const lock = {
    packages: {
      "node_modules/deepmerge": { version: "4.3.1" },
      "node_modules/zod": { version: "4.6.7" },
    },
  };
  const result = await auditDependencies(lock, (_url, init) => {
    const body = JSON.parse(String(init?.body));
    assert(body.zod[0] === "4.6.7", "Audit must include runtime dependencies");
    assert(
      body.deepmerge[0] === "4.3.1",
      "Audit must include build dependencies",
    );
    return Promise.resolve(Response.json({ deepmerge: [known] }));
  });
  assert(result.length === 1, "Expected blocking finding");
  for (
    const response of [new Response(null, { status: 503 }), Response.json([])]
  ) {
    let failed = false;
    try {
      await auditDependencies(lock, () => Promise.resolve(response));
    } catch {
      failed = true;
    }
    assert(failed, "Registry failures or malformed data must fail the audit");
  }
});
