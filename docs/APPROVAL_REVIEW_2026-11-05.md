# Request review — 5 November 2026

The retained local journal was inspected as data, without replaying commands, changing approval rules, modifying user repositories, or clearing history. Private paths, command text, identifiers, inputs and credentials are excluded here. The review covers metadata from all 142 retained requests and examines the nine requests after the 0.5.1 release in detail.

## Evidence

The journal contained 108 successful, 20 failed, 10 cancelled, one outcome-unknown, one blocked, one needing review and one prepared request. One connection contained exactly 100 requests, only one unfinished; another contained 42, all settled. This confirms that the historical cap, not 100 simultaneous approvals, caused the reported blocker.

The nine newer requests include five successful and four failed processes. All four failures retained local before/after observations and exit code 1 without a timeout. Two kept the same starting HEAD and 284 raw index-diff entries. Two rebase failures changed HEAD and index state; their after-state was detached. A failure therefore cannot be represented as no changes or as an automatic rollback. The byte counts/digests prove diagnostics were captured, but cannot reveal their content after session output is gone. This review cannot establish which individual inner command failed or the exact Git diagnostic from those digests alone.

Across those nine previews, 57 of 89 detail entries were generic. All seven commit cards and all four staging cards lacked projected file membership; all seven commit cards lacked a source branch. Six of nine push cards lacked a resolved source branch. Three of four PR-create cards and all three PR-edit cards lacked a rendered body. Literal command targets and explanations do not resolve these missing facts. The starting index observation remains separate from eventual commit selection, especially for temporary indexes, alternate working directories, scripts and earlier staging operations.

## Changes implemented

### History capacity and automatic archival

Only unfinished requests consume the 100-request per-connection capacity. Keep the 100 most recent settled requests in the main journal and move older settled records into private, content-addressed archive files. Preserve the full request, approval, events, exact command/input and result under its original identity. All unfinished states stay in the main journal irrespective of age.

Archive files are written and synced before the main journal atomically references them. Unreferenced archive cleanup runs only after that journal commit. A failed save retains the previous referenced history; a rejected proposal is removed from memory rather than silently consuming capacity. Missing, linked, malformed or hash-mismatched archive records fail visibly instead of being silently skipped. Journal schema 4 prevents old app versions from loading only the hot portion and overwriting archived history.

Activity includes archives with a quiet Archived label. Selection, export, owned MCP get/wait, and exact idempotency replay use the original record. Archives confer no authority and never re-execute a completed command. The optional native Clear activity action covers both recent and archived settled records, protects unfinished requests, and remains unavailable to MCP. Cleanup is best-effort; unreferenced files left by an interruption or failed removal are retried on a later successful save.

The native list response now constructs lightweight summaries rather than serializing every preview and raw command/input before discarding them. Selected requests retain their full details. Archives reduce repeated full-journal writes, but are not compression or deletion: retained history still consumes disk and is currently loaded into memory at startup.

### Rebase/conflict observations

Fixed read-only Git-directory resolution and operation-marker inspection identify a rebase, merge, cherry-pick or revert in progress, with explicit unknown state when inspection fails. The existing raw index diff identifies unmerged paths. The UI separates those paths from staged resolutions and shows operation and conflict counts before/after the whole command. A detached HEAD alone does not imply failure; a detected rebase and unresolved paths provide additional context. No original branch is invented from the detached state.

Historical observations without operation metadata say Not recorded. Their stored unmerged entries can be displayed separately without querying today's repository. Neither operation markers nor before/after differences prove which inner command ran or caused every observed change.

## Remaining gaps, in priority order

| Priority | Gap | Required follow-up |
| --- | --- | --- |
| High | Generic guards and setup still discard known context before later cards | Track source spans and repository/index context conservatively; preserve independently established facts through harmless checks without evaluating shell expressions |
| High | Starting index evidence is not commit membership | Resolve known temporary-index and working-directory overrides separately; bind each known selection and show unresolved membership honestly |
| High | PR bodies and destinations remain absent in mixed workflows | Resolve literal body files and input ownership in the correct context, with content binding and explicit unknowns for generated or ambiguous inputs |
| High | Failed chains lack durable actionable diagnostics | Offer explicit output-retention controls and structured local operation/conflict summaries; never derive inner-step success from the outer exit code or infer diagnostics from digests |
| High | Whole-chain outcomes lack durable verified remote resources | Add bounded read-only checks for known PR URLs, published refs, release state and merge state; distinguish scheduling auto-merge from completion |
| Medium | Large observations can overwhelm preview and transport budgets | Test result size with large indexes, paginate inspectable metadata, and preserve verified IDs/content digests even when presentation is bounded |
| High | Repeated observation and archive work can increase latency under load and as history grows | A heavily parallel fixture run exceeded an existing two-second end-to-end timeout assertion; its isolated recheck passed. Measure command runtime separately from before/after inspection and cold-start/polling latency; progress toward lazy archive lookup and paginated Activity without dropping idempotency or ownership checks |

An evidence-backed starting snapshot improves review but does not provide complete static semantics for arbitrary shell. Whole-command native approval remains the only execution scope. Supporting scripts, hooks, shell flow and concurrent activity must remain explicit limits.

## Validation

Disposable fixture tests cover crossing the old cap with settled history, the separate live-request cap, archive restore and migration, original-ID get/wait/export, idempotency mismatch, no approval replay, permissions, corruption, failed writes and transactional clearing. A real conflicting rebase is reproduced only in an isolated local fixture; observation preserves its index bytes. UI tests check archive visibility, conflict/staging separation, legacy metadata and unknown inspection results. No historical command is executed against a user repository.

## Follow-up: preserve evidence through guards

A later snapshot of the latest 12 requests (including the release request) contained nine commit cards with no file membership, six staging cards without projected files, and five PR-create cards with four missing bodies. This is coverage metadata, not proof that those operations failed. A local fixture reproduced the core problem: a read-only branch guard erased a staged file and blocked a later relative PR-body snapshot.

Existing branch, index, staging and remote-name evidence adapters now share the fixed read-only runner: bounded time/output, optional locks and fsmonitor disabled, no implicit transport/lazy fetch, and explicit external-diff/text-conversion suppression for diff reads. The proposed guard itself is never executed.

Shell analysis now distinguishes recognized checks from opaque expressions using typed fragments. A bounded set of literal `test` predicates with known read-only Git substitutions, and `set -e/-u`, does not invalidate branch/index evidence. Diff checks require explicit external-diff and text-conversion suppression to qualify: Git's [diff documentation](https://git-scm.com/docs/git-diff) explains why `--quiet` alone is insufficient to rule out helpers. Predicates are never evaluated during preview and remain execution conditions. Arbitrary substitutions, environment assignments, control-flow changes, wrappers and redirects remain conservative barriers.

An absolute or explicit dot-relative directory change can preserve the snapshot only when it independently resolves to the starting repository and there is no earlier tainted context. Plain relative names remain unresolved because CDPATH can redirect them. It does not restore facts lost after an arbitrary script. Supplied PR stdin is attributable when the only other fragments are recognized non-consuming guards; pipes, redirects, other commands and multiple PR consumers remain unresolved. Commit cards display a known source branch, and unresolved fields explain the missing evidence rather than repeating “Not determined before execution.” Historical records remain unchanged.

### Reliable enrichment beyond this increment

Use one evidence resolver per operation, anchored to the exact command span and repository/index context. Each field needs a value, provenance (observed, literal, projected or unresolved), dependencies, observation time and a specific unresolved reason. Restricted literal-variable/file-source analysis must never become general shell evaluation. AI-declared intended targets can guide inspection but remain untrusted claims until independently matched to the exact command.

Next, independently resolve known alternate indexes and repository contexts, effective push configuration, GitHub default branches/resources and generated body-file sources. Invalidate only the facts affected by a recognized operation; keep opaque barriers when effects are not bounded. Bind inspected file/ref/config dependencies for revalidation. Preserve whole unchanged-command approval and verify known local/remote outcomes separately afterward. No static resolver can prove all effects of arbitrary scripts, hooks, aliases, dynamic evaluation or concurrency.
