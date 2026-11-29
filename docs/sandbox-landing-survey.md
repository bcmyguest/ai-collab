# Sandbox claim and landing survey (roadmap stage 2)

Survey of the duplicated claim and landing code in `runner/adapters/cli-sandbox.ts` and
`runner/adapters/opencode-sandbox.ts`, and the proposal for the shared module the roadmap owes.
Written 2026-11-29. No source file is changed by this document.

## 1. The copies and the shared primitives

Three adapters run runner sessions in OpenShell sandboxes. Two are in scope; the third,
`runner/adapters/cursor.mjs`, already owns the landing code both of them import, so its copies
are listed too.

Runner call sites: `restore` is called at `runner/runner.ts:343`, `release` at `runner/runner.ts:412`,
and `syncBack` is exposed at `runner/runner.ts:358` and used by land finish at `runner/runner.ts:454-455`
and `lib/land-member.ts:53`.

Landing primitives already shared:

| What | Where |
|---|---|
| `commitUncommitted` (one commit for loose work) | `lib/sandbox.ts:432-437` |
| `destroyOwnedSandboxes` (label-selected delete) | `lib/sandbox.ts:328-343` |
| `uploadClone` (worktree to sandbox as a self-contained clone) | `runner/adapters/cursor.mjs:352-369` |
| `landClone` (download, commit loose work, fast-forward the host) | `runner/adapters/cursor.mjs:375-398` |
| the "uncommitted work from a sandboxed session" commit | `runner/adapters/cursor.mjs:382` |
| `syncSandboxBack` (git tree lands commits, plain folder downloads) | `runner/adapters/cursor.mjs:404-413` |

Both adapters alias it: `cli-sandbox.ts:109` and `opencode-sandbox.ts:128` bind
`const landWork: Json = syncSandboxBack`.

Two sibling landing paths exist outside the session adapters and are not part of this module:
builders settle through `lib/builder/settle.ts:30-51` (commit message `chore(builder): uncommitted
work from <id>` at `lib/builder/settle.ts:35`), and scheduled runs land through `landBranch`
(`lib/sandbox.ts:457-474`, commit at `lib/sandbox.ts:466`).

## 2. Paired blocks, with verdicts

| Block | cli-sandbox.ts | opencode-sandbox.ts | Difference | Verdict |
|---|---|---|---|---|
| claims map + `claim(name, id)` | `:117`, `:121-125` | `:142`, `:151-155` | none, byte-identical | duplication |
| `exec` probe helper | `:119` | `:149` | none | duplication |
| `ownerOf` | `:118` (`${harness}-${project}`) | `:130` (`opencode-${project}`) | same pattern | duplication |
| `boxFor` (start once, share) | `:172-186` | `:246-260` | failed start: cli deletes the map entry (`:182`), oc calls `stopBox` (`:256`) | deliberate: oc owns serve and forward child processes |
| `stageWork` (upload clone, keep on resume) | `:189-200` | `:263-273` | cli calls `linkDeps` (`:197`, body `:159-170`); oc never links node_modules | drift, see note A |
| `releaseClaim` (land, drop claim, delete with last claim) | `:203-216` | `:276-290` | oc runs `stopBox` before `destroyOwnedSandboxes` (`:286`); cli log prefix uses the `label` param, oc hardcodes `opencode:` (`:288`) | stopBox deliberate; log prefix cosmetic drift |
| `syncBack` (refuse uncommitted, then land) | `:218-223` | `:297-304` (inside `wrap`) | none since 431e063b; both run `${TOOLS}/bin/git` (`:219`, `:298`) | duplication; cursor's copy still differs, see note B |
| open: claim, stage, release on failure | `:231-256` (claim `:233`, catch `:252-255`) | `:319-334` (claim `:323`, catch `:331`) | cli takes `id` and `resume` flags and skips the failure release when resuming (`:253`); oc has a separate `resume()` (`:335-345`) that claims `record.address` and has no catch, so a failed resume keeps the claim | deliberate: the two adapters expose different surfaces (claude.ts/codex.ts resume through `open`; opencode.ts has `resume`); the semantics match |
| restore: claim a restored record | `:258-261` | `:347-350` | cli also skips `record.builder` (`:259`) | deliberate today, see section 3 |
| release: end a record that never resumed | `:263-266` | `:352-355` | cli also skips `record.builder` (`:264`) | same as restore |
| binary upload when missing (`test -x`, upload, rename) | `:139-149` | `:176-183` | same shape, same error text | duplication |
| policy write + `ensureSandbox` + `uploadToolchain` | `:130-137`, `:150` | `:170-173`, `:174` | same shape, different policy content | deliberate (per-harness policy) |
| `shutdown` | none | `:357-359` | oc stops serve and forward children | deliberate: only oc has host-side child processes |
| label and trailer | factory params (`:112-113`) | module constants (`:45-46`) | cosmetic | drift, becomes a parameter |

Cursor's third copy, for comparison:

| Block | cursor.mjs | Note |
|---|---|---|
| claim | `:698-702` | refcount per sandbox keyed by cwd, not a Set of session ids; also covers team sandboxes (`:692`) |
| release | `:724-744` | lands via `syncSandboxBack` with cursor's own label and trailer (`:733`), decrements refs, deletes with `legacyNames` (`:740`) |
| `syncBack` | `:791-800` | runs bare `git` (`:793`), see note B |
| restore / release of restored records | `:880-885`, `:888-894` | keeps a rebuilt session object in `restored`, claims at `:883` |

Note A, linkDeps drift: commit 240993a6 added "git, node and deps in session sandboxes" and wired
`linkDeps` into cli-sandbox only, although opencode-sandbox already existed (bc8b13fb, same day).
92090bd2 later ported the toolchain to OpenCode but not the deps link. An OpenCode agent with the
uploaded git can commit in the sandbox but cannot run a lockfile-pinned `npm test`, while a Claude
or Codex agent can. Nothing in the commit messages says the omission was chosen; treat it as drift
and confirm with the operator before the module adopts it for OpenCode (uploading node_modules is
expensive, so it may have been left out on purpose).

Note B, cursor syncBack drift: 431e063b fixed exactly this bug in OpenCode's syncBack ("the
OpenShell image has no git and exec passes no env") and noted Claude's already used
`${TOOLS}/bin/git`. Cursor's `syncBack` at `runner/adapters/cursor.mjs:793` still runs bare `git`
with no env, so a real-sandbox LAND_FINISH fails there. The fake openshell in tests runs git on the
host, which is why `test/land-member.test.mjs:122` passes.

## 3. Builder records

`record.builder` is set only on the runner's owned-builder path (`runner/runner.ts:593-595`), and
that path is restricted to Codex in OpenShell (`runner/runner.ts:1105`). A builder's work is landed
by its own settlement (`lib/builder/settle.ts:30-51`), not by `syncSandboxBack`, and its sandbox is
owned by the builder supervisor. So the CLI adapter must neither claim nor land builder records:
that is why `cli-sandbox.ts:259` and `:264` skip them, and why `codex.ts:589` also skips them when
choosing whether to stage a box on resume. This is deliberate, a harness need.

OpenCode's `restore` and `release` (`opencode-sandbox.ts:347-355`) have no such check. Today that is
safe (OpenCode cannot be an owned builder), but `BUILDER_HARNESSES` already lists opencode
(`lib/builder/state.ts:16`), so the moment the runner's builder path widens, OpenCode would claim
and land a builder's sandbox under the session's feet. Verdict: latent drift; the shared module
should apply the filter uniformly, which costs OpenCode nothing today.

No test covers the `record.builder` skip in either adapter (grep of `test/` finds none).

## 4. Proposal: `lib/sandbox-claims.ts`

One module holding the claim ledger and the landing, following the stage 1 precedent of
`lib/sandbox-tools.ts` (item 7: one toolchain for all sandboxes). It lives in `lib/` beside
`lib/sandbox.ts` because all three adapters and `lib/land-member.ts` reach into it; `runner/` holds
adapters, not shared helpers.

### Exports

```ts
// lib/sandbox-claims.ts
// The claim ledger and landing that the runner's OpenShell session adapters share.
import type { Env, Run } from "./sandbox.ts";

export type Log = (line: string) => void;
export type Exec = (name: string, command: string[]) => Promise<Run>;
/** How a landing prefixes its log lines and trails its commit of loose work. */
export type Landing = { label: string; trailer: string };

/** Which sessions hold each sandbox; the sandbox goes with the last claim. */
export type ClaimLedger = {
  claim(name: string, id: string): void;
  holds(name: string, id: string): boolean;
  /** true when this dropped the last claim */
  drop(name: string, id: string): boolean;
};
export function createClaimLedger(): ClaimLedger;

/** Whether a restored record holds a session sandbox: openshell, not ended, addressed, and not a
 * builder's (a builder settles its own work in lib/builder/settle.ts). */
export function claimableRecord(record: unknown): boolean;

/** `openshell sandbox exec` with no workdir and no env: the probe both adapters run. */
export function makeExec(openshell: string, env: Env): Exec;

/** Uploads the harness binary when `test -x bin` fails, renaming it to the launcher path. */
export async function ensureSandboxBinary(a: {
  openshell: string; env: Env; exec: Exec;
  sandbox: string; local: string; remoteDir: string; bin: string; harnessName: string;
}): Promise<void>;

/** Refuses uncommitted work in the sandbox clone, then lands its commits on the host worktree.
 * Throws "commit your work in the sandbox first" or "could not copy the sandbox commits...". */
export async function syncBackWork(a: {
  openshell: string; env: Env; exec: Exec; sandbox: string; cwd: string; log: Log; landing: Landing;
}): Promise<void>;

/** Lands the session's work, drops its claim, and with the last claim runs stopBox, forgets the
 * staged work, and deletes the sandbox. Returns whether landing and deletion both succeeded. */
export async function releaseClaim(a: {
  openshell: string; env: Env; ledger: ClaimLedger;
  name: string; id: string; project: string; owner: string; cwd: string;
  log: Log; landing: Landing;
  forgetWork?: (cwd: string) => void;   // drop the adapter's staged-work marker (Box.uploaded)
  stopBox?: () => Promise<void>;        // opencode: kill serve and forward before the delete
}): Promise<boolean>;
```

The landing half moves out of `cursor.mjs` into this module: `uploadClone` (`cursor.mjs:352-369`),
`landClone` (`:375-398`) and `syncSandboxBack` (`:404-413`) with its host `git` helper (`:342-346`).
`cursor.mjs` re-exports `uploadClone` and `syncSandboxBack` so its own imports and any external
ones keep working; the two adapters switch to the new paths. `.mjs` importing `.ts` is already the
pattern here (`runner/sandbox-run.mjs:14-18`).

### What each adapter keeps

- `cli-sandbox.ts`: Install resolution and env helpers (`claudeInstall`, `codexInstall`,
  `claudeSandboxEnv`, `codexSandboxEnv`, `claudeSpawner`), the policy write and harness logins in
  `startBox`, `linkDeps`, the `Box` record (`bin`, `uploaded`, `ready`), and the `open`/`close`
  surface its claude.ts and codex.ts wrappers call. Its `releaseClaim`, `syncBack`, `claim`, `exec`
  and the binary-upload block become calls into the module.
- `opencode-sandbox.ts`: the config translation (`parseJsonc`, `hostOpencodeConfig`,
  `sandboxConfig`, `opencodePolicy`, `forwardPort`), the serve and forward lifecycle inside
  `startBox` (STOP_OLD, the ready poll), `stopBox`, `boxFor`, the `wrap` handle surface, `resume`,
  and `shutdown`. Its claim ledger, `releaseClaim`, `syncBack`, `exec` and binary upload become
  calls into the module; `stopBox` is passed as the `stopBox` hook.
- `cursor.mjs`: keeps its refcount claim model and team-sandbox handling for now (the roadmap names
  two adapters). Its `syncBack` body switches to `syncBackWork`, which fixes note B; migrating its
  refcount ledger to `ClaimLedger` is a follow-up.

### Differences that become parameters

| Difference | Parameter |
|---|---|
| label and trailer (claude, codex, opencode) | `landing: Landing` on `syncBackWork` and `releaseClaim` |
| serve and forward teardown (oc only) | `stopBox` hook, omitted by cli |
| staged-work marker lives on each adapter's Box | `forgetWork` hook |
| builder-record filter | one `claimableRecord` predicate used by both; oc gains the guard for free |
| sandbox name and owner | already unified in `lib/sandbox.ts` (`harnessSandboxName`); the module takes `name` and `owner` as arguments |
| policy content, logins, deps linking | stay in the adapters' `startBox`/`stageWork`; only the identical parts move |

### Decisions (2026-11-29)

1. linkDeps for OpenCode: drift. 240993a6 added it for the Claude and Codex sandboxes and never touched opencode-sandbox.ts; the module links node_modules for OpenCode too.
2. Cursor's bare git: fixed on its own in #44.
3. The record.builder skip gets a test in the migration.

### Decisions to make before implementing

1. linkDeps for OpenCode (note A): drift or deliberate. If drift, export `linkDeps` from the module
   and call it in oc's `stageWork`, with a test that fails before the fix (the roadmap convention).
2. cursor's bare `git` syncBack (note B): fix inside this migration (step 4 below) or as its own
   commit. Either way it needs a test mirroring `test/opencode-sandbox-syncback.test.mjs`.
3. A test for the `record.builder` skip in `restore`/`release`, which nothing covers today.

### Migration order (each step keeps the suite green)

1. Add `lib/sandbox-claims.ts`; move the landing out of `cursor.mjs` with re-exports.
2. Rewire `cli-sandbox.ts` onto the module.
3. Rewire `opencode-sandbox.ts` onto the module.
4. Switch cursor's `syncBack` to `syncBackWork` (fixes note B) plus its new test.
5. Apply the linkDeps decision from note A.

## 5. Test coverage of each path

| Path | Tests |
|---|---|
| cli open, close lands work and deletes the sandbox | `test/cli-sandbox.test.mjs:126` (claude), `:207` (codex) |
| cli failed open releases its claim | `test/cli-sandbox.test.mjs:179` |
| cli resume keeps the claim, no re-upload, close lands | `test/cli-sandbox.test.mjs:186` |
| cli restored record released and landed | `test/cli-sandbox.test.mjs:258` (restore at `:197`, `:272-273`) |
| cli deps link uploaded once per lockfile | `test/cli-sandbox-toolchain.test.mjs:49` |
| oc open, close lands and deletes | `test/opencode-sandbox.test.mjs:110` |
| oc shared sandbox, last close deletes | `test/opencode-sandbox.test.mjs:153` |
| oc resume after restart, release lands | `test/opencode-sandbox.test.mjs:167`, `:188` |
| oc syncBack uses the uploaded git, then lands | `test/opencode-sandbox-syncback.test.mjs:17` |
| oc sandbox has git and git-core | `test/opencode-sandbox-git.test.mjs:43` |
| all four session kinds: clone, tools, land on close | `test/sandbox-contract.test.mjs:108` |
| cursor claim, share, failed-open release | `test/cursor-sandbox.test.mjs:92`, `:108`, `:121` |
| cursor restored records release and land | `test/team-sandbox-release.test.mjs:54`, `:75`, `:93`, `:111`, `:137`, `:173` |
| syncBack on LAND_FINISH (refuse uncommitted, land) | `test/land-member.test.mjs:62`, `:122` |
| thread-branch OpenShell child lands run commits | `test/runner-thread-branch-openshell.test.mjs:95` |
| builder-record skip in restore/release | none; add one with the module |

The contract test (`test/sandbox-contract.test.mjs:108`) is the refactor's safety net: it drives all
four kinds through open, commit inside, loose edits, and close, and asserts the host worktree ends
clean with both changes landed. Steps 1 to 3 must keep it passing unchanged.
