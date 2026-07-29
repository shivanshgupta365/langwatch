/**
 * server.mts loads .env with `override: true` so pinned values beat whatever
 * start.sh exported — but NODE_ENV is a runtime MODE, not configuration. A
 * `NODE_ENV="development"` line in a dev machine's .env would silently
 * de-productionize `pnpm start` (API port moves to PORT+1000, no CSP, no
 * static serving) while the process composition stays prod. Restore the
 * process-level value after dotenv runs and say so once.
 *
 * @see specs/setup/memory-footprint.feature — "pnpm start stays in production
 * mode on a machine with a dev .env"
 */
export function keepProcessNodeEnv({
  valueBeforeDotenv,
  warn = (message) => console.warn(message),
}: {
  valueBeforeDotenv: string | undefined;
  warn?: (message: string) => void;
}): void {
  if (process.env.NODE_ENV === valueBeforeDotenv) return;

  // Nothing to protect. The process declared no mode of its own, so .env is the
  // only thing that named one, and there is no production boot here to
  // de-productionize. Deleting it would leave NODE_ENV unset — which
  // env-create.mjs rejects outright, since it validates NODE_ENV as a required
  // z.enum. `pnpm start:app` (plain `tsx src/server.mts`, no start.sh to
  // default the variable) would then die with "NODE_ENV: Required" rather than
  // boot. A guard against silent de-productionizing must not become the reason
  // the process cannot start at all.
  if (valueBeforeDotenv === undefined) return;

  warn(
    `[langwatch] ignoring NODE_ENV="${process.env.NODE_ENV}" from .env — ` +
      `keeping "${valueBeforeDotenv}" from the environment. ` +
      `NODE_ENV is a runtime mode; remove it from .env.`,
  );
  process.env.NODE_ENV = valueBeforeDotenv;
}
