import { randomUUID } from "node:crypto";
import * as vscode from "vscode";
import { removeHookFiles } from "./hooks";
import { Agent, Initiative, Role } from "./model";
import { Store } from "./store";
import { Terminals } from "./terminals";

/**
 * One live Workbench agent. Runtime only: it exists while its terminal is
 * open in this window, and nothing about it is stored.
 */
export interface Instance {
  /** First 8 hex of a UUID, short enough to keep the launch command small. */
  id: string;
  initiativeId: string;
  role: Role;
  sessionName: string;
  key: string;
}

export function newInstance(initiative: Initiative, agent: Agent): Instance {
  return instanceFor(initiative, agent.role, randomUUID().slice(0, 8));
}

function instanceFor(initiative: Initiative, role: Role, id: string): Instance {
  return {
    id,
    initiativeId: initiative.id,
    role,
    sessionName: `${initiative.name}-${role}-${id}`,
    key: `agent:${role}:${id}`,
  };
}

export class Instances implements vscode.Disposable {
  private live: Instance[] = [];
  private readonly subscription: vscode.Disposable;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly store: Store,
    private readonly terminals: Terminals,
  ) {
    this.subscription = terminals.onDidChange(() => void this.forgetClosed());
  }

  /**
   * Open its terminal in the same tick: any terminal change prunes instances
   * whose terminal is not running.
   */
  add(instance: Instance): void {
    this.live.push(instance);
  }

  /**
   * A Workbench session whose terminal survived a window reload: the terminal
   * reconnects, the memory of it does not. Recognised by its name, which is
   * the session name `newInstance` gave it.
   */
  /** True when the terminal was taken in. */
  adopt(initiative: Initiative, terminal: vscode.Terminal): boolean {
    const match = /^(.+)-([0-9a-f]{8})$/.exec(terminal.name);
    const prefix = `${initiative.name}-`;
    if (!match || !match[1].startsWith(prefix) || this.terminals.tracks(terminal)) {
      return false;
    }
    const role = match[1].slice(prefix.length);
    if (!initiative.agents.some((agent) => agent.role === role)) {
      return false;
    }
    const instance = instanceFor(initiative, role, match[2]);
    if (this.terminals.isRunning(initiative, instance.key)) {
      return false;
    }
    // Listed before the terminal is, so the change that adopting fires sees it.
    this.live.push(instance);
    this.terminals.adopt(initiative, instance.key, terminal);
    return true;
  }

  all(): Instance[] {
    return [...this.live];
  }

  list(initiativeId: string, role: Role): Instance[] {
    return this.live.filter((i) => i.initiativeId === initiativeId && i.role === role);
  }

  find(initiativeId: string, id: string): Instance | undefined {
    return this.live.find((i) => i.initiativeId === initiativeId && i.id === id);
  }

  /**
   * A closed terminal takes its instance with it, hook files included. The
   * list is settled before the first await: another close can start a second
   * run in the meantime.
   */
  private async forgetClosed(): Promise<void> {
    const running = (instance: Instance): boolean => {
      const initiative = this.store.find(instance.initiativeId);
      return initiative !== undefined && this.terminals.isRunning(initiative, instance.key);
    };
    const closed = this.live.filter((instance) => !running(instance));
    this.live = this.live.filter(running);
    for (const instance of closed) {
      const initiative = this.store.find(instance.initiativeId);
      if (initiative) {
        await removeHookFiles(this.context, initiative, instance, instance.id);
      }
    }
  }

  dispose(): void {
    this.subscription.dispose();
  }
}
