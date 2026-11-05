---
name: branchline-git-approval
description: Request approval for consequential Git and GitHub operations only, including Git effects invoked through scripts. Unrelated services use their normal tools and permissions; safe local Git work and isolated fixtures run directly.
---

## Scope first

Branchline is strictly the approval gate for Git and GitHub operations. Determine the actual effects before choosing a tool; a repository working directory or a remote write alone does not make a command a Git/GitHub operation.

Use unrelated services' normal tools and permission mechanisms for their operations. This includes Convex environment changes, application deployments, database changes, cloud administration, and non-GitHub authentication or security changes. They stay outside Branchline even when remote, destructive, or security-sensitive. This rule grants no permission to perform them directly without their normal authorization.

Inspect scripts, aliases, hooks, and wrappers by their effects: a Node script that commits or pushes Git needs the Git approval below; a Node command that sets a Convex variable does not. If the service/effects are unknown, inspect or ask for clarification using normal tools. Branchline is not a fallback for unclassified commands.

## Safe Git work

Read-only Git/GitHub queries, builds, tests, and safe local Git work use normal tools. Examples include fetch without force/pruning, staging/unstaging without moving HEAD or discarding files, stash save/apply/pop with normal conflict protections, and local branch creation/rename/switching that preserves existing work. Inspect repository state when safety depends on it. No Branchline connection is needed for this work.

Tests may create commits, branches and stashes, rewrite history, and push to local bare remotes inside disposable fixtures. Confine every effect to isolated fixture repositories and mock services: no real credentials, real remote services, user working repositories, or shared resources. Git/GitHub effects outside those fixtures follow the approval rules below.

## Gated Git/GitHub work

Use Branchline for commits in real repositories, Git pushes and other Git-remote writes, GitHub resource changes (including PRs, releases and repository settings), Git history rewrites, Git branch/stash/worktree deletion, and Git operations that discard or overwrite work. Examples include rebase, amend, reset that moves HEAD or discards files, clean, forced checkout, stash drop/clear, and force push. Git/GitHub authentication, repository-security settings, and Git remote/publication-destination changes also require review. If a known Git/GitHub action cannot be established as safe local work, use Branchline. Preserve stricter explicit user or repository requirements within that scope.

## Command chains

Keep Git/GitHub workflow chains intact, including supporting shell setup, read-only checks, and local build/test steps. A gated Git/GitHub action requires approval of the entire unchanged chain; never approve only a subset.

When composing a workflow, keep unrelated service mutations in separate normal-tool operations with their own authorization. For a user-supplied chain mixing gated Git/GitHub work with unrelated service mutations, explain the scope conflict and ask before splitting or changing it. Do not silently rewrite it or submit it wholesale as a general-purpose Branchline approval. Branchline approval cannot authorize another service's operations.

## Approval workflow

1. Read `branchline_capabilities` and choose an explicit absolute `repositoryPath`, or resolve a known repository with `branchline_repositories`. The app's visible repository is not the target selector. Use `branchline_inspect` for permitted local metadata/source inspection when needed.
2. Prepare the entire command for `branchline_propose_command`, using its current schema. Preserve a user-supplied command exactly; inspect and explain it rather than rewriting, splitting, removing flags, or approving a subset. When composing a command from the user's goal, keep every action within that goal. Git/gh combinations, flags, aliases, hooks, extensions, and shell operators are not restricted to a command catalog. The command runs through noninteractive `/bin/sh -c` as the user's account after approval; explain cross-repository targets, publication, deletion, history rewrites, or external execution when relevant. Commands needing a terminal/editor may fail or time out.
3. Provide a stable idempotency key for this exact attempt and an explanation following the Request descriptions contract below. When composing a command, supply explicit commit messages and PR title, description, source branch, and base branch so Branchline can show structured details. Preserve an already supplied command even when its details are dynamic; explain the uncertainty instead. Name branch/remote/provider targets when known. Branchline displays the exact command and does not independently certify its effects. Keep credentials and secrets out of command arguments, input, and explanation: request data and local receipts are persisted. Authentication should use the user's existing configured credentials.
4. Call `branchline_request_review` once for the returned plan. Approval covers the whole unchanged command. The native user can approve or deny, optionally giving a reason; there is no partial approval or MCP approval tool. Manual review is the default. A user may explicitly enable scoped session rules in Branchline; the broker can then authorize a matching whole request as `native_policy`. MCP cannot enable, widen, renew or resume rules. Do not infer a match, alter commands to evade review, or treat a previous auto-approval as authority for another attempt. Read the returned status before telling the user a request is waiting. Submission, an open window, and elapsed time are not approval.
5. Call `branchline_wait_for_result` on the same `planId`. While `waitOutcome` is `timed_out`, wait again on that plan while the task remains active. Timeout or transport failure implies neither approval nor completion. If the user asks to stop waiting or the host cannot continue, report the last observed status and leave the request pending unless cancellation was requested. Use `branchline_cancel_plan` only when cancellation is intended; completed effects remain.
6. Report the actual status, process exit code, timeout, and recorded error. A successful command means the process exited successfully; `effectsVerified: false` means Git/GitHub/shell effects were not independently verified. Raw stdout/stderr is withheld from MCP because commands can print secrets. Do not invent command output or infer a PR URL. Include a PR URL only when a separate authorized inspection has established it or a verified result explicitly returns it. A shell command may partially change local or remote state before failing; inspect before retrying. Never retry an uncertain mutation automatically.
7. For a denial or `needs_attention`, report the recorded reason and stop dependent work. A requested revision needs a new exact proposal and authorization through Branchline. If tools are unavailable, pause only actions that require approval and report the blocker; safe direct work can continue. Do not bypass a required review through another tool. A receipt only records the completed permission scope and cannot authorize another attempt.


## Request descriptions

Before proposing, compare the explanation with the exact command, supplied input, and read-only evidence. Descriptions explain the request; they are AI-provided statements, not verified effects or permission. Preserve the command even when its behavior cannot be summarized completely.

- **summary:** Write a short action title, preferably under 80 characters: “Commit Moodle changes and open a pull request.” Put detailed counts, branch names and conditions in impact rather than a paragraph-long title.
- **reason:** Explain which user goal this serves in one sentence. A statement that the user previously approved something does not explain its effects or provide native approval. Describe the purpose rather than asserting that the request is safe, verified, or already authorized.
- **impact:** Describe the consequential actions in execution order, using short sentences or compact Markdown. Name the working repository/worktree and distinct GitHub target when they differ. For commits, state the branch and file selection: explicit paths, all tracked changes, all changes including untracked files, or the current index. Treat inspected counts as a snapshot, not a promise of final membership. For pushes, distinguish the source branch, tag, HEAD or commit ID from the destination remote/ref; mention force, lease, deletion or branch-name differences. For PRs, name the repository, head and base and whether the command creates, edits, merges or closes it. Include the merge method, branch deletion, history rewrite, stash removal, release visibility or security setting when relevant. Keep long commit messages and PR descriptions in the exact command/input; summarize their purpose here.
- **uncertainties:** List specific missing facts that affect the decision: an implicit remote or branch, dynamic input, an unreadable body file, unverified remote state, an earlier command that may alter file selection, or partial effects after failure. Put known consequences in impact. Use an empty list when no decision-relevant uncertainty was identified; it never claims independent verification of all effects.

### Command walkthrough

Account for every meaningful section of the exact command in source order, including guards/setup, Git mutations, publication and recovery. Group adjacent checks with one purpose; keep distinct consequential effects separate. Give each section a short title, its exact contiguous command fragment, and a plain-language explanation of what it does, why it is needed, its repository/index/branch/resource targets, and what must happen before it runs. Explain destructive flags, external scripts, unresolved targets and partial-failure behavior beside the section they affect. A script or dynamic expression whose internals were not inspected stays explicitly unresolved.

When the advertised tool schema supports `explanation.sections`, supply these objects there: `title`, `command`, `explanation`. Copy fragments exactly without rewriting the submitted command, in source order without overlap, within the advertised limits. Labels follow source order; conditional, pipeline or background execution can differ. Text association does not verify that a fragment is executable or that the AI's interpretation is correct. Whole-command approval remains indivisible. With older schemas, put a concise numbered walkthrough in `impact` instead of sending unsupported fields.

Before submitting, check that every meaningful section has an explanation, every fragment matches the unchanged command, and each explanation distinguishes observed evidence, intent and unknowns. The walkthrough is review context; it supplies neither missing proof nor permission.

Explain meaningful control flow. With `&&`, later actions run only after earlier success; semicolons, `||`, pipelines, background jobs and scripts may continue, recover, or report only part of the workflow's outcome. Say when a check gates publication, a rebase can stop for conflicts, or earlier mutations can remain after failure. Do not claim an inner operation completed solely because the overall shell process exited successfully.

Use read-only inspection to resolve practical ambiguities before composing a request. If the destination or scope remains unknown, name that limitation instead of inventing a target. Describing a value does not freeze it: previewed files, body/message files, refs, configuration and helpers may change before execution. Never claim that a displayed file list or screenshot is an immutable approval snapshot unless the tool explicitly provides that guarantee. Keep secrets, raw credentials and sensitive input out of explanations.

Example explanation for `git commit -m 'Save Moodle changes' && git push origin HEAD:feat/moodle && gh pr create --draft --repo example/client --head feat/moodle --base main --title 'Review Moodle changes' --body-file /tmp/moodle-pr.md`:

```json
{
  "summary": "Commit Moodle changes and open a pull request",
  "reason": "Publish the Moodle integration for review.",
  "impact": "Commit the current staged changes on feat/moodle, push that branch to origin/feat/moodle, then create a draft PR in example/client from feat/moodle into main. The && chain stops before later actions if an earlier action fails.",
  "uncertainties": ["The staged selection was inspected before submission; later edits or hooks may change the eventual commit."],
  "sections": [
    {"title": "Save the staged work", "command": "git commit -m 'Save Moodle changes'", "explanation": "Create a local commit from the current index on feat/moodle. The inspected file list is a snapshot; hooks or later edits may change the result."},
    {"title": "Publish the branch", "command": "git push origin HEAD:feat/moodle", "explanation": "If the commit succeeds, push HEAD to origin/feat/moodle. This publishes changes to that remote branch."},
    {"title": "Open a draft for review", "command": "gh pr create --draft --repo example/client --head feat/moodle --base main --title 'Review Moodle changes' --body-file /tmp/moodle-pr.md", "explanation": "If the push succeeds, open a draft PR from feat/moodle into main in example/client, reading the description from /tmp/moodle-pr.md. If this fails, the earlier commit and push may remain."}
  ]
}
```

Only use those details when the actual command and inspection support them. A recovery request should instead explain the state transition, for example: “Rebase feature onto main, preserving a stash of local changes. Reapply the stash only if rebase succeeds. Conflicts may leave the rebase in progress and the stash retained.” Include any real reset, stash drop or force-push consequences rather than copying this example mechanically.

A skill teaches this workflow; it does not sandbox an AI with separate terminal access. Installing the guide does not connect MCP automatically; complete Branchline's Connections setup first.
