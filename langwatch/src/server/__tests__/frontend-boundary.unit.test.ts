/**
 * @vitest-environment node
 *
 * @see specs/setup/memory-footprint.feature — "Server code cannot reach
 * browser-only UI, even transitively"
 *
 * An architectural guard, not a snapshot. It walks the real import graph the
 * way Node does and fails with the offending chain.
 *
 * It has to be transitive, because the leak it prevents was invisible to a
 * direct-import check: `routes/evaluations-legacy.ts` imported one display-name
 * constant from a React component, and that single hop pulled Chakra UI, Ark
 * UI, Emotion, react-dom and react-router — ~1,320 modules of browser-only code
 * — into the API, worker, and ingestion processes alike.
 *
 * Only *value* imports are followed: `import type` is erased at compile time
 * and cannot pull a module at runtime, so a server file may freely name a
 * component's types.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
/** `langwatch/` — parent of `src/`, and of the `ee/` and `packages/` trees. */
const APP_ROOT = path.resolve(SRC, "..");
/** Repo root — the other place workspace packages live (`../packages/*`). */
const REPO_ROOT = path.resolve(APP_ROOT, "..");

/**
 * Packages that only make sense in a browser. Prefix-matched on the specifier.
 *
 * The OpenTelemetry entries are deliberately narrow. Most of `@opentelemetry/*`
 * is isomorphic and the server legitimately depends on it (`api`, `core`,
 * `resources`, `sdk-trace-base`, `semantic-conventions`, the OTLP exporters);
 * only these three are browser-bound — a `WebTracerProvider`, and
 * instrumentation for the DOM and `window.fetch`. Banning the scope wholesale
 * would make this guard unusable; leaving the scope out entirely is what let
 * the `@langwatch/react-rum` barrel reach three backend files unnoticed.
 */
const BROWSER_ONLY = [
  "react",
  "react-dom",
  "react-router",
  "react-feather",
  "lucide-react",
  "framer-motion",
  "@chakra-ui",
  "@ark-ui",
  "@emotion",
  "@zag-js",
  "@opentelemetry/sdk-trace-web",
  "@opentelemetry/instrumentation-document-load",
  "@opentelemetry/instrumentation-fetch",
];

/**
 * Server-rendered email templates are React by design (react-email renders them
 * to HTML at send time), so React is legitimate there and nowhere else. They are
 * allowed *terminals*: the walk stops on entry, so a service that sends mail is
 * not reported for the React its templates legitimately use.
 */
const ALLOWED_PREFIXES = ["server/mailer/"];

const isAllowedTerminal = (file: string) =>
  ALLOWED_PREFIXES.some((p) => rel(file).startsWith(p));

/** Backend trees: nothing under these may reach a browser-only package. */
const BACKEND_TREES = [
  "server",
  path.join("app", "api"),
  path.join("pages", "api"),
  "mcp",
  "tasks",
];

/**
 * The process entrypoints. They are single files rather than trees, and they
 * matter more than anything under them: whatever they reach is, by definition,
 * resident in a running backend process. `server.mts` also proves why
 * `isSource` has to accept `.mts` — the boot file of the API process is not a
 * `.ts` file at all.
 */
const BACKEND_ENTRYPOINTS = ["server.mts", "start.ts", "workers.ts"];

const rel = (file: string) => path.relative(SRC, file).split(path.sep).join("/");

const isSource = (f: string) =>
  /\.(?:mts|cts|tsx?)$/.test(f) &&
  !/\.d\.(?:mts|cts|ts)$/.test(f) &&
  !/\.(test|spec)\.(?:mts|cts|tsx?)$/.test(f) &&
  !f.includes(`${path.sep}__tests__${path.sep}`) &&
  !f.includes(`${path.sep}__mocks__${path.sep}`);

const walk = (dir: string, out: string[] = []): string[] => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (isSource(full)) out.push(full);
  }
  return out;
};

const contents = new Map<string, string>();
const read = (file: string): string => {
  let c = contents.get(file);
  if (c === undefined) {
    c = fs.readFileSync(file, "utf8");
    contents.set(file, c);
  }
  return c;
};

/**
 * Specifiers this file imports for their *runtime value*. `import type {...}`
 * and `export type {...}` are skipped; inline `{ type A, b }` still counts,
 * because `b` is a value.
 */
const valueImportsOf = (file: string): string[] => {
  const source = read(file);
  const specs: string[] = [];

  // Side-effect imports: `import "x"`.
  for (const [, spec] of source.matchAll(
    /(?:^|\n)\s*import\s+["']([^"']+)["']/g,
  )) {
    if (spec) specs.push(spec);
  }
  // Bound imports/re-exports: `import ... from "x"` / `export ... from "x"`.
  for (const [, clause, spec] of source.matchAll(
    /(?:^|\n)\s*(?:import|export)\s+([^;'"]*?)\s*from\s*["']([^"']+)["']/g,
  )) {
    if (!spec) continue;
    if (clause && /^type\s/.test(clause.trim())) continue; // erased at compile time
    specs.push(spec);
  }
  return specs;
};

const CANDIDATE_SUFFIXES = [
  "",
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  "/index.ts",
  "/index.tsx",
];

const fileAt = (base: string): string | null => {
  // ESM-style ".js" specifiers point at TypeScript sources on disk.
  const withoutJs = base.replace(/\.js$/, "");
  for (const candidate of [base, withoutJs]) {
    for (const suffix of CANDIDATE_SUFFIXES) {
      const full = candidate + suffix;
      if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
    }
  }
  return null;
};

/** tsconfig `paths` / vite `resolve.alias`, which the walk must mirror. */
const PATH_ALIASES: [prefix: string, target: string][] = [
  ["~/", SRC],
  ["@app/", path.join(SRC, "server", "app-layer")],
  ["@ee/", path.join(APP_ROOT, "ee")],
];

/**
 * A workspace package (`@langwatch/*`) resolved through its own `exports` map.
 *
 * Honouring `exports` is the point, not pedantry: a package's barrel and its
 * leaf modules are different reachability stories. `@langwatch/react-rum`
 * re-exports `startBrowserTracing` (→ `@opentelemetry/sdk-trace-web`) from its
 * root, while `@langwatch/react-rum/constants` is plain strings and numbers.
 * Resolving every subpath to the barrel would report the safe import as a leak;
 * ignoring workspace packages entirely — as this guard first did — let a real
 * one through.
 */
const resolveWorkspacePackage = (spec: string): string | null => {
  if (!spec.startsWith("@langwatch/")) return null;
  const [scope, name, ...rest] = spec.split("/");
  if (!name) return null;
  const subpath = rest.length > 0 ? `./${rest.join("/")}` : ".";

  for (const root of [APP_ROOT, REPO_ROOT]) {
    const pkgDir = path.join(root, "packages", name);
    const manifest = path.join(pkgDir, "package.json");
    if (!fs.existsSync(manifest)) continue;

    const pkg = JSON.parse(read(manifest)) as {
      main?: string;
      exports?: Record<string, unknown>;
    };
    const entry = pkg.exports?.[subpath] ?? (subpath === "." ? pkg.main : null);
    // Conditional exports ({ import, default, ... }) resolve to their default.
    const target =
      typeof entry === "string"
        ? entry
        : typeof (entry as { default?: string } | null)?.default === "string"
          ? (entry as { default: string }).default
          : null;
    if (!target) continue;

    const resolved = fileAt(path.resolve(pkgDir, target));
    if (resolved) return resolved;
  }
  void scope;
  return null;
};

/** Resolve an app-internal specifier to a file, or null if it is a package. */
const resolveAppImport = (spec: string, fromFile: string): string | null => {
  for (const [prefix, target] of PATH_ALIASES) {
    if (spec.startsWith(prefix)) {
      return fileAt(path.join(target, spec.slice(prefix.length)));
    }
  }
  if (spec.startsWith(".")) {
    return fileAt(path.resolve(path.dirname(fromFile), spec));
  }
  // Workspace packages are source-linked, so their graph is ours to walk.
  return resolveWorkspacePackage(spec);
};

const bannedPackage = (spec: string): string | null =>
  BROWSER_ONLY.find((p) => spec === p || spec.startsWith(`${p}/`)) ?? null;

const memo = new Map<string, string[] | null>();

/**
 * A chain from `file` to a browser-only package, or null if it cannot reach one.
 *
 * `cycles.hit` tracks whether the answer depended on cutting an import cycle —
 * and this codebase has them (see ADR-058 on `app-layer` ↔ `event-sourcing`). A
 * "cannot reach" computed under a cut cycle may be incomplete, so it is not
 * cached; caching it could hide a real leak behind a cycle. Found chains are
 * always sound, so those cache unconditionally.
 */
const chainToBrowserUi = (
  file: string,
  stack = new Set<string>(),
  cycles = { hit: false },
): string[] | null => {
  const cached = memo.get(file);
  if (cached !== undefined) return cached;
  if (stack.has(file)) {
    cycles.hit = true;
    return null;
  }

  stack.add(file);
  const childCycles = { hit: false };
  let result: string[] | null = null;
  for (const spec of valueImportsOf(file)) {
    const banned = bannedPackage(spec);
    if (banned) {
      result = [rel(file), banned];
      break;
    }
    const target = resolveAppImport(spec, file);
    if (!target || isAllowedTerminal(target)) continue;
    const downstream = chainToBrowserUi(target, stack, childCycles);
    if (downstream) {
      result = [rel(file), ...downstream];
      break;
    }
  }
  stack.delete(file);

  if (result !== null || !childCycles.hit) memo.set(file, result);
  else cycles.hit = true; // inconclusive here, so it is inconclusive for our caller too

  return result;
};

const backendFiles = [
  ...BACKEND_TREES.flatMap((tree) => {
    const dir = path.join(SRC, tree);
    return fs.existsSync(dir) ? walk(dir) : [];
  }),
  ...BACKEND_ENTRYPOINTS.map((f) => path.join(SRC, f)).filter((f) =>
    fs.existsSync(f),
  ),
];

describe("browser-only UI never reaches the backend", () => {
  describe("given the import graph rooted at every backend source file", () => {
    /** @scenario "Server code cannot reach browser-only UI, even transitively" */
    it("finds no chain from server code into a browser-only package", () => {
      const violations = backendFiles
        .filter((f) => !isAllowedTerminal(f))
        .map((f) => chainToBrowserUi(f))
        .filter((chain): chain is string[] => chain !== null)
        .map((chain) => chain.join("\n     -> "));

      expect(violations).toEqual([]);
    });
  });

  // Without this, a regex that silently stopped matching would make the guard
  // above pass vacuously.
  describe("given a component that genuinely renders Chakra", () => {
    it("still reports a chain, proving the walker resolves imports", () => {
      const component = path.join(SRC, "components/checks/EvaluatorSelection.tsx");
      expect(fs.existsSync(component)).toBe(true);

      expect(chainToBrowserUi(component)).not.toBeNull();
    });
  });

  describe("given a type-only import of a component", () => {
    it("does not count it, because types are erased", () => {
      const specs = valueImportsOf(
        path.join(SRC, "server/traces/types.ts"),
      );

      expect(specs).not.toContain("~/components/messages/MessageCard");
    });
  });

  // Workspace packages were invisible to the walk until `@langwatch/react-rum`
  // was found reaching three backend files. These two cases pin both halves of
  // the resolution: the barrel must still look dangerous, and the leaf must
  // still look safe. If the first stopped failing, the guard would be blind
  // again; if the second started failing, every safe import would be a false
  // positive and the guard would be ignored.
  describe("given a workspace package whose barrel re-exports browser tracing", () => {
    it("reports a chain through the barrel", () => {
      const barrel = resolveAppImport("@langwatch/react-rum", SRC);

      expect(barrel).not.toBeNull();
      expect(chainToBrowserUi(barrel!)).not.toBeNull();
    });

    it("reports none through its framework-free constants subpath", () => {
      const constants = resolveAppImport("@langwatch/react-rum/constants", SRC);

      expect(constants).not.toBeNull();
      expect(chainToBrowserUi(constants!)).toBeNull();
    });
  });

  describe("given the @ee path alias", () => {
    it("resolves to a real file, so the ee tree is actually walked", () => {
      const resolved = resolveAppImport(
        "@ee/governance/services/gatewayUrl",
        SRC,
      );

      expect(resolved).not.toBeNull();
      expect(fs.existsSync(resolved!)).toBe(true);
    });
  });
});
