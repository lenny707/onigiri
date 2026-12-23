import { readFile, readdir } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";
import type { FastifyInstance } from "fastify";

const TYPES: Record<string, string> = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };

export async function serveInterface(app: FastifyInstance, root: string): Promise<void> {
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    const type = TYPES[extname(entry.name)];
    if (!entry.isFile() || !type) continue;
    const file = join(entry.parentPath, entry.name);
    const content = await readFile(file);
    const path = `/${relative(root, file).split(sep).join("/")}`;
    for (const url of path === "/index.html" ? ["/", path] : [path]) {
      app.get(url, (_req, reply) => reply.type(`${type}; charset=utf-8`).header("cache-control", "no-cache").send(content));
    }
  }
}
