import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { AppEvent } from "../shared/types";
import { BASE_PATH } from "./base";

interface EventsContextValue {
  subscribe: (listener: (event: AppEvent) => void) => () => void;
  connected: boolean;
}

const EventsContext = createContext<EventsContextValue | null>(null);

export function EventsProvider({ children }: { children: ReactNode }) {
  const [connected, setConnected] = useState(false);
  const listeners = useRef(new Set<(event: AppEvent) => void>());

  const emit = useCallback((event: AppEvent) => {
    for (const listener of [...listeners.current]) {
      try {
        listener(event);
      } catch (err) {
        console.error("event listener error", err);
      }
    }
  }, []);

  const subscribe = useCallback((listener: (event: AppEvent) => void) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  useEffect(() => {
    const es = new EventSource(BASE_PATH + "/api/events");
    es.onopen = () => {
      setConnected(true);
      emit({ type: "connected" });
    };
    es.onmessage = (message) => {
      try {
        const event = JSON.parse(message.data) as AppEvent;
        emit(event);
      } catch {
        // ignore malformed event
      }
    };
    es.onerror = () => {
      setConnected(false);
    };
    return () => {
      es.close();
    };
  }, [emit]);

  const value = useMemo(() => ({ subscribe, connected }), [subscribe, connected]);
  return <EventsContext.Provider value={value}>{children}</EventsContext.Provider>;
}

export function useAppEvents(handler: (event: AppEvent) => void): void {
  const ctx = useContext(EventsContext);
  if (!ctx) throw new Error("useAppEvents must be used inside EventsProvider");
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => ctx.subscribe((event) => ref.current(event)), [ctx]);
}

export function useConnected(): boolean {
  const ctx = useContext(EventsContext);
  if (!ctx) throw new Error("useConnected must be used inside EventsProvider");
  return ctx.connected;
}
