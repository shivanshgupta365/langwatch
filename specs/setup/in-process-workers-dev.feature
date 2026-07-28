Feature: In-process workers for local development
  As a developer running LangWatch locally
  I want the option to host the background worker stack inside the app process
  So that I can run one process instead of two without giving up background jobs

  # Default for plain `pnpm dev` is SINGLE PROCESS (since the memory-footprint
  # work, specs/setup/memory-footprint.feature): the app hosts the worker stack
  # in-process, saving the second full copy of the server module graph
  # (~500 MB). This matches the haven (`pnpm dev:haven`) default. Opt back into
  # a standalone workers lane with `pnpm dev:workers` (WORKERS_IN_PROCESS=0) for
  # plain dev, or with `haven up +workers` under haven (sticky, ADR-064 — haven
  # no longer reads WORKERS_IN_PROCESS=0 as a selection, it refuses it and names
  # `+workers`). The default only applies when a workers topology was requested
  # at all (START_WORKERS) — `NODE_ENV=development pnpm start` without
  # START_WORKERS still runs web-only. Production is untouched — it always runs
  # web and worker as separate deployments
  # (charts/langwatch/templates/{app,workers}) and never honours the flag.
  #
  # The topology is selected by the WORKERS_IN_PROCESS env flag, read in four
  # places (all gated on NODE_ENV=development):
  #   - scripts/start.sh        — skips the standalone `workers` concurrently
  #                               lane and lets start:app inherit the flag
  #   - scripts/check-ports.sh  — doesn't reserve the worker-metrics port
  #                               (no separate metrics listener in this mode),
  #                               only when NODE_ENV=development too
  #   - src/start.ts            — boots the App with the "all" role and calls
  #                               startWorkers({ shouldStartMetricsServer: false })
  #                               after the server is listening
  #   - tools/thuishaven (haven) — the hostname-routing launcher (`pnpm dev:haven`)
  #                               DEFAULTS to in-process: the sticky selection's
  #                               Workers field is off unless `haven up +workers`
  #                               turned it on (domain.Selection, ADR-064), so the
  #                               plan hosts the workers in the app child. Opt into
  #                               a standalone lane with `haven up +workers`
  #                               (`pnpm dev:workers:haven` wraps it).
  #
  # The "all" role runs the same worker-side wiring as "worker" via
  # `roleRunsWorkers(role)` (src/server/app-layer/config.ts): the GroupQueue
  # consumers, process-manager wake/outbox workers, and the scheduler.
  # `roleRunsWorkers` is bound by src/server/app-layer/__tests__/config.unit.test.ts.

  # --- Default: one process, workers included ---

  @unit
  Scenario: roleRunsWorkers treats worker and all as worker-hosting roles
    Given the ProcessRole values web, worker, migration, and all
    When roleRunsWorkers is evaluated for each
    Then it returns true for "worker" and "all"
    And it returns false for "web", "migration", and undefined

  @unimplemented
  Scenario: local development runs as one process by default
    Given a developer who has not chosen a worker topology
    When they start local development with "pnpm dev"
    Then one Node server process runs, not two
    And background jobs are processed

  @unimplemented
  Scenario: choosing the standalone workers lane
    Given a developer who wants the app and the workers isolated from each other
    When they start local development with "pnpm dev:workers"
    Then the app and the background workers run as separate processes
    And background jobs are processed

  # --- Explicit single-process form (now equivalent to the default) ---

  @unimplemented
  Scenario: asking for the single-process form explicitly
    Given a developer who wants the workers hosted in the app process
    When they start local development with "pnpm dev:single"
    Then one Node server process runs, not two
    And background jobs are processed

  # --- Haven: in-process is the DEFAULT ---

  @unimplemented
  Scenario: haven hosts workers in-process by default
    Given NODE_ENV is "development" and WORKERS_IN_PROCESS is not set
    When I run "pnpm dev:haven"
    Then haven does not add a separate "workers" child
    And the background worker stack starts inside the app process after it is listening
    And the workers keep their "langwatch:workers" logger name, so their lines stay identifiable

  @unimplemented
  Scenario: haven up +workers opts into a separate workers lane
    Given the worktree's sticky selection includes workers
    When I run "haven up" (or "pnpm dev:workers:haven")
    Then haven adds a separate "workers" child running "pnpm run start:workers"
    And the app child boots without hosting workers in-process

  @unimplemented
  Scenario: a worker boot failure in-process does not take down the web server
    Given WORKERS_IN_PROCESS is "1"
    And the worker stack throws during startup (e.g. a background dependency is down)
    When the app boots
    Then the failure is logged
    And the web server keeps serving requests (only background jobs do not run)

  # --- Production safety ---

  @unimplemented
  Scenario: production ignores WORKERS_IN_PROCESS
    Given NODE_ENV is "production" and WORKERS_IN_PROCESS is "1"
    When the app process starts
    Then it does not host workers in-process
    And web and worker continue to run as separate deployments
