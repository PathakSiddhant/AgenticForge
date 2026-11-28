"use client";

import { ArrowRightIcon, ArrowClockwiseIcon } from "@phosphor-icons/react/dist/ssr";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { AgentFlow, latestRun } from "./agent-flow";
import {
  PATIENTS_PER_SLOT,
  SLOTS,
  addDays,
  byTime,
  formatDay,
  indiaTime,
  modelName,
  seconds,
  shortDay,
  slotMinutes,
  timeAgo,
} from "./lib";
import { ACTION_ICONS, CHANNELS, Panel, StatusBadge } from "./parts";
import type { AgentEvent, Appointment, Channel, Doctor, Health } from "./types";

export const PROMPTS = [
  "Book a skin appointment tomorrow at 11 AM",
  "मुझे सोमवार को बच्चों के डॉक्टर से मिलना है",
  "Kal heart doctor ke kaunse slots free hain?",
  "Can you check my appointment?",
];

interface Props {
  appointments: Appointment[];
  doctors: Doctor[];
  events: AgentEvent[];
  health: Health | null;
  online: boolean;
  hasData: boolean;
  working: Channel | null;
  now: Date;
  onAsk: (prompt?: string) => void;
  onOpenAppointment: (appointment: Appointment) => void;
  onShowSchedule: (date: string) => void;
}

export function CommandCenter(props: Props) {
  const { appointments, doctors, events, health, online, hasData, working, now } = props;
  const [replay, setReplay] = useState(0);
  // The diagram follows the AI receptionist, so changes made by hand at the front desk are left out.
  const run = useMemo(() => latestRun(events.filter((e) => e.channel !== "dashboard")), [events]);
  const primary = health?.models?.find((m) => m.resting_seconds === 0) ?? health?.models?.[0];
  const usingBackup = Boolean(primary && health?.models && primary.model !== health.models[0].model);
  const lastReply = events.find((e) => e.kind === "reply" && e.detail);

  return (
    <div className="@container">
      <div className="grid grid-cols-1 gap-4 @5xl:grid-cols-12">
        <section className="min-w-0 rounded-lg border border-border bg-background @5xl:col-span-12">
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 border-b border-border px-5 py-4">
            <div className="min-w-0">
              <h2 className="text-balance text-lg font-semibold tracking-tight text-ink">
                One agent answers every patient
              </h2>
              <p className="mt-1 max-w-[62ch] text-pretty text-sm text-ink-muted">
                Chat, voice, WhatsApp and phone reach the same receptionist, which books against the live schedule.
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={() => setReplay((n) => n + 1)} disabled={!run}>
              <ArrowClockwiseIcon />
              Replay last action
            </Button>
          </div>
          <div className="@container px-5 pb-5 pt-4">
            <AgentFlow
              run={run}
              replay={replay}
              working={working}
              model={modelName(primary?.model ?? lastReply?.detail)}
              usingBackup={usingBackup}
              online={online}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-border bg-surface/60 px-5 py-3">
            <span className="mr-1 text-xs font-medium text-ink-muted">Try asking</span>
            {PROMPTS.map((prompt) => (
              <button
                key={prompt}
                onClick={() => props.onAsk(prompt)}
                disabled={!online || Boolean(working)}
                className="rounded-full border border-border bg-background px-3 py-1.5 text-left text-xs text-ink transition-colors hover:border-accent hover:text-accent-ink disabled:pointer-events-none disabled:opacity-50"
              >
                {prompt}
              </button>
            ))}
          </div>
        </section>

        <UpNext {...props} className="@5xl:col-span-4" />
        <ActivityFeed events={events} now={now} online={online} onAsk={() => props.onAsk()} className="@5xl:col-span-4" />
        <Workload
          appointments={appointments}
          doctors={doctors}
          hasData={hasData}
          now={now}
          onShowSchedule={props.onShowSchedule}
          className="@5xl:col-span-4"
        />
      </div>
    </div>
  );
}

function ActivityFeed({
  events,
  now,
  online,
  onAsk,
  className,
}: {
  events: AgentEvent[];
  now: Date;
  online: boolean;
  onAsk: () => void;
  className?: string;
}) {
  const reducedMotion = useReducedMotion();
  const shown = events.slice(0, 30);
  return (
    <Panel
      title="Live agent activity"
      className={cn("h-105", className)}
      bodyClassName="overflow-y-auto custom-scrollbar p-0"
      aside={
        <span className="flex items-center gap-1.5 text-xs text-ink-muted">
          <span className={cn("size-1.5 rounded-full", online ? "bg-success" : "bg-ink-subtle")} />
          {online ? "Live" : "Paused"}
        </span>
      }
    >
      {shown.length === 0 ? (
        <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
          <p className="max-w-[34ch] text-sm text-ink-muted">
            Every search, booking and message the agent handles appears here as it happens.
          </p>
          <Button size="sm" variant="outline" onClick={onAsk}>
            Ask the agent something
          </Button>
        </div>
      ) : (
        <ul className="py-1" aria-live="polite">
          <AnimatePresence initial={false}>
            {shown.map((event) => {
              const ActionIcon = ACTION_ICONS[event.kind] ?? ACTION_ICONS.reply;
              const channel = CHANNELS[event.channel] ?? CHANNELS.dashboard;
              const quiet = event.kind === "message" || event.kind === "reply";
              return (
                <motion.li
                  key={`${event.id}-${event.at}`}
                  layout={!reducedMotion}
                  initial={reducedMotion ? false : { opacity: 0, y: -8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
                  className="flex items-start gap-3 px-4 py-2.5"
                >
                  <span
                    className={cn(
                      "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md",
                      !event.ok
                        ? "bg-warning-tint text-warning"
                        : quiet
                          ? "bg-surface text-ink-muted"
                          : "bg-accent-tint text-accent-ink"
                    )}
                  >
                    <ActionIcon className="size-3.5" weight={quiet ? "regular" : "fill"} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={cn("block text-[13px] text-ink", !quiet && "font-medium")}>{event.title}</span>
                    {event.detail && (
                      <span className="block truncate text-xs text-ink-muted" title={event.detail}>
                        {event.kind === "reply" ? modelName(event.detail) : event.detail}
                      </span>
                    )}
                    <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-ink-muted">
                      <channel.icon className="size-3" />
                      {channel.label}
                      <span aria-hidden="true">·</span>
                      {timeAgo(event.at, now)}
                      {event.ms !== null && event.ms > 0 && (
                        <span className="ml-auto font-mono tabular-nums">{seconds(event.ms)}</span>
                      )}
                    </span>
                  </span>
                </motion.li>
              );
            })}
          </AnimatePresence>
        </ul>
      )}
    </Panel>
  );
}

function UpNext({ appointments, doctors, now, hasData, onOpenAppointment, onShowSchedule, className }: Props & { className?: string }) {
  const { key: today, minutes } = indiaTime(now);
  const active = appointments.filter((a) => a.status !== "Cancelled").sort(byTime);
  const laterToday = active.filter(
    (a) => a.date === today && a.status !== "Completed" && slotMinutes(a.time) >= minutes - 30
  );
  const next = laterToday.length ? laterToday : active.filter((a) => a.date > today);
  const day = laterToday.length ? today : next[0]?.date;
  const list = next.filter((a) => a.date === day);
  const specialty = new Map(doctors.map((d) => [d.id, d.specialty]));
  const title = !day
    ? "Next patients"
    : day === today
      ? "Next patients today"
      : day === addDays(today, 1)
        ? "Next patients tomorrow"
        : `Next patients, ${shortDay(day)}`;

  return (
    <Panel
      title={title}
      className={cn("h-105", className)}
      bodyClassName="overflow-y-auto custom-scrollbar p-0"
      aside={
        day && (
          <button
            onClick={() => onShowSchedule(day)}
            className="flex items-center gap-1 text-xs font-medium text-accent-ink hover:underline"
          >
            Schedule
            <ArrowRightIcon className="size-3" />
          </button>
        )
      }
    >
      {!hasData ? (
        <p className="p-4 text-sm text-ink-muted">Loading the schedule...</p>
      ) : list.length === 0 ? (
        <p className="p-6 text-center text-sm text-ink-muted">No upcoming appointments. Book one to see it here.</p>
      ) : (
        <ul className="divide-y divide-border">
          {list.slice(0, 20).map((a) => (
            <li key={a.id}>
              <button
                onClick={() => onOpenAppointment(a)}
                className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-surface"
              >
                <span className="w-17 shrink-0 font-mono text-xs tabular-nums text-ink">{a.time}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-ink">{a.patient}</span>
                  <span className="block truncate text-xs text-ink-muted">
                    {a.doctor}
                    {specialty.get(a.doctor_id) ? `, ${specialty.get(a.doctor_id)}` : ""}
                  </span>
                </span>
                <StatusBadge status={a.status} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Workload({
  appointments,
  doctors,
  hasData,
  now,
  onShowSchedule,
  className,
}: {
  appointments: Appointment[];
  doctors: Doctor[];
  hasData: boolean;
  now: Date;
  onShowSchedule: (date: string) => void;
  className?: string;
}) {
  const { key: today } = indiaTime(now);
  const week = Array.from({ length: 7 }, (_, i) => addDays(today, i));
  const booked = appointments.filter((a) => a.status !== "Cancelled");
  const counts = week.map((day) => booked.filter((a) => a.date === day).length);
  const peak = Math.max(1, ...counts);
  const specialtyOf = new Map(doctors.map((d) => [d.id, d.specialty]));
  const departments = [...new Set(doctors.map((d) => d.specialty))]
    .map((name) => ({
      name,
      count: booked.filter((a) => week.includes(a.date) && specialtyOf.get(a.doctor_id) === name).length,
    }))
    .sort((a, b) => b.count - a.count);
  const most = Math.max(1, ...departments.map((d) => d.count));
  const freeTomorrow =
    doctors.length * SLOTS.length * PATIENTS_PER_SLOT - booked.filter((a) => a.date === week[1]).length;

  return (
    <Panel title="Next 7 days" className={cn("h-105", className)} bodyClassName="flex flex-col gap-4 overflow-y-auto custom-scrollbar">
      {!hasData ? (
        <p className="text-sm text-ink-muted">Loading...</p>
      ) : (
        <>
          <div>
            <div className="flex h-24 items-end gap-2" role="img" aria-label={`Appointments per day: ${week.map((d, i) => `${formatDay(d, { weekday: "long" })} ${counts[i]}`).join(", ")}`}>
              {week.map((day, i) => (
                <button
                  key={day}
                  onClick={() => onShowSchedule(day)}
                  title={`${formatDay(day, { weekday: "long", day: "numeric", month: "short" })}: ${counts[i]} appointments`}
                  aria-label={`${formatDay(day, { weekday: "long", day: "numeric", month: "short" })}: ${counts[i]} appointments. Open the schedule`}
                  className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1"
                >
                  <span className="font-mono text-[11px] tabular-nums text-ink-muted group-hover:text-ink">{counts[i]}</span>
                  <span
                    className={cn(
                      "w-full max-w-6 rounded-t-[4px] transition-colors",
                      i === 0 ? "bg-accent" : "bg-accent-tint-border group-hover:bg-accent"
                    )}
                    style={{ height: `${Math.max(3, (counts[i] / peak) * 64)}px` }}
                  />
                </button>
              ))}
            </div>
            <div className="mt-1.5 flex gap-2 border-t border-border pt-1.5">
              {week.map((day, i) => (
                <span key={day} className={cn("flex-1 text-center text-[11px]", i === 0 ? "font-semibold text-ink" : "text-ink-muted")}>
                  {i === 0 ? "Today" : formatDay(day, { weekday: "short" })}
                </span>
              ))}
            </div>
          </div>

          <ul className="space-y-1.5" aria-label="Appointments by department over the next 7 days">
            {departments.map((d) => (
              <li key={d.name} className="grid grid-cols-[8.5rem_1fr_1.75rem] items-center gap-2 text-xs">
                <span className="truncate text-ink">{d.name}</span>
                <span className="h-2 rounded-r-[4px] bg-surface">
                  <span className="block h-2 rounded-r-[4px] bg-accent" style={{ width: `${(d.count / most) * 100}%` }} />
                </span>
                <span className="text-right font-mono tabular-nums text-ink-muted">{d.count}</span>
              </li>
            ))}
          </ul>

          <p className="mt-auto border-t border-border pt-3 text-xs text-ink-muted">
            <span className="font-mono font-semibold tabular-nums text-ink">{freeTomorrow}</span> places still open tomorrow
            across {doctors.length} doctors.
          </p>
        </>
      )}
    </Panel>
  );
}
