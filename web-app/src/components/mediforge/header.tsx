"use client";

import {
  ArrowClockwiseIcon,
  CalendarDotsIcon,
  ChartBarIcon,
  FirstAidKitIcon,
  ListBulletsIcon,
  PlusIcon,
  PulseIcon,
  SparkleIcon,
} from "@phosphor-icons/react/dist/ssr";
import type { Icon } from "@phosphor-icons/react";
import { motion } from "motion/react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { formatDay, indiaTime } from "./lib";
import type { Connection, View } from "./types";

const CONNECTION_TEXT: Record<Connection, { label: string; dot: string }> = {
  connecting: { label: "Connecting to the server...", dot: "bg-ink-subtle" },
  waking: { label: "Waking up the server. This can take about a minute.", dot: "bg-warning animate-pulse" },
  online: { label: "AI and database online", dot: "bg-success" },
  offline: { label: "Server unreachable. Retrying...", dot: "bg-danger" },
  database: { label: "Server is up, but the database is not answering. Retrying...", dot: "bg-danger" },
};

export const VIEWS: { id: View; label: string; icon: Icon }[] = [
  { id: "command", label: "Command center", icon: PulseIcon },
  { id: "schedule", label: "Schedule", icon: CalendarDotsIcon },
  { id: "appointments", label: "Appointments", icon: ListBulletsIcon },
  { id: "insights", label: "Insights", icon: ChartBarIcon },
];

export function Header({
  connection,
  now,
  view,
  onViewChange,
  onRefresh,
  refreshing,
  onNewAppointment,
  onToggleAgent,
  agentOpen,
}: {
  connection: Connection;
  now: Date;
  view: View;
  onViewChange: (view: View) => void;
  onRefresh: () => void;
  refreshing: boolean;
  onNewAppointment: () => void;
  onToggleAgent: () => void;
  agentOpen: boolean;
}) {
  const { key, minutes } = indiaTime(now);
  const hour = Math.floor(minutes / 60);
  const clock = `${hour % 12 || 12}:${String(minutes % 60).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;

  // Arrow keys, Home and End move between the views, as on any tab bar.
  const moveTab = (event: React.KeyboardEvent) => {
    const index = VIEWS.findIndex((v) => v.id === view);
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const next =
      event.key === "Home" ? 0 : event.key === "End" ? VIEWS.length - 1 : step ? (index + step + VIEWS.length) % VIEWS.length : -1;
    if (next < 0) return;
    event.preventDefault();
    onViewChange(VIEWS[next].id);
    document.getElementById(`tab-${VIEWS[next].id}`)?.focus();
  };

  return (
    <header className="shrink-0 border-b border-border bg-background px-4 pt-3 lg:px-6">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-accent text-white">
            <FirstAidKitIcon className="size-5" weight="fill" />
          </span>
          <div className="min-w-0">
            <h1 className="text-lg font-semibold leading-tight tracking-tight text-ink">MediForge</h1>
            <p role="status" className="flex items-center gap-1.5 text-xs text-ink-muted">
              <span className={cn("size-2 shrink-0 rounded-full", CONNECTION_TEXT[connection].dot)} />
              <span className="truncate">{CONNECTION_TEXT[connection].label}</span>
            </p>
          </div>
        </div>

        {/* On a phone the actions take their own row, with short labels. */}
        <div className="flex items-center gap-2 max-sm:w-full sm:ml-auto">
          <p className="mr-2 hidden text-right text-xs text-ink-muted xl:block">
            <span className="block font-mono text-sm font-medium tabular-nums text-ink">{clock}</span>
            {formatDay(key, { weekday: "short", day: "numeric", month: "short" })} IST
          </p>
          <Button variant="ghost" size="icon" onClick={onRefresh} aria-label="Refresh">
            <ArrowClockwiseIcon className={refreshing ? "animate-spin" : ""} />
          </Button>
          <Button variant="outline" onClick={onNewAppointment} className="max-sm:flex-1">
            <PlusIcon />
            <span className="sm:hidden">New</span>
            <span className="hidden sm:inline">New appointment</span>
          </Button>
          <Button onClick={onToggleAgent} aria-expanded={agentOpen} aria-keyshortcuts="a" className="max-sm:flex-[2]">
            <SparkleIcon weight="fill" />
            <span className="sm:hidden">{agentOpen ? "Hide" : "Receptionist"}</span>
            <span className="hidden sm:inline">{agentOpen ? "Hide receptionist" : "Talk to receptionist"}</span>
            <kbd className="hidden rounded-sm border border-white/35 px-1 font-mono text-[10px] leading-4 lg:inline">A</kbd>
          </Button>
        </div>
      </div>

      <nav className="-mb-px mt-2 flex gap-1 overflow-x-auto" role="tablist" aria-label="MediForge views" onKeyDown={moveTab}>
        {VIEWS.map(({ id, label, icon: ViewIcon }) => (
          <button
            key={id}
            role="tab"
            id={`tab-${id}`}
            aria-selected={view === id}
            aria-controls="mediforge-view"
            tabIndex={view === id ? 0 : -1}
            onClick={() => onViewChange(id)}
            className={cn(
              "relative flex shrink-0 items-center gap-2 px-3 py-2.5 text-[13px] font-medium transition-colors",
              view === id ? "text-ink" : "text-ink-muted hover:text-ink"
            )}
          >
            <ViewIcon className={cn("size-4", view === id && "text-accent")} weight={view === id ? "fill" : "regular"} />
            {label}
            {view === id && (
              <motion.span
                layoutId="mediforge-tab"
                className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-accent"
                transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
              />
            )}
          </button>
        ))}
      </nav>
    </header>
  );
}
