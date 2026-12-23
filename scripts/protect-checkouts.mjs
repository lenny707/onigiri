import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const GIT_CHANGES = new Set(["am", "apply", "checkout", "cherry-pick", "commit", "merge", "pull", "rebase", "reset", "restore", "revert", "stash", "switch"]);
const NPM_CHANGES = new Set(["ci", "i", "install", "start"]);
const SERVER_SCRIPTS = /^(start|dev)(:|$)/;
const HELP = "Only npm run deploy updates and restarts it, after a merge and with the consent of the user. Work in a worktree: npm run wt:new -- <type>/<slug>";

function existingDirectory(path) {
  let directory = path;
  while (!existsSync(directory) && dirname(directory) !== directory) directory = dirname(directory);
  return directory;
}

function permanentCheckout(directory) {
  try {
    const args = ["-C", existingDirectory(directory), "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"];
    const [root, gitDirectory] = execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n");
    const project = realpathSync(process.env.CLAUDE_PROJECT_DIR || directory);
    const main = dirname(gitDirectory);
    if (project !== main && !project.startsWith(`${main}/`)) return null;
    if (root === main) return { name: "main", root };
    return root === join(main, ".claude", "worktrees", "stage") ? { name: "stage", root } : null;
  } catch {
    return null;
  }
}

function checkEdit(path) {
  const directory = existingDirectory(dirname(path));
  const checkout = permanentCheckout(directory);
  if (!checkout) return null;
  const ignored = spawnSync("git", ["-C", checkout.root, "check-ignore", "-q", path]).status === 0;
  return ignored ? null : { deny: `${path} is in the permanent checkout of ${checkout.name}.` };
}

function wordsOf(command) {
  return [...command.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(&&|\|\||[;|\n])|((?:[^\s"';|&\\]|\\.)+)/g)].map(([, double, single, separator, plain]) =>
    separator ? { separator } : { text: (double ?? single ?? plain).replaceAll(/\\(.)/g, "$1") });
}

function simpleCommands(command) {
  const commands = [[]];
  for (const { separator, text } of wordsOf(command)) {
    if (separator) commands.push([]);
    else commands.at(-1).push(text);
  }
  return commands.map((words) => words.slice(words.findIndex((word) => !/^\w+=/.test(word)))).filter((words) => words.length > 0);
}

function gitCall(words, directory) {
  let target = directory;
  let index = 1;
  while (words[index]?.startsWith("-")) {
    if (words[index] === "-C") target = resolve(target, words[index + 1] ?? "");
    index += ["-C", "-c"].includes(words[index]) ? 2 : 1;
  }
  return { target, changes: GIT_CHANGES.has(words[index]) && !(words[index] === "stash" && words[index + 1] === "list") };
}

function npmCall(words, directory) {
  const prefix = words.indexOf("--prefix");
  const target = prefix < 0 ? directory : resolve(directory, words[prefix + 1] ?? "");
  const [command, script] = words.slice(1).filter((word, index, all) => !word.startsWith("-") && all[index - 1] !== "--prefix");
  if (command === "run" && script === "deploy") return { target, changes: false, deploysMain: words.at(-1) === "main" };
  return { target, changes: NPM_CHANGES.has(command) || (command === "run" && SERVER_SCRIPTS.test(script ?? "")) };
}

function checkCommand(command, start) {
  let directory = start;
  for (const words of simpleCommands(command)) {
    const name = basename(words[0]);
    if (name === "cd") directory = resolve(directory, words[1] ?? "");
    if (name !== "git" && name !== "npm") continue;
    const { target, changes, deploysMain } = (name === "git" ? gitCall : npmCall)(words, directory);
    if (deploysMain) return { ask: "This updates the main checkout and restarts its server on port 3000." };
    const checkout = changes ? permanentCheckout(target) : null;
    if (checkout) return { deny: `"${words.join(" ")}" would change the permanent checkout of ${checkout.name}.` };
  }
  return null;
}

const { tool_input: input = {}, cwd = process.cwd() } = JSON.parse(readFileSync(0, "utf8"));
const path = input.file_path ?? input.notebook_path;
const result = path ? checkEdit(resolve(cwd, path)) : checkCommand(input.command ?? "", cwd);
if (result) {
  const permissionDecision = result.deny ? "deny" : "ask";
  const permissionDecisionReason = result.deny ? `${result.deny} ${HELP}` : result.ask;
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision, permissionDecisionReason } }));
}
