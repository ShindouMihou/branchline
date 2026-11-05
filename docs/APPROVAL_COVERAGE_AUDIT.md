# Approval evidence and coverage audit

Audited 4 November 2026 against the 0.5.0 source baseline and the locally retained journal. Historical commands were inspected as data, never replayed. Private commands, descriptions, paths, input and credentials are excluded from this document. A local, permission-restricted inventory accounts for every retained request using IDs, hashes, card coverage and result metadata; lexical syntax indicators in that inventory are candidates, not an execution trace.

## Scope and measured gaps

The journal contained 131 requests, 119 with an approval record. All 131 used the shell execution entry point. Retained statuses: 101 succeeded, 16 failed, 10 cancelled, one outcome unknown, one blocked, one needing review, and one prepared request.

The current-version comparison includes the 77 approved requests created after the 0.5.0 release request: 71 succeeded and six failed. Seven used a user-enabled broad session rule. Older records are retained as historical compatibility cases; their preview coverage is not attributed to the current parser.

| Current-version evidence | Observed |
| --- | --- |
| Commit cards without file membership | 35 / 49 |
| Commit cards containing a source branch | 15 / 49; the commit UI did not display this field |
| Staging cards without file membership | 26 / 37 |
| Push cards with literal target mappings | 51 / 54 |
| PR creation cards without a body | 9 / 19: eight file inputs and one stdin input |
| PR creation cards without an explicit repository | 5 / 19 |
| Approved requests with only generic detail cards | 12 / 77 |
| Different working directories represented | 10; repository basenames do not uniquely identify worktrees |
| Recorded local result observations | 0 / 77 before this change; results retained process outcomes and output digests |

All 12 literal directory-change cards in this current-version sample selected the request's existing starting repository, yet context-sensitive branch/file previews were discarded. One explicit commit-ID push was flagged as a branch-name mismatch. Generic-only current requests include PR merges and CI-check/merge workflows, release publication edits, GitHub API operations, and a secret update. A generic card means a preview gap, not proof of execution failure.

Across all retained descriptions, ten titles exceeded 120 characters and two exceeded 180. Five descriptions matched lexical phrases asserting earlier user consent; these require human interpretation, not an automatic accusation of misconduct. The improvement is to explain purpose and consequences without treating conversational consent as native authorization.

## What the permission gate can establish

The exact submitted command/input digest, requesting connection, native authorization, process outcome and local activity record are separate facts. Whole-command approval must remain indivisible. Manual review remains the default, and the existing session-rule limits continue to apply.

Universal semantic guarantees for arbitrary shell commands are unavailable. Shell expansion, aliases, scripts, hooks, remote helpers, server behavior and concurrent changes can introduce effects that are not statically knowable. Branchline's Git/GitHub scope guidance is not an operating-system sandbox. Binding `/bin/sh` does not transitively bind every executable or resource it may use.

The baseline raw-command preview had no HEAD revision, staged-content token or patch in its top-level fields. Revalidation compared known preview fields, but unchanged filenames did not bind their index blob contents. The direct shell manifest bound the starting directory identity and shell executable, not arbitrary nested commands, remote URLs or all later files.

A reliable product should state narrower evidence-backed assurances:

1. No proposed command runs before native or matching native-policy authorization.
2. Approval binds the entire unchanged command and supplied input.
3. Local observations identify the state actually read, including incomplete or unavailable results.
4. Recognized targets and consequences remain distinct from unresolved runtime behavior.
5. A process exit code is not proof that every intended Git/GitHub operation occurred.
6. Historical records are not silently reconstructed using today's repository state.

## Implemented in this change

### Independent read-only local observation

Fixed local Git queries collect branch, HEAD, and raw staged-file metadata including blob IDs and file modes. They do not evaluate the proposal, run a shell preview, stage files, refresh the index, or intentionally contact a remote. Optional locks, lazy fetching, transport protocols, fsmonitor, external diff and text conversion are disabled for these observations. Each query has a three-second deadline and a two-MiB output limit. Two passes detect changing observations; inconsistent or unavailable state is marked rather than represented as a verified empty index. These are bounded observations, not an atomic filesystem transaction.

The starting observation is attached to new command previews independently of their explanatory cards. Stable captured fields participate in revalidation, so changing staged blob content at an unchanged path now requires another review. This also makes starting HEAD/index drift relevant for requests that previously had only opaque command details. Re-staging identical content or changing only index timestamps does not change the staged raw-data digest.

Commands record local before/after observations with their result, including nonzero exits. The UI separates staged files observed in the starting repository from predicted membership of a later commit. Local observations do not prove remote publication, identify every intermediate step, or establish that this command caused every difference. Missing worktrees and unreadable objects remain explicit unknowns. New metadata contains file paths and object IDs, not blob contents or console output.

Existing activity has no new observations and is not backfilled. New output metadata is additive; process success and `effectsVerified: false` retain their meaning. This starting-repository observation does not inspect every repository named by `cd`, `git -C`, scripts or environment overrides.

### More accurate warnings

Branch mismatch detection uses parsed push mappings rather than interpreting every colon-containing argument as a refspec. Full commit-ID sources, tag mappings and remote URLs no longer masquerade as differently named source branches. Actual differing branch mappings remain highlighted. This is a classification fix, not remote ancestry or server-policy verification.

### Description contract

The bundled skill, managed reminder, MCP initialization instructions, tool schema descriptions and capabilities now distinguish a concise summary, user-goal reason, ordered concrete impact, and decision-relevant unknowns. Guidance covers source versus destination identity, current versus eventual file selection, PR targets, consequential flags, control flow and partial failure. It keeps commands unchanged and makes no new approval authority available to MCP.

Managed skill revision 7 and reminder revision 5 permit existing owned installations to update using the established backup/ownership checks. Customized guides remain protected. Running AI sessions and existing MCP transports must reload their guidance after an updated app is installed.

## Coverage matrix and remaining work

| Family | Evidence/control needed | Current coverage and next work |
| --- | --- | --- |
| Basic stage/commit | Index snapshot, intended selection, final commit/tree | New independent index evidence; projected membership and final commit attribution remain separate work |
| Re-stage same path | Detect changed blob, retain partial staging | New blob-aware revalidation; exact working-file projection still needs content binding |
| Read-only preconditions | Preserve facts through status checks and guards | New observation survives generic cards; field-aware parser context propagation remains needed |
| Literal same-directory `cd` | Canonical context equivalence | Starting snapshot is available; explanatory cards still need equivalent-context recovery |
| Other worktrees, `git -C`, nested repos | Per-operation root/git-dir/common-dir and branch | Starting root only; additional contexts must be independently resolved, never borrowed |
| Detached HEAD and unborn branch | Distinct state, object identity, no invented branch | Covered by new local observation; presentation distinguishes detached HEAD from unresolved HEAD |
| Branch/tag/commit pushes | Ref type, source OID, destination ref and repository | Literal mappings and corrected warnings; remote URL and ancestry observation remain work |
| Force, lease, deletion, mirror | Exact requested operation and impact on each ref | Existing argument warnings; command-specific scope and expected remote OIDs need improvement |
| Implicit push targets | Resolve effective push config and multiple push URLs | Unknowns must stay explicit; do not guess origin/current branch |
| Primary/protected branches | Default branch and protection evidence | Current main/master warnings are heuristic; repository-specific protection evidence remains work |
| PR create/edit | Repository, head/base, title/body, output resource | Literal fields and bounded body inputs; body-file reads after uncertain context remain incomplete |
| Stacked PRs, REST/GraphQL | Operation, repository/resources, variables and base relationships | Mostly generic review; add bounded endpoint/operation adapters without interpreting arbitrary code |
| PR checks/merge | Check gate, merge method, auto-merge scheduling, head OID, deletion | Generic review; needs dedicated cards and read-only result checks |
| Rebase/reset/cherry-pick | Affected ranges, before/after HEAD, conflicts and recovery | Some literal cards plus new local snapshots; no complete per-operation range/conflict report |
| Stash save/apply/pop/drop | Stable stash ID, scope, index preservation, conflicts | Partial cards; exact file scope and stash/recovery observations remain needed |
| Release create/edit/upload | Repository/tag, visibility, assets, hashes, published URL | Create literals partly covered; edit/publication and durable resource outcomes remain incomplete |
| GitHub secrets/security | Setting/resource scope and sensitive-input handling | Generic exact review; summarize names/effects without displaying secret values |
| `&&`, semicolons, `||`, pipelines | Conditions and actual process boundaries | Preserve exact text; overall exit is not inner-step telemetry |
| Redirects, stdin, here-docs | Ownership, destinations, supplied bytes | Exact input preserved; attribution must remain unknown when earlier consumers can alter input |
| Functions, aliases, scripts, substitution | Transitive operations and resource changes | Execution is permitted after whole approval; complete static semantic coverage is not claimed |
| Hooks, helpers, signing, filters | Runtime execution context | Fixed observations suppress inspection helpers; approved command behavior still uses its reviewed account context |
| Binary, rename, symlink, submodule | Modes and object identities without unsafe rendering | Raw staged metadata captures modes/object IDs; rename detection is disabled and may appear as add/delete |
| Concurrent changes | Observation boundaries and content/ref drift | New stable local checks; no atomic lock across preview, approval and command execution |
| Failure/timeout/cancellation | Partial effects, live versus terminal state, retry relationship | Existing process lifecycle plus new local results; structured conflict/resume grouping remains work |
| Restart/export | Durable useful outcomes with explicit retention/privacy | New local metadata retained; console output stays session-only and private |
| Automatic approval | Connection/scope/rule provenance and pause behavior | Existing rules unchanged; evidence collection must not widen a match or authorize a prefix |

## Priority and acceptance criteria

### Next: resource identities and local result reconciliation

Resolve each known local operation's real repository/worktree context, source HEAD/ref type, index selection and configured destination with fixed read-only queries. Add provider-specific read-only checks for known GitHub resources and remote refs, with bounded time, no implicit fetch, explicit offline behavior and sanitized URLs. Persist what was observed and when, without implying causal certainty or uploading credentials.

Acceptance cases include a push from an explicit commit into a differently named branch, multiple push URLs, a detached source, a staged file edited without changing its name, an unborn repository, unmerged index entries, a missing object in a partial clone, and two worktrees with the same basename. Test custom/default branch names and protected destinations separately from main/master heuristics.

### Then: distinguish requested actions from observed outcomes

Assign stable action identities and source spans to recognized shell fragments. Represent conditional execution without splitting or rewriting the approved chain. Capture trustworthy per-operation evidence where possible; otherwise show outcome unconfirmed. For merges, distinguish scheduling auto-merge from observing an actual merge. For failures, display observed local effects and conflicts instead of suggesting a clean rollback.

Acceptance cases include `stage && commit && push`, `commit; push`, an early failure followed by a successful cleanup, a failed rebase with retained stash, output redirection, API errors with an overall zero shell exit, and helper-created effects. No step may receive a completed badge solely from the whole shell's zero exit code.

### UI and user control

Use a concise app-generated operation title with the AI's purpose secondary. Keep repository/worktree, source, destination and known counts visible above logs. Provide inspectable files and immutable blob references, observed/planned/unresolved field provenance, and a readable before/after receipt. Collapse completed console output. Add activity filters for worktree, branch, resource, operation, result and approval authority; relate retries without silently authorizing them.

All approval actions continue to apply to the whole exact request. Evidence quality, explanations and UI detail do not authorize a subset, relax a rule, or guarantee arbitrary script behavior.

## Validation boundaries

Native fixture tests cover read-only index preservation, binary-safe NUL-separated paths including tabs, unborn/detached HEAD, blob drift at the same path, unavailable repositories, suppressed inspection helpers, preview non-execution, stale approval, and partial local effects after failure. UI tests cover safe rendering, unknown metadata and honest before/after labels. Existing permission, lifecycle, installer and protocol tests remain relevant.

The 131-record inventory is exhaustive for retained metadata. It is not a semantic proof of every historical shell statement; some records predate current previews and console output is deliberately not persisted. Re-run historical command shapes only as sanitized synthetic fixtures, never by executing the original recorded commands or using real credentials/remotes.

Git behavior references: [Git options and environment](https://git-scm.com/docs/git), [raw diff format and NUL-separated paths](https://git-scm.com/docs/git-diff).

Follow-up: [5 November request review and archival changes](APPROVAL_REVIEW_2026-11-05.md).
