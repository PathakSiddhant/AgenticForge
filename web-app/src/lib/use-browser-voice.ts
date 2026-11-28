"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

/**
 * A free voice conversation that runs entirely on the browser's own speech
 * recognition and speech synthesis (Chrome and Edge). Each thing the patient
 * says goes to the same receptionist as the web chat, and the reply is spoken.
 */

export type VoiceState = "idle" | "listening" | "thinking" | "speaking";

interface RecognitionResult {
  isFinal: boolean;
  0: { transcript: string };
}

interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { resultIndex: number; results: ArrayLike<RecognitionResult> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  abort: () => void;
}

type RecognitionConstructor = new () => Recognition;

function recognitionClass(): RecognitionConstructor | undefined {
  if (typeof window === "undefined") return undefined;
  const scope = window as unknown as {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
}

const GREETING = "Hello, this is the MediForge reception. How can I help you?";
// Stop after this many silent rounds instead of holding the microphone forever.
const MAX_SILENT_ROUNDS = 4;
// A sentence ends at ! ? । or a full stop, except after "Dr." and single initials.
const SENTENCE_BREAK = /(?<=[!?।]|(?<!\b(?:Dr|Mr|Mrs|Ms|St|[A-Z]))\.)\s+|\n+/;

const neverChanges = () => () => {};

export function useBrowserVoice(onUtterance: (text: string) => Promise<string>) {
  const [state, setState] = useState<VoiceState>("idle");
  const [heard, setHeard] = useState("");
  const [saying, setSaying] = useState("");
  const [error, setError] = useState("");
  const supported = useSyncExternalStore(
    neverChanges,
    () => Boolean(recognitionClass()) && "speechSynthesis" in window,
    () => true
  );

  // Every conversation gets a number, so callbacks from a stopped one are ignored.
  const run = useRef(0);
  const recognition = useRef<Recognition | null>(null);
  // Chrome can drop the end event if the utterance object is garbage collected.
  const speaking = useRef<SpeechSynthesisUtterance[]>([]);
  const handler = useRef(onUtterance);

  useEffect(() => {
    handler.current = onUtterance;
  }, [onUtterance]);

  const stop = useCallback(() => {
    run.current += 1;
    recognition.current?.abort();
    recognition.current = null;
    if (typeof window !== "undefined") window.speechSynthesis?.cancel();
    setState("idle");
    setHeard("");
    setSaying("");
  }, []);

  useEffect(() => stop, [stop]);

  const start = useCallback(() => {
    const Recognizer = recognitionClass();
    if (!Recognizer) {
      setError("This browser has no speech recognition. Open the page in Chrome or Edge.");
      return;
    }
    stop();
    setError("");
    const current = run.current;
    const alive = () => run.current === current;
    let silentRounds = 0;

    const fail = (message: string) => {
      stop();
      setError(message);
    };

    const speak = (text: string, done: () => void) => {
      const hindi = /[ऀ-ॿ]/.test(text);
      const lang = hindi ? "hi-IN" : "en-IN";
      const voice = window.speechSynthesis.getVoices().find((v) => v.lang === lang);
      // Long numbers are read digit by digit, and long text sentence by sentence.
      const spoken = text.replace(/\d{9,}/g, (digits) => digits.split("").join(" "));
      const sentences = spoken.split(SENTENCE_BREAK).filter((s) => s.trim());
      if (sentences.length === 0) return done();

      setState("speaking");
      setSaying(text);
      window.speechSynthesis.cancel();
      speaking.current = sentences.map((sentence, index) => {
        const utterance = new SpeechSynthesisUtterance(sentence.trim());
        utterance.lang = lang;
        if (voice) utterance.voice = voice;
        if (index === sentences.length - 1) {
          utterance.onend = () => alive() && done();
          utterance.onerror = () => alive() && done();
        }
        window.speechSynthesis.speak(utterance);
        return utterance;
      });
    };

    const listen = () => {
      if (!alive()) return;
      const session = new Recognizer();
      session.lang = "en-IN";
      session.interimResults = true;
      session.continuous = false;
      let finalText = "";

      session.onresult = (event) => {
        let interim = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          if (result.isFinal) finalText += result[0].transcript;
          else interim += result[0].transcript;
        }
        if (alive()) setHeard(finalText || interim);
      };

      session.onerror = (event) => {
        if (!alive()) return;
        if (event.error === "not-allowed" || event.error === "service-not-allowed") {
          fail("The microphone is blocked. Allow it from the address bar, then tap again.");
        } else if (event.error === "audio-capture") {
          fail("No microphone was found.");
        } else if (event.error === "network") {
          fail("Speech recognition needs an internet connection.");
        }
        // "no-speech" and "aborted" are handled when the session ends.
      };

      session.onend = async () => {
        if (!alive()) return;
        const said = finalText.trim();
        if (!said) {
          silentRounds += 1;
          if (silentRounds >= MAX_SILENT_ROUNDS) fail("I did not hear anything. Tap to talk again.");
          else listen();
          return;
        }
        silentRounds = 0;
        setState("thinking");
        const reply = await handler.current(said);
        if (alive()) speak(reply, listen);
      };

      recognition.current = session;
      setHeard("");
      setState("listening");
      try {
        session.start();
      } catch {
        fail("The microphone could not start. Tap to try again.");
      }
    };

    speak(GREETING, listen);
  }, [stop]);

  return { state, heard, saying, error, supported, start, stop };
}
