"use client";

import {
  ArrowClockwiseIcon,
  CheckCircleIcon,
  FilePdfIcon,
  MicrophoneIcon,
  PaperPlaneRightIcon,
  PhoneCallIcon,
  SparkleIcon,
  StopCircleIcon,
  WhatsappLogoIcon,
  XIcon,
} from "@phosphor-icons/react/dist/ssr";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { useConfirm } from "@/components/confirm-provider";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input, Label, Select } from "@/components/ui/input";
import { useBrowserVoice } from "@/lib/use-browser-voice";

interface Appointment {
  id: number;
  patient: string;
  phone: string;
  doctor_id: number;
  doctor: string;
  time: string;
  date: string;
  status: string;
  notes: string;
}
interface Doctor {
  id: number;
  name: string;
  specialty: string;
}

interface VapiInstance {
  start: (assistantId: string) => Promise<unknown>;
  stop: () => void;
  on: (event: string, callback: (payload?: unknown) => void) => void;
}
interface BookingChange {
  action: "booked" | "rescheduled" | "cancelled";
  patient: string;
  doctor: string;
  date: string;
  time: string;
  slip_url: string | null;
  whatsapp_sent: boolean;
}
interface ChatMessage {
  role: "ai" | "user";
  text: string;
  booking?: BookingChange;
}
type Connection = "connecting" | "waking" | "online" | "offline" | "database";

const API = process.env.NEXT_PUBLIC_API_URL;
const VAPI_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPI_PUBLIC_KEY;
const VAPI_ASSISTANT_ID = process.env.NEXT_PUBLIC_VAPI_ASSISTANT_ID;
// A sleeping free-tier server can take over a minute to answer its first request.
const SLOW_AFTER_MS = 4000;
const REQUEST_TIMEOUT_MS = 120000;
const RETRY_MS = 5000;
const AUTO_REFRESH_MS = 20000;
const STATUSES = ["Scheduled", "Confirmed", "Checked-In", "In-Clinic", "Completed", "Cancelled"];
const STATUS_LABELS: Record<string, string> = {
  Scheduled: "Scheduled (upcoming)",
  Confirmed: "Confirmed",
  "Checked-In": "Checked-in (waiting area)",
  "In-Clinic": "In clinic",
  Completed: "Completed (done)",
  Cancelled: "Cancelled (no show)",
};
const CONNECTION_TEXT: Record<Connection, { label: string; dot: string }> = {
  connecting: { label: "Connecting to the server...", dot: "bg-ink-subtle" },
  waking: { label: "Waking up the server. This can take about a minute.", dot: "bg-warning animate-pulse" },
  online: { label: "AI and database online", dot: "bg-success" },
  offline: { label: "Server unreachable. Retrying...", dot: "bg-danger" },
  database: { label: "Server is up, but the database is not answering. Retrying...", dot: "bg-danger" },
};
const isDown = (connection: Connection) => connection === "offline" || connection === "database";
// Bottom right belongs to the chat launcher, so this page shows its notices up top.
const TOAST = { position: "top-center" as const };
const HOURS = [
  "09:00 AM", "09:30 AM", "10:00 AM", "10:30 AM", "11:00 AM", "11:30 AM",
  "12:00 PM", "12:30 PM", "01:00 PM", "01:30 PM", "02:00 PM", "02:30 PM",
  "03:00 PM", "03:30 PM", "04:00 PM", "04:30 PM", "05:00 PM",
];

const toDateString = (d: Date) =>
  `${d.getFullYear()}-${(d.getMonth() + 1).toString().padStart(2, "0")}-${d.getDate().toString().padStart(2, "0")}`;

// Built from parts so a YYYY-MM-DD value means that day in the local timezone.
const fromDateString = (value: string) => {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
};

/** Pulls a readable sentence out of the nested error objects the voice SDK emits. */
function voiceErrorMessage(payload: unknown, depth = 0): string {
  if (typeof payload === "string") return payload;
  if (Array.isArray(payload)) return payload.map((item) => voiceErrorMessage(item, depth + 1)).join(" ").trim();
  if (!payload || typeof payload !== "object" || depth > 4) return "";
  const record = payload as Record<string, unknown>;
  // "message" first: the "error" field is often just a label such as "Bad Request".
  for (const key of ["message", "errorMsg", "msg", "error"]) {
    const found = voiceErrorMessage(record[key], depth + 1);
    if (found) return found;
  }
  return "";
}

export default function MediForgeDashboard() {
  const confirm = useConfirm();
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [connection, setConnection] = useState<Connection>("connecting");
  const [hasData, setHasData] = useState(false);

  const [selectedDate, setSelectedDate] = useState(new Date());
  const [filterDoctor, setFilterDoctor] = useState("All");
  const [currentTime, setCurrentTime] = useState(new Date());

  const [isSimulatorOpen, setIsSimulatorOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<"chat" | "whatsapp" | "voice">("chat");

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: "ai",
      text: "Hello! I am the MediForge AI Receptionist. I can check schedules and book appointments. How can I help?",
    },
  ]);
  const [inputText, setInputText] = useState("");
  const [isTyping, setIsTyping] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  // One Gemini chat session per simulator open, not one shared globally
  // across every visitor - the backend keys its conversation history by
  // this id. crypto.randomUUID() is browser-only, so it's generated in an
  // effect rather than a useState initializer (SSR has no crypto global).
  const [chatSessionId, setChatSessionId] = useState("");

  const [callStatus, setCallStatus] = useState<"inactive" | "connecting" | "active">("inactive");
  const [voiceNote, setVoiceNote] = useState("");
  const [voiceBooking, setVoiceBooking] = useState<BookingChange>();
  const vapiRef = useRef<VapiInstance | null>(null);
  const vapiBroken = useRef(false);
  const chatInputRef = useRef<HTMLInputElement>(null);
  const latestRequest = useRef(0);
  const pendingRequests = useRef(0);

  useEffect(() => {
    if (activeTab === "chat") messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isTyping, activeTab]);

  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    // randomUUID only exists on https and localhost, not on a LAN address.
    setChatSessionId(
      crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
    );
  }, []);

  // Ready to type as soon as the chat opens and again after every reply.
  useEffect(() => {
    if (isSimulatorOpen && activeTab === "chat" && !isTyping) chatInputRef.current?.focus();
  }, [isSimulatorOpen, activeTab, isTyping]);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [formData, setFormData] = useState({
    patient_name: "",
    patient_phone: "",
    doctor_id: "",
    date: "",
    time: "09:00 AM",
    status: "Scheduled",
    notes: "Walk-in consultation",
  });
  const [isSubmitting, setIsSubmitting] = useState(false);

  const fetchData = useCallback(async () => {
    // Only the newest request may update the screen, so a slow one cannot undo it.
    const request = ++latestRequest.current;
    pendingRequests.current += 1;
    const slow = setTimeout(
      () => setConnection((current) => (current === "online" ? current : "waking")),
      SLOW_AFTER_MS
    );
    try {
      const options = { cache: "no-store" as const, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) };
      const [aptRes, docRes] = await Promise.all([
        fetch(`${API}/api/mediforge/appointments`, options),
        fetch(`${API}/api/mediforge/doctors`, options),
      ]);
      const ok = aptRes.ok && docRes.ok;
      const [apts, docs] = ok ? await Promise.all([aptRes.json(), docRes.json()]) : [null, null];
      if (request !== latestRequest.current) return;
      if (!ok) {
        setConnection(aptRes.status === 503 || docRes.status === 503 ? "database" : "offline");
        return;
      }
      setAppointments(apts);
      setDoctors(docs);
      setHasData(true);
      setConnection("online");
    } catch (error) {
      console.warn("Fetch error:", error);
      if (request === latestRequest.current) setConnection("offline");
    } finally {
      clearTimeout(slow);
      pendingRequests.current -= 1;
      if (request === latestRequest.current) setIsLoading(false);
    }
  }, []);

  const refresh = () => {
    setIsLoading(true);
    fetchData();
  };

  // Keeps the schedule live so WhatsApp and phone bookings appear on their own,
  // and retries sooner while the server cannot be reached.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let cancelled = false;
    const wait = isDown(connection) ? RETRY_MS : AUTO_REFRESH_MS;
    const tick = async () => {
      if (!document.hidden && pendingRequests.current === 0) await fetchData();
      if (!cancelled) timer = setTimeout(tick, wait);
    };
    if (connection === "connecting") tick();
    else timer = setTimeout(tick, wait);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [connection, fetchData]);

  const isPastSlot = (dateStr: string, timeStr: string) => {
    const [year, month, day] = dateStr.split("-");
    const [time, modifier] = timeStr.split(" ");
    const timeParts = time.split(":");
    let hours = parseInt(timeParts[0], 10);
    const minutes = parseInt(timeParts[1], 10);
    if (hours === 12) hours = 0;
    if (modifier === "PM") hours += 12;
    return new Date(parseInt(year), parseInt(month) - 1, parseInt(day), hours, minutes) < currentTime;
  };

  const displayedAppointments = appointments.filter(
    (apt) => apt.date === toDateString(selectedDate) && (filterDoctor === "All" || apt.doctor === filterDoctor)
  );

  const openNewBooking = (timeString: string) => {
    if (doctors.length === 0) {
      toast.error("The doctor list is still loading.", TOAST);
      return;
    }
    setEditingId(null);
    setFormData({
      patient_name: "",
      patient_phone: "",
      doctor_id: doctors[0].id.toString(),
      date: toDateString(selectedDate),
      time: timeString,
      status: "Scheduled",
      notes: "",
    });
    setIsModalOpen(true);
  };

  const openEditBooking = (apt: Appointment) => {
    setEditingId(apt.id);
    setFormData({
      patient_name: apt.patient,
      patient_phone: apt.phone ?? "",
      doctor_id: apt.doctor_id.toString(),
      date: apt.date,
      time: apt.time,
      status: apt.status,
      notes: apt.notes ?? "",
    });
    setIsModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    const slotBookings = appointments.filter(
      (a) =>
        a.doctor_id.toString() === formData.doctor_id &&
        a.date === formData.date &&
        a.time === formData.time &&
        a.status !== "Cancelled" &&
        a.id !== editingId
    );
    if (slotBookings.length >= 2) {
      toast.error("Capacity limit: this doctor already has 2 patients booked for this slot.", TOAST);
      setIsSubmitting(false);
      return;
    }
    try {
      const res = await fetch(
        editingId
          ? `${API}/api/mediforge/appointments/${editingId}`
          : `${API}/api/mediforge/appointments/manual`,
        {
          method: editingId ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...formData, doctor_id: parseInt(formData.doctor_id) }),
        }
      );
      const data = await res.json();
      if (data.status === "success") {
        setIsModalOpen(false);
        toast.success(editingId ? "Booking updated." : "Booking confirmed.", TOAST);
        fetchData();
      } else {
        toast.error(data.message || "Couldn't save this booking.", TOAST);
      }
    } catch (error) {
      console.error(error);
      toast.error("Couldn't reach the server. Please try again.", TOAST);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!editingId) return;
    const confirmed = await confirm({
      title: "Remove this appointment?",
      description: "This permanently deletes the appointment. This can't be undone.",
      confirmLabel: "Remove",
      danger: true,
    });
    if (!confirmed) return;
    setIsSubmitting(true);
    try {
      const res = await fetch(`${API}/api/mediforge/appointments/${editingId}`, { method: "DELETE" });
      const data = await res.json();
      if (data.status === "success") {
        setIsModalOpen(false);
        toast.success("Appointment removed.", TOAST);
        fetchData();
      } else {
        toast.error(data.message || "Couldn't remove this appointment.", TOAST);
      }
    } catch (error) {
      console.error(error);
      toast.error("Couldn't reach the server. Please try again.", TOAST);
    } finally {
      setIsSubmitting(false);
    }
  };

  // Shared by the typed chat and the browser voice call: one conversation, one transcript.
  const sendToReceptionist = useCallback(
    async (message: string, channel: "web" | "voice"): Promise<string> => {
      setMessages((prev) => [...prev, { role: "user", text: message }]);
      setIsTyping(true);
      try {
        const res = await fetch(`${API}/api/mediforge/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message, session_id: chatSessionId, channel }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data: { reply?: string; appointments_changed?: boolean; booking?: BookingChange | null } =
          await res.json();
        if (!data.reply) throw new Error("The server sent no reply.");
        const reply = data.reply;
        const booking = data.booking ?? undefined;
        setMessages((prev) => [...prev, { role: "ai", text: reply, booking }]);
        if (channel === "voice" && booking) setVoiceBooking(booking);
        if (data.appointments_changed) {
          if (booking) {
            // Bring the change into view on the schedule behind the chat.
            setSelectedDate(fromDateString(booking.date));
            setFilterDoctor("All");
            toast.success(`Appointment ${booking.action}: ${booking.patient}, ${booking.time}.`, TOAST);
          }
          fetchData();
        }
        return reply;
      } catch (error) {
        console.warn("Chat error:", error);
        const apology = "I could not reach the server. Please send that again in a moment.";
        setMessages((prev) => [...prev, { role: "ai", text: apology }]);
        return apology;
      } finally {
        setIsTyping(false);
      }
    },
    [chatSessionId, fetchData]
  );

  const handleSendMessage = () => {
    const message = inputText.trim();
    if (!message || isTyping || !chatSessionId) return;
    setInputText("");
    sendToReceptionist(message, "web");
  };

  const handleUtterance = useCallback(
    (said: string) => sendToReceptionist(said, "voice"),
    [sendToReceptionist]
  );
  const browserVoice = useBrowserVoice(handleUtterance);

  // Leaving the page hangs up a premium call; the browser voice hook cleans up itself.
  useEffect(() => () => void vapiRef.current?.stop(), []);

  const hangUpPremium = () => {
    const call = vapiRef.current;
    vapiRef.current = null;
    call?.stop();
    setCallStatus("inactive");
  };

  const toggleVoiceCall = async () => {
    if (browserVoice.state !== "idle") {
      browserVoice.stop();
      return;
    }
    if (callStatus === "active" || callStatus === "connecting") {
      hangUpPremium();
      setTimeout(fetchData, 2000);
      return;
    }
    setVoiceBooking(undefined);
    if (!VAPI_PUBLIC_KEY || !VAPI_ASSISTANT_ID || vapiBroken.current) {
      browserVoice.start();
      return;
    }

    setCallStatus("connecting");
    let vapi: VapiInstance | undefined;
    let connected = false;
    let problem: unknown;
    // A premium call that cannot start (no credit, bad settings) hands over to the free voice.
    const switchToFreeVoice = () => {
      // Nothing to do if the call got through, or the caller has already hung up.
      if (connected || vapiBroken.current || (vapi && vapiRef.current !== vapi)) return;
      vapiBroken.current = true;
      hangUpPremium();
      const detail = voiceErrorMessage(problem);
      const reason = /wallet balance/i.test(detail)
        ? "the voice account has no credit"
        : detail.replace(/[.\s]+$/, "").slice(0, 140);
      setVoiceNote(`Premium voice is unavailable${reason ? ` (${reason})` : ""}. Using free browser voice.`);
      browserVoice.start();
    };
    try {
      const Vapi = (await import("@vapi-ai/web")).default;
      const call = new Vapi(VAPI_PUBLIC_KEY) as unknown as VapiInstance;
      vapi = call;
      vapiRef.current = call;
      call.on("call-start", () => {
        connected = true;
        setCallStatus("active");
      });
      call.on("call-end", () => {
        setCallStatus("inactive");
        fetchData();
      });
      call.on("error", (payload) => {
        console.warn("Vapi:", payload);
        problem = payload;
        // Only the connection itself matters: audio processing warnings are harmless.
        if ((payload as { type?: string } | undefined)?.type !== "daily-error") return;
        if (!connected) return switchToFreeVoice();
        // A normal hang up from the other side arrives this way too, followed by "call-end".
        if (/meeting has ended/i.test(voiceErrorMessage(payload))) return;
        toast.error("The voice call was interrupted.", TOAST);
        hangUpPremium();
      });
      if (!(await call.start(VAPI_ASSISTANT_ID))) switchToFreeVoice();
    } catch (error) {
      console.warn("Vapi Error:", error);
      problem = error;
      switchToFreeVoice();
    }
  };

  // Closing the widget releases the microphone and stops a paid call from running unseen.
  const toggleWidget = () => {
    if (isSimulatorOpen) {
      browserVoice.stop();
      hangUpPremium();
    }
    setIsSimulatorOpen(!isSimulatorOpen);
  };

  const voiceState: "inactive" | "connecting" | "active" =
    callStatus !== "inactive" ? callStatus : browserVoice.state !== "idle" ? "active" : "inactive";
  const voiceLabel =
    callStatus === "active"
      ? "Listening..."
      : callStatus === "connecting"
        ? "Connecting..."
        : { idle: "Ready", listening: "Listening...", thinking: "Thinking...", speaking: "Speaking..." }[
            browserVoice.state
          ];

  const renderCalendarRow = (hourString: string) => {
    const isPast = isPastSlot(toDateString(selectedDate), hourString);
    const hourApts = displayedAppointments.filter((apt) => apt.time === hourString);
    return (
      <div
        key={hourString}
        className={`group relative flex min-h-22 border-b border-border ${isPast ? "bg-surface/50 opacity-60" : ""}`}
      >
        <div className="w-24 shrink-0 border-r border-border pr-4 pt-4 text-right">
          <span className="rounded-sm bg-surface px-2 py-1 text-[11px] font-medium text-ink-muted">
            {hourString} {isPast && "(Past)"}
          </span>
        </div>
        <div className="relative z-10 flex flex-1 flex-wrap gap-3 p-3">
          {hourApts.map((apt) => (
            <button
              key={apt.id}
              onClick={() => openEditBooking(apt)}
              className={`flex w-56 flex-col justify-center rounded-md border-l-4 p-3 text-left transition-colors ${
                apt.status === "Cancelled"
                  ? "border-l-danger/40 border-y border-r border-danger/20 bg-danger-tint"
                  : "border-l-accent border-y border-r border-border bg-background hover:border-border-strong"
              }`}
            >
              <div className="mb-1 flex items-start justify-between gap-2">
                <p
                  className={`truncate text-xs font-medium ${apt.status === "Cancelled" ? "text-danger line-through" : "text-ink"}`}
                >
                  {apt.patient}
                </p>
                <StatusBadge status={apt.status} />
              </div>
              <p className="truncate text-[10px] text-ink-muted">{apt.doctor}</p>
            </button>
          ))}
          {!isPast && (
            <div className="flex min-w-37.5 flex-1 items-center justify-start pl-2 opacity-0 transition-opacity group-hover:opacity-100">
              <button
                onClick={() => openNewBooking(hourString)}
                className="rounded-md border border-accent-tint-border bg-accent-tint px-4 py-2 text-xs font-medium text-accent-ink transition-colors hover:bg-accent-tint-border/60"
              >
                + Book slot
              </button>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-background font-sans">
      <header className="flex shrink-0 items-center justify-between border-b border-border bg-background px-8 py-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">MediForge HQ</h1>
          <p role="status" className="mt-1 flex items-center gap-2 text-sm text-ink-muted">
            <span className={`size-2 shrink-0 rounded-full ${CONNECTION_TEXT[connection].dot}`} />
            {CONNECTION_TEXT[connection].label}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 rounded-md border border-border bg-surface px-3 py-1.5">
            <span className="text-xs font-medium text-ink-subtle">Filter:</span>
            <Select
              value={filterDoctor}
              onChange={(e) => setFilterDoctor(e.target.value)}
              className="h-auto border-0 bg-transparent p-0 text-sm font-medium"
            >
              <option value="All">All doctors</option>
              {doctors.map((doc) => (
                <option key={doc.id} value={doc.name}>
                  {doc.name}
                </option>
              ))}
            </Select>
          </div>
          <Button variant="ghost" size="icon" onClick={refresh} aria-label="Refresh">
            <ArrowClockwiseIcon className={isLoading ? "animate-spin" : ""} />
          </Button>
        </div>
      </header>

      <main className="mx-auto flex min-h-0 w-full max-w-screen-2xl flex-1 gap-6 overflow-hidden p-6">
        <div className="flex-2 hidden min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-background md:flex">
          <div className="shrink-0 border-b border-border bg-surface px-6 py-4">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-ink">Agenda overview</h2>
          </div>
          <div className="flex-1 overflow-y-auto custom-scrollbar p-4">
            {!hasData ? (
              <p className="p-4 text-sm text-ink-muted">
                {isDown(connection)
                  ? "The schedule will appear as soon as the server answers."
                  : "Loading the schedule..."}
              </p>
            ) : displayedAppointments.length === 0 ? (
              <p className="mt-10 text-center text-sm text-ink-muted">No appointments on this day</p>
            ) : (
              displayedAppointments.map((apt) => (
                <button
                  key={apt.id}
                  onClick={() => openEditBooking(apt)}
                  className={`mb-3 flex w-full items-center justify-between rounded-md border p-4 text-left transition-colors ${apt.status === "Cancelled" ? "border-dashed border-border bg-surface opacity-50" : "border-border bg-background hover:border-border-strong"}`}
                >
                  <div>
                    <h4 className={`text-sm font-medium ${apt.status === "Cancelled" ? "text-ink-subtle line-through" : "text-ink"}`}>
                      {apt.patient}
                    </h4>
                    <p className="mt-1 text-xs text-ink-muted">{apt.doctor}</p>
                  </div>
                  <p className="text-sm font-medium text-accent-ink">{apt.time}</p>
                </button>
              ))
            )}
          </div>
        </div>

        <div className="relative flex min-h-0 flex-4 flex-col overflow-hidden rounded-lg border border-border bg-background">
          <div className="flex shrink-0 items-center justify-between border-b border-border bg-surface px-6 py-4">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-ink">Master schedule</h2>
            <div className="flex items-center gap-2">
              <Input
                type="date"
                value={toDateString(selectedDate)}
                onChange={(e) => e.target.value && setSelectedDate(fromDateString(e.target.value))}
                className="w-auto cursor-pointer"
              />
              <Button variant="outline" size="sm" onClick={() => setSelectedDate(new Date())}>
                Jump to today
              </Button>
            </div>
          </div>
          <div className="flex-1 overflow-y-auto custom-scrollbar bg-surface/30">
            <div className="pb-10">{HOURS.map((hour) => renderCalendarRow(hour))}</div>
          </div>
        </div>
      </main>

      {/* AI multi-modal widget */}
      <div className="fixed bottom-8 right-8 z-modal flex flex-col items-end">
        <div
          className={`mb-4 flex w-100 flex-col overflow-hidden rounded-lg border border-border bg-surface-raised shadow-2xl transition-all duration-300 ${isSimulatorOpen ? "h-137.5 opacity-100" : "h-0 opacity-0"}`}
        >
          <div className="flex shrink-0 items-start justify-between bg-surface px-4 pt-4">
            <div className="flex items-center gap-3">
              <div className="relative flex size-10 items-center justify-center rounded-full bg-accent-tint">
                <SparkleIcon className="size-4 text-accent-ink" weight="fill" />
                <span
                  className={`absolute bottom-0 right-0 size-2.5 rounded-full border-2 border-surface ${isDown(connection) ? "bg-danger" : "bg-success"}`}
                />
              </div>
              <div>
                <h3 className="text-sm font-medium text-ink">AI Receptionist</h3>
                <p className={`text-[11px] font-medium ${isDown(connection) ? "text-danger" : "text-success"}`}>
                  {isDown(connection) ? "Offline" : "Online"}
                </p>
              </div>
            </div>
            <button
              onClick={toggleWidget}
              className="flex size-8 items-center justify-center rounded-full text-ink-subtle transition-colors hover:bg-border hover:text-ink"
              aria-label="Close"
            >
              <XIcon className="size-4" />
            </button>
          </div>

          <div className="mt-2 flex shrink-0 gap-4 border-b border-border bg-surface px-4">
            {(["chat", "whatsapp", "voice"] as const).map((tab) => (
              <button
                key={tab}
                onClick={() => setActiveTab(tab)}
                className={`border-b-2 pb-2 text-xs font-medium transition-colors ${activeTab === tab ? "border-accent text-accent-ink" : "border-transparent text-ink-muted hover:text-ink"}`}
              >
                {tab === "chat" ? "Web Chat" : tab === "whatsapp" ? "WhatsApp" : "Voice Call"}
              </button>
            ))}
          </div>

          {activeTab === "chat" && (
            <div className="flex flex-1 flex-col overflow-hidden">
              <div className="flex-1 space-y-4 overflow-y-auto custom-scrollbar bg-surface/50 p-4">
                {messages.map((msg, idx) => (
                  <div key={idx} className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
                    <div
                      className={`max-w-[85%] whitespace-pre-wrap rounded-lg px-4 py-2.5 text-sm ${msg.role === "user" ? "bg-accent text-white" : "border border-border bg-background text-ink"}`}
                    >
                      {msg.text}
                      {msg.booking && <BookingSummary booking={msg.booking} />}
                    </div>
                  </div>
                ))}
                {isTyping && (
                  <div className="flex justify-start">
                    <div className="flex items-center gap-1.5 rounded-lg border border-border bg-background px-4 py-3">
                      <span className="size-1.5 animate-bounce rounded-full bg-ink-subtle" />
                      <span className="size-1.5 animate-bounce rounded-full bg-ink-subtle [animation-delay:0.15s]" />
                      <span className="size-1.5 animate-bounce rounded-full bg-ink-subtle [animation-delay:0.3s]" />
                    </div>
                  </div>
                )}
                <div ref={messagesEndRef} />
              </div>
              <div className="shrink-0 border-t border-border bg-background p-3">
                <div className="flex items-center gap-2">
                  <Input
                    ref={chatInputRef}
                    value={inputText}
                    onChange={(e) => setInputText(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && handleSendMessage()}
                    placeholder="Message AI to book a slot..."
                    aria-label="Message the AI receptionist"
                    maxLength={2000}
                    disabled={isTyping}
                  />
                  <Button
                    size="icon"
                    onClick={handleSendMessage}
                    disabled={isTyping || !inputText.trim()}
                    aria-label="Send"
                  >
                    <PaperPlaneRightIcon weight="fill" />
                  </Button>
                </div>
              </div>
            </div>
          )}

          {activeTab === "whatsapp" && (
            <div className="flex flex-1 flex-col items-center justify-center bg-surface/50 p-6 text-center">
              <div className="mb-4 flex size-16 items-center justify-center rounded-full bg-success-tint text-success">
                <WhatsappLogoIcon className="size-8" weight="fill" />
              </div>
              <h3 className="mb-2 text-base font-medium text-ink">Connect on WhatsApp</h3>
              <p className="mb-6 text-sm text-ink-muted">
                Try the AI receptionist directly from your phone.
              </p>
              <div className="relative mb-6 w-full overflow-hidden rounded-md border border-border bg-background p-4">
                <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-widest text-ink-subtle">
                  Sandbox code (Twilio sandbox - demo only)
                </p>
                <p className="font-mono text-lg font-semibold text-success">join level-plenty</p>
              </div>
              <a
                href="https://wa.me/14155238886?text=join%20level-plenty"
                target="_blank"
                rel="noreferrer"
                className="flex w-full items-center justify-center gap-2 rounded-md bg-[#25D366] py-3.5 font-medium text-white transition-opacity hover:opacity-90"
              >
                Launch WhatsApp
              </a>
              <p className="mt-4 text-[11px] text-ink-muted">
                Send the code above to +1 415 523 8886 to start the demo. The sandbox forgets a
                phone after 3 days, so send the code again if replies stop.
              </p>
            </div>
          )}

          {activeTab === "voice" && (
            <div className="flex flex-1 flex-col items-center overflow-y-auto custom-scrollbar bg-surface/50 p-6 text-center">
              <div className="my-auto flex flex-col items-center">
                <h3 className="mb-2 text-xl font-semibold tracking-tight text-ink">Live AI call</h3>
                <p className={`max-w-62.5 text-sm text-ink-muted ${voiceState === "active" ? "mb-4" : "mb-8"}`}>
                  {voiceState === "inactive"
                    ? "Tap to start a real-time voice conversation with the AI."
                    : voiceState === "connecting"
                      ? "Connecting to the voice service..."
                      : "Call in progress. Speak naturally, and tap to hang up."}
                </p>

                <button
                  onClick={toggleVoiceCall}
                  disabled={voiceState === "connecting" || !chatSessionId}
                  aria-label={voiceState === "active" ? "End the call" : "Start a voice call"}
                  className={`relative flex size-28 shrink-0 items-center justify-center rounded-full shadow-xl transition-all duration-300 ${
                    voiceState === "inactive"
                      ? "bg-ink text-background hover:scale-105"
                      : voiceState === "connecting"
                        ? "bg-warning text-white"
                        : "bg-danger text-white hover:scale-95"
                  }`}
                >
                  {(callStatus === "active" || browserVoice.state === "listening") && (
                    <span className="absolute size-full animate-ping rounded-full bg-danger/30" />
                  )}
                  {voiceState === "inactive" && <MicrophoneIcon className="size-9" weight="fill" />}
                  {voiceState === "connecting" && <PhoneCallIcon className="size-9 animate-pulse" weight="fill" />}
                  {voiceState === "active" && <StopCircleIcon className="z-10 size-9" weight="fill" />}
                </button>

                <p
                  role="status"
                  className={`mt-4 text-xs font-semibold uppercase tracking-widest ${voiceState === "active" ? "text-danger" : "text-ink-muted"}`}
                >
                  {voiceLabel}
                </p>

                {browserVoice.state !== "idle" && (
                  <div className="mt-3 w-full max-w-72 text-sm">
                    {browserVoice.state === "speaking" ? (
                      <p className="max-h-24 overflow-y-auto custom-scrollbar text-ink">{browserVoice.saying}</p>
                    ) : (
                      browserVoice.heard && <p className="text-ink-muted">You said: {browserVoice.heard}</p>
                    )}
                  </div>
                )}
                {voiceBooking && (
                  <div className="w-full max-w-72">
                    <BookingSummary booking={voiceBooking} />
                  </div>
                )}
                {browserVoice.error && (
                  <p role="alert" className="mt-4 max-w-72 rounded-md bg-danger-tint px-3 py-2 text-xs text-danger">
                    {browserVoice.error}
                  </p>
                )}
                {voiceNote && <p className="mt-4 max-w-72 text-[11px] text-ink-muted">{voiceNote}</p>}
                {!browserVoice.supported && (
                  <p className="mt-4 max-w-72 text-[11px] text-ink-muted">Free browser voice needs Chrome or Edge.</p>
                )}
              </div>
            </div>
          )}
        </div>

        <button
          onClick={toggleWidget}
          className={`flex size-14 items-center justify-center rounded-full border-4 border-background shadow-xl transition-transform hover:scale-105 ${isSimulatorOpen ? "rotate-45 bg-ink text-background" : "bg-accent text-white"}`}
          aria-label={isSimulatorOpen ? "Close AI widget" : "Open AI widget"}
        >
          {isSimulatorOpen ? <XIcon className="size-5" /> : <SparkleIcon className="size-5" weight="fill" />}
        </button>
      </div>

      {/* Booking dialog */}
      <Dialog open={isModalOpen} onOpenChange={setIsModalOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editingId ? "Edit Booking" : "New Booking"}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSave}>
            <DialogBody className="grid grid-cols-2 gap-4">
              <div className="col-span-2">
                <Label>Patient name</Label>
                <Input
                  required
                  value={formData.patient_name}
                  onChange={(e) => setFormData({ ...formData, patient_name: e.target.value })}
                />
              </div>
              <div className="col-span-2">
                <Label htmlFor="patient-phone">Phone number</Label>
                <Input
                  id="patient-phone"
                  required={!editingId}
                  type="tel"
                  inputMode="tel"
                  pattern="[0-9+ \-]{10,20}"
                  title="At least 10 digits"
                  placeholder="10 digit mobile number"
                  value={formData.patient_phone}
                  onChange={(e) => setFormData({ ...formData, patient_phone: e.target.value })}
                />
              </div>
              <div className="col-span-2">
                <Label>Assign doctor</Label>
                <Select
                  value={formData.doctor_id}
                  onChange={(e) => setFormData({ ...formData, doctor_id: e.target.value })}
                >
                  {doctors.map((doc) => (
                    <option key={doc.id} value={doc.id}>
                      {doc.name} ({doc.specialty})
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Label>Date</Label>
                <Input
                  required
                  type="date"
                  value={formData.date}
                  onChange={(e) => setFormData({ ...formData, date: e.target.value })}
                />
              </div>
              <div>
                <Label>Time</Label>
                <Select
                  value={formData.time}
                  onChange={(e) => setFormData({ ...formData, time: e.target.value })}
                >
                  {HOURS.slice(0, -1).map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </Select>
              </div>
              <div className="col-span-2">
                <Label htmlFor="visit-reason">Reason for visit</Label>
                <Input
                  id="visit-reason"
                  placeholder="Walk-in consultation"
                  value={formData.notes}
                  onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                />
              </div>
              {editingId && (
                <div className="col-span-2">
                  <Label>Patient status</Label>
                  <Select
                    value={formData.status}
                    onChange={(e) => setFormData({ ...formData, status: e.target.value })}
                  >
                    {(STATUSES.includes(formData.status) ? STATUSES : [formData.status, ...STATUSES]).map((s) => (
                      <option key={s} value={s}>
                        {STATUS_LABELS[s] ?? s}
                      </option>
                    ))}
                  </Select>
                </div>
              )}
            </DialogBody>
            <DialogFooter>
              {editingId && (
                <Button
                  type="button"
                  variant="ghost"
                  className="mr-auto text-danger hover:bg-danger-tint"
                  disabled={isSubmitting}
                  onClick={handleDelete}
                >
                  Delete
                </Button>
              )}
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting ? "Saving..." : editingId ? "Update booking" : "Confirm booking"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function BookingSummary({ booking }: { booking: BookingChange }) {
  const day = fromDateString(booking.date).toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
  return (
    <div className="mt-3 border-t border-border pt-2.5 text-left text-xs text-ink-muted">
      <p className="flex items-start gap-1.5 font-medium text-ink">
        <CheckCircleIcon className="mt-px size-4 shrink-0 text-success" weight="fill" />
        <span>
          <span className="capitalize">{booking.action}</span>: {booking.doctor}, {day}, {booking.time}
        </span>
      </p>
      {booking.slip_url && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <a
            href={`${API}${booking.slip_url}`}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 font-medium text-accent-ink underline-offset-2 hover:underline"
          >
            <FilePdfIcon className="size-4" />
            Open PDF slip
          </a>
          <span>{booking.whatsapp_sent ? "Sent on WhatsApp" : "Not sent on WhatsApp"}</span>
        </div>
      )}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    Completed: "bg-accent-tint text-accent-ink",
    "Checked-In": "bg-success-tint text-success",
    Cancelled: "bg-danger-tint text-danger",
  };
  return (
    <span
      className={`shrink-0 rounded-sm px-1.5 py-0.5 text-[9px] font-semibold uppercase ${styles[status] || "bg-warning-tint text-warning"}`}
    >
      {status}
    </span>
  );
}
