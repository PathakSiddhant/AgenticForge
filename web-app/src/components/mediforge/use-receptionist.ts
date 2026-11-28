"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { useBrowserVoice } from "@/lib/use-browser-voice";

import { API, TOAST } from "./lib";
import type { AgentStep, BookingChange, ChatMessage } from "./types";

const VAPI_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPI_PUBLIC_KEY;
const VAPI_ASSISTANT_ID = process.env.NEXT_PUBLIC_VAPI_ASSISTANT_ID;
const REQUEST_TIMEOUT_MS = 120_000;

interface VapiInstance {
  start: (assistantId: string) => Promise<unknown>;
  stop: () => void;
  on: (event: string, callback: (payload?: unknown) => void) => void;
}

interface ChatResponse {
  reply?: string;
  appointments_changed?: boolean;
  booking?: BookingChange | null;
  steps?: AgentStep[];
  model?: string | null;
  ms?: number;
}

// randomUUID only exists on https and localhost, not on a LAN address.
const newSessionId = () =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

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

/** One conversation with the receptionist, shared by typing, browser voice and premium voice. */
export function useReceptionist({ onChange }: { onChange: (booking?: BookingChange) => void }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [thinking, setThinking] = useState<"web" | "voice" | null>(null);
  const [sessionId, setSessionId] = useState(newSessionId);
  const [callStatus, setCallStatus] = useState<"inactive" | "connecting" | "active">("inactive");
  const [voiceNote, setVoiceNote] = useState("");
  const [voiceBooking, setVoiceBooking] = useState<BookingChange>();
  const nextId = useRef(0);
  const onChangeRef = useRef(onChange);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const append = useCallback((message: Omit<ChatMessage, "id">) => {
    nextId.current += 1;
    const id = nextId.current;
    setMessages((prev) => [...prev, { ...message, id }]);
  }, []);

  const send = useCallback(
    async (text: string, channel: "web" | "voice" = "web"): Promise<string> => {
      append({ role: "user", text });
      setThinking(channel);
      try {
        const res = await fetch(`${API}/api/mediforge/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: text, session_id: sessionId, channel }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data: ChatResponse = await res.json();
        if (!data.reply) throw new Error("The server sent no reply.");
        const booking = data.booking ?? undefined;
        append({ role: "ai", text: data.reply, booking, steps: data.steps, model: data.model, ms: data.ms });
        if (channel === "voice" && booking) setVoiceBooking(booking);
        if (data.appointments_changed && booking) {
          toast.success(`Appointment ${booking.action}: ${booking.patient}, ${booking.time}.`, TOAST);
        }
        onChangeRef.current(booking);
        return data.reply;
      } catch (error) {
        console.warn("Chat error:", error);
        const apology = "I could not reach the server. Please send that again in a moment.";
        append({ role: "ai", text: apology });
        return apology;
      } finally {
        setThinking(null);
      }
    },
    [append, sessionId]
  );

  // ---------- voice ----------
  const vapiRef = useRef<VapiInstance | null>(null);
  const vapiBroken = useRef(false);

  const handleUtterance = useCallback((said: string) => send(said, "voice"), [send]);
  const browserVoice = useBrowserVoice(handleUtterance);

  // Leaving the page hangs up a premium call; the browser voice hook cleans up itself.
  useEffect(() => () => void vapiRef.current?.stop(), []);

  const hangUpPremium = useCallback(() => {
    const call = vapiRef.current;
    vapiRef.current = null;
    call?.stop();
    setCallStatus("inactive");
  }, []);

  const stopVoice = useCallback(() => {
    browserVoice.stop();
    hangUpPremium();
  }, [browserVoice, hangUpPremium]);

  const toggleVoice = async () => {
    if (browserVoice.state !== "idle") {
      browserVoice.stop();
      return;
    }
    if (callStatus !== "inactive") {
      hangUpPremium();
      setTimeout(() => onChangeRef.current(), 2000);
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
        onChangeRef.current();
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

  const reset = useCallback(() => {
    stopVoice();
    setMessages([]);
    setVoiceBooking(undefined);
    setSessionId(newSessionId());
  }, [stopVoice]);

  const voiceState: "inactive" | "connecting" | "active" =
    callStatus !== "inactive" ? callStatus : browserVoice.state !== "idle" ? "active" : "inactive";

  return {
    messages,
    thinking,
    send,
    reset,
    voice: {
      state: voiceState,
      premium: callStatus !== "inactive",
      premiumAvailable: Boolean(VAPI_PUBLIC_KEY && VAPI_ASSISTANT_ID),
      browser: browserVoice,
      note: voiceNote,
      booking: voiceBooking,
      toggle: toggleVoice,
      stop: stopVoice,
    },
  };
}

export type Receptionist = ReturnType<typeof useReceptionist>;
