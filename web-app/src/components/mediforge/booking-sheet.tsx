"use client";

import { TrashIcon, XIcon } from "@phosphor-icons/react/dist/ssr";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useState } from "react";
import { toast } from "sonner";

import { useConfirm } from "@/components/confirm-provider";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTitle, SheetContent } from "@/components/ui/dialog";
import { Input, Label, Select } from "@/components/ui/input";
import { cn } from "@/lib/utils";

import {
  API,
  PATIENTS_PER_SLOT,
  SLOTS,
  STATUSES,
  TOAST,
  addDays,
  indiaTime,
  shortDay,
  slotMinutes,
  statusStyle,
} from "./lib";
import type { Appointment, BookingDraft, Doctor } from "./types";

export function BookingSheet({
  draft,
  appointments,
  doctors,
  now,
  onClose,
  onSaved,
}: {
  draft: BookingDraft | null;
  appointments: Appointment[];
  doctors: Doctor[];
  now: Date;
  onClose: () => void;
  onSaved: (date: string) => void;
}) {
  return (
    <Dialog open={Boolean(draft)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="max-w-lg" aria-describedby={undefined}>
        {draft && (
          <BookingForm
            key={`${draft.id ?? "new"}-${draft.date}-${draft.time}-${draft.doctorId}`}
            initial={draft}
            appointments={appointments}
            doctors={doctors}
            now={now}
            onClose={onClose}
            onSaved={onSaved}
          />
        )}
      </SheetContent>
    </Dialog>
  );
}

function BookingForm({
  initial,
  appointments,
  doctors,
  now,
  onClose,
  onSaved,
}: {
  initial: BookingDraft;
  appointments: Appointment[];
  doctors: Doctor[];
  now: Date;
  onClose: () => void;
  onSaved: (date: string) => void;
}) {
  const confirm = useConfirm();
  const [form, setForm] = useState(initial);
  const [department, setDepartment] = useState(
    () => doctors.find((d) => d.id === initial.doctorId)?.specialty ?? doctors[0]?.specialty ?? ""
  );
  const [saving, setSaving] = useState(false);
  const editing = initial.id !== undefined;
  const { key: today, minutes } = indiaTime(now);
  const departments = [...new Set(doctors.map((d) => d.specialty))].sort();
  const team = doctors.filter((d) => d.specialty === department);
  const doctorId = team.some((d) => d.id === form.doctorId) ? form.doctorId : (team[0]?.id ?? null);

  const others = appointments.filter((a) => a.id !== initial.id && a.status !== "Cancelled" && a.date === form.date);
  const taken = (doctor: number | null, time: string) => others.filter((a) => a.doctor_id === doctor && a.time === time).length;
  const unavailable = (time: string) => {
    if (taken(doctorId, time) >= PATIENTS_PER_SLOT) return "Full";
    if (!editing && (form.date < today || (form.date === today && slotMinutes(time) <= minutes))) return "Passed";
    return null;
  };
  const timeOptions = SLOTS.includes(form.time) ? SLOTS : [form.time, ...SLOTS];
  const blocked = unavailable(form.time);
  const set = (patch: Partial<BookingDraft>) => setForm((f) => ({ ...f, ...patch }));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!doctorId) return;
    setSaving(true);
    try {
      const res = await fetch(`${API}/api/mediforge/appointments/${editing ? initial.id : "manual"}`, {
        method: editing ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patient_name: form.patient.trim(),
          patient_phone: form.phone,
          doctor_id: doctorId,
          date: form.date,
          time: form.time,
          status: form.status,
          notes: form.demo ? `${form.notes} [demo]`.trim() : form.notes,
        }),
      });
      const data = await res.json();
      if (data.status !== "success") throw new Error(data.message || "Couldn't save this booking.");
      toast.success(editing ? "Booking updated." : "Booking confirmed.", TOAST);
      onSaved(form.date);
      onClose();
    } catch (error) {
      toast.error(error instanceof TypeError ? "Couldn't reach the server. Please try again." : (error as Error).message, TOAST);
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    const sure = await confirm({
      title: "Remove this appointment?",
      description: "This permanently deletes the appointment. This can't be undone.",
      confirmLabel: "Remove",
      danger: true,
    });
    if (!sure) return;
    setSaving(true);
    try {
      const res = await fetch(`${API}/api/mediforge/appointments/${initial.id}`, { method: "DELETE" });
      const data = await res.json();
      if (data.status !== "success") throw new Error(data.message || "Couldn't remove this appointment.");
      toast.success("Appointment removed.", TOAST);
      onSaved(form.date);
      onClose();
    } catch (error) {
      toast.error(error instanceof TypeError ? "Couldn't reach the server. Please try again." : (error as Error).message, TOAST);
    } finally {
      setSaving(false);
    }
  };

  const chip = (selected: boolean) =>
    cn(
      "rounded-full border px-3 py-1 text-xs transition-colors",
      selected ? "border-ink bg-ink text-background" : "border-border text-ink-muted hover:border-border-strong hover:text-ink"
    );

  return (
    <form onSubmit={save} className="flex h-full min-h-0 flex-col">
      <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
        <div>
          <DialogTitle>{editing ? "Edit appointment" : "New appointment"}</DialogTitle>
          <p className="mt-0.5 text-xs text-ink-muted">
            {shortDay(form.date)}, {form.time}
          </p>
        </div>
        <DialogPrimitive.Close className="rounded-sm p-1 text-ink-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          <XIcon className="size-4" />
          <span className="sr-only">Close</span>
        </DialogPrimitive.Close>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4 custom-scrollbar">
        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2">
            <Label htmlFor="patient-name">Patient name</Label>
            <Input id="patient-name" required autoFocus={!editing} value={form.patient} onChange={(e) => set({ patient: e.target.value })} />
          </div>
          <div>
            <Label htmlFor="patient-phone">Phone number</Label>
            <Input
              id="patient-phone"
              required={!editing}
              type="tel"
              inputMode="tel"
              pattern="[0-9+ \-]{10,20}"
              title="At least 10 digits"
              placeholder="10 digit mobile number"
              value={form.phone}
              onChange={(e) => set({ phone: e.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="visit-reason">Reason for visit</Label>
            <Input id="visit-reason" placeholder="Walk-in consultation" value={form.notes} onChange={(e) => set({ notes: e.target.value })} />
          </div>
        </div>

        <fieldset>
          <legend className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-ink-muted">Department</legend>
          <div className="flex flex-wrap gap-1.5">
            {departments.map((name) => (
              <button type="button" key={name} aria-pressed={department === name} onClick={() => setDepartment(name)} className={chip(department === name)}>
                {name}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-ink-muted">Doctor</legend>
          <div className="grid gap-1.5 sm:grid-cols-3">
            {team.map((doctor) => {
              const load = others.filter((a) => a.doctor_id === doctor.id).length;
              const selected = doctor.id === doctorId;
              return (
                <button
                  type="button"
                  key={doctor.id}
                  aria-pressed={selected}
                  onClick={() => set({ doctorId: doctor.id })}
                  className={cn(
                    "rounded-md border px-3 py-2 text-left transition-colors",
                    selected ? "border-accent bg-accent-tint" : "border-border hover:border-border-strong"
                  )}
                >
                  <span className={cn("block truncate text-[13px] font-medium", selected ? "text-accent-ink" : "text-ink")}>{doctor.name}</span>
                  <span className="block text-[11px] text-ink-muted">{load} booked that day</span>
                </button>
              );
            })}
          </div>
        </fieldset>

        <div>
          <Label htmlFor="visit-date">Date</Label>
          <div className="flex flex-wrap items-center gap-1.5">
            {[0, 1, 2].map((offset) => {
              const day = addDays(today, offset);
              return (
                <button type="button" key={day} aria-pressed={form.date === day} onClick={() => set({ date: day })} className={chip(form.date === day)}>
                  {offset === 0 ? "Today" : offset === 1 ? "Tomorrow" : shortDay(day)}
                </button>
              );
            })}
            <Input id="visit-date" required type="date" value={form.date} onChange={(e) => e.target.value && set({ date: e.target.value })} className="w-auto" />
          </div>
        </div>

        <fieldset>
          <legend className="mb-1.5 flex w-full items-center justify-between text-[11px] font-medium uppercase tracking-wide text-ink-muted">
            <span>Time</span>
            <span className="normal-case tracking-normal">2 patients per slot</span>
          </legend>
          <div className="grid grid-cols-4 gap-1.5">
            {timeOptions.map((time) => {
              const reason = unavailable(time);
              const booked = taken(doctorId, time);
              const selected = form.time === time;
              return (
                <button
                  type="button"
                  key={time}
                  aria-pressed={selected}
                  disabled={Boolean(reason) && !selected}
                  onClick={() => set({ time })}
                  className={cn(
                    "rounded-md border px-1 py-1.5 text-center transition-colors disabled:cursor-not-allowed disabled:opacity-40",
                    selected ? "border-accent bg-accent text-white" : "border-border text-ink hover:border-accent"
                  )}
                >
                  <span className="block font-mono text-xs tabular-nums">{time}</span>
                  <span className={cn("block text-[10px]", selected ? "text-white/80" : "text-ink-muted")}>
                    {reason ?? (booked ? "1 left" : "Free")}
                  </span>
                </button>
              );
            })}
          </div>
        </fieldset>

        {editing && (
          <div>
            <Label htmlFor="visit-status">Patient status</Label>
            <Select id="visit-status" value={form.status} onChange={(e) => set({ status: e.target.value })}>
              {(STATUSES.includes(form.status) ? STATUSES : [form.status, ...STATUSES]).map((s) => (
                <option key={s} value={s}>
                  {statusStyle(s).label}
                </option>
              ))}
            </Select>
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 border-t border-border px-5 py-4">
        {editing && (
          <Button type="button" variant="ghost" className="mr-auto text-danger hover:bg-danger-tint" disabled={saving} onClick={remove}>
            <TrashIcon />
            Delete
          </Button>
        )}
        {blocked === "Full" && <p className="text-xs text-danger">That slot is full.</p>}
        <Button type="button" variant="outline" className="ml-auto" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={saving || !doctorId || blocked === "Full"}>
          {saving ? "Saving..." : editing ? "Update booking" : "Confirm booking"}
        </Button>
      </div>
    </form>
  );
}
