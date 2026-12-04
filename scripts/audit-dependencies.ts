import { readFile } from "node:fs/promises";
import { z } from "zod";

const responseSchema = z.record(
  z.string(),
  z.array(z.object({
    url: z.url(),
    title: z.string(),
    severity: z.enum(["info", "low", "moderate", "high", "critical"]),
  })),
);

type AdvisoryResponse = z.infer<typeof responseSchema>;

type PackageLock = {
  packages: Record<string, { version?: string; name?: string }>;
};

export function dependencyVersions(lock: PackageLock) {
  const versions: Record<string, string[]> = Object.create(null);
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path) continue;
    const name = entry.name ??
      path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
    if (!entry.version) {
      throw new Error(`Missing version in npm lock entry: ${path}`);
    }
    const known = versions[name] ??= [];
    if (!known.includes(entry.version)) known.push(entry.version);
  }
  return versions;
}

export function classifyAdvisories(response: unknown): string[] {
  const advisories: AdvisoryResponse = responseSchema.parse(response);
  return Object.entries(advisories).flatMap(([name, findings]) =>
    findings.map((advisory) =>
      `${name}: ${advisory.title} (${advisory.severity}) ${advisory.url}`
    )
  );
}

export async function auditDependencies(
  lock: PackageLock,
  request: typeof fetch = fetch,
) {
  const versions = dependencyVersions(lock);
  const response = await request(
    "https://registry.npmjs.org/-/npm/v1/security/advisories/bulk",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(versions),
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok) {
    throw new Error(
      `Dependency audit registry failed: HTTP ${response.status}`,
    );
  }
  return classifyAdvisories(await response.json());
}

if (import.meta.main) {
  const lock = JSON.parse(await readFile("package-lock.json", "utf8"));
  const blocked = await auditDependencies(lock);
  for (const finding of blocked) console.error(finding);
  if (blocked.length) {
    console.error(`Dependency audit failed: ${blocked.length} advisories.`);
    process.exit(1);
  }
  console.log("Dependency audit passed; no known advisories.");
}
