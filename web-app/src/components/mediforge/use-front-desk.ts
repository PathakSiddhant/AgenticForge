"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { API } from "./lib";
import type { AgentEvent, Appointment, Connection, Doctor, Health } from "./types";

// A sleeping free tier server can take over a minute to answer its first request.
const SLOW_AFTER_MS = 4000;
const REQUEST_TIMEOUT_MS = 120_000;
const RETRY_MS = 5000;
const REFRESH_MS = 20_000;
const ACTIVITY_MS = 3000;
const HEALTH_MS = 30_000;

export const isDown = (connection: Connection) => connection === "offline" || connection === "database";

/** Live data for the front desk: the schedule, the agent's activity and server health. */
export function useFrontDesk() {
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [connection, setConnection] = useState<Connection>("connecting");
  const [hasData, setHasData] = useState(false);
  const [isRefreshing, setRefreshing] = useState(false);
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [health, setHealth] = useState<Health | null>(null);
  const [now, setNow] = useState(() => new Date());
  const latestRequest = useRef(0);
  const pendingRequests = useRef(0);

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
      if (request === latestRequest.current) setRefreshing(false);
    }
  }, []);

  const fetchActivity = useCallback(async () => {
    try {
      const res = await fetch(`${API}/api/mediforge/activity?limit=40`, { cache: "no-store" });
      if (!res.ok) return;
      const data: { events: AgentEvent[] } = await res.json();
      setEvents((current) =>
        current[0]?.id === data.events[0]?.id && current[0]?.at === data.events[0]?.at ? current : data.events
      );
    } catch {
      // The connection state already reports an unreachable server.
    }
  }, []);

  const refresh = useCallback(() => {
    setRefreshing(true);
    fetchData();
    fetchActivity();
  }, [fetchData, fetchActivity]);

  // Keeps the schedule live so WhatsApp and phone bookings appear on their own,
  // and retries sooner while the server cannot be reached.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let cancelled = false;
    const wait = isDown(connection) ? RETRY_MS : REFRESH_MS;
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

  const online = connection === "online";

  useEffect(() => {
    if (!online) return;
    const poll = () => {
      if (!document.hidden) fetchActivity();
    };
    const first = setTimeout(poll, 0);
    const timer = setInterval(poll, ACTIVITY_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [online, fetchActivity]);

  useEffect(() => {
    if (!online) return;
    const poll = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch(`${API}/api/health`, { cache: "no-store" });
        if (res.ok) setHealth(await res.json());
      } catch {
        // Health is informational only.
      }
    };
    const first = setTimeout(poll, 0);
    const timer = setInterval(poll, HEALTH_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [online]);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 5000);
    return () => clearInterval(timer);
  }, []);

  return {
    appointments,
    doctors,
    connection,
    hasData,
    isRefreshing,
    events,
    health,
    now,
    refresh,
    fetchData,
    fetchActivity,
  };
}
