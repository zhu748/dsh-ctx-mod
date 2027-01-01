# v0.0.2 same-version performance audit

These are synthetic data, not production traffic or provider timings. All A/B
runs exercise the actual plugin extracted from the recorded npm tarball and
the actual published DeepSeek Harness ArraySessionData.readEvents implementation
(0.4.1-alpha.2) on Linux. They do **not** start a provider, fetch image bytes, run
the GUI, or write real user data. The source-tree digest covers every JS file
under src; the package digest includes docs and packaging. Baseline is byte-for-
byte the previously delivered v0.0.2 tarball, SHA-256
`e7ed8afdecf2c06dac69c9dfa89d7b20fb44e85af8a86a8fd46d8e82cea57e9d`.
Candidate entries identify the exact development snapshot tested, not an
unqualified promise about a different binary.

- **images**: 8,192 events (user, assistant, native tool call, native tool
  result), 16 image references in each eligible event, 98,304 occurrences.
  The v3 migration on this profile actually builds its independent source
  archive using previous v0.0.1 JS commit `8cdb9d6`; cancellation is requested
  on the first source read starting at or beyond #1024. Both the committed
  prefix and final page/total are asserted. Archive footprint is allocated
  SQLite pages, not source-asset bytes.
- **large**: 12 events, with 8.4 million UTF-16 units in one assistant message
  plus its image ref. Exercises a full source get, an independent pre-delivery
  witness recheck, and hit/miss substring search through the large field.
- **sparse-million**: 1,000,000 events; the first four in each 64-event group
  are user, assistant, call, result. The remainder are step markers. The
  history includes 46,875 image occurrences, **not** one million images.
  Its timed image backfill is a controlled image-schema downgrade, not a
  complete historic DB. DeepSeek's in-memory event array itself consumes RAM.
- **original-core**: pure upstream TypeScript `renderDecisions` at
  `46128c34c31caf3a52fc49cc1cd8499ed7db3f56` vs DSH-published and DSH-candidate
  ports. The newest source survives on all three. The prior DSH version already
  optimized this helper; its speed relative to the original is **not** a new
  audit optimization or an end-to-end host comparison.

## Reproduce

Node 24.22.3+ from the supported release lines, a private scratch directory
with sufficient free space, an extracted plugin tgz, and a local app fixture
that has installed `@deepseek-ai/dsh-session-data@0.4.1-alpha.2` are required
for the official-host-slice measurement. Run from this repository:

```sh
node test/performance/image-audit.mjs --target /path/to/extracted-package \
  --package /path/to/dsh-ctx-mod-0.0.2.tgz --root /path/to/scratch \
  --host-app /path/to/host-fixture --profile images \
  --legacy-target /path/to/checked-out-v0.0.1 --json /path/to/images.json
node test/performance/original-core.mjs /path/to/original/ctx-mod \
  /path/to/extracted-previous /path/to/extracted-candidate
```

Omit `--legacy-target` to run only an image-schema simulation, and select
`--profile sparse-million` or `--profile large-event` for the other workloads.
Do not query the SQLite benchmark DB concurrently (especially a full dbstat
scan): rollback-journal reads can deliberately trigger the bounded busy policy.
The runner cleans each of its private temp directories on exit.

Wall times are per operation, not per event; a page-burst gap covers its whole
consecutive microtask burst. Heartbeat sampling is at 10ms. CPU/load/scheduler
noise was significant on this shared host. A worker can **reduce event-loop
stalls while increasing wall time**; do not use these as throughput guarantees.
The Unicode/forward-source migration does additional work vs old v3→v4.
Peak RSS is for the entire process including DSH's synthetic event array, JS
workers, SQLite, previous phases and V8, not incremental plugin memory.
