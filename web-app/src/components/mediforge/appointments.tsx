"use client";

import { DownloadSimpleIcon, MagnifyingGlassIcon, PencilSimpleIcon } from "@phosphor-icons/react/dist/ssr";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { cn } from "@/lib/utils";

import { STATUSES, byTime, indiaTime, reasonOf, relativeDay, statusStyle } from "./lib";
import { StatusBadge } from "./parts";
import type { Appointment, Doctor } from "./types";

type Range = "upcoming" | "today" | "past" | "all";
const RANGES: [Range, string][] = [
  ["upcoming", "Upcoming"],
  ["today", "Today"],
  ["past", "Past"],
  ["all", "All"],
];
const PAGE = 40;

const csvCell = (value: string) => {
  // A leading =, +, - or @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
};

export function Appointments({
  appointments,
  doctors,
  hasData,
  now,
  onOpenAppointment,
}: {
  appointments: Appointment[];
  doctors: Doctor[];
  hasData: boolean;
  now: Date;
  onOpenAppointment: (appointment: Appointment) => void;
}) {
  const [query, setQuery] = useState("");
  const [range, setRange] = useState<Range>("upcoming");
  const [status, setStatus] = useState("All");
  const [department, setDepartment] = useState("All");
  const [limit, setLimit] = useState(PAGE);
  const { key: today } = indiaTime(now);

  const specialty = useMemo(() => new Map(doctors.map((d) => [d.id, d.specialty])), [doctors]);
  const departments = useMemo(() => [...new Set(doctors.map((d) => d.specialty))].sort(), [doctors]);

  const rows = useMemo(() => {
    const words = query.trim().toLowerCase();
    const digits = words.replace(/\D/g, "");
    return appointments
      .filter((a) => {
        if (range === "upcoming" && a.date < today) return false;
        if (range === "today" && a.date !== today) return false;
        if (range === "past" && a.date >= today) return false;
        if (status !== "All" && a.status !== status) return false;
        if (department !== "All" && specialty.get(a.doctor_id) !== department) return false;
        if (!words) return true;
        return (
          `${a.patient} ${a.doctor} ${reasonOf(a)}`.toLowerCase().includes(words) ||
          (digits.length >= 3 && (a.phone ?? "").replace(/\D/g, "").includes(digits))
        );
      })
      .sort((a, b) => (range === "past" || range === "all" ? byTime(b, a) : byTime(a, b)));
  }, [appointments, query, range, status, department, today, specialty]);

  const filtered = query || status !== "All" || department !== "All" || range !== "upcoming";

  const exportCsv = () => {
    const header = ["Date", "Time", "Patient", "Phone", "Doctor", "Department", "Reason", "Status"];
    const lines = rows.map((a) =>
      [a.date, a.time, a.patient, a.phone ?? "", a.doctor, specialty.get(a.doctor_id) ?? "", reasonOf(a), a.status]
        .map(csvCell)
        .join(",")
    );
    const url = URL.createObjectURL(new Blob([[header.join(","), ...lines].join("\r\n")], { type: "text/csv" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `mediforge-appointments-${today}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="@container flex h-full min-h-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-52 flex-1 @3xl:max-w-80">
          <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
          <Input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(PAGE);
            }}
            placeholder="Search patient, phone, doctor or reason"
            aria-label="Search appointments"
            className="pl-9"
          />
        </label>
        <div className="flex rounded-md border border-border bg-surface p-0.5" role="group" aria-label="Date range">
          {RANGES.map(([value, label]) => (
            <button
              key={value}
              onClick={() => {
                setRange(value);
                setLimit(PAGE);
              }}
              aria-pressed={range === value}
              className={cn(
                "rounded-sm px-3 py-1 text-xs font-medium transition-colors",
                range === value ? "bg-background text-ink shadow-sm" : "text-ink-muted hover:text-ink"
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)} className="w-40">
          <option value="All">All statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {statusStyle(s).label}
            </option>
          ))}
        </Select>
        <Select aria-label="Department" value={department} onChange={(e) => setDepartment(e.target.value)} className="w-44">
          <option value="All">All departments</option>
          {departments.map((d) => (
            <option key={d}>{d}</option>
          ))}
        </Select>
        <Button variant="outline" size="sm" className="ml-auto" onClick={exportCsv} disabled={rows.length === 0}>
          <DownloadSimpleIcon />
          Export CSV
        </Button>
      </div>

      <p className="text-xs text-ink-muted" role="status">
        {hasData ? `${rows.length} ${rows.length === 1 ? "appointment" : "appointments"}` : "Loading..."}
      </p>

      <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-background custom-scrollbar">
        {hasData && rows.length === 0 ? (
          <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
            <p className="text-sm text-ink-muted">No appointments match these filters.</p>
            {filtered && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setQuery("");
                  setStatus("All");
                  setDepartment("All");
                  setRange("upcoming");
                }}
              >
                Clear filters
              </Button>
            )}
          </div>
        ) : (
          <table className="w-full border-collapse text-left text-[13px]">
            <thead className="sticky top-0 z-10 bg-surface">
              <tr className="border-b border-border text-xs text-ink-muted">
                <th className="px-3 py-2.5 font-medium @2xl:px-4">When</th>
                <th className="px-3 py-2.5 font-medium @2xl:px-4">Patient</th>
                <th className="hidden px-4 py-2.5 font-medium @2xl:table-cell">Doctor</th>
                <th className="hidden px-4 py-2.5 font-medium @4xl:table-cell">Reason</th>
                <th className="px-3 py-2.5 font-medium @2xl:px-4">Status</th>
                <th className="hidden w-12 px-2 py-2.5 @2xl:table-cell">
                  <span className="sr-only">Edit</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.slice(0, limit).map((a) => (
                <tr key={a.id} className="cursor-pointer transition-colors hover:bg-surface/70" onClick={() => onOpenAppointment(a)}>
                  <td className="whitespace-nowrap px-3 py-2.5 @2xl:px-4">
                    <span className="block text-ink">{relativeDay(a.date, today)}</span>
                    <span className="font-mono text-xs tabular-nums text-ink-muted">{a.time}</span>
                  </td>
                  <td className="px-3 py-2.5 @2xl:px-4">
                    {/* Without room for the pencil column, the name itself opens the booking. */}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenAppointment(a);
                      }}
                      aria-label={`Edit appointment of ${a.patient}`}
                      className="block text-left font-medium text-ink @2xl:hidden"
                    >
                      {a.patient}
                    </button>
                    <span className="hidden font-medium text-ink @2xl:block">{a.patient}</span>
                    <span className="block font-mono text-xs tabular-nums text-ink-muted">{a.phone || "No phone"}</span>
                    {/* The doctor has its own column on wider screens. */}
                    <span className="block text-xs text-ink-muted @2xl:hidden">{a.doctor}</span>
                  </td>
                  <td className="hidden px-4 py-2.5 @2xl:table-cell">
                    <span className="block text-ink">{a.doctor}</span>
                    <span className="text-xs text-ink-muted">{specialty.get(a.doctor_id)}</span>
                  </td>
                  <td className="hidden max-w-64 truncate px-4 py-2.5 text-ink-muted @4xl:table-cell" title={reasonOf(a)}>
                    {reasonOf(a) || "Not given"}
                  </td>
                  <td className="px-3 py-2.5 @2xl:px-4">
                    <StatusBadge status={a.status} />
                  </td>
                  <td className="hidden px-2 py-2.5 @2xl:table-cell">
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Edit appointment of ${a.patient}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenAppointment(a);
                      }}
                    >
                      <PencilSimpleIcon />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {rows.length > limit && (
          <div className="flex justify-center border-t border-border p-3">
            <Button variant="outline" size="sm" onClick={() => setLimit((n) => n + PAGE)}>
              Show more ({rows.length - limit} left)
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
