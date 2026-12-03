import { useEffect, useState } from "react";
import { AbsoluteFill, continueRender, delayRender, interpolate, staticFile, useCurrentFrame } from "remotion";
import { Rect, useSidebar } from "./Sidebar";
import {
  activeTerminalAt,
  CAPTIONS,
  CLICKS,
  CURSOR,
  CURSOR_VISIBLE,
  EDITOR_X,
  H,
  LAYOUT,
  PLUS,
  Point,
  progress,
  quickPickAt,
  SIDEBAR_X,
  SIDEBAR_Y,
  T,
  Target,
  TermLine,
  TERMINALS,
  visibleText,
  W,
} from "./story";

const C = {
  bg: "#f8f8f8",
  editor: "#ffffff",
  border: "#e5e5e5",
  fg: "#3b3b3b",
  dim: "#767676",
  accent: "#005fb8",
  listActive: "#e8e8e8",
  selection: "#cce4f7",
  ui: '-apple-system, BlinkMacSystemFont, "Segoe WPC", "Segoe UI", sans-serif',
  mono: '"SF Mono", Menlo, Monaco, "Courier New", monospace',
};

const ROLE_COLOURS: Record<string, string> = {
  "role-orchestrator": "#652d90",
  "role-architect": "#1a85ff",
  "role-dev": "#0598bc",
  "role-reviewer": "#bc05bc",
  "role-qa": "#d18616",
};

function Icon({ name, size = 16, color, style }: { name: string; size?: number; color?: string; style?: React.CSSProperties }) {
  return <span className={`codicon codicon-${name}`} style={{ fontSize: size, color, ...style }} />;
}

/** Codicons come from the webview's own font; hold the first frame until it is in. */
function useCodicons() {
  const [handle] = useState(() => delayRender("Loading codicons"));
  useEffect(() => {
    document.fonts.load('16px "codicon"').then(() => continueRender(handle));
  }, [handle]);
}

export function Promo() {
  const frame = useCurrentFrame();
  useCodicons();
  const sidebar = useSidebar();

  const zoom = interpolate(frame, [T.endCard, T.endCard + 30], [1, 0.94], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const blur = interpolate(frame, [T.endCard, T.endCard + 30], [0, 6], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });

  return (
    <AbsoluteFill style={{ background: "#e9edf2" }}>
      <link rel="stylesheet" href={staticFile("dist/codicon.css")} />
      <AbsoluteFill style={{ transform: `scale(${zoom})`, transformOrigin: "50% 50%", filter: `blur(${blur}px)` }}>
        <div style={{ position: "absolute", left: 0, top: 0, width: W, height: H, transform: "scale(1.5)", transformOrigin: "0 0", background: C.bg, fontFamily: C.ui, fontSize: 13, color: C.fg, overflow: "hidden" }}>
          <TitleBar />
          <ActivityBar />
          <SidebarHeader pressed={Math.abs(frame - T.plusClick) < 4} />
          <div style={{ position: "absolute", left: SIDEBAR_X, top: SIDEBAR_Y }}>{sidebar.element}</div>
          <div style={{ position: "absolute", left: SIDEBAR_X + LAYOUT.sidebarWidth, top: LAYOUT.titleBar, bottom: LAYOUT.statusBar, width: 1, background: C.border }} />
          <Editor />
          <Panel />
          <StatusBar />
          <QuickPickView />
          <Cursor rects={sidebar.rects} />
        </div>
      </AbsoluteFill>
      <Caption />
      <TitleCard />
      <EndCard />
    </AbsoluteFill>
  );
}

// ---------------------------------------------------------------- chrome

function TitleBar() {
  return (
    <div style={{ position: "absolute", left: 0, right: 0, top: 0, height: LAYOUT.titleBar, background: C.bg, borderBottom: `1px solid ${C.border}`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, color: C.dim }}>
      <div style={{ position: "absolute", left: 12, display: "flex", gap: 8 }}>
        {["#ff5f57", "#febc2e", "#28c840"].map((c) => (
          <div key={c} style={{ width: 12, height: 12, borderRadius: 6, background: c }} />
        ))}
      </div>
      acme
    </div>
  );
}

function ActivityBar() {
  const icons = ["files", "search", "source-control", "debug-alt", "extensions"];
  return (
    <div style={{ position: "absolute", left: 0, top: LAYOUT.titleBar, bottom: LAYOUT.statusBar, width: LAYOUT.activityBar, background: C.bg, borderRight: `1px solid ${C.border}`, display: "flex", flexDirection: "column", alignItems: "center", paddingTop: 6, gap: 4 }}>
      {icons.map((name) => (
        <div key={name} style={{ height: 44, display: "flex", alignItems: "center" }}>
          <Icon name={name} size={24} color="#868686" />
        </div>
      ))}
      <div style={{ height: 44, width: LAYOUT.activityBar, display: "flex", alignItems: "center", justifyContent: "center", borderLeft: `2px solid ${C.accent}`, boxSizing: "border-box" }}>
        <img src={staticFile("agentrus.svg")} style={{ width: 24, height: 24 }} />
      </div>
    </div>
  );
}

function SidebarHeader({ pressed }: { pressed: boolean }) {
  return (
    <div style={{ position: "absolute", left: SIDEBAR_X, top: LAYOUT.titleBar, width: LAYOUT.sidebarWidth, height: LAYOUT.viewHeader, display: "flex", alignItems: "center", padding: "0 8px 0 20px", boxSizing: "border-box", fontSize: 11, letterSpacing: "0.04em", color: C.fg }}>
      <span style={{ fontWeight: 400 }}>AGENT"R"US: INITIATIVES</span>
      <span style={{ marginLeft: "auto", display: "flex", gap: 4 }}>
        {["add", "refresh", "ellipsis"].map((name, i) => (
          <span
            key={name}
            style={{
              display: "flex",
              padding: 3,
              borderRadius: 4,
              background: i === 0 && pressed ? "rgba(184,184,184,0.45)" : "transparent",
            }}
          >
            <Icon name={name} />
          </span>
        ))}
      </span>
    </div>
  );
}

function StatusBar() {
  return (
    <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: LAYOUT.statusBar, background: C.bg, borderTop: `1px solid ${C.border}`, display: "flex", alignItems: "center", gap: 14, padding: "0 10px", fontSize: 12, color: C.fg }}>
      <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
        <Icon name="git-branch" size={14} /> main
      </span>
      <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
        <Icon name="error" size={14} /> 0 <Icon name="warning" size={14} /> 0
      </span>
    </div>
  );
}

// ---------------------------------------------------------------- editor

const CODE: [string, string][] = [
  ["kw", "export async function"],
  ["fn", " postRefund"],
  ["", "(invoice: Invoice, amount: Money) {"],
  ["", "\n  const ledger = await ledgers.forTenant(invoice.tenantId);"],
  ["", "\n  if (amount.gt(invoice.paid)) {"],
  ["kw", "\n    throw new"],
  ["", " RefundTooLarge(invoice.id, amount);"],
  ["", "\n  }"],
  ["", "\n  await ledger.post({ kind: "],
  ["str", '"refund"'],
  ["", ", invoice: invoice.id, amount });"],
  ["", "\n  return ledger.balance(invoice.tenantId);"],
  ["", "\n}"],
];

function Editor() {
  const colours: Record<string, string> = { kw: "#0000ff", fn: "#795e26", str: "#a31515", "": "#3b3b3b" };
  return (
    <div style={{ position: "absolute", left: EDITOR_X, right: 0, top: LAYOUT.titleBar, bottom: LAYOUT.statusBar, background: C.editor }}>
      <div style={{ height: LAYOUT.editorTabs, background: C.bg, borderBottom: `1px solid ${C.border}`, display: "flex" }}>
        <div style={{ background: C.editor, padding: "0 14px", display: "flex", alignItems: "center", gap: 6, borderRight: `1px solid ${C.border}`, borderTop: `1px solid ${C.accent}` }}>
          <Icon name="symbol-method" size={14} color="#3178c6" /> refunds.ts
        </div>
      </div>
      <pre style={{ margin: 0, padding: "14px 0 0 0", fontFamily: C.mono, fontSize: 13, lineHeight: "20px", display: "flex" }}>
        <span style={{ color: "#adadad", textAlign: "right", width: 48, paddingRight: 18 }}>
          {Array.from({ length: 10 }, (_, i) => `${i + 1}\n`).join("")}
        </span>
        <span>
          {CODE.map(([kind, text], i) => (
            <span key={i} style={{ color: colours[kind] }}>
              {text}
            </span>
          ))}
        </span>
      </pre>
    </div>
  );
}

// ---------------------------------------------------------------- terminal panel

function Panel() {
  const frame = useCurrentFrame();
  const open = progress(frame, T.architectClick, T.architectClick + 10);
  if (open <= 0) return null;
  const height = LAYOUT.panelHeight * open;
  const active = activeTerminalAt(frame);
  const terminal = TERMINALS.find((t) => t.id === active);
  const tabs = TERMINALS.filter((t) => frame >= t.opens);

  return (
    <div style={{ position: "absolute", left: EDITOR_X, right: 0, bottom: LAYOUT.statusBar, height, background: C.editor, borderTop: `1px solid ${C.border}`, overflow: "hidden" }}>
      <div style={{ height: 34, display: "flex", alignItems: "center", gap: 22, padding: "0 16px", fontSize: 11, letterSpacing: "0.04em", color: C.dim }}>
        <span>PROBLEMS</span>
        <span>OUTPUT</span>
        <span style={{ color: C.fg, borderBottom: `1px solid ${C.fg}`, paddingBottom: 4, marginTop: 5 }}>TERMINAL</span>
      </div>
      <div style={{ display: "flex", height: LAYOUT.panelHeight - 34 }}>
        <div style={{ flex: 1, padding: "4px 18px", fontFamily: C.mono, fontSize: 12, lineHeight: "19px", overflow: "hidden" }}>
          {terminal?.lines.map((line, i) => <Line key={i} line={line} frame={frame} />)}
          {terminal && <span style={{ display: "inline-block", width: 7, height: 15, background: frame % 30 < 18 ? C.fg : "transparent", verticalAlign: "middle" }} />}
        </div>
        <div style={{ width: 230, borderLeft: `1px solid ${C.border}`, padding: "2px 0", fontSize: 12 }}>
          {tabs.map((tab) => {
            const age = frame - tab.opens;
            return (
              <div
                key={tab.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "3px 10px",
                  background: tab.id === active ? C.listActive : age < 16 ? `rgba(26,133,255,${0.14 * (1 - age / 16)})` : "transparent",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                }}
              >
                <Icon name={tab.icon} size={14} color={tab.iconClass ? ROLE_COLOURS[tab.iconClass] : C.fg} />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{tab.name}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function Line({ line, frame }: { line: TermLine; frame: number }) {
  const text = visibleText(line, frame);
  if (text === undefined) return null;
  const base: React.CSSProperties = { whiteSpace: "pre-wrap", wordBreak: "break-word", margin: "0 0 4px" };
  switch (line.kind) {
    case "command":
      return (
        <div style={{ ...base, color: C.dim }}>
          <span style={{ color: "#388a34" }}>~/Workspace/acme $ </span>
          {text}
        </div>
      );
    case "prompt":
      return (
        <div style={{ ...base, background: "#f3f3f3", padding: "4px 8px", borderRadius: 4, color: C.fg }}>
          <span style={{ color: C.dim }}>&gt; </span>
          {text}
        </div>
      );
    case "tool":
      return (
        <div style={{ ...base, marginBottom: 0 }}>
          <span style={{ color: "#388a34" }}>⏺ </span>
          {text}
        </div>
      );
    case "result":
      return <div style={{ ...base, color: C.dim }}>{"  ⎿  "}{text}</div>;
    case "question":
      return (
        <div style={{ ...base, marginTop: 6, color: "#e51400", fontWeight: 600 }}>
          {"? "}
          {text}
        </div>
      );
    case "option":
      return <div style={{ ...base, marginBottom: 0, color: text.startsWith("❯") ? C.accent : C.fg }}>{text}</div>;
    default:
      return (
        <div style={{ ...base }}>
          <span style={{ color: C.fg }}>⏺ </span>
          {text}
        </div>
      );
  }
}

// ---------------------------------------------------------------- quick pick

function QuickPickView() {
  const frame = useCurrentFrame();
  const pick = quickPickAt(frame);
  if (!pick) return null;
  return (
    <div style={{ position: "absolute", left: W / 2 - 300, top: LAYOUT.titleBar + 8, width: 600, background: "#ffffff", borderRadius: 8, boxShadow: "0 0 8px 2px rgba(0,0,0,0.16)", border: `1px solid ${C.border}`, padding: "6px 0 6px", fontSize: 13 }}>
      <div style={{ textAlign: "center", fontSize: 12, color: C.fg, padding: "2px 0 6px", fontWeight: 600 }}>{pick.title}</div>
      <div style={{ margin: "0 8px", border: `1px solid ${C.accent}`, borderRadius: 4, padding: "4px 6px", height: 18, display: "flex", alignItems: "center" }}>
        <span style={{ color: pick.input ? C.fg : "#9a9a9a" }}>{pick.input || (pick.placeholder ?? "")}</span>
        {pick.input && <span style={{ width: 1, height: 15, background: frame % 30 < 18 ? C.fg : "transparent", marginLeft: 1 }} />}
      </div>
      {pick.prompt && <div style={{ padding: "8px 12px 4px", fontSize: 12, color: C.fg }}>{pick.prompt}</div>}
      {pick.items.length > 0 && (
        <div style={{ marginTop: 6 }}>
          {pick.items.map((item, i) => (
            <div key={item.label} style={{ margin: "0 6px", padding: "4px 8px", borderRadius: 3, background: i === pick.active ? C.selection : "transparent" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <Icon name={item.icon} />
                <span>{item.label}</span>
                {item.description && <span style={{ color: C.dim, fontSize: 12, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" }}>{item.description}</span>}
              </div>
              {item.detail && <div style={{ color: C.dim, fontSize: 12, paddingLeft: 22 }}>{item.detail}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- cursor

function resolve(target: Target, rects: Rect[]): Point | undefined {
  if ("x" in target) return target;
  const rect = rects[target.measure];
  if (!rect) return undefined;
  const y = SIDEBAR_Y + rect.y + rect.height / 2;
  return target.aim === "runAll" ? { x: SIDEBAR_X + rect.x + rect.width - 40, y } : { x: SIDEBAR_X + rect.x + 90, y };
}

function Cursor({ rects }: { rects: Rect[] }) {
  const frame = useCurrentFrame();
  if (frame < CURSOR_VISIBLE.from || frame >= CURSOR_VISIBLE.to) return null;

  const next = CURSOR.findIndex((k) => k.f > frame);
  const to = next === -1 ? CURSOR[CURSOR.length - 1] : CURSOR[next];
  const from = next <= 0 ? to : CURSOR[next - 1];
  const a = resolve(from.at, rects) ?? resolve(to.at, rects) ?? PLUS;
  const b = resolve(to.at, rects) ?? a;
  const t = next <= 0 ? 1 : progress(frame, from.f, to.f);
  const x = a.x + (b.x - a.x) * t;
  const y = a.y + (b.y - a.y) * t;

  const click = CLICKS.find((c) => frame >= c && frame < c + 14);
  const ripple = click === undefined ? 0 : (frame - click) / 14;
  const press = CLICKS.some((c) => Math.abs(frame - c) <= 2) ? 0.85 : 1;

  return (
    <>
      {click !== undefined && (
        <div style={{ position: "absolute", left: x - 16 * ripple, top: y - 16 * ripple, width: 32 * ripple, height: 32 * ripple, borderRadius: "50%", border: `2px solid ${C.accent}`, opacity: 1 - ripple }} />
      )}
      <svg width="20" height="24" viewBox="0 0 20 24" style={{ position: "absolute", left: x - 2, top: y - 2, transform: `scale(${press})`, transformOrigin: "2px 2px", filter: "drop-shadow(0 1px 1.5px rgba(0,0,0,0.35))" }}>
        <path d="M2 2 L2 19 L6.5 15 L9.5 22 L12.5 20.7 L9.6 14 L15.5 14 Z" fill="#111" stroke="#fff" strokeWidth="1.4" strokeLinejoin="round" />
      </svg>
    </>
  );
}

// ---------------------------------------------------------------- overlays

function Caption() {
  const frame = useCurrentFrame();
  const caption = CAPTIONS.find((c) => frame >= c.from && frame < c.to);
  if (!caption) return null;
  const opacity = Math.min(1, (frame - caption.from) / 8, (caption.to - frame) / 8);
  const rise = (1 - Math.min(1, (frame - caption.from) / 10)) * 12;
  return (
    <div style={{ position: "absolute", left: 0, right: 0, bottom: 44, display: "flex", justifyContent: "center", opacity, transform: `translateY(${rise}px)` }}>
      <div style={{ background: "rgba(20, 24, 31, 0.9)", color: "#fff", fontFamily: C.ui, fontSize: 34, fontWeight: 600, padding: "14px 30px", borderRadius: 16, letterSpacing: "-0.01em", boxShadow: "0 10px 30px rgba(0,0,0,0.25)" }}>
        {caption.text}
      </div>
    </div>
  );
}

function TitleCard() {
  const frame = useCurrentFrame();
  const opacity = interpolate(frame, [0, 8, T.titleOut - 10, T.titleOut], [1, 1, 1, 0], { extrapolateRight: "clamp" });
  if (opacity <= 0) return null;
  return <Wordmark opacity={opacity} scale={1 + frame * 0.0012} veil={0.82} />;
}

function EndCard() {
  const frame = useCurrentFrame();
  const opacity = interpolate(frame, [T.endCard + 6, T.endCard + 26], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  if (opacity <= 0) return null;
  return <Wordmark opacity={opacity} scale={0.96 + 0.04 * opacity} veil={0.7} />;
}

function Wordmark({ opacity, scale, veil }: { opacity: number; scale: number; veil: number }) {
  return (
    <AbsoluteFill style={{ background: `rgba(248, 248, 248, ${veil})`, opacity, display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column", gap: 28 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 32, transform: `scale(${scale})` }}>
        <img src={staticFile("agentrus.svg")} style={{ width: 132, height: 132 }} />
        <span style={{ fontFamily: C.ui, fontSize: 132, fontWeight: 700, letterSpacing: "-0.03em", color: "#1f2328" }}>Agent"R"Us</span>
      </div>
    </AbsoluteFill>
  );
}
