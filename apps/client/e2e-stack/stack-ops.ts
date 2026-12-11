// Operator access to the local infra/e2e stack for flows that must assert on durable state
// (ledger, approvals, stored lessons) or break a dependency on purpose. Local stack only.
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { localStack, repoRoot } from "./stack";

const run = promisify(execFile);
const stackSh = path.join(repoRoot, "infra/e2e/stack.sh");

function needLocal(what: string): void {
  if (!localStack)
    throw new Error(
      `${what} needs the local infra/e2e stack (E2E_STACK_URL is remote)`,
    );
}

/** Run a SQL statement against the stack's Postgres; returns psql -At rows. */
export async function sql(query: string): Promise<string[]> {
  needLocal("sql()");
  const { stdout } = await run("bash", [stackSh, "sql", query]);
  return stdout.split("\n").filter((line) => line.length > 0);
}

/** Any `docker compose` command against the local e2e stack (stack.sh compose ...). */
export async function stackCompose(...args: string[]): Promise<string> {
  needLocal("stackCompose()");
  const { stdout } = await run("bash", [stackSh, "compose", ...args], {
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}

/** The provider mode the running engine container uses ("mock" or "live"). */
export async function engineProviderMode(): Promise<string> {
  needLocal("engineProviderMode()");
  const { stdout } = await run("bash", [stackSh, "provider-mode"]);
  return stdout.trim();
}

/** Recent api, worker and engine logs, for a failed flow's attachment. */
export async function stackLogs(): Promise<string> {
  if (!localStack) return "(remote stack: logs are not available here)";
  return run("bash", [stackSh, "logs", "api", "worker", "engine"], {
    maxBuffer: 32 * 1024 * 1024,
  })
    .then((r) => r.stdout + r.stderr)
    .catch((error) => `(could not read stack logs: ${String(error)})`);
}
