import { useEffect, useRef, useState } from "react";
import { continueRender, delayRender, staticFile, useCurrentFrame } from "remotion";
import {
  collapsedAt,
  expandedAt,
  freshAt,
  hoverAt,
  LAYOUT,
  MEASURE,
  scrollAt,
  SIDEBAR_H,
  snapshotAt,
} from "./story";

export type Rect = { x: number; y: number; width: number; height: number } | null;

/**
 * Drives the real sidebar webview in an iframe. Each frame posts that frame's
 * state and holds the render (delayRender) until the page answers
 * "rendered", so Remotion never captures a half-drawn sidebar.
 *
 * A hook rather than a component: the measurements it returns position the
 * cursor elsewhere in the same tree, and the render is released in an effect,
 * i.e. after the commit that drew the cursor at those measurements.
 */
export function useSidebar() {
  const frame = useCurrentFrame();
  const iframe = useRef<HTMLIFrameElement>(null);
  const [loadHandle] = useState(() => delayRender("Loading the sidebar webview"));
  const [loaded, setLoaded] = useState(false);
  const pending = useRef<{ id: number; handle: number } | null>(null);
  const [answered, setAnswered] = useState<{ id: number; rects: Rect[] }>({ id: -1, rects: [] });

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (data?.type === "rendered" && pending.current?.id === data.id) {
        setAnswered({ id: data.id, rects: data.rects });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    const target = iframe.current?.contentWindow;
    if (!loaded || !target) return;
    if (pending.current) continueRender(pending.current.handle);
    pending.current = { id: frame, handle: delayRender(`Sidebar frame ${frame}`) };
    target.postMessage(
      {
        type: "frame",
        id: frame,
        snapshot: snapshotAt(frame),
        collapsed: collapsedAt(frame),
        expanded: expandedAt(frame),
        hover: hoverAt(frame),
        scroll: scrollAt(frame),
        fresh: freshAt(frame),
        measure: MEASURE,
        spin: (frame * 12) % 360,
      },
      "*",
    );
  }, [frame, loaded]);

  useEffect(() => {
    if (pending.current && answered.id === pending.current.id) {
      continueRender(pending.current.handle);
      pending.current = null;
    }
  }, [answered]);

  const element = (
    <iframe
      ref={iframe}
      src={staticFile("sidebar.html")}
      onLoad={() => {
        setLoaded(true);
        continueRender(loadHandle);
      }}
      style={{ width: LAYOUT.sidebarWidth, height: SIDEBAR_H, border: "none", display: "block" }}
    />
  );
  return { element, rects: answered.rects };
}
