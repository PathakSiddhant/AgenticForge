"use client";

import { useState } from "react";

import { cn } from "@/lib/utils";

import { SLOTS, addDays, formatDay, indiaTime, slotMinutes, statusStyle, STATUSES } from "./lib";
import { Panel } from "./parts";
import type { Appointment, Doctor } from "./types";

const DAYS_BACK = 7;
const DAYS_AHEAD = 7;
const HOURS = [9, 10, 11, 12, 13, 14, 15, 16];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
// One hue, light to dark, for how busy an hour is.
const HEAT_STEPS = [0, 18, 36, 56, 78, 100];

const heatColour = (level: number) =>
  level === 0 ? "var(--surface)" : `color-mix(in oklab, var(--accent) ${HEAT_STEPS[level]}%, var(--surface))`;

interface Tip {
  x: number;
  y: number;
  value: string;
  label: string;
}

function useTooltip() {
  const [tip, setTip] = useState<Tip | null>(null);
  const show = (value: string, label: string) => (event: React.SyntheticEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    setTip({ x: box.left + box.width / 2, y: box.top, value, label });
  };
  const hide = () => setTip(null);
  const handlers = (value: string, label: string) => ({
    onPointerEnter: show(value, label),
    onPointerLeave: hide,
    onFocus: show(value, label),
    onBlur: hide,
    "aria-label": `${label}: ${value}`,
    tabIndex: 0,
  });
  const node = tip && (
    <div
      role="tooltip"
      className="pointer-events-none fixed z-tooltip -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-md border border-border bg-surface-raised px-2.5 py-1.5 text-xs shadow-lg"
      style={{ left: tip.x, top: tip.y - 6 }}
    >
      <span className="font-semibold tabular-nums text-ink">{tip.value}</span>
      <span className="ml-1.5 text-ink-muted">{tip.label}</span>
    </div>
  );
  return { handlers, node };
}

const plural = (n: number) => `${n} ${n === 1 ? "appointment" : "appointments"}`;

export function Insights({
  appointments,
  doctors,
  hasData,
  now,
}: {
  appointments: Appointment[];
  doctors: Doctor[];
  hasData: boolean;
  now: Date;
}) {
  const tooltip = useTooltip();
  const { key: today } = indiaTime(now);
  const live = appointments.filter((a) => a.status !== "Cancelled");

  const days = Array.from({ length: DAYS_BACK + DAYS_AHEAD }, (_, i) => addDays(today, i - DAYS_BACK));
  const perDay = days.map((day) => ({ day, count: live.filter((a) => a.date === day).length }));
  const top = Math.max(4, Math.ceil(Math.max(...perDay.map((d) => d.count)) / 4) * 4);

  const specialty = new Map(doctors.map((d) => [d.id, d.specialty]));
  const byDepartment = [...new Set(doctors.map((d) => d.specialty))]
    .map((name) => {
      const list = live.filter((a) => specialty.get(a.doctor_id) === name);
      return { name, total: list.length, ahead: list.filter((a) => a.date >= today).length };
    })
    .sort((a, b) => b.total - a.total);
  const departmentTop = Math.max(1, ...byDepartment.map((d) => d.total));

  const heat = WEEKDAYS.map(() => HOURS.map(() => 0));
  for (const a of live) {
    const [y, m, d] = a.date.split("-").map(Number);
    const weekday = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
    const hour = Math.min(16, Math.max(9, Math.floor(slotMinutes(a.time) / 60)));
    heat[weekday][hour - 9] += 1;
  }
  const heatTop = Math.max(1, ...heat.flat());
  const level = (n: number) => (n === 0 ? 0 : Math.max(1, Math.ceil((n / heatTop) * 5)));

  const statuses = STATUSES.map((status) => ({
    status,
    count: appointments.filter((a) => a.status === status).length,
  })).filter((s) => s.count > 0);
  const total = appointments.length;
  const segmentColour: Record<string, string> = {
    Scheduled: "bg-warning",
    Confirmed: "bg-accent",
    "Checked-In": "bg-success",
    "In-Clinic": "bg-success/60",
    Completed: "bg-ink-subtle",
    Cancelled: "bg-danger",
  };

  if (!hasData) return <p className="text-sm text-ink-muted">Loading the numbers...</p>;

  return (
    <div className="@container">
      <div className="grid grid-cols-1 gap-4 @4xl:grid-cols-5">
        <Panel
          title="Appointments per day"
          className="@4xl:col-span-3"
          aside={
            <ul className="flex gap-3 text-[11px] text-ink-muted">
              <li className="flex items-center gap-1.5">
                <span className="size-2.5 rounded-[2px] bg-ink-subtle" />
                Past week
              </li>
              <li className="flex items-center gap-1.5">
                <span className="size-2.5 rounded-[2px] bg-accent" />
                Today and ahead
              </li>
            </ul>
          }
        >
          <div className="flex gap-2">
            <div className="flex h-48 flex-col justify-between text-right font-mono text-[10px] tabular-nums text-ink-muted">
              {[top, top / 2, 0].map((v) => (
                <span key={v} className="leading-none">
                  {v}
                </span>
              ))}
            </div>
            <div className="min-w-0 flex-1">
              <div className="relative h-48">
                {[0, 50, 100].map((p) => (
                  <span key={p} className="absolute inset-x-0 h-px bg-border" style={{ bottom: `${p}%` }} />
                ))}
                <div className="absolute inset-0 flex items-end gap-0.5">
                  {perDay.map(({ day, count }) => (
                    <div
                      key={day}
                      {...tooltip.handlers(plural(count), formatDay(day, { weekday: "short", day: "numeric", month: "short" }))}
                      className="group flex h-full min-w-0 flex-1 items-end justify-center"
                    >
                      <span
                        className={cn(
                          "w-full max-w-6 rounded-t-[4px] transition-opacity group-hover:opacity-75",
                          day < today ? "bg-ink-subtle" : "bg-accent"
                        )}
                        style={{ height: `${(count / top) * 100}%` }}
                      />
                    </div>
                  ))}
                </div>
              </div>
              <div className="mt-1.5 flex gap-0.5">
                {perDay.map(({ day }) => (
                  <span
                    key={day}
                    className={cn(
                      "min-w-0 flex-1 text-center text-[10px] tabular-nums",
                      day === today ? "font-semibold text-ink" : "text-ink-muted"
                    )}
                  >
                    {formatDay(day, { day: "numeric" })}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </Panel>

        <Panel title="All appointments by department" className="@4xl:col-span-2">
          <ul className="flex h-full flex-col justify-center gap-3">
            {byDepartment.map((d) => (
              <li key={d.name} className="grid grid-cols-[8.5rem_1fr_2rem] items-center gap-2 text-xs">
                <span className="truncate text-ink">{d.name}</span>
                <div {...tooltip.handlers(plural(d.total), `${d.name}, ${d.ahead} from today`)} className="py-1">
                  <span className="block h-3.5 rounded-r-[4px] bg-accent" style={{ width: `${(d.total / departmentTop) * 100}%` }} />
                </div>
                <span className="text-right font-mono tabular-nums text-ink-muted">{d.total}</span>
              </li>
            ))}
          </ul>
        </Panel>

        <Panel
          title="Busy hours"
          className="@4xl:col-span-3"
          aside={
            <div className="flex items-center gap-1 text-[11px] text-ink-muted">
              Fewer
              {HEAT_STEPS.map((_, i) => (
                <span key={i} className="size-3 rounded-[3px] border border-border" style={{ background: heatColour(i) }} />
              ))}
              More
            </div>
          }
        >
          <div className="grid gap-0.5" style={{ gridTemplateColumns: `2.5rem repeat(${HOURS.length}, minmax(0, 1fr))` }}>
            <span />
            {HOURS.map((h) => (
              <span key={h} className="pb-1 text-center text-[10px] text-ink-muted">
                {h > 12 ? h - 12 : h}
                {h >= 12 ? "pm" : "am"}
              </span>
            ))}
            {WEEKDAYS.map((weekday, row) => (
              <div key={weekday} className="contents">
                <span className="flex items-center text-[11px] text-ink-muted">{weekday}</span>
                {HOURS.map((h, column) => (
                  <div
                    key={h}
                    {...tooltip.handlers(plural(heat[row][column]), `${weekday}, ${SLOTS[(h - 9) * 2].replace(/^0/, "")}`)}
                    className="h-7 rounded-[4px] transition-transform hover:scale-105"
                    style={{ background: heatColour(level(heat[row][column])) }}
                  />
                ))}
              </div>
            ))}
          </div>
        </Panel>

        <Panel title="Where appointments stand" className="@4xl:col-span-2">
          <div className="flex h-full flex-col justify-center gap-4">
            <div className="flex h-7 gap-0.5" role="img" aria-label={statuses.map((s) => `${statusStyle(s.status).label} ${s.count}`).join(", ")}>
              {statuses.map((s) => (
                <div
                  key={s.status}
                  {...tooltip.handlers(`${s.count} (${Math.round((s.count / total) * 100)}%)`, statusStyle(s.status).label)}
                  className={cn("rounded-[4px]", segmentColour[s.status] ?? "bg-ink-subtle")}
                  style={{ flexGrow: s.count, flexBasis: 0, minWidth: 4 }}
                />
              ))}
            </div>
            <table className="w-full text-xs">
              <thead className="sr-only">
                <tr>
                  <th>Status</th>
                  <th>Count</th>
                  <th>Share</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {statuses.map((s) => (
                  <tr key={s.status}>
                    <td className="flex items-center gap-2 py-1.5 text-ink">
                      <span className={cn("size-2.5 rounded-[2px]", segmentColour[s.status] ?? "bg-ink-subtle")} />
                      {statusStyle(s.status).label}
                    </td>
                    <td className="py-1.5 text-right font-mono tabular-nums text-ink">{s.count}</td>
                    <td className="w-14 py-1.5 text-right font-mono tabular-nums text-ink-muted">
                      {Math.round((s.count / total) * 100)}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>
      {tooltip.node}
    </div>
  );
}
