import { readdir, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import * as vscode from "vscode";
import {
  archiveDocs,
  archiveRoot,
  DocFolder,
  docsDir,
  ensureArchiveRoot,
  ensureDocsDir,
  findDocFolder,
  hasDocs,
  listArchives,
  listDocFiles,
  listDocTree,
  MANIFEST,
  trashDocs,
} from "./docs";
import {
  ensureHookSettings,
  ensureStatusDir,
  removeHookFiles,
  removeInitiativeHookFiles,
} from "./hooks";
import {
  addWorktree,
  canonical,
  currentRef,
  deleteBranch,
  hasUncommittedWork,
  headSha,
  listBranches,
  listRemoteBranches,
  mainRepoRoot,
} from "./git";
import {
  Agent,
  AGENT_ICONS,
  agentIcon,
  agentKey,
  Doc,
  Initiative,
  InitiativeSpec,
  Shell,
  shellKey,
} from "./model";
import { Instance, Instances, newInstance } from "./instances";
import { InitiativeSummary, WorkbenchMcp } from "./mcp";
import { deleteDetached, Detached, detachWorktree } from "./removal";
import { seedWorktree } from "./seed";
import { deleteSessions, launchCommand, sessionExists, sessionName } from "./sessions";
import { Payload } from "./snapshot";
import { ActivityMonitor } from "./status";
import { defaultShells, Store } from "./store";
import { Terminals } from "./terminals";
import { message, slugify } from "./util";
import { InitiativesViewProvider } from "./view";

const KNOWN_MODELS = ["fable", "opus", "sonnet", "haiku"];

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const root = await findRepoRoot();
  const store = new Store(context, root);
  const terminals = new Terminals();
  // Subscribes to terminal changes before anything else does, so a closed
  // Workbench agent is forgotten before the view redraws.
  const instances = new Instances(context, store, terminals);
  // Before the monitor, which starts watching this folder the moment it exists.
  await ensureStatusDir(context);
  const activity = new ActivityMonitor(context, store, terminals, instances);

  // The initiative this window is open on. Resolved asynchronously (matching a
  // worktree means canonicalizing paths) and handed to the tree as a plain id.
  let currentId: string | undefined;
  const resolveCurrent = async (): Promise<void> => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder || folder.uri.scheme !== "file") {
      currentId = undefined;
      return;
    }
    // The open FOLDER, not the main repo root: in a worktree window those
    // differ, and it is the worktree that should be expanded.
    const open = await canonical(folder.uri.fsPath);
    // The Workbench shares the repo root with any "Work in this repo"
    // initiative, and being first it would always win the match.
    const paths = await Promise.all(
      store
        .all()
        .filter((i) => !i.base)
        .map(async (i) => ({ id: i.id, path: await canonical(i.worktreePath) })),
    );
    currentId = paths.find((entry) => entry.path === open)?.id;
  };
  await resolveCurrent();

  // Whatever is checked out in the repo root right now, so not stored.
  let workbenchBranch: string | undefined;
  const resolveWorkbenchBranch = async (): Promise<void> => {
    workbenchBranch = root ? await currentRef(root).catch(() => undefined) : undefined;
  };
  await resolveWorkbenchBranch();

  const view = new InitiativesViewProvider(
    context.extensionUri,
    store,
    terminals,
    instances,
    (initiative) => listDocTree(context, initiative),
    activity,
    () => currentId,
    () => workbenchBranch,
    root !== undefined,
  );

  // A file landing in any initiative's docs folder — usually written by an
  // agent — shows up in the view by itself, without a manual refresh.
  const docsWatcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(vscode.Uri.joinPath(context.globalStorageUri, "docs"), "**"),
  );

  context.subscriptions.push(
    terminals,
    instances,
    activity,
    terminals.onDidChange(() => {
      // Terminals coming and going is also what starts and stops polling.
      activity.sync();
      view.refresh();
    }),
    activity.onDidChange(() => view.refresh()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("agentrus.activityPollSeconds")) {
        activity.sync();
      }
    }),
    vscode.window.registerWebviewViewProvider("agentrus.initiatives", view),
    docsWatcher,
    docsWatcher.onDidCreate(() => view.refresh()),
    docsWatcher.onDidDelete(() => view.refresh()),
  );

  // Reconnected terminals may be there already or still on their way in, so
  // both. Terminals this window opens itself are already tracked and skipped.
  const workbench = store.all().find((i) => i.base);
  // An adopted session waiting on a permission prompt fires no further hook,
  // so its status file has to be read now rather than on the next event.
  if (workbench) {
    let adopted = false;
    for (const terminal of vscode.window.terminals) {
      adopted = instances.adopt(workbench, terminal) || adopted;
    }
    if (adopted) {
      void activity.readHooks();
    }
    context.subscriptions.push(
      vscode.window.onDidOpenTerminal((terminal) => {
        if (instances.adopt(workbench, terminal)) {
          void activity.readHooks();
        }
      }),
    );
  }

  await vscode.commands.executeCommand("setContext", "agentrus.hasRepo", root !== undefined);

  if (root) {
    await store.reconcile(root);
    await resolveCurrent();
    view.refresh();
  }

  const summary = (initiative: Initiative): InitiativeSummary => ({
    name: initiative.name,
    branch: initiative.base ? workbenchBranch : initiative.branch,
    worktreePath: initiative.worktreePath,
    managed: initiative.managed ?? true,
    base: initiative.base ?? false,
    docsDir: docsDir(context, initiative),
  });

  let mcp: WorkbenchMcp | undefined;
  if (root) {
    try {
      mcp = await WorkbenchMcp.start(
        {
          list: () => store.all().map(summary),
          create: async (spec) => {
            const { initiative, warnings } = await createFromSpec(root, store, spec);
            await resolveCurrent();
            view.refresh();
            void vscode.window.showInformationMessage(`Workbench created initiative "${initiative.name}".`);
            return { ...summary(initiative), warnings };
          },
        },
        join(context.globalStorageUri.fsPath, "mcp"),
      );
      context.subscriptions.push(mcp);
    } catch (error) {
      vscode.window.showErrorMessage(
        `Workbench agents will launch without the agentrus MCP server: ${message(error)}`,
      );
    }
  }

  /**
   * A payload naming something that is gone is ignored — the webview can be a
   * snapshot behind — and the caller pushes a fresh snapshot instead.
   */
  const initiativeOf = (payload: Payload): Initiative | undefined => {
    const initiative = store.find(payload.initiativeId);
    if (!initiative) {
      view.refresh();
    }
    return initiative;
  };

  const agentOf = (payload: Payload): { initiative: Initiative; agent: Agent } | undefined => {
    const initiative = initiativeOf(payload);
    if (!initiative) {
      return undefined;
    }
    const agent = initiative.agents.find((a) => a.role === payload.role);
    if (!agent) {
      view.refresh();
      return undefined;
    }
    return { initiative, agent };
  };

  const shellOf = (payload: Payload): { initiative: Initiative; shell: Shell } | undefined => {
    const initiative = initiativeOf(payload);
    if (!initiative) {
      return undefined;
    }
    const shell = initiative.shells.find((s) => s.id === payload.shellId);
    if (!shell) {
      view.refresh();
      return undefined;
    }
    return { initiative, shell };
  };

  const instanceOf = (
    payload: Payload,
  ): { initiative: Initiative; instance: Instance } | undefined => {
    const initiative = initiativeOf(payload);
    if (!initiative) {
      return undefined;
    }
    const instance = payload.instanceId ? instances.find(initiative.id, payload.instanceId) : undefined;
    if (!instance || !terminals.isRunning(initiative, instance.key)) {
      view.refresh();
      return undefined;
    }
    return { initiative, instance };
  };

  /**
   * Docs are resolved by path against the same two sources the snapshot uses:
   * the docs folder first, then the initiative's linked files.
   */
  const docOf = async (
    payload: Payload,
  ): Promise<{ initiative: Initiative; doc: Doc } | undefined> => {
    const initiative = initiativeOf(payload);
    if (!initiative) {
      return undefined;
    }
    const files = await listDocFiles(context, initiative);
    const doc =
      files.find((d) => d.path === payload.docPath) ??
      initiative.docs.find((d) => d.path === payload.docPath);
    if (!doc) {
      view.refresh();
      return undefined;
    }
    return { initiative, doc };
  };

  /** A docs subfolder named by a payload, only if the listing really has it. */
  const docFolderOf = async (
    payload: Payload,
  ): Promise<{ initiative: Initiative; folder: DocFolder } | undefined> => {
    const initiative = initiativeOf(payload);
    if (!initiative || !payload.docPath) {
      return undefined;
    }
    const folder = await findDocFolder(context, initiative, payload.docPath);
    if (!folder) {
      view.refresh();
      return undefined;
    }
    return { initiative, folder };
  };

  /** Initiatives with a removal in flight, from confirmation to the end. */
  const removing = new Set<string>();

  const requireRoot = async (): Promise<string | undefined> => {
    const current = await findRepoRoot();
    if (!current) {
      vscode.window.showErrorMessage('Agent"R"Us needs an open folder that is a git repository.');
    }
    return current;
  };

  /** False when the user dismissed the skill prompt, i.e. nothing was opened. */
  const openAgent = async (initiative: Initiative, chosen: Agent): Promise<boolean> => {
    const claudeCommand = vscode.workspace
      .getConfiguration("agentrus")
      .get<string>("claudeCommand", "claude");

    // Claude refuses to --add-dir a directory that does not exist yet.
    const docs = await ensureDocsDir(context, initiative);

    // An agent with no skill gets asked once, on its first launch — including
    // when the answer is "none", so it is never asked twice.
    if (!chosen.skill && !chosen.skillChosen) {
      const skill = await pickSkill(
        initiative.worktreePath,
        chosen.skill ?? "",
        `Startup skill for ${chosen.role} — ${initiative.name}`,
      );
      if (skill === undefined) {
        return false;
      }
      await store.updateAgent(initiative.id, chosen.role, {
        skill: skill || undefined,
        skillChosen: true,
      });
      view.refresh();
    }

    // updateAgent mutates the stored agent in place, and the caller holds that
    // same object — but read it back rather than rely on that.
    const agent = store.find(initiative.id)?.agents.find((a) => a.role === chosen.role) ?? chosen;

    // Never resumed: every click is a new conversation under a new name.
    if (initiative.base) {
      const instance = newInstance(initiative, agent);
      const instanceSettings = await ensureHookSettings(context, initiative, agent, instance.id);
      instances.add(instance);
      terminals.open(initiative, {
        key: instance.key,
        name: instance.sessionName,
        icon: agentIcon(agent),
        command: launchCommand(
          claudeCommand,
          instance.sessionName,
          agent,
          false,
          docs,
          instanceSettings,
          mcp?.configPath,
        ),
      });
      return true;
    }

    // Rewritten on every launch, so an agent whose conversation predates the
    // status hooks starts reporting as soon as it is next opened.
    const settings = await ensureHookSettings(context, initiative, agent);

    // Disk is the source of truth for create-vs-resume: resuming a name with
    // no session behind it opens claude's picker and eats any queued prompt,
    // so the `started` flag alone (stale after a terminal closed before its
    // first message) is not enough to decide.
    const name = sessionName(initiative, agent);
    const started = agent.started ?? false;
    const resume = (await sessionExists(initiative.worktreePath, name)) ?? started;

    const created = terminals.open(initiative, {
      key: agentKey(agent),
      name,
      icon: agentIcon(agent),
      command: launchCommand(claudeCommand, name, agent, resume, docs, settings),
    });

    // The conversation exists the moment we launch: from here on we resume it.
    if (created && !started) {
      await store.updateAgent(initiative.id, agent.role, { started: true });
      view.refresh();
    }
    return true;
  };

  /** Runs one of a hub's rows on whatever the hub was opened on. */
  const hub = async (title: string, payload: Payload, rows: HubRow[]): Promise<void> => {
    const picked = await vscode.window.showQuickPick(rows, {
      title,
      placeHolder: "Everything here is also on the right-click menu.",
    });
    if (picked) {
      await vscode.commands.executeCommand(picked.command, payload);
    }
  };

  context.subscriptions.push(
    vscode.commands.registerCommand("agentrus.refresh", async () => {
      const current = await findRepoRoot();
      if (current) {
        await store.reconcile(current);
      }
      await resolveCurrent();
      await resolveWorkbenchBranch();
      view.refresh();
    }),

    vscode.commands.registerCommand("agentrus.createInitiative", async () => {
      const current = await requireRoot();
      if (current) {
        await createInitiative(current, store, view);
        await resolveCurrent();
        view.refresh();
      }
    }),

    vscode.commands.registerCommand("agentrus.openAgent", async (payload: Payload) => {
      const found = agentOf(payload);
      if (found) {
        await openAgent(found.initiative, found.agent);
      }
    }),

    vscode.commands.registerCommand("agentrus.openAllAgents", async (payload: Payload) => {
      const initiative = initiativeOf(payload);
      if (!initiative) {
        return;
      }
      for (const agent of initiative.agents) {
        // Dismissing an agent's skill prompt stops the whole batch. Skipping to
        // the next one instead would mean pressing Esc once per agent, and
        // still ending up with terminals for the ones already past.
        if (!(await openAgent(initiative, agent))) {
          return;
        }
      }
    }),

    vscode.commands.registerCommand("agentrus.openWorktreeWindow", async (payload: Payload) => {
      const initiative = initiativeOf(payload);
      if (initiative) {
        await vscode.commands.executeCommand(
          "vscode.openFolder",
          vscode.Uri.file(initiative.worktreePath),
          { forceNewWindow: true },
        );
      }
    }),

    vscode.commands.registerCommand("agentrus.openWorktreeHere", async (payload: Payload) => {
      const initiative = initiativeOf(payload);
      if (initiative) {
        // Reloads the window onto the worktree. Terminals do not survive that,
        // but conversations do: the disk check resumes them on the next click.
        await vscode.commands.executeCommand(
          "vscode.openFolder",
          vscode.Uri.file(initiative.worktreePath),
          { forceNewWindow: false },
        );
      }
    }),

    vscode.commands.registerCommand("agentrus.openSettings", async () => {
      await vscode.commands.executeCommand("workbench.action.openSettings", "@ext:bmonteiro.agentrus");
    }),

    // Cog on an initiative. Every row is also a right-click entry, so the two
    // paths never disagree about what is available.
    vscode.commands.registerCommand("agentrus.configureInitiative", async (payload: Payload) => {
      const initiative = initiativeOf(payload);
      if (!initiative) {
        return;
      }
      await hub(initiative.name, payload, [
        { label: "$(run-all) Open All Agents", command: "agentrus.openAllAgents" },
        { label: "$(person-add) Add Agent", command: "agentrus.addAgent" },
        { label: "$(add) New Shell", command: "agentrus.newShell" },
        { label: "$(new-file) Add Doc", command: "agentrus.addDoc" },
        { label: "$(folder-opened) Reveal Docs Folder", command: "agentrus.revealDocsFolder" },
        {
          label: "$(arrow-swap) Open Worktree in This Window",
          description: initiative.worktreePath,
          command: "agentrus.openWorktreeHere",
        },
        {
          label: "$(empty-window) Open Worktree in New Window",
          command: "agentrus.openWorktreeWindow",
        },
        ...(initiative.base
          ? [{ label: "$(archive) Archive Workbench Docs", command: "agentrus.archiveWorkbenchDocs" }]
          : [
              { label: "$(arrow-up) Move Initiative Up", command: "agentrus.moveInitiativeUp" },
              { label: "$(arrow-down) Move Initiative Down", command: "agentrus.moveInitiativeDown" },
              { label: "$(trash) Remove Initiative", command: "agentrus.removeInitiative" },
            ]),
      ]);
    }),

    vscode.commands.registerCommand("agentrus.configureAgent", async (payload: Payload) => {
      const found = agentOf(payload);
      if (!found) {
        return;
      }
      const { initiative, agent } = found;
      await hub(`${agent.role} — ${initiative.name}`, payload, [
        {
          label: "$(settings-gear) Change Agent Model",
          description: agent.model,
          command: "agentrus.changeModel",
        },
        {
          label: "$(sparkle) Change Startup Skill",
          description: agent.skill ? `/${agent.skill}` : "none",
          command: "agentrus.changeSkill",
        },
        ...(initiative.base
          ? []
          : [{ label: "$(debug-restart) Start Fresh Session", command: "agentrus.resetSession" }]),
        ...(agent.custom
          ? [{ label: "$(trash) Remove Agent", command: "agentrus.removeAgent" }]
          : []),
      ]);
    }),

    vscode.commands.registerCommand("agentrus.configureShell", async (payload: Payload) => {
      const found = shellOf(payload);
      if (!found) {
        return;
      }
      await hub(`${found.shell.name} — ${found.initiative.name}`, payload, [
        { label: "$(edit) Rename Shell", command: "agentrus.renameShell" },
        { label: "$(trash) Remove Shell", command: "agentrus.removeShell" },
      ]);
    }),

    vscode.commands.registerCommand("agentrus.moveInitiativeUp", async (payload: Payload) => {
      if (await store.moveInitiative(payload.initiativeId, -1)) {
        view.refresh();
      }
    }),

    vscode.commands.registerCommand("agentrus.moveInitiativeDown", async (payload: Payload) => {
      if (await store.moveInitiative(payload.initiativeId, 1)) {
        view.refresh();
      }
    }),

    vscode.commands.registerCommand("agentrus.changeModel", async (payload: Payload) => {
      const found = agentOf(payload);
      if (!found) {
        return;
      }
      const { initiative, agent } = found;
      const picked = await vscode.window.showQuickPick(
        KNOWN_MODELS.map((model) => ({
          label: model,
          description: model === agent.model ? "current" : undefined,
        })),
        { title: `Model for ${agent.role} — ${initiative.name}` },
      );
      if (!picked || picked.label === agent.model) {
        return;
      }
      await store.updateAgent(initiative.id, agent.role, { model: picked.label });
      view.refresh();

      if (terminals.isRunning(initiative, agentKey(agent))) {
        vscode.window.showInformationMessage(
          `${agent.role} will use ${picked.label} next time its terminal starts. Close the running terminal to switch now.`,
        );
      }
    }),

    vscode.commands.registerCommand("agentrus.changeSkill", async (payload: Payload) => {
      const found = agentOf(payload);
      if (!found) {
        return;
      }
      const { initiative, agent } = found;
      const current = agent.skill ?? "";
      const skill = await pickSkill(
        initiative.worktreePath,
        current,
        `Startup skill for ${agent.role} — ${initiative.name}`,
      );
      if (skill === undefined) {
        return;
      }
      // Recorded even when unchanged, so the launch prompt stops asking.
      await store.updateAgent(initiative.id, agent.role, {
        skill: skill || undefined,
        skillChosen: true,
      });
      if (skill === current) {
        return;
      }
      view.refresh();

      if (terminals.isRunning(initiative, agentKey(agent))) {
        vscode.window.showInformationMessage(
          `${agent.role} will ${skill ? `load /${skill}` : "load no skill"} next time its terminal starts. Close the running terminal to switch now.`,
        );
      }
    }),

    vscode.commands.registerCommand("agentrus.addAgent", async (payload: Payload) => {
      const initiative = initiativeOf(payload);
      if (initiative) {
        await addAgent(initiative, store, view);
      }
    }),

    vscode.commands.registerCommand("agentrus.removeAgent", async (payload: Payload) => {
      const found = agentOf(payload);
      if (!found) {
        return;
      }
      const { initiative, agent } = found;
      if (!agent.custom) {
        vscode.window.showInformationMessage(
          `${agent.role} is one of the default agents and cannot be removed.`,
        );
        return;
      }
      const confirmed = await vscode.window.showWarningMessage(
        `Remove the ${agent.role} agent from "${initiative.name}"?`,
        {
          modal: true,
          detail: initiative.base
            ? "Its open sessions close."
            : "Its terminal closes. The conversation's transcript is kept on disk, so adding an agent with this name again later resumes it rather than starting clean — use \"Start fresh session\" before removing if you want it gone for good.",
        },
        "Remove",
      );
      if (confirmed !== "Remove") {
        return;
      }
      for (const instance of instances.list(initiative.id, agent.role)) {
        terminals.disposeKey(initiative, instance.key);
      }
      terminals.disposeKey(initiative, agentKey(agent));
      await removeHookFiles(context, initiative, agent);
      await store.removeAgent(initiative.id, agent.role);
      view.refresh();
    }),

    vscode.commands.registerCommand("agentrus.resetSession", async (payload: Payload) => {
      const found = agentOf(payload);
      if (!found || found.initiative.base) {
        return;
      }
      const { initiative, agent } = found;
      const confirmed = await vscode.window.showWarningMessage(
        `Start a fresh session for ${agent.role} on "${initiative.name}"?`,
        {
          modal: true,
          detail:
            "The current conversation's transcript is deleted from disk; the next launch starts a brand new conversation under the same name.",
        },
        "Delete and start fresh",
      );
      if (confirmed !== "Delete and start fresh") {
        return;
      }
      terminals.disposeKey(initiative, agentKey(agent));
      // Give a just-killed claude a beat to finish writing before its
      // transcript is deleted, so a dying flush cannot resurrect the session.
      await new Promise((resolve) => setTimeout(resolve, 500));
      try {
        await deleteSessions(initiative.worktreePath, sessionName(initiative, agent));
      } catch (error) {
        vscode.window.showErrorMessage(`Could not delete the conversation: ${message(error)}`);
        return;
      }
      await store.updateAgent(initiative.id, agent.role, { started: false });
      view.refresh();
    }),

    vscode.commands.registerCommand("agentrus.revealInstance", (payload: Payload) => {
      const found = instanceOf(payload);
      if (found) {
        terminals.show(found.initiative, found.instance.key);
      }
    }),

    vscode.commands.registerCommand("agentrus.closeInstance", (payload: Payload) => {
      const found = instanceOf(payload);
      if (found) {
        terminals.disposeKey(found.initiative, found.instance.key);
      }
    }),

    vscode.commands.registerCommand("agentrus.newShell", async (payload: Payload) => {
      const initiative = initiativeOf(payload);
      if (!initiative) {
        return;
      }
      const name = await vscode.window.showInputBox({
        title: `New shell — ${initiative.name}`,
        prompt: "A plain terminal in this initiative's directory.",
        value: nextShellName(initiative),
      });
      if (!name) {
        return;
      }
      const shell = await store.addShell(initiative.id, name);
      if (!shell) {
        return;
      }
      view.refresh();
      terminals.open(initiative, {
        key: shellKey(shell),
        name: `${initiative.name}-${shell.name}`,
        icon: "terminal",
      });
    }),

    vscode.commands.registerCommand("agentrus.addDefaultShells", async (payload: Payload) => {
      const initiative = initiativeOf(payload);
      if (!initiative) {
        return;
      }
      const wanted = defaultShells();
      if (wanted.length === 0) {
        vscode.window.showInformationMessage(
          "No default shells configured — set agentrus.defaultShells first.",
        );
        return;
      }
      const missing = wanted.filter(
        (name) => !initiative.shells.some((shell) => shell.name === name),
      );
      for (const name of missing) {
        await store.addShell(initiative.id, name);
      }
      view.refresh();
      vscode.window.showInformationMessage(
        missing.length > 0
          ? `Added ${missing.join(", ")} to "${initiative.name}".`
          : `"${initiative.name}" already has every default shell.`,
      );
    }),

    vscode.commands.registerCommand("agentrus.openShell", (payload: Payload) => {
      const found = shellOf(payload);
      if (found) {
        terminals.open(found.initiative, {
          key: shellKey(found.shell),
          name: `${found.initiative.name}-${found.shell.name}`,
          icon: "terminal",
        });
      }
    }),

    vscode.commands.registerCommand("agentrus.renameShell", async (payload: Payload) => {
      const found = shellOf(payload);
      if (!found) {
        return;
      }
      const { initiative, shell } = found;
      const name = await vscode.window.showInputBox({
        title: `Rename shell — ${initiative.name}`,
        value: shell.name,
        validateInput: (value) => (value.trim() ? undefined : "Give the shell a name."),
      });
      if (!name || name.trim() === shell.name) {
        return;
      }
      await store.renameShell(initiative.id, shell.id, name.trim());
      view.refresh();
      await terminals.rename(initiative, shellKey(shell), `${initiative.name}-${name.trim()}`);
    }),

    vscode.commands.registerCommand("agentrus.removeShell", async (payload: Payload) => {
      const found = shellOf(payload);
      if (!found) {
        return;
      }
      terminals.disposeKey(found.initiative, shellKey(found.shell));
      await store.removeShell(found.initiative.id, found.shell.id);
      view.refresh();
    }),

    vscode.commands.registerCommand("agentrus.addDoc", async (payload: Payload) => {
      const initiative = initiativeOf(payload);
      if (initiative) {
        await addDoc(context, initiative, store, view);
      }
    }),

    vscode.commands.registerCommand("agentrus.revealDocsFolder", async (payload: Payload) => {
      const initiative = initiativeOf(payload);
      if (initiative) {
        const dir = await ensureDocsDir(context, initiative);
        await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(dir));
      }
    }),

    vscode.commands.registerCommand("agentrus.copyArchivePath", async () => {
      const dir = await ensureArchiveRoot(context);
      await vscode.env.clipboard.writeText(dir);
      const reveal = await vscode.window.showInformationMessage(`Copied the archive path: ${dir}`, "Reveal");
      if (reveal === "Reveal") {
        await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(dir));
      }
    }),

    vscode.commands.registerCommand("agentrus.openArchivedDocs", async () => {
      const archives = await listArchives(context);
      if (archives.length === 0) {
        vscode.window.showInformationMessage("No initiatives have been archived yet.");
        return;
      }
      const picked = await vscode.window.showQuickPick(
        archives.map((archive) => ({
          label: archive.name,
          description: `${archive.branch} · archived ${archive.archived.slice(0, 10)}`,
          detail: `${archive.files.length} files`,
          archive,
        })),
        { title: "Open archived docs", matchOnDescription: true },
      );
      if (!picked) {
        return;
      }
      const file = await vscode.window.showQuickPick(
        [
          { label: "$(folder-opened) Reveal in Finder", id: "reveal" as const, name: "" },
          { label: `$(info) ${MANIFEST}`, id: "file" as const, name: MANIFEST },
          ...picked.archive.files.map((name) => ({
            label: `$(file) ${name}`,
            id: "file" as const,
            name,
          })),
        ],
        { title: `Docs of "${picked.archive.name}"` },
      );
      if (!file) {
        return;
      }
      if (file.id === "file") {
        await vscode.commands.executeCommand(
          "vscode.open",
          vscode.Uri.file(join(picked.archive.path, file.name)),
        );
      } else {
        await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(picked.archive.path));
      }
    }),

    // A card cannot hand vscode.open a Uri, so opening a doc goes through here.
    vscode.commands.registerCommand("agentrus.openDoc", async (payload: Payload) => {
      const found = await docOf(payload);
      if (found) {
        await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(found.doc.path));
      }
    }),

    vscode.commands.registerCommand("agentrus.revealDoc", async (payload: Payload) => {
      const found = await docOf(payload);
      if (found) {
        await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(found.doc.path));
      }
    }),

    // For docs living in the docs folder there is nothing to unlink — the
    // folder is the source of truth — so the only way to be rid of one is to
    // delete the file. Behind a modal, since it is a real delete.
    vscode.commands.registerCommand("agentrus.deleteDocFile", async (payload: Payload) => {
      const found = await docOf(payload);
      if (!found) {
        return;
      }
      const { doc } = found;
      const confirmed = await vscode.window.showWarningMessage(
        `Delete "${doc.name}"?`,
        {
          modal: true,
          detail: `This deletes the file at ${doc.path}. It goes to the trash, so it can be recovered from there.`,
        },
        "Delete",
      );
      if (confirmed !== "Delete") {
        return;
      }
      try {
        await vscode.workspace.fs.delete(vscode.Uri.file(doc.path), { useTrash: true });
      } catch (error) {
        vscode.window.showErrorMessage(`Could not delete the doc: ${message(error)}`);
        return;
      }
      // The docs watcher refreshes the view by itself, but not before the
      // command returns.
      view.refresh();
    }),

    vscode.commands.registerCommand("agentrus.revealDocSubfolder", async (payload: Payload) => {
      const found = await docFolderOf(payload);
      if (found) {
        await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(found.folder.path));
      }
    }),

    // Same footing as deleting a file: the folder is the truth, so removing
    // it from the view means removing it from disk — behind a modal, to the
    // trash.
    vscode.commands.registerCommand("agentrus.deleteDocSubfolder", async (payload: Payload) => {
      const found = await docFolderOf(payload);
      if (!found) {
        return;
      }
      const { folder } = found;
      const confirmed = await vscode.window.showWarningMessage(
        `Delete the folder "${folder.rel}" and everything in it?`,
        {
          modal: true,
          detail: `This deletes ${folder.path}. It goes to the trash, so it can be recovered from there.`,
        },
        "Delete folder",
      );
      if (confirmed !== "Delete folder") {
        return;
      }
      try {
        await vscode.workspace.fs.delete(vscode.Uri.file(folder.path), {
          recursive: true,
          useTrash: true,
        });
      } catch (error) {
        vscode.window.showErrorMessage(`Could not delete the folder: ${message(error)}`);
        return;
      }
      view.refresh();
    }),

    vscode.commands.registerCommand("agentrus.removeDoc", async (payload: Payload) => {
      const found = await docOf(payload);
      if (!found) {
        return;
      }
      // Unlink only. Deleting the user's file because they tidied a card away
      // would be a nasty surprise.
      await store.removeDoc(found.initiative.id, found.doc.id);
      view.refresh();
    }),

    vscode.commands.registerCommand("agentrus.removeInitiative", async (payload: Payload) => {
      const initiative = initiativeOf(payload);
      if (!initiative || initiative.base) {
        return;
      }
      // A second run against the same worktree would trip over the first.
      if (removing.has(initiative.id)) {
        vscode.window.showInformationMessage(`"${initiative.name}" is already being removed.`);
        return;
      }
      removing.add(initiative.id);
      try {
        const current = await requireRoot();
        if (current) {
          await removeInitiative(context, current, initiative, store, terminals, view);
          await resolveCurrent();
          view.refresh();
        }
      } finally {
        removing.delete(initiative.id);
      }
    }),

    vscode.commands.registerCommand("agentrus.removeInitiatives", async () => {
      const current = await requireRoot();
      if (!current) {
        return;
      }
      const picked = await vscode.window.showQuickPick(
        store
          .all()
          .filter((i) => !i.base && !removing.has(i.id))
          .map((initiative) => ({
            label: initiative.name,
            description: initiative.managed ? initiative.branch : "no worktree of its own",
            initiative,
          })),
        {
          title: "Remove initiatives",
          placeHolder: "Pick the initiatives to remove",
          canPickMany: true,
        },
      );
      // Another removal may have started while the picker was open.
      const initiatives = (picked ?? [])
        .map((row) => row.initiative)
        .filter((i) => !removing.has(i.id));
      if (initiatives.length === 0) {
        return;
      }
      for (const initiative of initiatives) {
        removing.add(initiative.id);
      }
      try {
        if (initiatives.length === 1) {
          await removeInitiative(context, current, initiatives[0], store, terminals, view);
        } else {
          await removeInitiatives(context, current, initiatives, store, terminals, view);
        }
        await resolveCurrent();
        view.refresh();
      } finally {
        for (const initiative of initiatives) {
          removing.delete(initiative.id);
        }
      }
    }),

    // Running Workbench agents keep going: only the folder moves, and an empty
    // one takes its place for them to keep writing into.
    vscode.commands.registerCommand("agentrus.archiveWorkbenchDocs", async (payload: Payload) => {
      const initiative = initiativeOf(payload);
      if (!initiative?.base) {
        return;
      }
      const confirmed = await vscode.window.showWarningMessage(
        "Move Workbench's docs to the archive?",
        {
          modal: true,
          detail: `The docs folder moves to ${archiveRoot(context)} and an empty one replaces it. Running Workbench agents are not touched.`,
        },
        "Archive docs",
      );
      if (confirmed !== "Archive docs") {
        return;
      }
      // The Workbench stores no branch: the manifest gets what its header shows.
      const branch = await currentRef(initiative.worktreePath).catch(() => undefined);
      const head = await headSha(initiative.worktreePath).catch(() => undefined);
      try {
        await archiveDocs(context, { ...initiative, branch }, head);
        await ensureDocsDir(context, initiative);
      } catch (error) {
        vscode.window.showErrorMessage(`Could not archive the Workbench docs: ${message(error)}`);
        view.refresh();
        return;
      }
      // Recorded in the manifest, so they go with the folder.
      for (const doc of [...initiative.docs]) {
        await store.removeDoc(initiative.id, doc.id);
      }
      view.refresh();
    }),
  );
}

export function deactivate(): void {
  // Terminals and views are disposed through context.subscriptions.
}

interface HubRow extends vscode.QuickPickItem {
  command: string;
}

async function findRepoRoot(): Promise<string | undefined> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder || folder.uri.scheme !== "file") {
    return undefined;
  }
  // The MAIN repo root, even when the window has a worktree open: git
  // operations, worktree naming and initiative storage all key off it, so a
  // worktree window behaves exactly like the main one.
  return mainRepoRoot(folder.uri.fsPath);
}

/** First unused "shell N", so deleting one does not suggest a duplicate. */
function nextShellName(initiative: Initiative): string {
  const taken = new Set(initiative.shells.map((shell) => shell.name));
  for (let n = 1; ; n += 1) {
    if (!taken.has(`shell ${n}`)) {
      return `shell ${n}`;
    }
  }
}

/**
 * The skill picker, shared by the launch prompt and the change command.
 * Returns undefined when dismissed and "" for an explicit "no skill" — the
 * caller has to tell those apart to decide whether the question was answered.
 */
async function pickSkill(
  worktreePath: string,
  current: string,
  title: string,
): Promise<string | undefined> {
  const found = await availableSkills(worktreePath);
  const picked = await vscode.window.showQuickPick(
    [
      { label: "$(close) No skill", id: "none" as const },
      ...found.map((name) => ({
        label: name,
        description: name === current ? "current" : undefined,
        id: "skill" as const,
      })),
      { label: "$(edit) Type a name…", id: "custom" as const },
    ],
    {
      title,
      placeHolder:
        "Sent as the first message every time this agent's terminal starts, with the docs directory as its argument.",
    },
  );
  if (!picked) {
    return undefined;
  }
  if (picked.id === "none") {
    return "";
  }
  if (picked.id === "skill") {
    return picked.label;
  }

  const entered = await vscode.window.showInputBox({
    title,
    value: current,
    placeHolder: "my-architect-skill",
  });
  if (entered === undefined) {
    return undefined;
  }
  return entered.trim().replace(/^\/+/, "");
}

async function addAgent(initiative: Initiative, store: Store, view: InitiativesViewProvider): Promise<void> {
  const taken = new Set(initiative.agents.map((agent) => agent.role));

  const role = await vscode.window.showInputBox({
    title: `New agent — ${initiative.name}`,
    prompt: "Names the agent and its conversation. Letters, digits and dashes.",
    placeHolder: "tester",
    validateInput: (value) => {
      const slug = slugify(value);
      if (!slug) {
        return "Give it a name with some letters or digits.";
      }
      // The name reaches a shell command through the session name, so anything
      // slugify would mangle is rejected rather than quietly rewritten.
      if (slug !== value.trim().toLowerCase()) {
        return `Use "${slug}" — letters, digits and dashes only.`;
      }
      return taken.has(slug) ? `"${slug}" already exists in this initiative.` : undefined;
    },
  });
  if (!role) {
    return;
  }
  const name = slugify(role);

  const icon = await vscode.window.showQuickPick(
    AGENT_ICONS.map((codicon) => ({ label: `$(${codicon}) ${codicon}`, codicon })),
    { title: `Icon for ${name}` },
  );
  if (!icon) {
    return;
  }

  const model = await vscode.window.showQuickPick(
    KNOWN_MODELS.map((known) => ({
      label: known,
      description: known === "opus" ? "default" : undefined,
    })),
    { title: `Model for ${name}` },
  );
  if (!model) {
    return;
  }

  const skill = await pickSkill(initiative.worktreePath, "", `Startup skill for ${name}`);
  if (skill === undefined) {
    return;
  }

  const agent: Agent = {
    role: name,
    model: model.label,
    skill: skill || undefined,
    skillChosen: true,
    started: false,
    generation: 1,
    custom: true,
    icon: icon.codicon,
  };
  if (!(await store.addAgent(initiative.id, agent))) {
    vscode.window.showErrorMessage(`"${name}" already exists in this initiative.`);
    return;
  }
  view.refresh();
}

interface WorktreePlan {
  branch: string;
  directory: string;
  /** The ref a new branch is cut from, or the remote branch being tracked. */
  baseRef?: string;
  /** Whether the branch is created as a tracking branch for `baseRef`. */
  track?: boolean;
}

/**
 * Shows what is about to be created and lets any of it be changed. Beats the
 * old behaviour of deriving the branch and directory from the initiative name
 * and never showing them.
 */
async function reviewWorktree(
  title: string,
  plan: WorktreePlan,
  editable: { branch: boolean; baseRef: boolean },
  /** Repo root, to spot a directory that would nest inside the working tree. */
  root: string,
  /** Where a given branch would put its worktree by default. */
  derive: (branch: string) => string,
): Promise<WorktreePlan | undefined> {
  const current = { ...plan };
  // The branch and directory start life coupled; renaming the branch should
  // carry the directory along until the user asserts a directory of their own.
  let directoryPinned = false;
  for (;;) {
    const picked = await vscode.window.showQuickPick(
      [
        {
          label: `$(git-branch) Branch`,
          description: current.branch,
          detail: editable.branch ? undefined : "existing branch — checked out as-is",
          id: "branch" as const,
        },
        { label: `$(folder) Directory`, description: current.directory, id: "directory" as const },
        ...(current.baseRef !== undefined
          ? [
              {
                label: current.track ? `$(cloud) Tracks` : `$(git-commit) Base ref`,
                description: current.baseRef,
                detail: editable.baseRef ? undefined : "fixed by the branch you picked",
                id: "baseRef" as const,
              },
            ]
          : []),
        { label: "$(check) Create worktree", id: "create" as const },
      ],
      { title, placeHolder: "Pick a row to change it, or create the worktree." },
    );
    if (!picked) {
      return undefined;
    }
    if (picked.id === "create") {
      // Git refuses a non-empty directory, but saying so now beats a failed
      // worktree add after the fact.
      if (await isNonEmptyDir(current.directory)) {
        const anyway = await vscode.window.showWarningMessage(
          `${current.directory} already exists and is not empty.`,
          { modal: true, detail: "Git will refuse to create a worktree there." },
          "Change directory",
        );
        if (anyway === "Change directory") {
          continue;
        }
        return undefined;
      }

      // Git nests a worktree inside its own repo without complaint, and the
      // result is a whole checkout sitting untracked in the working tree —
      // something `git add -A`, a linter, or our own recursive .env copier
      // would happily walk into. Worth a word, not a veto: a gitignored
      // subfolder is a legitimate thing to want.
      if (await isInside(root, current.directory)) {
        const anyway = await vscode.window.showWarningMessage(
          `${current.directory} is inside the repository.`,
          {
            modal: true,
            detail:
              "The worktree would show up as an untracked folder in the repo, and anything that walks the tree — git add, linters, the copyToWorktree step — would descend into it. Fine if you have it gitignored.",
          },
          "Use it anyway",
          "Change directory",
        );
        if (anyway === "Change directory") {
          continue;
        }
        if (anyway !== "Use it anyway") {
          return undefined;
        }
      }
      return current;
    }

    if (picked.id === "branch") {
      if (!editable.branch) {
        continue;
      }
      const entered = await vscode.window.showInputBox({
        title: "Branch name",
        value: current.branch,
        validateInput: invalidBranch,
      });
      if (entered) {
        current.branch = entered.trim();
        if (!directoryPinned) {
          current.directory = derive(current.branch);
        }
      }
      continue;
    }

    if (picked.id === "directory") {
      const entered = await vscode.window.showInputBox({
        title: "Worktree directory",
        value: current.directory,
        prompt: "Set this and it stops following the branch name.",
        validateInput: (value) =>
          isAbsolute(value.trim()) ? undefined : "Needs an absolute path.",
      });
      if (entered) {
        current.directory = entered.trim();
        directoryPinned = true;
      }
      continue;
    }

    if (editable.baseRef) {
      const entered = await vscode.window.showInputBox({
        title: "Branch this initiative off which ref?",
        value: current.baseRef,
      });
      if (entered) {
        current.baseRef = entered.trim();
      }
    }
  }
}

async function isNonEmptyDir(path: string): Promise<boolean> {
  try {
    return (await readdir(path)).length > 0;
  } catch {
    // Missing, or not a directory — either way git will have its own say.
    return false;
  }
}

/** Whether `path` sits under `parent`. Both canonicalized: on macOS /tmp is
 * really /private/tmp, and a symlinked path would otherwise look unrelated. */
async function isInside(parent: string, path: string): Promise<boolean> {
  const [a, b] = await Promise.all([canonical(parent), canonical(path)]);
  const rel = relative(a, b);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/** Git's rules for a ref name, enough of them to catch a typo early. */
function invalidBranch(value: string): string | undefined {
  const name = value.trim();
  if (!name) {
    return "Give the branch a name.";
  }
  if (/[\s~^:?*[\\]/.test(name)) {
    return "No spaces, and none of ~ ^ : ? * [ \\";
  }
  if (name.startsWith("/") || name.endsWith("/") || name.includes("//")) {
    return "No leading, trailing or doubled slashes.";
  }
  if (name.includes("..") || name.startsWith("-") || name.endsWith(".lock")) {
    return "Cannot contain \"..\", start with \"-\", or end with \".lock\".";
  }
  return undefined;
}

async function createInitiative(root: string, store: Store, view: InitiativesViewProvider): Promise<void> {
  const existing = store.all();
  const name = await vscode.window.showInputBox({
    title: "New initiative",
    prompt: "Name this initiative — it gets an orchestrator, an architect, a dev, a reviewer, a QA and a generic agent.",
    placeHolder: "Auth revamp",
    validateInput: (value) => invalidName(value, existing),
  });
  if (!name) {
    return;
  }

  const config = vscode.workspace.getConfiguration("agentrus");
  const slug = slugify(name);
  const branch = `${config.get<string>("branchPrefix", "initiative/")}${slug}`;
  const worktreeDir = (forBranch: string): string =>
    join(worktreeRoot(root, config.get<string>("worktreeRoot", "")), slugify(forBranch));
  const proposed = join(worktreeRoot(root, config.get<string>("worktreeRoot", "")), slug);

  const where = await vscode.window.showQuickPick(
    [
      {
        label: "$(repo) Work in this repo",
        detail: root,
        description: "No worktree — agents run in the folder you have open",
        id: "repo" as const,
      },
      {
        label: "$(git-branch) Create a git worktree",
        detail: proposed,
        description: `Isolated checkout on a new branch "${branch}"`,
        id: "worktree" as const,
      },
      {
        label: "$(git-merge) Use an existing branch",
        description: "Isolated checkout on a branch you already have",
        id: "existing" as const,
      },
    ],
    { title: `Where should "${name}" run?` },
  );
  if (!where) {
    return;
  }

  if (where.id === "repo") {
    await store.add(name, root, await currentRef(root), false);
    view.refresh();
    return;
  }

  let plan: WorktreePlan | undefined;
  if (where.id === "worktree") {
    plan = await reviewWorktree(
      `New worktree for "${name}"`,
      { branch, directory: proposed, baseRef: await currentRef(root) },
      { branch: true, baseRef: true },
      root,
      worktreeDir,
    );
  } else {
    const chosen = await pickExistingBranch(root);
    if (!chosen) {
      return;
    }
    plan = await reviewWorktree(
      `Worktree on "${chosen.branch}"`,
      {
        branch: chosen.branch,
        directory: worktreeDir(chosen.branch),
        baseRef: chosen.track ? chosen.remoteRef : undefined,
        track: chosen.track,
      },
      // A local branch's name is not ours to change; a new tracking branch's is.
      { branch: chosen.track, baseRef: false },
      root,
      worktreeDir,
    );
  }
  if (!plan) {
    return;
  }
  const settled = plan;

  let created: Created;
  try {
    created = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Creating worktree for "${name}"…` },
      () => createFromPlan(root, store, name, settled),
    );
  } catch (error) {
    vscode.window.showErrorMessage(message(error));
    return;
  }
  for (const warning of created.warnings) {
    vscode.window.showWarningMessage(warning);
  }
  view.refresh();
  const createdAt = created.initiative.worktreePath;

  // The worktree is where the work happens; most of the time the next step is
  // to look at it. Same move as "Open worktree in this window": the window
  // reloads onto it, and the initiative comes up expanded there.
  const open = await vscode.window.showInformationMessage(
    `"${name}" is ready at ${createdAt}. Open it in this window?`,
    "Open in this window",
  );
  if (open) {
    await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(createdAt), {
      forceNewWindow: false,
    });
  }
}

/**
 * Two initiatives whose names slugify the same would share a docs folder
 * (docs.ts) and produce the same session names (sessions.ts) — each one's
 * agents writing into the other's notes. Caught at creation, the only moment
 * the clash can be introduced. The Workbench is in the list, so no initiative
 * can be named after it.
 */
function invalidName(value: string, initiatives: Initiative[]): string | undefined {
  const slug = slugify(value);
  if (!slug) {
    return "Give it a name with some letters or digits.";
  }
  const clash = initiatives.find((i) => slugify(i.name) === slug);
  return clash
    ? `"${clash.name}" already uses the docs folder "${slug}" — pick a name that differs by more than punctuation.`
    : undefined;
}

interface Created {
  initiative: Initiative;
  warnings: string[];
}

/** What the UI does once the worktree plan is settled. */
async function createFromPlan(
  root: string,
  store: Store,
  name: string,
  plan: WorktreePlan,
): Promise<Created> {
  let created: string;
  try {
    created = await addWorktree(
      root,
      plan.directory,
      plan.branch,
      plan.baseRef ?? plan.branch,
      plan.track,
    );
  } catch (error) {
    throw new Error(`Could not create the worktree: ${message(error)}`);
  }

  // Untracked config (.env and friends) does not travel with `git worktree
  // add`; carry over whatever the user listed.
  const copies = vscode.workspace.getConfiguration("agentrus").get<string[]>("copyToWorktree", []);
  const failures = await seedWorktree(root, created, copies);
  const warnings =
    failures.length > 0
      ? [`Worktree created, but some files were not copied — ${failures.join("; ")}`]
      : [];
  return { initiative: await store.add(name, created, plan.branch, true), warnings };
}

/** The MCP tool's way in: no prompts, so refusals throw the UI's own wording. */
async function createFromSpec(root: string, store: Store, spec: InitiativeSpec): Promise<Created> {
  const name = spec.name.trim();
  const nameProblem = invalidName(name, store.all());
  if (nameProblem) {
    throw new Error(nameProblem);
  }
  if (spec.where === "repo") {
    return { initiative: await store.add(name, root, await currentRef(root), false), warnings: [] };
  }
  return createFromPlan(root, store, name, await planFromSpec(root, spec, name));
}

/**
 * Fills in what the spec leaves out the way the UI proposes it, and refuses
 * what the UI would warn about: a directory inside the repo included, since
 * an MCP caller has nobody to ask "use it anyway".
 */
async function planFromSpec(root: string, spec: InitiativeSpec, name: string): Promise<WorktreePlan> {
  const config = vscode.workspace.getConfiguration("agentrus");
  const parent = worktreeRoot(root, config.get<string>("worktreeRoot", ""));
  const plan =
    spec.where === "worktree"
      ? await newBranchPlan(
          root,
          spec,
          `${config.get<string>("branchPrefix", "initiative/")}${slugify(name)}`,
          parent,
        )
      : await existingBranchPlan(root, spec, parent);

  const branchProblem = invalidBranch(plan.branch);
  if (branchProblem) {
    throw new Error(branchProblem);
  }
  if (!isAbsolute(plan.directory)) {
    throw new Error("Needs an absolute path.");
  }
  if (await isNonEmptyDir(plan.directory)) {
    throw new Error(`${plan.directory} already exists and is not empty.`);
  }
  if (await isInside(root, plan.directory)) {
    throw new Error(`${plan.directory} is inside the repository.`);
  }
  return plan;
}

/** The directory follows the branch, unless both are left out. */
async function newBranchPlan(
  root: string,
  spec: InitiativeSpec,
  defaultBranch: string,
  parent: string,
): Promise<WorktreePlan> {
  const branch = spec.branch ?? defaultBranch;
  await refuseTakenBranch(root, branch);
  return {
    branch,
    directory: spec.directory ?? join(parent, slugify(spec.branch ?? spec.name)),
    baseRef: spec.baseRef ?? (await currentRef(root)),
  };
}

async function existingBranchPlan(
  root: string,
  spec: InitiativeSpec,
  parent: string,
): Promise<WorktreePlan> {
  if (!spec.branch) {
    throw new Error("Name the branch to check out.");
  }
  const local = (await listBranches(root)).some((branch) => branch.name === spec.branch);
  if (local && spec.baseRef) {
    throw new Error(
      `"${spec.branch}" already exists locally, so it cannot be created to track "${spec.baseRef}".`,
    );
  }
  if (local) {
    await refuseTakenBranch(root, spec.branch);
    return { branch: spec.branch, directory: spec.directory ?? join(parent, slugify(spec.branch)) };
  }
  const remotes = await listRemoteBranches(root);
  const remoteRef = spec.baseRef ?? spec.branch;
  if (!remotes.includes(remoteRef)) {
    throw new Error(`No local or remote branch named "${remoteRef}".`);
  }
  const branch = spec.baseRef ? spec.branch : withoutRemote(spec.branch);
  return {
    branch,
    directory: spec.directory ?? join(parent, slugify(branch)),
    baseRef: remoteRef,
    track: true,
  };
}

async function refuseTakenBranch(root: string, name: string): Promise<void> {
  const taken = (await listBranches(root)).find((branch) => branch.name === name)?.worktree;
  if (taken) {
    throw new Error(
      `"${name}" is already checked out in another worktree — git allows only one at a time.`,
    );
  }
}

/**
 * A branch to base the initiative on. Local branches already checked out
 * somewhere are shown but not offered — git allows a branch in one worktree at
 * a time. A remote-only branch gets a local tracking branch instead.
 */
async function pickExistingBranch(
  root: string,
): Promise<{ branch: string; track: boolean; remoteRef?: string } | undefined> {
  let local: Awaited<ReturnType<typeof listBranches>>;
  let remote: string[];
  try {
    [local, remote] = await Promise.all([listBranches(root), listRemoteBranches(root)]);
  } catch (error) {
    vscode.window.showErrorMessage(`Could not list branches: ${message(error)}`);
    return undefined;
  }

  const localNames = new Set(local.map((branch) => branch.name));
  const rows: BranchRow[] = [];

  if (local.length > 0) {
    rows.push({ label: "Local", kind: vscode.QuickPickItemKind.Separator, id: "sep", branch: "" });
    for (const branch of local) {
      rows.push({
        label: branch.name,
        description: branch.worktree ? `in use — ${branch.worktree}` : undefined,
        id: branch.worktree ? "taken" : "local",
        branch: branch.name,
      });
    }
  }

  // Only remotes without a local counterpart: where there is one, pick that.
  const fresh = remote.filter((ref) => !localNames.has(withoutRemote(ref)));
  if (fresh.length > 0) {
    rows.push({ label: "Remote", kind: vscode.QuickPickItemKind.Separator, id: "sep", branch: "" });
    for (const ref of fresh) {
      rows.push({
        label: ref,
        description: "creates a local tracking branch",
        id: "remote",
        branch: ref,
      });
    }
  }

  if (rows.length === 0) {
    vscode.window.showInformationMessage("This repository has no branches to work on yet.");
    return undefined;
  }

  const picked = await vscode.window.showQuickPick(rows, {
    title: "Which branch should this initiative work on?",
    matchOnDescription: true,
  });
  if (!picked || picked.id === "sep") {
    return undefined;
  }
  if (picked.id === "taken") {
    vscode.window.showWarningMessage(
      `"${picked.branch}" is already checked out in another worktree — git allows only one at a time.`,
    );
    return undefined;
  }
  if (picked.id === "remote") {
    return { branch: withoutRemote(picked.branch), track: true, remoteRef: picked.branch };
  }
  return { branch: picked.branch, track: false };
}

interface BranchRow extends vscode.QuickPickItem {
  id: "local" | "taken" | "remote" | "sep";
  branch: string;
}

/** "origin/feature/x" → "feature/x", the name a local branch would take. */
function withoutRemote(ref: string): string {
  return ref.split("/").slice(1).join("/");
}

async function addDoc(
  context: vscode.ExtensionContext,
  initiative: Initiative,
  store: Store,
  view: InitiativesViewProvider,
): Promise<void> {
  const choice = await vscode.window.showQuickPick(
    [
      { label: "$(new-file) New markdown file", id: "new" as const },
      { label: "$(link) Link an existing file", id: "link" as const },
    ],
    { title: `Add a doc to "${initiative.name}"` },
  );
  if (!choice) {
    return;
  }

  if (choice.id === "link") {
    const picked = await vscode.window.showOpenDialog({
      title: "Link a file to this initiative",
      defaultUri: vscode.Uri.file(initiative.worktreePath),
      canSelectMany: false,
    });
    const file = picked?.[0];
    if (!file) {
      return;
    }
    await store.addDoc(initiative.id, basename(file.fsPath), file.fsPath);
    view.refresh();
    await vscode.commands.executeCommand("vscode.open", file);
    return;
  }

  const name = await vscode.window.showInputBox({
    title: `New doc — ${initiative.name}`,
    prompt: "Kept outside the repo, so it is never committed.",
    placeHolder: "Design notes",
    validateInput: (value) => (slugify(value) ? undefined : "Give it a name with some letters or digits."),
  });
  if (!name) {
    return;
  }

  const dir = await ensureDocsDir(context, initiative);
  const uri = vscode.Uri.file(join(dir, `${slugify(name)}.md`));
  try {
    await vscode.workspace.fs.stat(uri);
  } catch {
    // Does not exist yet, so seed it rather than opening a phantom file.
    await vscode.workspace.fs.writeFile(uri, Buffer.from(`# ${name}\n`, "utf8"));
  }

  // No store entry: it lives in the docs folder, so the tree lists it by
  // itself. Only linked files outside the folder need remembering.
  view.refresh();
  await vscode.commands.executeCommand("vscode.open", uri);
}

async function removeInitiative(
  context: vscode.ExtensionContext,
  root: string,
  initiative: Initiative,
  store: Store,
  terminals: Terminals,
  view: InitiativesViewProvider,
): Promise<void> {
  // Nothing on disk is ours to delete: the initiative just pointed at a repo
  // the user already had.
  if (!initiative.managed) {
    const confirmed = await vscode.window.showWarningMessage(
      `Remove initiative "${initiative.name}"?`,
      {
        modal: true,
        detail: "Its agents and shells are forgotten. The repo is not touched — this initiative has no worktree of its own.",
      },
      "Remove",
    );
    if (confirmed !== "Remove") {
      return;
    }
    const docsChoice = await askDocsChoice(context, initiative);
    if (!docsChoice) {
      return;
    }
    await performRemoval(
      context,
      root,
      initiative,
      { deleteBranch: false, docsChoice },
      store,
      terminals,
      view,
      () => {},
    );
    return;
  }

  const confirmed = await vscode.window.showWarningMessage(
    `Remove initiative "${initiative.name}"?`,
    {
      modal: true,
      detail: `This deletes the worktree at ${initiative.worktreePath}. The branch "${initiative.branch}" is kept unless you choose otherwise.`,
    },
    "Remove worktree",
    "Remove worktree and branch",
  );
  if (!confirmed) {
    return;
  }
  const docsChoice = await askDocsChoice(context, initiative);
  if (!docsChoice) {
    return;
  }

  // Asked before anything is touched, and only when it is true: git can fail
  // a removal for other reasons, and those must not be passed off as this.
  const dirty = await hasUncommittedWork(initiative.worktreePath).catch(() => false);
  if (dirty) {
    const force = await vscode.window.showWarningMessage(
      `The worktree for "${initiative.name}" has uncommitted changes or untracked files.`,
      { modal: true, detail: "Removing it discards them." },
      "Discard them and remove",
    );
    if (force !== "Discard them and remove") {
      return;
    }
  }

  const detached = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Removing "${initiative.name}"` },
    (progress) =>
      performRemoval(
        context,
        root,
        initiative,
        { deleteBranch: confirmed === "Remove worktree and branch", docsChoice },
        store,
        terminals,
        view,
        (step) => progress.report({ message: step }),
      ),
  );

  // The initiative is gone by now; what remains is only disk space, so it is
  // reclaimed in the background with its own, quieter progress.
  if (detached) {
    void deleteLeftovers(initiative, detached);
  }
}

/**
 * Asks once for the whole batch, then removes one initiative after another:
 * each closes terminals and moves a worktree aside, and running those side by
 * side only makes them fight over the same repo.
 */
async function removeInitiatives(
  context: vscode.ExtensionContext,
  root: string,
  initiatives: Initiative[],
  store: Store,
  terminals: Terminals,
  view: InitiativesViewProvider,
): Promise<void> {
  const names = initiatives.map((i) => `"${i.name}"`).join(", ");
  const anyManaged = initiatives.some((i) => i.managed);
  const confirmed = await vscode.window.showWarningMessage(
    `Remove ${initiatives.length} initiatives?`,
    {
      modal: true,
      detail: anyManaged
        ? `${names}.\n\nThis deletes their worktrees. Branches are kept unless you choose otherwise.`
        : `${names}.\n\nTheir agents and shells are forgotten. No repo is touched.`,
    },
    ...(anyManaged ? ["Remove worktrees", "Remove worktrees and branches"] : ["Remove"]),
  );
  if (!confirmed) {
    return;
  }

  const withDocs = new Set<string>();
  for (const initiative of initiatives) {
    if (await hasDocs(context, initiative)) {
      withDocs.add(initiative.id);
    }
  }
  let docsChoice: DocsChoice | undefined = "Nothing to keep";
  if (withDocs.size > 0) {
    docsChoice = await vscode.window.showWarningMessage(
      "What should happen to the docs of these initiatives?",
      {
        modal: true,
        detail: `Archive moves each docs folder to ${archiveRoot(context)}, with a note of the branch, commit, agents and linked docs. Delete sends them to the trash. Linked files outside them are never deleted.`,
      },
      "Archive docs",
      "Delete docs",
    );
    if (!docsChoice) {
      return;
    }
  }

  const dirty: Initiative[] = [];
  for (const initiative of initiatives) {
    if (!initiative.managed) {
      continue;
    }
    if (await hasUncommittedWork(initiative.worktreePath).catch(() => false)) {
      dirty.push(initiative);
    }
  }
  let toRemove = initiatives;
  if (dirty.length > 0) {
    const dirtyNames = dirty.map((i) => `"${i.name}"`).join(", ");
    const force = await vscode.window.showWarningMessage(
      `These worktrees have uncommitted changes or untracked files: ${dirtyNames}.`,
      { modal: true, detail: "Removing them discards those changes." },
      "Discard them and remove",
      "Skip those",
    );
    if (!force) {
      return;
    }
    if (force === "Skip those") {
      toRemove = initiatives.filter((i) => !dirty.includes(i));
    }
  }
  if (toRemove.length === 0) {
    return;
  }

  const leftovers: { initiative: Initiative; detached: Detached }[] = [];
  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `Removing ${toRemove.length} initiatives`,
    },
    async (progress) => {
      for (const [index, initiative] of toRemove.entries()) {
        const at = `${index + 1} of ${toRemove.length}, "${initiative.name}"`;
        progress.report({ message: at });
        const detached = await performRemoval(
          context,
          root,
          initiative,
          {
            deleteBranch: confirmed === "Remove worktrees and branches",
            docsChoice: withDocs.has(initiative.id) ? docsChoice : "Nothing to keep",
          },
          store,
          terminals,
          view,
          (step) => progress.report({ message: `${at}: ${step}` }),
        );
        if (detached) {
          leftovers.push({ initiative, detached });
        }
      }
    },
  );

  for (const { initiative, detached } of leftovers) {
    void deleteLeftovers(initiative, detached);
  }
}

interface RemovalChoices {
  deleteBranch: boolean;
  docsChoice: DocsChoice;
}

/**
 * Everything a removal does once the user has answered. Undefined when the
 * worktree could not be removed, which leaves the initiative in place.
 */
async function performRemoval(
  context: vscode.ExtensionContext,
  root: string,
  initiative: Initiative,
  choices: RemovalChoices,
  store: Store,
  terminals: Terminals,
  view: InitiativesViewProvider,
  report: (step: string) => void,
): Promise<Detached | undefined> {
  if (!initiative.managed) {
    terminals.disposeInitiative(initiative);
    await removeInitiativeHookFiles(context, initiative);
    await disposeDocs(context, initiative, choices.docsChoice, undefined);
    await store.remove(initiative.id);
    view.refresh();
    return undefined;
  }

  // Read before the worktree goes, for the archive's manifest.
  const head = await headSha(initiative.worktreePath).catch(() => undefined);

  report("closing its terminals…");
  await terminals.closeInitiative(initiative, 5000);
  await removeInitiativeHookFiles(context, initiative);

  report("removing the worktree…");
  let result: Detached;
  try {
    result = await detachWorktree(root, initiative.worktreePath);
  } catch (error) {
    vscode.window.showErrorMessage(
      `Could not remove the worktree for "${initiative.name}": ${message(error)}`,
    );
    return undefined;
  }

  if (choices.deleteBranch && initiative.branch) {
    try {
      await deleteBranch(root, initiative.branch, true);
    } catch (error) {
      vscode.window.showWarningMessage(
        `Worktree removed, but the branch "${initiative.branch}" is still there: ${message(error)}`,
      );
    }
  }

  report("tidying up its docs…");
  await disposeDocs(context, initiative, choices.docsChoice, head);
  await store.remove(initiative.id);
  view.refresh();
  return result;
}

async function deleteLeftovers(initiative: Initiative, detached: Detached): Promise<void> {
  const left = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Window,
      title: `Deleting the old files of "${initiative.name}"`,
    },
    () => deleteDetached(initiative.worktreePath, detached),
  );
  if (left.length === 0) {
    return;
  }
  const reveal = await vscode.window.showWarningMessage(
    `"${initiative.name}" is removed, but some of its files are still on disk: ${left.join(", ")}. ` +
      "Something may still be writing there — a dev server or a container with a mount on it.",
    "Reveal",
  );
  if (reveal === "Reveal") {
    await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(left[0]));
  }
}

type DocsChoice = "Archive docs" | "Delete docs" | "Nothing to keep";

/** Undefined when the user dismissed the question, which cancels the removal. */
async function askDocsChoice(
  context: vscode.ExtensionContext,
  initiative: Initiative,
): Promise<DocsChoice | undefined> {
  if (!(await hasDocs(context, initiative))) {
    return "Nothing to keep";
  }
  return vscode.window.showWarningMessage(
    `What should happen to the docs of "${initiative.name}"?`,
    {
      modal: true,
      detail: `Archive moves the docs folder to ${archiveRoot(context)}, with a note of the branch, commit, agents and linked docs. Delete sends the docs folder to the trash. Linked files outside it are never deleted.`,
    },
    "Archive docs",
    "Delete docs",
  );
}

/**
 * Runs after the worktree is gone, so a failure here only reports: the
 * initiative is removed either way.
 */
async function disposeDocs(
  context: vscode.ExtensionContext,
  initiative: Initiative,
  choice: DocsChoice,
  head: string | undefined,
): Promise<void> {
  const dir = docsDir(context, initiative);
  try {
    if (choice === "Archive docs") {
      await archiveDocs(context, initiative, head);
    } else if (choice === "Delete docs") {
      await trashDocs(context, initiative);
    } else {
      await rm(dir, { recursive: true, force: true });
    }
  } catch (error) {
    vscode.window.showErrorMessage(`Could not dispose of the docs at ${dir}: ${message(error)}`);
  }
}

/**
 * Skills claude can actually invoke here: the user's own and the repo's.
 * Plugin-provided skills are not enumerated; those can still be typed in.
 */
async function availableSkills(worktreePath: string): Promise<string[]> {
  const names = new Set<string>();
  for (const dir of [
    join(homedir(), ".claude", "skills"),
    join(worktreePath, ".claude", "skills"),
  ]) {
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      try {
        await stat(join(dir, entry, "SKILL.md"));
        names.add(entry);
      } catch {
        // Not a skill folder.
      }
    }
  }
  return [...names].sort();
}

function worktreeRoot(root: string, configured: string): string {
  if (!configured) {
    return join(dirname(root), `${basename(root)}-worktrees`);
  }
  return isAbsolute(configured) ? configured : resolve(root, configured);
}
