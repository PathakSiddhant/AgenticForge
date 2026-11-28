"use client";

import {
  ArrowCounterClockwiseIcon,
  CheckIcon,
  CopyIcon,
  MicrophoneIcon,
  PaperPlaneRightIcon,
  PhoneCallIcon,
  SparkleIcon,
  StopIcon,
  WarningIcon,
  WhatsappLogoIcon,
  XIcon,
} from "@phosphor-icons/react/dist/ssr";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

import { modelName, seconds } from "./lib";
import { ACTION_ICONS, BookingCard } from "./parts";
import { PROMPTS } from "./command-center";
import type { Receptionist } from "./use-receptionist";
import type { AgentStep, ChatMessage, ConsoleTab } from "./types";

const TABS: [ConsoleTab, string][] = [
  ["chat", "Chat"],
  ["voice", "Voice call"],
  ["whatsapp", "WhatsApp"],
];

export function AgentConsole({
  agent,
  tab,
  onTabChange,
  onClose,
  online,
  model,
}: {
  agent: Receptionist;
  tab: ConsoleTab;
  onTabChange: (tab: ConsoleTab) => void;
  onClose: () => void;
  online: boolean;
  model: string;
}) {
  // Arrow keys, Home and End move between the tabs, as on any tab bar.
  const moveTab = (event: React.KeyboardEvent) => {
    const index = TABS.findIndex(([value]) => value === tab);
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const next =
      event.key === "Home" ? 0 : event.key === "End" ? TABS.length - 1 : step ? (index + step + TABS.length) % TABS.length : -1;
    if (next < 0) return;
    event.preventDefault();
    onTabChange(TABS[next][0]);
    document.getElementById(`console-tab-${TABS[next][0]}`)?.focus();
  };

  return (
    <aside aria-label="AI receptionist" className="flex h-full min-h-0 w-full flex-col bg-background">
      <div className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-accent text-white">
          <SparkleIcon className="size-4.5" weight="fill" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-ink">AI receptionist</h2>
          <p className="flex items-center gap-1.5 text-[11px] text-ink-muted">
            <span className={cn("size-1.5 rounded-full", online ? "bg-success" : "bg-danger")} />
            {online ? "Online" : "Offline"}
            {model && <span className="truncate font-mono">· {model}</span>}
          </p>
        </div>
        <Button variant="ghost" size="icon" onClick={agent.reset} aria-label="Start a new conversation" title="New conversation">
          <ArrowCounterClockwiseIcon />
        </Button>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close the receptionist">
          <XIcon />
        </Button>
      </div>

      <div className="shrink-0 px-4 pt-3">
        <div
          className="flex rounded-md border border-border bg-surface p-0.5"
          role="tablist"
          aria-label="Ways to reach the receptionist"
          onKeyDown={moveTab}
        >
          {TABS.map(([value, label]) => (
            <button
              key={value}
              role="tab"
              id={`console-tab-${value}`}
              aria-selected={tab === value}
              tabIndex={tab === value ? 0 : -1}
              onClick={() => onTabChange(value)}
              className={cn(
                "relative flex-1 rounded-sm px-2 py-1.5 text-xs font-medium transition-colors",
                tab === value ? "text-ink" : "text-ink-muted hover:text-ink"
              )}
            >
              {tab === value && (
                <motion.span
                  layoutId="console-tab"
                  className="absolute inset-0 rounded-sm bg-background shadow-sm"
                  transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
                />
              )}
              <span className="relative">{label}</span>
            </button>
          ))}
        </div>
      </div>

      {tab === "chat" && <ChatPanel agent={agent} />}
      {tab === "voice" && <VoicePanel agent={agent} />}
      {tab === "whatsapp" && <WhatsAppPanel />}
    </aside>
  );
}

function StepTrace({ steps }: { steps: AgentStep[] }) {
  const reducedMotion = useReducedMotion();
  return (
    <ol className="mb-2 space-y-0" aria-label="What the agent did">
      {steps.map((step, index) => {
        const ActionIcon = ACTION_ICONS[step.kind] ?? ACTION_ICONS.reply;
        return (
          <motion.li
            key={`${step.kind}-${index}`}
            initial={reducedMotion ? false : { opacity: 0, x: -6 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: index * 0.09, duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
            className="relative flex gap-2.5 pb-2 last:pb-0"
          >
            {index < steps.length - 1 && <span className="absolute left-2.75 top-6 h-[calc(100%-20px)] w-px bg-border" />}
            <span
              className={cn(
                "flex size-6 shrink-0 items-center justify-center rounded-full border",
                step.ok ? "border-accent-tint-border bg-accent-tint text-accent-ink" : "border-warning/30 bg-warning-tint text-warning"
              )}
            >
              {step.ok ? <ActionIcon className="size-3" weight="bold" /> : <WarningIcon className="size-3" weight="bold" />}
            </span>
            <span className="min-w-0 flex-1 pt-0.5">
              <span className="flex items-baseline gap-2">
                <span className="text-xs font-medium text-ink">{step.title}</span>
                {step.ms !== null && step.ms > 0 && (
                  <span className="ml-auto shrink-0 font-mono text-[10px] tabular-nums text-ink-muted">{seconds(step.ms)}</span>
                )}
              </span>
              {step.detail && <span className="block text-xs text-ink-muted">{step.detail}</span>}
            </span>
          </motion.li>
        );
      })}
    </ol>
  );
}

function Bubble({ message }: { message: ChatMessage }) {
  if (message.role === "user") {
    return (
      <div className="flex justify-end">
        <p className="max-w-[85%] whitespace-pre-wrap rounded-lg rounded-br-sm bg-accent px-3.5 py-2.5 text-sm text-white">
          {message.text}
        </p>
      </div>
    );
  }
  return (
    <div className="flex max-w-[94%] flex-col items-start">
      {message.steps && message.steps.length > 0 && (
        <div className="mb-1.5 w-full">
          <StepTrace steps={message.steps} />
        </div>
      )}
      <p className="whitespace-pre-wrap rounded-lg rounded-bl-sm border border-border bg-surface px-3.5 py-2.5 text-sm text-ink">
        {message.text}
      </p>
      {message.booking && <BookingCard booking={message.booking} className="mt-2 w-full" />}
      {message.model && (
        <p className="mt-1 font-mono text-[10px] text-ink-muted">
          {modelName(message.model)}
          {message.ms ? ` · ${seconds(message.ms)}` : ""}
        </p>
      )}
    </div>
  );
}

function ChatPanel({ agent }: { agent: Receptionist }) {
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const busy = Boolean(agent.thinking);

  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [agent.messages, busy]);

  // Ready to type as soon as the console opens and again after every reply.
  useEffect(() => {
    if (!busy) input.current?.focus();
  }, [busy]);

  const submit = (message: string) => {
    const clean = message.trim();
    if (!clean || busy) return;
    setText("");
    agent.send(clean, "web");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 custom-scrollbar" aria-live="polite">
        {agent.messages.length === 0 && (
          <div className="pt-2">
            <p className="rounded-lg rounded-bl-sm border border-border bg-surface px-3.5 py-2.5 text-sm text-ink">
              Hello, I am the MediForge receptionist. I can check free slots, book, move or cancel appointments. Write in
              English, Hindi or Hinglish.
            </p>
            <p className="mb-2 mt-5 text-xs font-medium text-ink-muted">Try one of these</p>
            <div className="flex flex-col items-start gap-1.5">
              {PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  onClick={() => submit(prompt)}
                  className="rounded-full border border-border bg-background px-3 py-1.5 text-left text-xs text-ink transition-colors hover:border-accent hover:text-accent-ink"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}
        {agent.messages.map((message) => (
          <Bubble key={message.id} message={message} />
        ))}
        {busy && (
          <div className="flex items-center gap-2 text-xs text-ink-muted" role="status">
            <span className="flex gap-1">
              {[0, 1, 2].map((i) => (
                <span key={i} className="size-1.5 animate-bounce rounded-full bg-accent" style={{ animationDelay: `${i * 0.15}s` }} />
              ))}
            </span>
            Working on it
          </div>
        )}
        <div ref={end} />
      </div>
      <form
        className="flex shrink-0 items-center gap-2 border-t border-border p-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit(text);
        }}
      >
        <Input
          ref={input}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Ask about slots or book a visit"
          aria-label="Message the AI receptionist"
          maxLength={2000}
          disabled={busy}
          className="h-10"
        />
        <Button type="submit" size="icon" className="h-10 w-10" disabled={busy || !text.trim()} aria-label="Send">
          <PaperPlaneRightIcon weight="fill" />
        </Button>
      </form>
    </div>
  );
}

function VoicePanel({ agent }: { agent: Receptionist }) {
  const { voice } = agent;
  const reducedMotion = useReducedMotion();
  const active = voice.state === "active";
  const listening = (voice.premium && active) || voice.browser.state === "listening";
  const speaking = voice.browser.state === "speaking";
  const label =
    voice.state === "connecting"
      ? "Connecting"
      : voice.premium
        ? "In a call"
        : { idle: "Ready", listening: "Listening", thinking: "Thinking", speaking: "Speaking" }[voice.browser.state];

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 py-5 text-center custom-scrollbar">
      <p className="text-xs font-medium text-ink-muted">
        {voice.premiumAvailable && !voice.note ? "Natural voice by Vapi" : "Free voice in this browser"}
      </p>

      <div className="relative my-6 flex size-44 shrink-0 items-center justify-center">
        <AnimatePresence>
          {(listening || speaking) &&
            !reducedMotion &&
            [0, 1, 2].map((ring) => (
              <motion.span
                key={`${speaking ? "speak" : "listen"}-${ring}`}
                aria-hidden="true"
                className="absolute size-24 rounded-full border border-accent"
                initial={{ scale: 1, opacity: 0.55 }}
                animate={{ scale: 1.85, opacity: 0 }}
                exit={{ opacity: 0 }}
                transition={{
                  duration: speaking ? 1.4 : 2.4,
                  delay: ring * (speaking ? 0.45 : 0.8),
                  repeat: Infinity,
                  ease: "easeOut",
                }}
              />
            ))}
        </AnimatePresence>
        <button
          onClick={voice.toggle}
          disabled={voice.state === "connecting"}
          aria-label={active ? "End the call" : "Start a voice call"}
          className={cn(
            "relative flex size-28 items-center justify-center rounded-full shadow-lg transition-colors",
            voice.state === "inactive" && "bg-ink text-background hover:bg-ink/85",
            voice.state === "connecting" && "bg-warning text-white",
            active && "bg-accent text-white hover:bg-accent-hover"
          )}
        >
          {voice.state === "inactive" && <MicrophoneIcon className="size-10" weight="fill" />}
          {voice.state === "connecting" && <PhoneCallIcon className="size-10 animate-pulse" weight="fill" />}
          {active && <StopIcon className="size-9" weight="fill" />}
        </button>
      </div>

      <p role="status" className="text-sm font-semibold text-ink">
        {label}
      </p>
      <p className="mt-1 max-w-72 text-sm text-ink-muted">
        {voice.state === "inactive"
          ? 'Tap the microphone and ask, for example, "Which skin slots are free tomorrow?"'
          : voice.state === "connecting"
            ? "Setting up the line."
            : "Speak naturally. Tap again to hang up."}
      </p>

      {voice.browser.state !== "idle" && (
        <div className="mt-4 w-full max-w-80 rounded-md border border-border bg-surface px-3 py-2.5 text-left text-sm">
          {speaking ? (
            <p className="max-h-24 overflow-y-auto text-ink custom-scrollbar">{voice.browser.saying}</p>
          ) : voice.browser.heard ? (
            <p className="text-ink-muted">You said: {voice.browser.heard}</p>
          ) : (
            <p className="text-ink-muted">Waiting for you to speak.</p>
          )}
        </div>
      )}
      {voice.booking && <BookingCard booking={voice.booking} className="mt-3 w-full max-w-80" />}
      {voice.browser.error && (
        <p role="alert" className="mt-4 max-w-80 rounded-md bg-danger-tint px-3 py-2 text-xs text-danger">
          {voice.browser.error}
        </p>
      )}
      {voice.note && <p className="mt-4 max-w-80 text-[11px] text-ink-muted">{voice.note}</p>}
      {!voice.browser.supported && (
        <p className="mt-4 max-w-80 text-[11px] text-ink-muted">The free browser voice needs Chrome or Edge.</p>
      )}
    </div>
  );
}

const JOIN_CODE = "join level-plenty";
const WHATSAPP_LINK = "https://wa.me/14155238886?text=join%20level-plenty";

function WhatsAppPanel() {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JOIN_CODE);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 py-5 text-center custom-scrollbar">
      <h3 className="text-base font-semibold text-ink">Book from your phone</h3>
      <p className="mt-1 max-w-72 text-sm text-ink-muted">Scan the code with your phone camera to open WhatsApp.</p>
      <div className="mt-4 rounded-lg border border-border bg-white p-3">
        <Image src="/whatsapp-qr.svg" alt="QR code that opens WhatsApp with the join message" width={168} height={168} priority />
      </div>
      <ol className="mt-5 w-full max-w-80 space-y-2.5 text-left text-sm text-ink">
        <li className="flex gap-3">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-surface font-mono text-xs">1</span>
          <span>
            Send this to <span className="font-mono">+1 415 523 8886</span>
            <button
              onClick={copy}
              className="mt-1.5 flex items-center gap-2 rounded-md border border-border bg-surface px-2.5 py-1.5 font-mono text-[13px] font-semibold text-ink transition-colors hover:border-border-strong"
              aria-label="Copy the join message"
            >
              {JOIN_CODE}
              {copied ? <CheckIcon className="size-3.5 text-success" weight="bold" /> : <CopyIcon className="size-3.5 text-ink-muted" />}
            </button>
          </span>
        </li>
        <li className="flex gap-3">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-surface font-mono text-xs">2</span>
          <span>Say hi and book. The confirmation and PDF slip arrive in the same chat.</span>
        </li>
      </ol>
      <a
        href={WHATSAPP_LINK}
        target="_blank"
        rel="noreferrer"
        className="mt-5 flex w-full max-w-80 items-center justify-center gap-2 rounded-md bg-ink py-3 text-sm font-medium text-background transition-colors hover:bg-ink/90"
      >
        <WhatsappLogoIcon className="size-5" weight="fill" />
        Open WhatsApp
      </a>
      <p className="mt-3 max-w-80 text-[11px] text-ink-muted">
        This is the Twilio sandbox, which forgets a phone after 3 days. Send the join message again if replies stop.
      </p>
    </div>
  );
}
