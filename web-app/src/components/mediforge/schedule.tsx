"use client";

import { CaretLeftIcon, CaretRightIcon, PlusIcon } from "@phosphor-icons/react/dist/ssr";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

import {
  CLOSES_AT,
  OPENS_AT,
  PATIENTS_PER_SLOT,
  SLOTS,
  STATUSES,
  addDays,
  formatDay,
  indiaTime,
  relativeDay,
  slotIndex,
  slotMinutes,
  statusStyle,
} from "./lib";
import type { Appointment, Doctor } from "./types";

const NAME_COLUMN = 176;
const COLUMNS = `${NAME_COLUMN}px repeat(${SLOTS.length}, minmax(66px, 1fr))`;

interface Props {
  appointments: Appointment[];
  doctors: Doctor[];
  hasData: boolean;
  now: Date;
  date: string;
  onDateChange: (date: string) => void;
  onBook: (date: string, time: string, doctorId: number) => void;
  onOpenAppointment: (appointment: Appointment) => void;
}

export function Schedule({ appointments, doctors, hasData, now, date, onDateChange, onBook, onOpenAppointment }: Props) {
  const [department, setDepartment] = useState("All");
  const { key: today, minutes } = indiaTime(now);
  // The week strip starts today, unless an earlier or much later day is selected.
  const weekStart = date >= today && date < addDays(today, 7) ? today : date;
  const week = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const departments = [...new Set(doctors.map((d) => d.specialty))].sort();
  const shownDepartments = department === "All" ? departments : departments.filter((d) => d === department);

  const dayList = appointments.filter((a) => a.date === date);
  const cell = new Map<string, Appointment[]>();
  for (const a of dayList) {
    const key = `${a.doctor_id}-${slotIndex(a.time)}`;
    cell.set(key, [...(cell.get(key) ?? []), a]);
  }
  const countOn = (day: string) => appointments.filter((a) => a.date === day && a.status !== "Cancelled").length;
  const nowFraction = date === today && minutes >= OPENS_AT && minutes <= CLOSES_AT
    ? (minutes - OPENS_AT) / (CLOSES_AT - OPENS_AT)
    : null;
  const isPast = (time: string) => date < today || (date === today && slotMinutes(time) <= minutes);

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" aria-label="Previous day" onClick={() => onDateChange(addDays(date, -1))}>
            <CaretLeftIcon />
          </Button>
          <div className="flex gap-1 overflow-x-auto custom-scrollbar">
            {week.map((day) => (
              <button
                key={day}
                onClick={() => onDateChange(day)}
                aria-pressed={day === date}
                className={cn(
                  "flex min-w-17 shrink-0 flex-col items-center rounded-md border px-2 py-1 transition-colors",
                  day === date
                    ? "border-accent bg-accent-tint text-accent-ink"
                    : "border-border bg-background text-ink-muted hover:border-border-strong hover:text-ink"
                )}
              >
                <span className="text-[11px]">{day === today ? "Today" : formatDay(day, { weekday: "short" })}</span>
                <span className="text-sm font-semibold tabular-nums">{formatDay(day, { day: "numeric", month: "short" })}</span>
                <span className="font-mono text-[10px] tabular-nums">{countOn(day)} booked</span>
              </button>
            ))}
          </div>
          <Button variant="ghost" size="icon" aria-label="Next day" onClick={() => onDateChange(addDays(date, 1))}>
            <CaretRightIcon />
          </Button>
        </div>
        <Input
          type="date"
          aria-label="Choose a date"
          value={date}
          onChange={(e) => e.target.value && onDateChange(e.target.value)}
          className="w-auto cursor-pointer"
        />
        <Button variant="outline" size="sm" onClick={() => onDateChange(today)} disabled={date === today}>
          Today
        </Button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1" role="group" aria-label="Department">
          {["All", ...departments].map((name) => (
            <button
              key={name}
              onClick={() => setDepartment(name)}
              aria-pressed={department === name}
              className={cn(
                "rounded-full border px-3 py-1 text-xs transition-colors",
                department === name
                  ? "border-ink bg-ink text-background"
                  : "border-border bg-background text-ink-muted hover:border-border-strong hover:text-ink"
              )}
            >
              {name === "All" ? "All departments" : name}
            </button>
          ))}
        </div>
        <ul className="flex flex-wrap items-center gap-x-3 gap-y-1" aria-label="Status colours">
          {STATUSES.map((status) => (
            <li key={status} className="flex items-center gap-1.5 text-[11px] text-ink-muted">
              <span className={cn("size-3 rounded-[3px] border", statusStyle(status).block)} />
              {statusStyle(status).label}
            </li>
          ))}
        </ul>
      </div>

      <div className="min-h-64 flex-1 overflow-auto rounded-lg border border-border bg-background custom-scrollbar">
        {!hasData ? (
          <p className="p-6 text-sm text-ink-muted">Loading the schedule...</p>
        ) : (
          <div className="relative min-w-max" role="grid" aria-label={`Schedule for ${relativeDay(date, today)}`}>
            <div className="sticky top-0 z-20 grid border-b border-border bg-surface" style={{ gridTemplateColumns: COLUMNS }} role="row">
              <div className="sticky left-0 z-10 border-r border-border bg-surface px-3 py-2 text-xs font-medium text-ink-muted">
                {formatDay(date, { weekday: "long", day: "numeric", month: "short" })}
              </div>
              {SLOTS.map((slot) => (
                <div key={slot} role="columnheader" className="border-r border-border px-1.5 py-2 font-mono text-[11px] tabular-nums text-ink-muted last:border-r-0">
                  {slot.replace(/^0/, "").replace(" ", "").toLowerCase()}
                </div>
              ))}
            </div>

            {shownDepartments.map((name) => (
              <div key={name} role="rowgroup">
                <div className="border-b border-border bg-surface/60">
                  <span className="sticky left-0 inline-block px-3 py-1.5 text-xs font-semibold text-ink">{name}</span>
                </div>
                {doctors
                  .filter((d) => d.specialty === name)
                  .map((doctor) => (
                    <div key={doctor.id} role="row" className="grid border-b border-border" style={{ gridTemplateColumns: COLUMNS }}>
                      <div role="rowheader" className="sticky left-0 z-10 flex flex-col justify-center border-r border-border bg-background px-3 py-2">
                        <span className="truncate text-[13px] font-medium text-ink">{doctor.name}</span>
                        <span className="text-[11px] text-ink-muted">
                          {dayList.filter((a) => a.doctor_id === doctor.id && a.status !== "Cancelled").length} booked
                        </span>
                      </div>
                      {SLOTS.map((slot, index) => {
                        const here = cell.get(`${doctor.id}-${index}`) ?? [];
                        const taken = here.filter((a) => a.status !== "Cancelled").length;
                        const past = isPast(slot);
                        const canBook = !past && taken < PATIENTS_PER_SLOT;
                        return (
                          <div
                            key={slot}
                            role="gridcell"
                            className={cn(
                              "group relative flex min-h-14 min-w-0 flex-col gap-0.5 border-r border-border p-0.5 last:border-r-0",
                              past && "bg-surface/50"
                            )}
                          >
                            {here.map((a) => (
                              <button
                                key={a.id}
                                onClick={() => onOpenAppointment(a)}
                                title={`${a.patient}, ${a.time}, ${a.doctor}, ${statusStyle(a.status).label}`}
                                aria-label={`${a.patient}, ${a.time}, ${a.doctor}, ${statusStyle(a.status).label}`}
                                className={cn(
                                  "min-h-6 w-full flex-1 truncate rounded-sm border px-1 text-left text-[11px] font-medium transition-transform hover:scale-[1.03]",
                                  statusStyle(a.status).block,
                                  past && "opacity-75"
                                )}
                              >
                                {a.patient.split(" ")[0]}
                              </button>
                            ))}
                            {canBook && (
                              <button
                                onClick={() => onBook(date, slot, doctor.id)}
                                aria-label={`Book ${doctor.name} at ${slot}`}
                                className={cn(
                                  // Touch screens have no hover, so the plus stays faintly visible there.
                                  "flex w-full items-center justify-center rounded-sm border border-dashed border-accent-tint-border text-accent-ink opacity-0 transition-opacity hover:bg-accent-tint focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-60",
                                  here.length ? "h-4 shrink-0" : "flex-1"
                                )}
                              >
                                <PlusIcon className="size-3" weight="bold" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ))}
              </div>
            ))}

            {nowFraction !== null && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute bottom-0 top-0 z-5 w-px bg-accent"
                style={{ left: `calc(${NAME_COLUMN}px + (100% - ${NAME_COLUMN}px) * ${nowFraction})` }}
              >
                <span className="sticky top-9 -ml-0.75 block size-1.75 rounded-full bg-accent" />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
