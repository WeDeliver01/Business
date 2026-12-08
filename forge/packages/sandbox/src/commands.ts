import { SandboxError } from "./types.js";

/** Read-only inspection commands every sandbox allows. */
export const BUILTIN_ALLOWED = [
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "rg",
  "find",
  "tree",
  "git status",
  "git diff",
  "git log",
  "git show",
  "node --version",
  "npm --version",
  "pnpm --version",
  "python3 --version",
  "go version",
];

const SHELL_META = /[;&|`$<>\\\n]|\$\(/;

/**
 * Commands run with sh -c inside the container, so the allowlist checks the whole string: it must
 * start with an allowed prefix and must not chain or substitute other commands. The container is
 * still the real boundary; this keeps agents to the commands the project declared.
 */
export function assertCommandAllowed(command: string, projectAllowed: string[]): void {
  const cmd = command.trim();
  if (!cmd) throw new SandboxError("command_denied", "Empty command");
  if (cmd.length > 2000) throw new SandboxError("command_denied", "Command too long");
  const allowed = [...BUILTIN_ALLOWED, ...projectAllowed].filter(Boolean);
  const match = allowed.find((p) => cmd === p || cmd.startsWith(`${p} `));
  if (!match)
    throw new SandboxError(
      "command_denied",
      `Command is not on the allowlist: ${cmd.split(/\s+/).slice(0, 3).join(" ")}`,
    );
  // Project commands are trusted as written; anything appended to them must not chain commands.
  const rest = cmd.slice(match.length);
  if (SHELL_META.test(rest))
    throw new SandboxError("command_denied", "Command chaining and substitution are not allowed");
}
