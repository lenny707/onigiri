import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { openPostgres } from "./support.ts";

const args = ["--import", "tsx", fileURLToPath(new URL("../src/main.ts", import.meta.url))];
let pg: Awaited<ReturnType<typeof openPostgres>>;
before(async () => {
  pg = await openPostgres();
});
after(() => pg.close());

test("the server serves the interface, executes a run and stops without an error on SIGTERM", async () => {
  const env = { ...process.env, DATABASE_URL: await pg.createDatabase(), LLM_PROVIDER: "mock", MOCK_DELAY_MS: "0", PORT: "0" };
  const server = spawn(process.execPath, args, { env });
  const exited = once(server, "exit");
  try {
    let output = "";
    server.stdout.on("data", (chunk) => (output += chunk));
    while (!output.includes("Interface")) await once(server.stdout, "data", { signal: AbortSignal.timeout(60_000) });
    const url = /Interface: (\S+)/.exec(output)![1]!;
    assert.match(await (await fetch(url)).text(), /Agent pool/);
    const body = JSON.stringify({ prompt: "Check" });
    const created = await fetch(`${url}/api/runs`, { method: "POST", headers: { "content-type": "application/json" }, body });
    const { runId } = await created.json() as { runId: string };
    let run = { status: "running", output: "" };
    for (const deadline = Date.now() + 10_000; run.status === "running" && Date.now() < deadline; await sleep(50)) {
      run = await (await fetch(`${url}/api/runs/${runId}`)).json() as typeof run;
    }
    assert.equal(run.status, "completed");
    assert.match(run.output, /\[mock\]/);

    const { status } = await fetch(`${url}/api/tasks/${runId}`);
    assert.equal(status, 404);
    const logs = await (await fetch(`${url}/api/logs`)).json() as { event: string }[];
    assert.ok(logs.some((l) => l.event === "run.created"));
  } finally {
    server.kill("SIGTERM");
  }
  assert.deepEqual(await exited, [0, null]);
});

test("without Postgres the server tells how to start it", async () => {
  const env = { ...process.env, DATABASE_URL: "postgres://pipe:pipe@127.0.0.1:1/pipe", PORT: "0" };
  await assert.rejects(promisify(execFile)(process.execPath, args, { env }), /Postgres is unavailable/);
});
