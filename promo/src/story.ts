/**
 * The whole 30-second story as data: what the real sidebar is fed on every
 * frame, plus the mock VS Code chrome around it (quick picks, terminals,
 * cursor, captions). Every function here is a pure function of the frame
 * number, because Remotion renders frames out of order and in parallel.
 */

export const FPS = 30;
export const DURATION = 900;

/** Design size in CSS px; the composition scales it up to 1920x1080. */
export const W = 1280;
export const H = 720;

export const LAYOUT = {
  titleBar: 30,
  statusBar: 22,
  activityBar: 48,
  sidebarWidth: 370,
  viewHeader: 35,
  editorTabs: 35,
  panelHeight: 390,
};
export const SIDEBAR_X = LAYOUT.activityBar;
export const SIDEBAR_Y = LAYOUT.titleBar + LAYOUT.viewHeader;
export const SIDEBAR_H = H - LAYOUT.titleBar - LAYOUT.viewHeader - LAYOUT.statusBar;
export const EDITOR_X = SIDEBAR_X + LAYOUT.sidebarWidth + 1;

/** The beats, in frames. */
export const T = {
  titleOut: 55,
  plusClick: 150,
  nameTypeStart: 158,
  nameTypeEnd: 196,
  nameEnter: 202,
  whereHover: 220,
  whereAccept: 236,
  reviewAccept: 262,
  billingAppears: 268,
  architectClick: 320,
  architectWorking: 345,
  runAllClick: 386,
  planDoc: 410,
  rfcDoc: 435,
  devServer: 450,
  qaRuns: 470,
  architectNeedsYou: 490,
  workbenchFocus: 540,
  wbArchitectClick: 570,
  promptTypeStart: 592,
  promptTypeEnd: 640,
  createCall: 650,
  authAppears: 668,
  startCall: 705,
  briefed: 722,
  wbIdle: 748,
  endCard: 780,
};

// ---------------------------------------------------------------- snapshot

type Activity = "working" | "needs-you" | "idle";
type Match = Record<string, string>;

interface AgentCard {
  role: string;
  model: string;
  skill?: string;
  icon: string;
  custom: boolean;
  started: boolean;
  running: boolean;
  activity?: Activity;
  instances: { id: string; name: string; activity?: Activity }[];
}

const ROLES: [string, string, string | undefined][] = [
  ["orchestrator", "broadcast", "orchestrator"],
  ["architect", "compass", "architect"],
  ["dev", "tools", "dev"],
  ["reviewer", "search", "audit"],
  ["qa", "beaker", "qa"],
  ["generic", "comment-discussion", undefined],
];

/** Each role's state from the given override; idle-and-closed by default. */
function agents(overrides: Record<string, Partial<AgentCard>>): AgentCard[] {
  return ROLES.map(([role, icon, skill]) => ({
    role,
    icon,
    skill,
    model: "opus",
    custom: false,
    started: false,
    running: false,
    instances: [],
    ...overrides[role],
  }));
}

const live = (activity?: Activity): Partial<AgentCard> => ({ started: true, running: true, activity });

const doc = (initiative: string, name: string, folder = "") => ({
  name,
  path: `/docs/${initiative}/${folder ? `${folder}/` : ""}${name}`,
  linked: false,
  folder,
});

const at = (f: number, t: number) => f >= t;

/** Billing's agents come up one after the other once "Open All Agents" is clicked. */
const stagger = (f: number, index: number) => at(f, T.runAllClick + 6 + index * 8);

export function snapshotAt(f: number) {
  const wbInstance = at(f, T.wbArchitectClick)
    ? [
        {
          id: "5e1c90ab",
          name: "Workbench-architect-5e1c90ab",
          activity: (at(f, T.wbIdle) ? "idle" : at(f, T.createCall - 8) ? "working" : undefined) as
            | Activity
            | undefined,
        },
      ]
    : [];

  const workbench = {
    id: "workbench",
    name: "Workbench",
    worktreePath: "/Users/you/Workspace/acme",
    managed: false,
    base: true,
    branch: "main",
    agents: agents({
      orchestrator: { started: true },
      architect: { started: true, instances: wbInstance },
      dev: {
        started: true,
        instances: [{ id: "3f2a9c1b", name: "Workbench-dev-3f2a9c1b", activity: "working" }],
      },
    }),
    docs: [doc("workbench", "triage.md")],
    docFolders: [],
    shells: [],
  };

  const hotfix = {
    id: "hotfix",
    name: "Invoice rounding hotfix",
    worktreePath: "/Users/you/Workspace/acme",
    managed: false,
    base: false,
    agents: agents({}),
    docs: [],
    docFolders: [],
    shells: [],
  };

  const billingArchitect: Activity | undefined = at(f, T.architectNeedsYou)
    ? "needs-you"
    : at(f, T.architectWorking)
      ? "working"
      : undefined;
  const billing = {
    id: "billing",
    name: "Billing migration",
    branch: "initiative/billing-migration",
    worktreePath: "/Users/you/Workspace/acme-worktrees/billing-migration",
    managed: true,
    base: false,
    agents: agents({
      architect: at(f, T.architectClick) ? live(billingArchitect) : {},
      orchestrator: stagger(f, 0) ? live("working") : {},
      dev: stagger(f, 1) ? live("working") : {},
      reviewer: stagger(f, 2) ? live(at(f, T.qaRuns) ? "idle" : undefined) : {},
      qa: stagger(f, 3) ? live("idle") : {},
      generic: stagger(f, 4) ? live() : {},
    }),
    docFolders: at(f, T.qaRuns) ? [{ rel: "qa-runs", name: "qa-runs", path: "/docs/billing/qa-runs" }] : [],
    docs: [
      ...(at(f, T.qaRuns)
        ? ["01-invoice-list.png", "02-refund-modal.png", "results.csv"].map((name) =>
            doc("billing", name, "qa-runs"),
          )
        : []),
      ...(at(f, T.planDoc) ? [doc("billing", "plan.md")] : []),
      ...(at(f, T.rfcDoc) ? [doc("billing", "rfc-ledger.md")] : []),
    ],
    shells: [
      { id: "s1", name: "dev server", running: at(f, T.devServer) },
      { id: "s2", name: "logs", running: false },
    ],
  };

  const auth = {
    id: "auth",
    name: "Auth revamp",
    branch: "initiative/auth-revamp",
    worktreePath: "/Users/you/Workspace/acme-worktrees/auth-revamp",
    managed: true,
    base: false,
    agents: agents({ architect: at(f, T.briefed) ? live("working") : {} }),
    docs: at(f, T.briefed) ? [doc("auth", "BRIEF-architect.md")] : [],
    docFolders: [],
    shells: [
      { id: "a1", name: "dev server", running: false },
      { id: "a2", name: "logs", running: false },
    ],
  };

  return {
    hasRepo: true,
    initiatives: [
      workbench,
      hotfix,
      ...(at(f, T.billingAppears) ? [billing] : []),
      ...(at(f, T.authAppears) ? [auth] : []),
    ],
  };
}

export function collapsedAt(f: number): string[] {
  const keys = ["hotfix", "workbench:shells"];
  if (at(f, T.billingAppears) && !at(f, T.workbenchFocus)) keys.push("workbench");
  if (at(f, T.workbenchFocus)) keys.push("billing", "workbench:docs");
  if (at(f, T.authAppears)) keys.push("auth:shells");
  return keys;
}

export const expandedAt = (_f: number): string[] => [];

export const MATCH = {
  billingArchitect: { webviewSection: "agent", initiativeId: "billing", role: "architect" },
  billingAgents: { webviewSection: "agents-group", initiativeId: "billing" },
  wbArchitect: { webviewSection: "agent", initiativeId: "workbench", role: "architect" },
  authHeader: { webviewSection: "initiative", initiativeId: "auth" },
} satisfies Record<string, Match>;

export function hoverAt(f: number): Match | undefined {
  if (f >= 300 && f < T.architectClick + 4) return MATCH.billingArchitect;
  if (f >= 362 && f < T.runAllClick + 4) return MATCH.billingAgents;
  if (f >= 556 && f < T.wbArchitectClick + 4) return MATCH.wbArchitect;
  return undefined;
}

const ease = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2);
export const progress = (f: number, from: number, to: number) => ease((f - from) / (to - from));

export function scrollAt(f: number) {
  if (!at(f, T.authAppears)) return undefined;
  return { target: MATCH.authHeader, offset: 120, progress: progress(f, T.authAppears + 2, T.authAppears + 30) };
}

/** Rows flash blue as they appear. */
export function freshAt(f: number) {
  const flashes: [Match, number][] = [
    [{ webviewSection: "initiative", initiativeId: "billing" }, T.billingAppears],
    [{ webviewSection: "initiative", initiativeId: "auth" }, T.authAppears],
    [{ webviewSection: "doc-file", docPath: "/docs/billing/plan.md" }, T.planDoc],
    [{ webviewSection: "doc-file", docPath: "/docs/billing/rfc-ledger.md" }, T.rfcDoc],
    [{ webviewSection: "doc-folder", docPath: "/docs/billing/qa-runs" }, T.qaRuns],
    [{ webviewSection: "doc-file", docPath: "/docs/auth/BRIEF-architect.md" }, T.briefed],
    [{ webviewSection: "instance", instanceId: "5e1c90ab" }, T.wbArchitectClick],
  ];
  return flashes
    .filter(([, t]) => f >= t && f < t + 24)
    .map(([match, t]) => ({ match, amount: 1 - (f - t) / 24 }));
}

/** What the sidebar must report the position of, for the cursor. */
export const MEASURE: Match[] = [MATCH.billingArchitect, MATCH.billingAgents, MATCH.wbArchitect];

// ---------------------------------------------------------------- cursor

export type Point = { x: number; y: number };
/** A cursor target: a fixed point, or a sidebar card (index into MEASURE) and how to aim at it. */
export type Target = Point | { measure: number; aim: "label" | "runAll" };

export const PLUS: Point = { x: SIDEBAR_X + LAYOUT.sidebarWidth - 52, y: LAYOUT.titleBar + LAYOUT.viewHeader / 2 };
const QUICK_PICK_ITEM: Point = { x: W / 2 - 40, y: 152 };
const REST_EDITOR: Point = { x: 860, y: 230 };
const REST_TERMINAL: Point = { x: 900, y: 560 };

export const CURSOR: { f: number; at: Target }[] = [
  { f: 100, at: { x: 820, y: 420 } },
  { f: 146, at: PLUS },
  { f: 176, at: { x: W / 2 + 120, y: 92 } },
  { f: 214, at: QUICK_PICK_ITEM },
  { f: 240, at: { x: W / 2 - 40, y: 178 } },
  { f: 288, at: { x: W / 2 - 40, y: 178 } },
  { f: 316, at: { measure: 0, aim: "label" } },
  { f: 352, at: { measure: 0, aim: "label" } },
  { f: 382, at: { measure: 1, aim: "runAll" } },
  { f: 420, at: { measure: 1, aim: "runAll" } },
  { f: 450, at: REST_EDITOR },
  { f: 545, at: REST_EDITOR },
  { f: 566, at: { measure: 2, aim: "label" } },
  { f: 584, at: { measure: 2, aim: "label" } },
  { f: 610, at: REST_TERMINAL },
];
export const CLICKS = [T.plusClick, T.whereAccept, T.reviewAccept, T.architectClick, T.runAllClick, T.wbArchitectClick];
export const CURSOR_VISIBLE = { from: 96, to: T.endCard };

// ---------------------------------------------------------------- quick pick

export interface QuickPickItem {
  icon: string;
  label: string;
  description?: string;
  detail?: string;
}

export interface QuickPick {
  title: string;
  input: string;
  placeholder?: string;
  caret: boolean;
  prompt?: string;
  items: QuickPickItem[];
  active: number;
}

const typed = (text: string, f: number, from: number, to: number) =>
  text.slice(0, Math.round(text.length * Math.min(1, Math.max(0, (f - from) / (to - from)))));

export function quickPickAt(f: number): QuickPick | undefined {
  if (f < T.plusClick + 2 || f >= T.reviewAccept + 2) return undefined;
  if (f < T.nameEnter) {
    return {
      title: "New initiative",
      input: typed("Billing migration", f, T.nameTypeStart, T.nameTypeEnd),
      placeholder: "Auth revamp",
      caret: true,
      prompt:
        "Name this initiative — it gets an orchestrator, an architect, a dev, a reviewer, a QA and a generic agent. (Press 'Enter' to confirm or 'Escape' to cancel)",
      items: [],
      active: -1,
    };
  }
  if (f < T.whereAccept + 2) {
    return {
      title: 'Where should "Billing migration" run?',
      input: "",
      caret: true,
      items: [
        {
          icon: "repo",
          label: "Work in this repo",
          description: "No worktree — agents run in the folder you have open",
          detail: "~/Workspace/acme",
        },
        {
          icon: "git-branch",
          label: "Create a git worktree",
          description: 'Isolated checkout on a new branch "initiative/billing-migration"',
          detail: "~/Workspace/acme-worktrees/billing-migration",
        },
        { icon: "git-merge", label: "Use an existing branch", description: "Isolated checkout on a branch you already have" },
      ],
      active: f < T.whereHover ? 0 : 1,
    };
  }
  return {
    title: 'New worktree for "Billing migration"',
    input: "",
    placeholder: "Pick a row to change it, or create the worktree.",
    caret: true,
    items: [
      { icon: "git-branch", label: "Branch", description: "initiative/billing-migration" },
      { icon: "folder", label: "Directory", description: "~/Workspace/acme-worktrees/billing-migration" },
      { icon: "git-commit", label: "Base ref", description: "main" },
      { icon: "check", label: "Create worktree" },
    ],
    active: 3,
  };
}

// ---------------------------------------------------------------- terminals

export interface TermLine {
  text: string;
  /** Frame it starts appearing; typed out until `done` if given. */
  from: number;
  done?: number;
  kind?: "command" | "prompt" | "tool" | "result" | "text" | "question" | "option" | "dim";
}

export interface Terminal {
  id: string;
  name: string;
  icon: string;
  iconClass?: string;
  opens: number;
  lines: TermLine[];
}

const DOCS = "~/…/agentrus/docs";

export const TERMINALS: Terminal[] = [
  {
    id: "billing-architect",
    name: "Billing migration-architect",
    icon: "compass",
    iconClass: "role-architect",
    opens: T.architectClick + 2,
    lines: [
      {
        kind: "command",
        text: `claude --name 'Billing migration-architect' --model opus -- '/architect docs-dir: ${DOCS}/billing-migration'`,
        from: T.architectClick + 4,
        done: T.architectClick + 14,
      },
      { kind: "prompt", text: `/architect docs-dir: ${DOCS}/billing-migration`, from: T.architectClick + 20 },
      { kind: "tool", text: "Reading the billing module and the initiative docs…", from: T.architectWorking },
      { kind: "tool", text: "Write(plan.md)", from: T.planDoc - 4 },
      { kind: "result", text: "Wrote 12 steps: ledger schema, refund flow, invoice export", from: T.planDoc },
      { kind: "question", text: "Refunds: post them to the tenant's ledger, or to the shared one?", from: T.architectNeedsYou },
      { kind: "option", text: "❯ 1. Tenant ledger", from: T.architectNeedsYou + 4 },
      { kind: "option", text: "  2. Shared ledger", from: T.architectNeedsYou + 6 },
    ],
  },
  ...["orchestrator", "dev", "reviewer", "qa", "generic"].map((role, index) => ({
    id: `billing-${role}`,
    name: `Billing migration-${role}`,
    icon: ROLES.find(([r]) => r === role)![1],
    iconClass: role === "generic" ? undefined : `role-${role}`,
    opens: T.runAllClick + 6 + [0, 1, 2, 3, 4][index] * 8,
    lines: [],
  })),
  { id: "dev-server", name: "dev server", icon: "terminal", opens: T.devServer, lines: [] },
  {
    id: "wb-architect",
    name: "Workbench-architect-5e1c90ab",
    icon: "compass",
    iconClass: "role-architect",
    opens: T.wbArchitectClick + 2,
    lines: [
      {
        kind: "command",
        text: `claude --name 'Workbench-architect-5e1c90ab' --model opus --mcp-config …/agentrus.json -- '/architect docs-dir: ${DOCS}/workbench'`,
        from: T.wbArchitectClick + 4,
        done: T.wbArchitectClick + 12,
      },
      {
        kind: "prompt",
        text: "Spin up Auth revamp in a new worktree and brief its architect on the SSO plan.",
        from: T.promptTypeStart,
        done: T.promptTypeEnd,
      },
      { kind: "tool", text: 'agentrus · create_initiative(name: "Auth revamp", where: "worktree")', from: T.createCall },
      { kind: "result", text: 'Created "Auth revamp" on initiative/auth-revamp', from: T.authAppears },
      {
        kind: "tool",
        text: 'agentrus · start_agents(initiative: "Auth revamp", agents: [{ role: "architect", input: "SSO plan: …" }])',
        from: T.startCall,
      },
      { kind: "result", text: "architect: created · brief written to BRIEF-architect.md", from: T.briefed },
      { kind: "text", text: "Auth revamp is up, and its architect is reading the brief.", from: T.wbIdle },
    ],
  },
];

export function activeTerminalAt(f: number): string | undefined {
  if (f >= T.wbArchitectClick + 2) return "wb-architect";
  if (f >= T.architectClick + 2) return "billing-architect";
  return undefined;
}

export function visibleText(line: TermLine, f: number): string | undefined {
  if (f < line.from) return undefined;
  return line.done ? typed(line.text, f, line.from, line.done) : line.text;
}

// ---------------------------------------------------------------- captions

export const CAPTIONS: { from: number; to: number; text: string }[] = [
  { from: 48, to: 128, text: "Run a team of Claude agents across all your work." },
  { from: 136, to: 292, text: "Every piece of work gets its own worktree, agents, docs and shells." },
  { from: 300, to: 535, text: "See at a glance who's working, and who needs you." },
  { from: 545, to: 775, text: "Workbench agents spin up initiatives and brief agents themselves." },
];
