"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";

import { AgentConsole } from "@/components/mediforge/agent-console";
import { Appointments } from "@/components/mediforge/appointments";
import { BookingSheet } from "@/components/mediforge/booking-sheet";
import { CommandCenter } from "@/components/mediforge/command-center";
import { Header } from "@/components/mediforge/header";
import { Insights } from "@/components/mediforge/insights";
import { TOAST, draftFrom, emptyDraft, firstFreeSlot, indiaTime, modelName } from "@/components/mediforge/lib";
import { Schedule } from "@/components/mediforge/schedule";
import type { Appointment, BookingChange, BookingDraft, ConsoleTab, View } from "@/components/mediforge/types";
import { isDown, useFrontDesk } from "@/components/mediforge/use-front-desk";
import { useReceptionist } from "@/components/mediforge/use-receptionist";
import { cn } from "@/lib/utils";

const neverChanges = () => () => {};

export default function MediForgePage() {
  // Everything here depends on the visitor's clock and live data, so it renders in the browser.
  const mounted = useSyncExternalStore(neverChanges, () => true, () => false);
  return mounted ? <FrontDesk /> : <Skeleton />;
}

function Skeleton() {
  return (
    <div className="flex h-full flex-col gap-4 p-6" aria-busy="true">
      <div className="h-11 w-64 animate-pulse rounded-md bg-surface" />
      <div className="h-72 animate-pulse rounded-lg bg-surface" />
      <div className="grid flex-1 grid-cols-3 gap-4">
        <div className="animate-pulse rounded-lg bg-surface" />
        <div className="animate-pulse rounded-lg bg-surface" />
        <div className="animate-pulse rounded-lg bg-surface" />
      </div>
    </div>
  );
}

function FrontDesk() {
  const desk = useFrontDesk();
  const { appointments, doctors, connection, hasData, now, events, health } = desk;
  const reducedMotion = useReducedMotion();
  const [view, setView] = useState<View>("command");
  const [scheduleDate, setScheduleDate] = useState(() => indiaTime(new Date()).key);
  const [agentOpen, setAgentOpen] = useState(false);
  const [consoleTab, setConsoleTab] = useState<ConsoleTab>("chat");
  const [draft, setDraft] = useState<BookingDraft | null>(null);

  const { fetchData, fetchActivity } = desk;
  const afterAgentChange = useCallback(
    (booking?: BookingChange) => {
      // Bring a changed day into view on the schedule.
      if (booking) setScheduleDate(booking.date);
      fetchData();
      fetchActivity();
    },
    [fetchActivity, fetchData]
  );
  const agent = useReceptionist({ onChange: afterAgentChange });

  const online = connection === "online";
  const primary = health?.models?.find((m) => m.resting_seconds === 0) ?? health?.models?.[0];
  // While a request is being handled, show its path through the agent.
  const working = agent.thinking;

  const openAgent = (prompt?: string, tab: ConsoleTab = "chat") => {
    setAgentOpen(true);
    setConsoleTab(tab);
    if (prompt) agent.send(prompt, "web");
  };
  const closeAgent = useCallback(() => {
    agent.voice.stop();
    setAgentOpen(false);
  }, [agent.voice]);

  const newAppointment = (date = indiaTime(new Date()).key, time?: string, doctorId?: number) => {
    if (doctors.length === 0) {
      toast.error("The doctor list is still loading.", TOAST);
      return;
    }
    const doctor = doctorId ?? doctors[0].id;
    // Start on a slot that can actually be booked, not on one that is full or already past.
    setDraft(emptyDraft(date, time ?? firstFreeSlot(appointments, doctor, date, now), doctor));
  };
  const openAppointment = (appointment: Appointment) => setDraft(draftFrom(appointment));
  const showSchedule = (date: string) => {
    setScheduleDate(date);
    setView("schedule");
  };

  // Press A to talk to the receptionist, Escape to close it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || draft) return;
      const target = event.target as HTMLElement;
      const typing = target.closest("input, textarea, select, [contenteditable=true], [role=dialog]");
      if (event.key.toLowerCase() === "a" && !typing) {
        event.preventDefault();
        setAgentOpen(true);
        setConsoleTab("chat");
      } else if (event.key === "Escape" && agentOpen) {
        closeAgent();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [agentOpen, closeAgent, draft]);

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-surface/40">
      <Header
        connection={connection}
        now={now}
        view={view}
        onViewChange={setView}
        onRefresh={desk.refresh}
        refreshing={desk.isRefreshing}
        onNewAppointment={() => newAppointment(view === "schedule" ? scheduleDate : undefined)}
        onToggleAgent={() => (agentOpen ? closeAgent() : openAgent())}
        agentOpen={agentOpen}
      />

      <div className="relative flex min-h-0 flex-1">
        <div
          id="mediforge-view"
          role="tabpanel"
          aria-labelledby={`tab-${view}`}
          className={cn(
            "min-w-0 flex-1 p-4 lg:p-5",
            view === "schedule" || view === "appointments" ? "flex min-h-0 flex-col overflow-hidden" : "overflow-y-auto custom-scrollbar"
          )}
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={view}
              initial={reducedMotion ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reducedMotion ? undefined : { opacity: 0 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className={cn((view === "schedule" || view === "appointments") && "flex min-h-0 flex-1 flex-col")}
            >
              {view === "command" && (
                <CommandCenter
                  appointments={appointments}
                  doctors={doctors}
                  events={events}
                  health={health}
                  online={!isDown(connection)}
                  hasData={hasData}
                  working={working}
                  now={now}
                  onAsk={(prompt) => openAgent(prompt)}
                  onOpenAppointment={openAppointment}
                  onShowSchedule={showSchedule}
                />
              )}
              {view === "schedule" && (
                <Schedule
                  appointments={appointments}
                  doctors={doctors}
                  hasData={hasData}
                  now={now}
                  date={scheduleDate}
                  onDateChange={setScheduleDate}
                  onBook={(date, time, doctorId) => newAppointment(date, time, doctorId)}
                  onOpenAppointment={openAppointment}
                />
              )}
              {view === "appointments" && (
                <Appointments
                  appointments={appointments}
                  doctors={doctors}
                  hasData={hasData}
                  now={now}
                  onOpenAppointment={openAppointment}
                />
              )}
              {view === "insights" && (
                <Insights appointments={appointments} doctors={doctors} hasData={hasData} now={now} />
              )}
            </motion.div>
          </AnimatePresence>
        </div>

        <AnimatePresence>
          {agentOpen && (
            <motion.div
              key="console"
              initial={reducedMotion ? false : { x: 40, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              exit={reducedMotion ? undefined : { x: 40, opacity: 0 }}
              transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
              className="absolute inset-0 z-sticky border-l border-border bg-background md:static md:w-100 md:shrink-0"
            >
              <AgentConsole
                agent={agent}
                tab={consoleTab}
                onTabChange={setConsoleTab}
                onClose={closeAgent}
                online={online}
                model={modelName(primary?.model)}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <BookingSheet
        draft={draft}
        appointments={appointments}
        doctors={doctors}
        now={now}
        onClose={() => setDraft(null)}
        onSaved={(date) => {
          setScheduleDate(date);
          fetchData();
          fetchActivity();
        }}
      />
    </div>
  );
}
