import { useCallback, useEffect, useRef, useState } from 'react';
import { ensureAuthToken, type PracticeSessionDto } from '../services/api';
import type { PracticeStepEvaluation, PracticeTelemetry } from '../types/twin';

export type PracticeWsEvent =
  | { type: 'connected'; message: string }
  | {
      type: 'coach_warning';
      status: 'NEEDS_CORRECTION';
      detectedMistake: string;
      instructionFeedback: string;
      voicePrompt: string;
    }
  | { type: 'request_snapshot'; stepIndex: number }
  | { type: 'evaluation_started'; stepIndex: number }
  | {
      type: 'evaluation_chunk';
      stepIndex: number;
      status: 'PENDING' | 'NEEDS_CORRECTION' | 'COMPLETED';
      detectedMistake: string | null;
      instructionFeedback: string;
    }
  | {
      type: 'evaluation_complete';
      stepIndex: number;
      session: PracticeSessionDto | null;
      evaluation: PracticeStepEvaluation;
    }
  | { type: 'evaluation_error'; message: string };

interface UsePracticeSocketOptions {
  enabled: boolean;
  onEvent: (event: PracticeWsEvent) => void;
}

function buildPracticeWsUrl(token: string): string {
  const apiBase =
    import.meta.env.VITE_API_BASE_URL?.replace(/\/+$/, '') ||
    'http://localhost:4000/api';
  const origin = apiBase.replace(/\/api$/, '');
  const wsOrigin = origin.replace(/^http/i, 'ws');
  return `${wsOrigin}/ws/practice?token=${encodeURIComponent(token)}`;
}

export function usePracticeSocket({ enabled, onEvent }: UsePracticeSocketOptions) {
  const [wsConnected, setWsConnected] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const onEventRef = useRef(onEvent);

  useEffect(() => {
    onEventRef.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let reconnectTimer: number | null = null;

    const connect = async () => {
      try {
        const token = await ensureAuthToken();
        if (cancelled) return;

        const ws = new WebSocket(buildPracticeWsUrl(token));
        wsRef.current = ws;

        ws.onopen = () => {
          if (!cancelled) setWsConnected(true);
        };

        ws.onmessage = (ev) => {
          try {
            const parsed = JSON.parse(String(ev.data)) as PracticeWsEvent;
            onEventRef.current(parsed);
          } catch {
            // Ignore malformed socket message
          }
        };

        ws.onclose = () => {
          if (wsRef.current === ws) {
            wsRef.current = null;
          }
          if (!cancelled) {
            setWsConnected(false);
            reconnectTimer = window.setTimeout(() => {
              void connect();
            }, 3000);
          }
        };

        ws.onerror = () => {
          ws.close();
        };
      } catch {
        if (!cancelled) {
          setWsConnected(false);
        }
      }
    };

    void connect();

    return () => {
      cancelled = true;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      wsRef.current?.close();
      wsRef.current = null;
      setWsConnected(false);
    };
  }, [enabled]);

  const sendTelemetry = useCallback(
    (payload: {
      stepIndex: number;
      autoObserve: boolean;
      telemetry: PracticeTelemetry;
    }) => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'telemetry', ...payload }));
      }
    },
    []
  );

  const sendSnapshot = useCallback(
    (payload: {
      sessionId?: string;
      stepIndex: number;
      frameBase64: string;
      forceCheck?: boolean;
      telemetry: PracticeTelemetry;
      stepContext?: {
        stepTitle: string;
        expectedAction: string;
        toolsRequired: string[];
        expectedPostureOrHandCue: string;
        commonMistakes: string[];
        verificationCriteria: string;
      };
    }): boolean => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'snapshot', ...payload }));
        return true;
      }
      return false;
    },
    []
  );

  return {
    wsConnected,
    sendTelemetry,
    sendSnapshot,
  };
}
