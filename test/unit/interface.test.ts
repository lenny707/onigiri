import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import { serveInterface } from "../../src/http/interface.ts";

const root = mkdtempSync(join(tmpdir(), "pipe-interface-"));
after(() => rmSync(root, { recursive: true, force: true }));

async function serve(directory: string) {
  const app = Fastify();
  await serveInterface(app, directory);
  return app;
}

test("a running server keeps the interface it started with when the files change", async () => {
  mkdirSync(join(root, "shared"));
  writeFileSync(join(root, "index.html"), "old page");
  writeFileSync(join(root, "shared/api.js"), "old script");
  const app = await serve(root);

  writeFileSync(join(root, "index.html"), "new page");
  writeFileSync(join(root, "shared/api.js"), "new script");
  writeFileSync(join(root, "added.js"), "added");

  assert.equal((await app.inject("/")).body, "old page");
  assert.equal((await app.inject("/shared/api.js")).body, "old script");
  assert.equal((await app.inject("/added.js")).statusCode, 404);
  assert.equal((await (await serve(root)).inject("/shared/api.js")).body, "new script");
});

test("every interface file is served with its type and is not cached by the browser", async () => {
  const directory = fileURLToPath(new URL("../../public", import.meta.url));
  const types: Record<string, string> = { html: "text/html", css: "text/css", js: "text/javascript" };
  const app = await serve(directory);
  const files = readdirSync(directory, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && !entry.name.startsWith("."));
  assert.ok(files.length > 0);
  for (const file of files) {
    const path = join(file.parentPath, file.name).slice(directory.length);
    const { statusCode, headers } = await app.inject(path);
    assert.equal(statusCode, 200, path);
    assert.equal(headers["content-type"], `${types[file.name.split(".").at(-1)!]}; charset=utf-8`, path);
    assert.equal(headers["cache-control"], "no-cache", path);
  }
  assert.equal((await app.inject("/../package.json")).statusCode, 404);
});
