import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import type { PoolConfig, PoolEntry } from "../config/schema.ts";

export const TOOL_NAMES = ["spawn_agents", "web_search"] as const;

const FrontmatterSchema = z.strictObject({
  name: z.string().regex(/^[\w-]+$/),
  description: z.string().min(1),
  model: z.string().optional(),
  tools: z.array(z.enum(TOOL_NAMES)).default([]),
});

export type Role = z.infer<typeof FrontmatterSchema> & { prompt: string };
export type Roles = Map<string, Role>;

export function parseRole(text: string, file: string): Role {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
  if (!match) throw new Error(`${file}: no frontmatter between --- lines`);
  const meta = FrontmatterSchema.safeParse(parse(match[1]!));
  if (!meta.success) throw new Error(`${file}:\n${z.prettifyError(meta.error)}`);
  const prompt = match[2]!.trim();
  if (!prompt) throw new Error(`${file}: empty role description`);
  return { ...meta.data, prompt };
}

export function loadRoles(dir = "roles"): Roles {
  const roles: Roles = new Map();
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".md")).sort()) {
    const role = parseRole(readFileSync(join(dir, file), "utf8"), file);
    if (roles.has(role.name)) throw new Error(`${file}: role "${role.name}" is already defined`);
    roles.set(role.name, role);
  }
  return roles;
}

const inPool = (model: string | undefined, config: PoolConfig) => config.pool.some((p) => p.model === model);

export class RoleMismatchError extends Error {
  statusCode = 400;
}

export function checkRoles(config: PoolConfig, roles: Roles): void {
  const { role } = config.orchestrator;
  if (!roles.has(role)) throw new RoleMismatchError(`There is no orchestrator role "${role}" in roles/`);
  for (const { name, model } of roles.values()) {
    if (model && !inPool(model, config)) throw new RoleMismatchError(`Role "${name}": model "${model}" is not in pool`);
  }
}

export function subAgentModel(role: Role, parent: PoolEntry, config: PoolConfig): string {
  return (inPool(role.model, config) ? role.model : undefined) ?? parent.subAgentModel ?? config.subAgents.defaultModel;
}
