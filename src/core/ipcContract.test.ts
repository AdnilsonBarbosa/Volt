/**
 * Guards the Tauri IPC surface.
 *
 * `invoke` is stringly typed: a renamed command or argument compiles on both
 * sides and only fails at runtime. This reads the Rust sources and checks that
 * every call in `storage.ts` and `api.ts` still lines up.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(__dirname, "../..");

const read = (relative: string) => readFileSync(resolve(root, relative), "utf8");

const RUST_SOURCES = [
  "src-tauri/src/commands.rs",
  "src-tauri/src/lib.rs",
];

const TS_SOURCES = [
  "src/core/storage.ts",
  "src/core/api.ts",
  "src/core/network.ts",
  "src/core/git.ts",
];

interface RustCommand {
  name: string;
  params: Set<string>;
}

const snakeToCamel = (value: string) =>
  value.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());

/** Splits on commas that are not inside generics — `State<'_, Db>` is one param. */
function splitParams(raw: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";

  for (const char of raw) {
    if (char === "<" || char === "(") depth += 1;
    if (char === ">" || char === ")") depth -= 1;

    if (char === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current);

  return parts.map((p) => p.trim()).filter((p) => p !== "");
}

/**
 * Finds `#[tauri::command]`-annotated functions and their argument names.
 *
 * Attributes between the marker and the `fn` are skipped rather than treated
 * as the end of the match: a command that gains an `#[allow(…)]` would
 * otherwise vanish from this parser, and a parser that quietly stops seeing a
 * command reports the contract as intact when it has stopped checking it.
 */
function parseRustCommands(): Map<string, RustCommand> {
  const commands = new Map<string, RustCommand>();

  for (const file of RUST_SOURCES) {
    const source = read(file);
    const pattern =
      /#\[tauri::command\]\s*(?:#\[[^\]]*\]\s*)*(?:pub\s+)?(?:async\s+)?fn\s+(\w+)\s*\(([^)]*)\)/g;

    for (const match of source.matchAll(pattern)) {
      const [, name, rawParams] = match;
      const params = new Set<string>();

      for (const part of splitParams(rawParams)) {
        const [paramName, ...typeParts] = part.split(":");
        const type = typeParts.join(":");
        // Injected by Tauri, never sent by the caller. `AppHandle` and the
        // window types are supplied the same way `State` is, and a parser that
        // does not know that reports them as arguments nobody passes.
        if (/\b(State|AppHandle|Window|WebviewWindow)\b/.test(type)) continue;
        // `mut config: T` is one parameter named `config`. Without this the
        // binding mode becomes part of the name and the argument is reported
        // as missing on one side and unexpected on the other.
        const name = paramName.trim().replace(/^mut\s+/, "");
        params.add(snakeToCamel(name));
      }

      commands.set(name, { name, params });
    }
  }

  return commands;
}

/** Finds `invoke<T>("name", { args })` calls and the object keys passed. */
function parseInvocations(): { command: string; args: string[]; file: string }[] {
  const calls: { command: string; args: string[]; file: string }[] = [];

  for (const file of TS_SOURCES) {
    const source = read(file);
    const pattern = /invoke<[^>]*>\(\s*"(\w+)"\s*(?:,\s*\{([^}]*)\})?\s*\)/g;

    for (const match of source.matchAll(pattern)) {
      const [, command, rawArgs] = match;
      const args = (rawArgs ?? "")
        // A comment between the keys is not a key. Without this, explaining an
        // argument in place breaks the contract check, and the obvious way to
        // make it pass again is to delete the explanation.
        .replace(/\/\/[^\n]*/g, "")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .split(",")
        .map((part) => part.split(":")[0].trim())
        .filter((name) => name !== "");
      calls.push({ command, args, file });
    }
  }

  return calls;
}

/** The names listed in `generate_handler![…]`, without their module path. */
function parseHandlerNames(): string[] {
  const lib = read("src-tauri/src/lib.rs");
  const start = lib.indexOf("generate_handler!");
  const block = lib.slice(start, lib.indexOf("]", start));
  return [...block.matchAll(/(?:\w+::)*(\w+)\s*,/g)].map((match) => match[1]);
}

const rustCommands = parseRustCommands();
const invocations = parseInvocations();
const handlerNames = parseHandlerNames();

describe("IPC contract", () => {
  it("finds commands on both sides", () => {
    // A parser that silently matches nothing would make every test below pass.
    expect(rustCommands.size).toBeGreaterThan(20);
    expect(invocations.length).toBeGreaterThan(20);
  });

  it("parses every command the handler registers", () => {
    // The other direction of the last test, and the one that matters more: a
    // command the parser cannot see is a command none of these checks cover,
    // and nothing else would say so.
    const unparsed = handlerNames.filter((name) => !rustCommands.has(name));
    expect(unparsed).toEqual([]);
  });

  it("only calls commands that exist in Rust", () => {
    const missing = invocations
      .filter((call) => !rustCommands.has(call.command))
      .map((call) => `${call.command} (${call.file})`);

    expect(missing).toEqual([]);
  });

  it("passes argument names the Rust side declares", () => {
    const mismatches: string[] = [];

    for (const call of invocations) {
      const command = rustCommands.get(call.command);
      if (!command) continue;

      for (const arg of call.args) {
        if (!command.params.has(arg)) {
          mismatches.push(`${call.command}: "${arg}" is not a parameter of the Rust command`);
        }
      }
    }

    expect(mismatches).toEqual([]);
  });

  it("supplies every argument the Rust side requires", () => {
    const missing: string[] = [];

    for (const call of invocations) {
      const command = rustCommands.get(call.command);
      if (!command) continue;

      for (const param of command.params) {
        if (!call.args.includes(param)) {
          missing.push(`${call.command}: "${param}" is never sent`);
        }
      }
    }

    expect(missing).toEqual([]);
  });

  it("registers every command in the invoke handler", () => {
    const lib = read("src-tauri/src/lib.rs");
    const handler = lib.slice(lib.indexOf("generate_handler!"));

    const unregistered = [...rustCommands.keys()].filter(
      (name) => !new RegExp(`\\b${name}\\b`).test(handler),
    );

    expect(unregistered).toEqual([]);
  });
});
