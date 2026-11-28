import type { BadgeProps } from "@/components/ui/badge";

import type { Appointment, BookingDraft } from "./types";

export const API = process.env.NEXT_PUBLIC_API_URL;

/** Bookable half hour slots, 09:00 to 16:30. The clinic closes at 17:00. */
export const SLOTS = [
  "09:00 AM", "09:30 AM", "10:00 AM", "10:30 AM", "11:00 AM", "11:30 AM", "12:00 PM", "12:30 PM",
  "01:00 PM", "01:30 PM", "02:00 PM", "02:30 PM", "03:00 PM", "03:30 PM", "04:00 PM", "04:30 PM",
];
export const OPENS_AT = 9 * 60;
export const CLOSES_AT = 17 * 60;
export const PATIENTS_PER_SLOT = 2;

export const STATUSES = ["Scheduled", "Confirmed", "Checked-In", "In-Clinic", "Completed", "Cancelled"];

interface StatusStyle {
  label: string;
  badge: NonNullable<BadgeProps["variant"]>;
  /** Appointment blocks on the schedule. */
  block: string;
}

const STATUS_STYLES: Record<string, StatusStyle> = {
  Scheduled: { label: "Scheduled", badge: "warning", block: "border-warning/35 bg-warning-tint text-ink" },
  Confirmed: { label: "Confirmed", badge: "accent", block: "border-accent-tint-border bg-accent-tint text-accent-ink" },
  "Checked-In": { label: "Checked in", badge: "success", block: "border-success/35 bg-success-tint text-ink" },
  "In-Clinic": { label: "In clinic", badge: "success", block: "border-success/35 bg-success-tint text-ink" },
  Completed: { label: "Completed", badge: "neutral", block: "border-border bg-surface text-ink-muted" },
  Cancelled: { label: "Cancelled", badge: "danger", block: "border-dashed border-danger/40 bg-background text-ink-muted line-through" },
};

export const statusStyle = (status: string): StatusStyle =>
  STATUS_STYLES[status] ?? { label: status, badge: "neutral", block: "border-border bg-surface text-ink" };

// ---------- time, always in India ----------

const IST_PARTS = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** The date (YYYY-MM-DD) and minutes after midnight in India for a moment. */
export function indiaTime(moment: Date): { key: string; minutes: number } {
  const parts = Object.fromEntries(IST_PARTS.formatToParts(moment).map((p) => [p.type, p.value]));
  return {
    key: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

const utcDate = (key: string) => {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
};

export const addDays = (key: string, days: number) =>
  new Date(utcDate(key).getTime() + days * 86_400_000).toISOString().slice(0, 10);

export const formatDay = (key: string, options: Intl.DateTimeFormatOptions) =>
  utcDate(key).toLocaleDateString("en-IN", { timeZone: "UTC", ...options });

export const shortDay = (key: string) => formatDay(key, { weekday: "short", day: "numeric", month: "short" });

export function relativeDay(key: string, todayKey: string) {
  if (key === todayKey) return "Today";
  if (key === addDays(todayKey, 1)) return "Tomorrow";
  if (key === addDays(todayKey, -1)) return "Yesterday";
  return shortDay(key);
}

/** "01:30 PM" as minutes after midnight. */
export function slotMinutes(time: string) {
  const match = /^(\d{1,2}):(\d{2})\s*([AP]M)$/i.exec(time.trim());
  if (!match) return OPENS_AT;
  const hour = (Number(match[1]) % 12) + (match[3].toUpperCase() === "PM" ? 12 : 0);
  return hour * 60 + Number(match[2]);
}

/** The schedule column an appointment belongs to, even if it is off the half hour. */
export const slotIndex = (time: string) =>
  Math.min(SLOTS.length - 1, Math.max(0, Math.floor((slotMinutes(time) - OPENS_AT) / 30)));

/** The first slot a doctor can still take on a day: not already past and not full. */
export function firstFreeSlot(appointments: Appointment[], doctorId: number | null, date: string, now: Date) {
  const { key: today, minutes } = indiaTime(now);
  const booked = (time: string) =>
    appointments.filter((a) => a.doctor_id === doctorId && a.date === date && a.time === time && a.status !== "Cancelled")
      .length;
  const open = (time: string) =>
    (date > today || (date === today && slotMinutes(time) > minutes)) && booked(time) < PATIENTS_PER_SLOT;
  return SLOTS.find(open) ?? SLOTS[0];
}

export const byTime = (a: Appointment, b: Appointment) =>
  a.date.localeCompare(b.date) || slotMinutes(a.time) - slotMinutes(b.time);

export function timeAgo(iso: string, now: Date) {
  const seconds = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 1000));
  if (seconds < 20) return "just now";
  if (seconds < 90) return "1 min ago";
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} h ago`;
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
}

export const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** "gemini-3.5-flash-lite" as "Gemini 3.5 Flash-Lite". */
export function modelName(model: string | null | undefined) {
  if (!model) return "";
  return model
    .replace(/^gemini-/, "Gemini ")
    .replace(/-flash-lite.*$/, " Flash-Lite")
    .replace(/-flash.*$/, " Flash");
}

// ---------- appointments ----------

const DEMO_TAG = /\s*\[demo\]$/;
export const reasonOf = (appointment: Appointment) => (appointment.notes ?? "").replace(DEMO_TAG, "");

export const emptyDraft = (date: string, time = SLOTS[0], doctorId: number | null = null): BookingDraft => ({
  patient: "",
  phone: "",
  doctorId,
  date,
  time,
  status: "Scheduled",
  notes: "",
  demo: false,
});

export const draftFrom = (appointment: Appointment): BookingDraft => ({
  id: appointment.id,
  patient: appointment.patient,
  phone: appointment.phone ?? "",
  doctorId: appointment.doctor_id,
  date: appointment.date,
  time: appointment.time,
  status: appointment.status,
  notes: reasonOf(appointment),
  demo: DEMO_TAG.test(appointment.notes ?? ""),
});

// Bottom right is used by the agent console, so notices appear at the top.
export const TOAST = { position: "top-center" as const };
