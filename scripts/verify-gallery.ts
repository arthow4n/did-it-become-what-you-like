import { execFile } from "node:child_process";
import { build, preview } from "vite";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  AGENT_BROWSER_VERSION,
  CHROME_FOR_TESTING_VERSION,
  platformDescription,
} from "./browser/metadata.ts";
import { installAgentBrowser } from "./browser/installer.ts";
import { redactText } from "../src/test-support/redaction.ts";

const ARTIFACT_ROOT = join(process.cwd(), ".agent-browser", "artifacts");
const PROFILE = await mkdtemp(join(tmpdir(), "dibwyl-gallery-"));
const exec = promisify(execFile);
const SESSION = `design-system-gallery-${process.pid}`;
const BASE_PATH = "/did-it-become-what-you-like/";
const VIEWPORTS = [
  [320, 568, "narrow"],
  [390, 844, "phone"],
  [1280, 800, "desktop"],
] as const;

type CommandResult = { code: number; output: string };

async function run(command: string, args: string[]): Promise<string> {
  try {
    const { stdout, stderr } = await exec(command, args, { encoding: "utf8" });
    return redactText(stdout + stderr);
  } catch (error) {
    const output = error as { stdout?: string; stderr?: string };
    throw new Error(redactText(`${String(error)}
${(output.stdout ?? "").slice(0, 2048)}${
      (output.stderr ?? "").slice(0, 2048)
    }`));
  }
}

async function runAgent(
  installed: { agentBrowserPath: string; chromeExecutablePath: string },
  args: string[],
): Promise<CommandResult> {
  const output = await run(resolve(installed.agentBrowserPath), [
    "--native",
    "--session",
    SESSION,
    "--profile",
    PROFILE,
    "--executable-path",
    resolve(installed.chromeExecutablePath),
    "--json",
    ...args,
  ]);
  return { code: 0, output };
}

async function buildGallery(): Promise<void> {
  await build({ configFile: "vite.gallery.config.ts" });
}

async function serveGallery(): Promise<{ url: string; close(): void }> {
  const server = await preview({
    configFile: "vite.gallery.config.ts",
    preview: { host: "127.0.0.1", port: 0, strictPort: true },
  });
  const address = server.httpServer.address();
  if (!address || typeof address === "string") {
    server.httpServer.close();
    throw new Error("Gallery server did not bind TCP");
  }
  return {
    url: `http://127.0.0.1:${address.port}${BASE_PATH}gallery.html`,
    close: () => {
      server.httpServer.close();
    },
  };
}

function parseJsonResult(output: string): { violations?: unknown[] } {
  const line = output.trim().split("\n").at(-1);
  if (!line) throw new Error("agent-browser returned no JSON result");
  const result = JSON.parse(line) as { data?: unknown };
  const data = result.data;
  const nested = data && typeof data === "object" && "result" in data
    ? (data as { result: unknown }).result
    : data;
  const parsed = typeof nested === "string" ? JSON.parse(nested) : nested;
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Invalid axe result");
  }
  return parsed as { violations?: unknown[] };
}

async function checkAccessibility(
  installed: Awaited<ReturnType<typeof installAgentBrowser>>,
  state: string,
) {
  const result = await runAgent(installed, [
    "eval",
    "axe.run(document, { resultTypes: ['violations'] }).then(({ violations }) => JSON.stringify({ violations }))",
  ]);
  const { violations } = parseJsonResult(result.output);
  if (!Array.isArray(violations) || violations.length !== 0) {
    throw new Error(
      `axe reported violations at ${state}: ${JSON.stringify(violations)}`,
    );
  }
}

async function main(): Promise<void> {
  await buildGallery();
  await mkdir(ARTIFACT_ROOT, { recursive: true });
  const installed = await installAgentBrowser();
  const server = await serveGallery();
  let opened = false;
  try {
    await runAgent(installed, ["open", server.url]);
    opened = true;
    for (const [width, height, name] of VIEWPORTS) {
      await runAgent(installed, [
        "set",
        "viewport",
        String(width),
        String(height),
      ]);
      const snapshot = await runAgent(installed, ["snapshot"]);
      if (
        !snapshot.output.toLowerCase().includes("shared design-system gallery")
      ) {
        throw new Error(`Gallery heading missing at ${name} viewport`);
      }
      await runAgent(installed, [
        "eval",
        `(() => {
          const { clientWidth, scrollWidth } = document.documentElement;
          if (scrollWidth > clientWidth) {
            throw new Error("Gallery overflows at ${name} (" + scrollWidth + "px in " + clientWidth + "px)");
          }
          return true;
        })()`,
      ]);
      const screenshot = join(ARTIFACT_ROOT, `design-system-${name}.png`);
      await runAgent(installed, ["screenshot", "--full", screenshot]);
      if (!(await isFile(screenshot))) {
        throw new Error(`Missing ${name} screenshot`);
      }
      await checkAccessibility(installed, name);
      if (name === "phone") {
        await runAgent(installed, [
          "eval",
          "(() => { const trigger = Array.from(document.querySelectorAll('button')).find((node) => node.textContent?.trim() === 'Open menu'); if (!trigger) throw new Error('Gallery menu trigger is missing.'); trigger.scrollIntoView({ block: 'center', inline: 'nearest' }); const rect = trigger.getBoundingClientRect(); if (rect.bottom <= 0 || rect.top >= window.innerHeight || rect.right <= 0 || rect.left >= window.innerWidth) throw new Error('Gallery menu trigger is not visible.'); trigger.click(); return true; })()",
        ]);
        await runAgent(installed, ["wait", "100"]);
        await runAgent(installed, [
          "eval",
          "(() => { const menu = document.querySelector('[role=\\\"menu\\\"]'); if (!menu) throw new Error('Gallery menu did not open.'); const rect = menu.getBoundingClientRect(); if (rect.bottom <= 0 || rect.top >= window.innerHeight || rect.right <= 0 || rect.left >= window.innerWidth) throw new Error('Gallery menu is not visible.'); if (!menu.closest('main')) throw new Error('Gallery menu is outside the application landmark.'); return true; })()",
        ]);
        await checkAccessibility(installed, "menu");
        await runAgent(installed, [
          "screenshot",
          join(ARTIFACT_ROOT, "design-system-menu.png"),
        ]);
        await runAgent(installed, ["press", "Escape"]);
        await runAgent(installed, [
          "find",
          "text",
          "Open modal sheet",
          "click",
        ]);
        await runAgent(installed, ["wait", "[role=dialog]"]);
        await checkAccessibility(installed, "sheet");
        await runAgent(installed, [
          "screenshot",
          join(ARTIFACT_ROOT, "design-system-sheet.png"),
        ]);
        await runAgent(installed, ["press", "Escape"]);
      }
    }
    console.log(
      `Design-system gallery passed native screenshot/tree/axe inspection for ${VIEWPORTS.length} viewports on agent-browser ${AGENT_BROWSER_VERSION} + Chrome ${CHROME_FOR_TESTING_VERSION} (${platformDescription()}).`,
    );
  } finally {
    if (opened) {
      try {
        await runAgent(installed, ["close"]);
      } catch (error) {
        console.error(redactText(`gallery close warning: ${String(error)}`));
      }
    }
    server.close();
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

try {
  await main();
} catch (error) {
  console.error(redactText(String(error)));
  console.error(
    `UNAVAILABLE/FAILED: gallery inspection could not complete on ${platformDescription()}; no success is reported.`,
  );
  process.exitCode = 1;
} finally {
  await rm(PROFILE, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 120,
  });
}
