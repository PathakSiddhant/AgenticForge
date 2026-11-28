"use client";

import {
  ArrowsLeftRightIcon,
  CalendarCheckIcon,
  CalendarXIcon,
  ChatCircleIcon,
  CheckCircleIcon,
  DesktopIcon,
  FilePdfIcon,
  IdentificationCardIcon,
  MagnifyingGlassIcon,
  MicrophoneIcon,
  PaperPlaneTiltIcon,
  PencilSimpleIcon,
  PhoneIcon,
  SparkleIcon,
  WhatsappLogoIcon,
} from "@phosphor-icons/react/dist/ssr";
import type { Icon } from "@phosphor-icons/react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

import { API, shortDay, statusStyle } from "./lib";
import type { ActionKind, BookingChange, Channel } from "./types";

export const ACTION_ICONS: Record<ActionKind, Icon> = {
  message: ChatCircleIcon,
  check: MagnifyingGlassIcon,
  book: CalendarCheckIcon,
  lookup: IdentificationCardIcon,
  cancel: CalendarXIcon,
  reschedule: ArrowsLeftRightIcon,
  update: PencilSimpleIcon,
  slip: FilePdfIcon,
  notify: PaperPlaneTiltIcon,
  reply: SparkleIcon,
};

export const CHANNELS: Record<Channel, { label: string; icon: Icon }> = {
  web: { label: "Web chat", icon: ChatCircleIcon },
  voice: { label: "Voice", icon: MicrophoneIcon },
  whatsapp: { label: "WhatsApp", icon: WhatsappLogoIcon },
  phone: { label: "Phone", icon: PhoneIcon },
  dashboard: { label: "Front desk", icon: DesktopIcon },
};

export function StatusBadge({ status, className }: { status: string; className?: string }) {
  const style = statusStyle(status);
  return (
    <Badge dot variant={style.badge} className={cn("whitespace-nowrap", className)}>
      {style.label}
    </Badge>
  );
}

export function Panel({
  title,
  aside,
  children,
  className,
  bodyClassName,
}: {
  title: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={cn("flex min-w-0 flex-col rounded-lg border border-border bg-background", className)}>
      <header className="flex min-h-13 items-center justify-between gap-3 border-b border-border px-4 py-2.5">
        <h2 className="text-sm font-semibold text-ink">{title}</h2>
        {aside}
      </header>
      <div className={cn("min-h-0 flex-1 p-4", bodyClassName)}>{children}</div>
    </section>
  );
}

/** A change the receptionist made, with the PDF slip when there is one. */
export function BookingCard({ booking, className }: { booking: BookingChange; className?: string }) {
  const verb = booking.action.charAt(0).toUpperCase() + booking.action.slice(1);
  return (
    <div className={cn("rounded-md border border-border bg-surface px-3 py-2.5 text-left", className)}>
      <p className="flex items-start gap-2 text-[13px] font-medium text-ink">
        <CheckCircleIcon className="mt-0.5 size-4 shrink-0 text-success" weight="fill" />
        <span>
          {verb}: {booking.doctor}, {shortDay(booking.date)}, {booking.time}
        </span>
      </p>
      <p className="mt-1 pl-6 text-xs text-ink-muted">{booking.patient}</p>
      {booking.slip_url && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 pl-6 text-xs">
          <a
            href={`${API}${booking.slip_url}`}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 font-medium text-accent-ink underline-offset-2 hover:underline"
          >
            <FilePdfIcon className="size-4" />
            Open PDF slip
          </a>
          <span className="text-ink-muted">{booking.whatsapp_sent ? "Sent on WhatsApp" : "Not sent on WhatsApp"}</span>
        </div>
      )}
    </div>
  );
}
