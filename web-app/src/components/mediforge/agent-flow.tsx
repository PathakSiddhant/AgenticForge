"use client";

import {
  ArrowsLeftRightIcon,
  CalendarCheckIcon,
  CalendarXIcon,
  ChatCircleIcon,
  DatabaseIcon,
  FilePdfIcon,
  IdentificationCardIcon,
  MagnifyingGlassIcon,
  MicrophoneIcon,
  PaperPlaneTiltIcon,
  PhoneIcon,
  SparkleIcon,
  WhatsappLogoIcon,
} from "@phosphor-icons/react/dist/ssr";
import type { Icon } from "@phosphor-icons/react";
import { motion, useReducedMotion } from "motion/react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

import type { ActionKind, AgentEvent, Channel } from "./types";

type NodeId =
  | Exclude<Channel, "dashboard">
  | "agent"
  | "check"
  | "book"
  | "lookup"
  | "reschedule"
  | "cancel"
  | "schedule"
  | "slip"
  | "notify";

const CHANNEL_NODES: [NodeId, string, Icon][] = [
  ["web", "Web chat", ChatCircleIcon],
  ["voice", "Voice", MicrophoneIcon],
  ["whatsapp", "WhatsApp", WhatsappLogoIcon],
  ["phone", "Phone", PhoneIcon],
];
// Short labels, so the diagram keeps its wires on a laptop with the console open.
const TOOL_NODES: [NodeId, string, Icon][] = [
  ["check", "Check slots", MagnifyingGlassIcon],
  ["book", "Book", CalendarCheckIcon],
  ["lookup", "Find booking", IdentificationCardIcon],
  ["reschedule", "Reschedule", ArrowsLeftRightIcon],
  ["cancel", "Cancel", CalendarXIcon],
];
const OUTPUT_NODES: [NodeId, string, Icon][] = [
  ["schedule", "Live schedule", DatabaseIcon],
  ["slip", "PDF slip", FilePdfIcon],
  ["notify", "WhatsApp ticket", PaperPlaneTiltIcon],
];

const EDGES: [NodeId, NodeId][] = [
  ...CHANNEL_NODES.map(([id]) => [id, "agent"] as [NodeId, NodeId]),
  ...TOOL_NODES.map(([id]) => ["agent", id] as [NodeId, NodeId]),
  ...TOOL_NODES.map(([id]) => [id, "schedule"] as [NodeId, NodeId]),
  ["book", "slip"],
  ["book", "notify"],
  ["reschedule", "slip"],
  ["reschedule", "notify"],
];

const TOOL_KINDS: ActionKind[] = ["check", "book", "lookup", "reschedule", "cancel"];
// Events closer together than this belong to one run of the agent.
const SAME_RUN_MS = 45_000;

export interface FlowRun {
  key: string;
  nodes: Set<NodeId>;
  edges: Set<string>;
}

/** The nodes and connections the most recent piece of work travelled through. */
export function latestRun(events: AgentEvent[]): FlowRun | null {
  const [newest] = events;
  if (!newest) return null;
  const run: AgentEvent[] = [];
  for (const event of events) {
    const gap = new Date(newest.at).getTime() - new Date(event.at).getTime();
    if (gap > SAME_RUN_MS || event.channel !== newest.channel) break;
    if (event.kind === "reply" && event.id !== newest.id) break;
    run.push(event);
    if (event.kind === "message") break;
  }

  const nodes = new Set<NodeId>();
  const edges = new Set<string>();
  const link = (from: NodeId, to: NodeId) => {
    nodes.add(from);
    nodes.add(to);
    edges.add(`${from}>${to}`);
  };
  const channel = newest.channel === "dashboard" ? null : newest.channel;
  if (channel) link(channel, "agent");
  const tools = run.map((e) => e.kind).filter((kind) => TOOL_KINDS.includes(kind)) as NodeId[];
  for (const tool of tools) {
    if (channel) link("agent", tool);
    else nodes.add(tool);
    link(tool, "schedule");
  }
  for (const event of run) {
    if ((event.kind !== "slip" && event.kind !== "notify") || !event.ok) continue;
    const source = tools.find((t) => t === "book" || t === "reschedule");
    if (source) link(source, event.kind);
  }
  return { key: `${newest.id}-${newest.at}`, nodes, edges };
}

const STAGE: Record<NodeId, number> = {
  web: 0, voice: 0, whatsapp: 0, phone: 0,
  agent: 1,
  check: 2, book: 2, lookup: 2, reschedule: 2, cancel: 2,
  schedule: 3, slip: 3, notify: 3,
};

export function AgentFlow({
  run,
  replay,
  working,
  model,
  usingBackup,
  online,
}: {
  run: FlowRun | null;
  /** Changing this number plays the last run again. */
  replay: number;
  /** The channel a request is being handled for right now. */
  working: Channel | null;
  model: string;
  usingBackup: boolean;
  online: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const nodes = useRef(new Map<NodeId, HTMLElement>());
  const [paths, setPaths] = useState<Record<string, string>>({});
  const reducedMotion = useReducedMotion();

  const register = useCallback(
    (id: NodeId) => (element: HTMLElement | null) => {
      if (element) nodes.current.set(id, element);
      else nodes.current.delete(id);
    },
    []
  );

  const measure = useCallback(() => {
    const box = container.current?.getBoundingClientRect();
    if (!box) return;
    const next: Record<string, string> = {};
    for (const [from, to] of EDGES) {
      const a = nodes.current.get(from)?.getBoundingClientRect();
      const b = nodes.current.get(to)?.getBoundingClientRect();
      if (!a || !b || b.left <= a.right) continue; // stacked layout has no wires
      const x1 = a.right - box.left;
      const y1 = a.top + a.height / 2 - box.top;
      const x2 = b.left - box.left;
      const y2 = b.top + b.height / 2 - box.top;
      const bend = (x2 - x1) * 0.55;
      next[`${from}>${to}`] = `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
    }
    setPaths(next);
  }, []);

  useLayoutEffect(() => {
    // The observer also fires once as soon as it starts watching.
    const observer = new ResizeObserver(measure);
    if (container.current) observer.observe(container.current);
    document.fonts?.ready.then(measure);
    return () => observer.disconnect();
  }, [measure]);

  const live = new Set<NodeId>(run?.nodes);
  const liveEdges = new Set<string>(run?.edges);
  if (working && working !== "dashboard") {
    live.clear();
    liveEdges.clear();
    live.add(working).add("agent");
    liveEdges.add(`${working}>agent`);
  }
  const playKey = `${run?.key ?? "idle"}-${replay}-${working ?? ""}`;
  const liveWires = Object.entries(paths).filter(([key]) => liveEdges.has(key));
  const delayOf = (edge: string) => STAGE[edge.split(">")[0] as NodeId] * 0.22 + 0.05;

  const renderNode = ([id, label, NodeIcon]: [NodeId, string, Icon]) => {
    const active = live.has(id);
    return (
      <div
        key={id}
        ref={register(id)}
        data-node={id}
        data-active={active}
        className={cn(
          "relative z-10 flex min-w-0 items-center gap-2 rounded-md border px-2.5 py-2 text-[13px] transition-colors duration-300",
          active ? "border-accent bg-accent-tint font-medium text-accent-ink" : "border-border bg-background text-ink-muted"
        )}
        style={active && !reducedMotion ? { transitionDelay: `${STAGE[id] * 220}ms` } : undefined}
      >
        <NodeIcon className="size-4 shrink-0" weight={active ? "fill" : "regular"} />
        <span className="truncate">{label}</span>
      </div>
    );
  };

  const column = "flex min-w-0 flex-col justify-center gap-2.5";
  const heading = "mb-0.5 text-xs font-medium text-ink-muted";

  return (
    <div
      ref={container}
      className="relative grid grid-cols-2 gap-x-3 gap-y-5 @[38rem]:grid-cols-[minmax(0,0.85fr)_minmax(0,0.95fr)_minmax(0,0.95fr)_minmax(0,1.1fr)] @[38rem]:gap-x-6 @3xl:gap-x-12 @4xl:gap-x-16"
      aria-label="How a patient request flows through the AI receptionist"
    >
      <svg className="pointer-events-none absolute inset-0 hidden size-full @[38rem]:block" aria-hidden="true">
        {Object.entries(paths).map(([key, d]) => (
          <path key={key} d={d} fill="none" className="stroke-border" strokeWidth={1.25} />
        ))}
        {liveWires.map(([key, d]) => (
          <motion.path
            key={`${key}-${playKey}`}
            data-edge={key}
            d={d}
            fill="none"
            className="stroke-accent"
            strokeWidth={2}
            strokeLinecap="round"
            initial={reducedMotion ? false : { pathLength: 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 1 }}
            transition={{ duration: 0.45, delay: delayOf(key), ease: [0.16, 1, 0.3, 1] }}
          />
        ))}
      </svg>
      {/* A pulse that travels along each wire as the work moves through it. */}
      {!reducedMotion &&
        liveWires.map(([key, d]) => (
          <motion.span
            key={`${key}-${playKey}-pulse`}
            aria-hidden="true"
            className="pointer-events-none absolute left-0 top-0 hidden size-2 rounded-full bg-accent @[38rem]:block"
            style={{ offsetPath: `path("${d}")` }}
            initial={{ offsetDistance: "0%", opacity: 0 }}
            animate={{ offsetDistance: "100%", opacity: [0, 1, 1, 0] }}
            transition={{
              duration: 0.75,
              delay: delayOf(key),
              ease: "linear",
              repeat: working ? Infinity : 2,
              repeatDelay: 0.35,
            }}
          />
        ))}

      <div className={column}>
        <p className={heading}>Patients</p>
        {CHANNEL_NODES.map(renderNode)}
      </div>

      <div className={column}>
        <p className={heading}>Agent</p>
        <div
          ref={register("agent")}
          data-node="agent"
          data-active={live.has("agent")}
          className={cn(
            "relative z-10 rounded-lg border p-3 transition-colors duration-300",
            live.has("agent") ? "border-accent bg-accent-tint" : "border-border-strong bg-surface"
          )}
        >
          {/* Stacked while narrow so nothing is cut off, side by side once there is room. */}
          <div className="flex flex-col items-start gap-2 @3xl:flex-row @3xl:items-center @3xl:gap-2.5">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-accent text-white @3xl:size-9">
              <SparkleIcon className="size-4.5" weight="fill" />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold leading-tight text-ink">AI receptionist</span>
              <span className="mt-0.5 block font-mono text-[11px] leading-snug text-ink-muted">{model || "Gemini"}</span>
            </span>
          </div>
          <p className="mt-3 flex items-start gap-2 text-xs leading-snug text-ink-muted">
            <span
              className={cn(
                "mt-1 size-1.5 shrink-0 rounded-full",
                !online ? "bg-danger" : working ? "animate-pulse bg-accent" : usingBackup ? "bg-warning" : "bg-success"
              )}
            />
            {!online ? "Not reachable" : working ? "Working on a request" : usingBackup ? "On a backup model" : "Ready"}
          </p>
        </div>
      </div>

      <div className={column}>
        <p className={heading}>Actions</p>
        {TOOL_NODES.map(renderNode)}
      </div>

      <div className={column}>
        <p className={heading}>Records</p>
        {OUTPUT_NODES.map(renderNode)}
      </div>
    </div>
  );
}
