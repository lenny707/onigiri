import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import type { Config } from "./config.ts";

export const TOOL_NAMES = ["spawn_agents", "web_search"] as const;

const FrontmatterSchema = z.strictObject({
  name: z.string().regex(/^[\w-]+$/),
  description: z.string().min(1),
  /** Модель по умолчанию для этой роли. */
  model: z.string().optional(),
  tools: z.array(z.enum(TOOL_NAMES)).default([]),
});

export type Role = z.infer<typeof FrontmatterSchema> & { prompt: string };
export type Roles = Map<string, Role>;

export function parseRole(text: string, file: string): Role {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
  if (!match) throw new Error(`${file}: нет frontmatter между строками ---`);
  const meta = FrontmatterSchema.safeParse(parse(match[1]!));
  if (!meta.success) throw new Error(`${file}:\n${z.prettifyError(meta.error)}`);
  const prompt = match[2]!.trim();
  if (!prompt) throw new Error(`${file}: пустое описание роли`);
  return { ...meta.data, prompt };
}

export function loadRoles(config: Config, dir = "roles"): Roles {
  const roles: Roles = new Map();
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".md")).sort()) {
    const role = parseRole(readFileSync(join(dir, file), "utf8"), file);
    if (roles.has(role.name)) throw new Error(`${file}: роль "${role.name}" уже описана`);
    if (role.model && !config.pool.some((p) => p.model === role.model)) {
      throw new Error(`${file}: модели "${role.model}" нет в pool`);
    }
    roles.set(role.name, role);
  }
  if (!roles.has(config.orchestrator.role)) throw new Error(`Нет роли оркестратора "${config.orchestrator.role}" в ${dir}/`);
  return roles;
}

export function defaultModel(role: Role, config: Config): string {
  if (role.model) return role.model;
  return role.name === config.orchestrator.role ? config.orchestrator.model : config.subAgents.defaultModel;
}
