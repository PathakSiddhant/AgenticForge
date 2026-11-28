export type Channel = "web" | "voice" | "whatsapp" | "phone" | "dashboard";

export type ActionKind =
  | "message"
  | "check"
  | "book"
  | "lookup"
  | "cancel"
  | "reschedule"
  | "update"
  | "slip"
  | "notify"
  | "reply";

export interface Appointment {
  id: number;
  patient: string;
  phone: string;
  doctor_id: number;
  doctor: string;
  date: string;
  time: string;
  status: string;
  notes: string | null;
}

export interface Doctor {
  id: number;
  name: string;
  specialty: string;
}

export interface AgentStep {
  kind: ActionKind;
  title: string;
  detail: string;
  ok: boolean;
  ms: number | null;
}

export interface AgentEvent extends AgentStep {
  id: number;
  at: string;
  channel: Channel;
}

export interface BookingChange {
  action: "booked" | "rescheduled" | "cancelled";
  patient: string;
  doctor: string;
  date: string;
  time: string;
  slip_url: string | null;
  whatsapp_sent: boolean;
}

export interface ChatMessage {
  id: number;
  role: "ai" | "user";
  text: string;
  booking?: BookingChange;
  steps?: AgentStep[];
  model?: string | null;
  ms?: number;
}

export interface Health {
  database: boolean;
  ai_configured: boolean;
  whatsapp_configured: boolean;
  models?: { model: string; resting_seconds: number }[];
}

export type Connection = "connecting" | "waking" | "online" | "offline" | "database";

export type View = "command" | "schedule" | "appointments" | "insights";

export type ConsoleTab = "chat" | "voice" | "whatsapp";

/** What the booking sheet is editing. No id means a new appointment. */
export interface BookingDraft {
  id?: number;
  patient: string;
  phone: string;
  doctorId: number | null;
  date: string;
  time: string;
  status: string;
  notes: string;
  /** Sample rows carry a [demo] tag that must survive editing. */
  demo: boolean;
}
