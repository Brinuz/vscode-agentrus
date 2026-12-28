# Agent"R"Us

A VS Code sidebar for running several Claude Code and Codex agents across several pieces of work without losing track of them.

<img src="docs/images/promo.gif" alt="A 30-second walkthrough of the Agent&quot;R&quot;Us sidebar in VS Code: creating a &quot;Billing migration&quot; initiative in a new git worktree, opening its architect and then all six agents as their status chips change to working, idle and needs you while docs and a dev server shell appear, then a Workbench architect session creating an &quot;Auth revamp&quot; initiative and briefing its architect through the agentrus MCP tools" width="800">

*Sample data. Regenerate with `npm run build`, then `npm run render:gif` in `promo/`, and copy `promo/out/agentrus.gif` to `docs/images/promo.gif`.*

## Initiatives

An **initiative** is a unit of work ("Auth revamp", "Billing migration"). Each one has:

- **Agents**: Claude or Codex sessions, each with a model and an optional startup skill.
- **Docs**: notes for the initiative, kept outside the repo.
- **Shells**: plain terminals in the initiative's directory.

It runs in one of three places:

- the repo you have open;
- a new git worktree on a new branch;
- a worktree on a branch you already have.

Worktrees keep parallel initiatives out of each other's files. Agent"R"Us only ever deletes worktrees it created.

## Workbench

Every repo has a **Workbench**, pinned above the initiatives. It has agents, docs and shells like an initiative, and runs in the repo root on whatever branch is checked out there.

| | Workbench | Initiative |
| --- | --- | --- |
| Removing, dragging, moving | Not possible; always first | Yes |
| Clicking an agent | Starts a brand-new session every time | Resumes its conversation |
| Agents per role | Any number at once | One |
| Lifecycle | **Archive Workbench Docs** only; the row stays | Remove |
| MCP tools | `agentrus` server | None |

- Each session is named `Workbench-<agent>-<8 hex>`, e.g. `Workbench-dev-3f2a9c1b`, and listed under its role with its own status chip. Click it to show its terminal; **✕** closes it.
- Sessions live only as long as their terminal in this window. Nothing about them is stored.
- **Archive Workbench Docs** moves the docs folder to `archive/` like a removal does, and an empty one takes its place. Running sessions keep going.
- Workbench agents launch with an `agentrus` MCP server, served by this window on `127.0.0.1` behind a per-window token:
  - `list_initiatives`: name, branch, directory and docs folder of every initiative.
  - `create_initiative`: `name`, `where` (`repo`, `worktree` or `existing`), and optional `branch`, `baseRef`, `directory`. Same defaults and checks as **`+`**, without the questions; a directory inside the repo is refused. The new initiative appears in this window's sidebar straight away, and in other windows once they are reloaded.
  - `start_agents`: `initiative` (a name from `list_initiatives`) and `agents: [{role, input?}]`. Each agent's `input` becomes `BRIEF-<role>.md` in the docs folder, and the agent's first message points at it. Returns one result per agent; an agent that is already running gets an error and its input is not delivered. In another window, a Claude agent counts as running only once it has received a prompt, and a Codex agent never does. Refuses the Workbench.

## Agents

Every initiative starts with six agents, all on `opus` by default:

| Agent | Role |
| --- | --- |
| orchestrator | Drives the initiative: starts stages, collects decisions, relays your go to dev |
| architect | Design and planning |
| dev | Implementation |
| reviewer | Code review |
| qa | Walks the feature through for real: scenarios, repros, regression passes |
| generic | Questions and odd jobs |

- The six defaults can't be removed. **Add agent** adds more, and only those can be removed.
- An initiative created before a default existed gets it on the next load.
- Clicking an agent opens its terminal and resumes its conversation where you left off.
- The model decides the CLI: `astra`, `sol` and full `gpt-…` names run in [Codex](#codex), everything else in Claude Code.

### Status

While an agent's terminal is open, its card shows a status chip:

| Chip | Meaning |
| --- | --- |
| red bell · `needs you` | Waiting on a permission prompt or a question |
| yellow spinner · `working…` | Mid-turn |
| green · `idle` | Finished, nothing pending |
| green · `live` | Terminal open, nothing reported yet |

- Status comes from hooks. Claude gets them in a per-agent `--settings` file, and your `~/.claude/settings.json` is never touched. Codex gets them in [a profile](#codex).
- Approving a permission prompt fires no hook, so `needs you` clears on the next tool activity. A long tool run right after approval stays on `needs you` until it finishes.
- Claude agents without hook state (older conversations) fall back to reading the transcript, every `agentrus.activityPollSeconds`.
- Only terminals open in this window are tracked.

### Startup skills

- A startup skill comes from `~/.claude/skills/` or the repo's `.claude/skills/`. Codex agents can also use `~/.agents/skills/` and the repo's `.agents/skills/`.
- Every launch, first start and resume alike, sends `/<skill> docs-dir: <the initiative's docs folder>` (`$<skill>` in Codex) as the first message, so the skill can write into the initiative's docs.
- An agent with no skill is asked once on first launch. "No skill" is remembered.
- Set `agentrus.skills.<agent>` to skip the question for new agents.

### Sessions

- Each conversation is named `{initiative}-{agent}`, e.g. `Auth revamp-architect`. The same name shows in the sidebar, the terminal tab and Claude's `/resume` picker.
- Whether a click starts or resumes a conversation is decided from Claude's transcripts on disk, or by looking the name up in Codex.
- Changing an agent's model keeps its conversation, unless the change is between Claude and Codex. Each keeps its own, and switching back resumes the earlier one.
- **Start Fresh Session** deletes the conversation of the CLI the agent is on, so it starts over under the same name.
- Initiative names must be unique. Names that differ only in punctuation count as the same.

### Codex

Agents on `astra` or `sol` launch Codex, on the newest model of that name. Tested with codex-cli 0.179.0.

The first time, Codex asks two questions. The agent stays on `live` until both are answered:

1. **Trust this folder?** Once per repository.
2. **Hooks need review.** Once. Choose **Trust all and continue**; the hooks only record what the agent is doing.

Two files are added to the Codex home (`$CODEX_HOME`, or `~/.codex`). Your `config.toml` and `default.rules` are not touched.

| File | Purpose |
| --- | --- |
| `agentrus.config.toml` | The status hooks, as a profile only these agents launch with. Codex stores your answers to both questions in it, so it asks again if you delete the file or an extension update changes the hooks |
| `rules/agentrus.rules` | Lets `codex queue --thread …` run without asking, so agents can message each other. **It applies to every Codex session on this machine, and runs that command outside the sandbox** |

- Codex agents of the same initiative are told how to message each other. Claude and Codex agents cannot message each other, and the Workbench's do not get the instructions.
- A message fails if the other agent has never had one, or if another repository has a Codex agent with the same session name.
- A skill that only a `.claude/skills` folder has starts with "Read and follow `<path>/SKILL.md`", because Codex does not look there.
- The docs folder is made writable for each launch, replacing any `sandbox_workspace_write.writable_roots` of your own in those sessions.
- Do not put a `-p` in `agentrus.codexCommand`: it would clash with the profile above.
- Codex may offer to update itself when an agent opens. The agent shows `live` until you answer.
- Codex warns that it is "Running without the shared background server". That comes from using a profile and is expected.
- An agent whose launch command would be too long for the terminal does not start, and an error says so. Use a shorter initiative name or worktree path.

## Worktrees

### Creating

Choosing a worktree shows a review step before anything is created:

```
$(git-branch) Branch      initiative/auth-revamp
$(folder)     Directory   ~/Workspace/vscode-agentrus-worktrees/auth-revamp
$(git-commit) Base ref    main
──────────────────────────────
$(check) Create worktree
```

- Pick a row to change it. The directory follows the branch name until you set it yourself.
- It warns about a directory that already exists and isn't empty, or one inside the repo.
- **Existing branch** lists local and remote branches. Branches already checked out in another worktree are marked unavailable.
- Untracked files in `agentrus.copyToWorktree` (default `.env`) are copied in.
- Once the worktree is ready, it offers to open it in this window.

### Removing

- Uncommitted or untracked work gets a "discard?" prompt, and only then.
- The initiative's terminals close first, and their shells get up to five seconds to exit.
- The folder is moved aside and pruned from git, so the initiative disappears at once. The branch is deleted if you asked.
- The old files are deleted in the background. Anything left on disk is reported, with **Reveal**.
- On startup, worktrees you deleted by hand drop out of the sidebar.

## Docs

- Each initiative's docs live in the extension's storage, not in your repo. Agents are given access to it when they launch.
- Every file in the folder shows up automatically, including ones agents write.
- **Subfolders** show as collapsible rows (QA runs with screenshots and CSVs, for example). They start collapsed and remember being opened.
- Screenshots, tables and Markdown files each get their own icon. Clicking opens the file in VS Code.
- Files and folders: **Reveal in Finder**, and **Delete** (asks first, goes to the trash).
- **Linked docs** are files from anywhere on disk. The **✕** only forgets the link.
- Hidden files and folders (names starting with `.`) stay hidden.

Removing an initiative asks what to do with its docs:

- **Archive docs**: moves them to `archive/`, with an `ARCHIVE.md` noting branch, commit, agents and sessions. An `INDEX.md` lists every archive.
- **Delete docs**: sends them to the trash.

Browse old archives with **Agent"R"Us: Open Archived Docs** or **Copy Archive Path** from the command palette.

## Usage

Open a git repository, then the Agent"R"Us view in the activity bar.

- Initiative, agent and shell cards have a **cog** with the same actions as their right-click menu.
- **`+`** creates an initiative. **Refresh** re-checks worktrees against git.
- Initiatives start collapsed, except the one this window is open on, which carries a **this window** badge. The Workbench never does.
- Reorder initiatives by dragging, or with **Move Initiative Up** / **Move Initiative Down**. The Workbench stays first.

| Action | Where | |
| --- | --- | --- |
| Open All Agents | initiative, Agents group | Esc on a skill prompt cancels the batch |
| Add Agent | initiative, Agents group | A missing default, or one you name yourself |
| Remove Agent | agent you added | Keeps the transcript, so re-adding resumes it |
| Change Agent Model / Change Startup Skill | agent | Applies on the next launch |
| Start Fresh Session | agent | Deletes the conversation |
| Open Worktree in This / New Window | initiative | Conversations resume on the next click |
| Add Doc | initiative, Docs group | New Markdown file or a link to one |
| New Shell | initiative, Shells group | |
| Rename / Remove Shell | shell | |
| Add Default Shells | Shells group | Adds `agentrus.defaultShells` |
| Remove Initiative | initiative | See [Removing](#removing) |
| Remove Initiatives… | view `...` menu | Several at once, one after another |
| Archive Workbench Docs | Workbench | See [Workbench](#workbench) |
| Close Agent | Workbench session | Closes its terminal |
| Open Archived Docs / Copy Archive Path / Open Settings | view `...` menu | |

## Settings

| Setting | Default | |
| --- | --- | --- |
| `agentrus.models.<agent>` | `opus` | Model for new agents of that role; `astra`, `sol` or a `gpt-…` name runs it in Codex |
| `agentrus.skills.<agent>` | — | Startup skill for new agents of that role |
| `agentrus.defaultShells` | `[]` | Shells every new initiative starts with |
| `agentrus.terminalLocation` | `panel` | `panel` or `editor` |
| `agentrus.activityPollSeconds` | `3` | Transcript fallback interval for Claude agents; `0` disables |
| `agentrus.worktreeRoot` | `../<repo>-worktrees` | Where worktrees are created |
| `agentrus.copyToWorktree` | `[".env"]` | Untracked files copied into new worktrees; `**/name` matches recursively |
| `agentrus.branchPrefix` | `initiative/` | Prefix for new branches |
| `agentrus.claudeCommand` | `claude` | Command that launches Claude Code |
| `agentrus.codexCommand` | `codex` | Command that launches Codex |

`<agent>` is one of `orchestrator`, `architect`, `dev`, `reviewer`, `qa` or `generic`. Initiatives are stored per repository on your machine, and every worktree window of that repo sees the same list.

## Development

```sh
npm install
npm test                    # unit tests (Vitest)
npm run test:integration    # smoke tests in VS Code Insiders
```

Run the default build task (**watch**) to rebuild and type-check on change. Press `F5` for an Extension Development Host. To install a build:

```sh
npx @vscode/vsce package --allow-missing-repository --skip-license
code --install-extension agentrus-<version>.vsix --force
```

Then run **Developer: Reload Window**.
