import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Hand,
  Radio,
  RefreshCw,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { motion } from 'motion/react';
import { usePracticeSocket, type PracticeWsEvent } from '../hooks/usePracticeSocket';
import { usePracticeTracker } from '../hooks/usePracticeTracker';
import {
  evaluatePracticeStep,
  evaluatePreviewStep,
  setPracticeStepIndex,
  startPracticeSession,
  warmupPracticeModel,
  type PracticeSessionDto,
} from '../services/api';
import type { DigitalTwin, PracticeStepEvaluation } from '../types/twin';

interface TryItYourselfViewProps {
  twin: DigitalTwin;
  onBackToReplay: () => void;
}

interface LiveFeedEntry {
  id: string;
  time: string;
  source: 'MediaPipe' | 'AI Coach' | 'Warning';
  text: string;
  kind: 'info' | 'warning' | 'success';
}

function playToneSequence(freqs: number[], durationSec = 0.12): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    freqs.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * (durationSec + 0.04);
      gain.gain.setValueAtTime(0.08, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + durationSec);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + durationSec);
    });
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 800);
  } catch {
    // Ignore blocked audio context
  }
}

export function TryItYourselfView({
  twin,
  onBackToReplay,
}: TryItYourselfViewProps) {
  const [session, setSession] = useState<PracticeSessionDto | null>(null);
  const [previewDoneIndices, setPreviewDoneIndices] = useState<number[]>([]);
  const [currentStepIndex, setCurrentStepIndex] = useState(0);
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [autoObserve, setAutoObserve] = useState(true);
  const [isEvaluating, setIsEvaluating] = useState(false);
  const [streamingText, setStreamingText] = useState<string>('');
  const [streamingMistake, setStreamingMistake] = useState<string | null>(null);
  const [lastEvaluation, setLastEvaluation] =
    useState<PracticeStepEvaluation | null>(null);
  const [activeWarning, setActiveWarning] = useState<string | null>(null);
  const [liveCue, setLiveCue] = useState<string>(
    'Initializing webcam and hand tracker…'
  );
  const [feed, setFeed] = useState<LiveFeedEntry[]>([]);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const lastSpokenRef = useRef<{ text: string; at: number }>({
    text: '',
    at: 0,
  });
  const lastSoundAtRef = useRef<number>(0);
  const evaluatingRef = useRef(false);

  const steps = twin.steps;
  const activeStep = steps[currentStepIndex] ?? steps[0];

  const {
    videoRef,
    canvasRef,
    cameraReady,
    cameraError,
    trackerReady,
    trackerWarning,
    telemetry,
    captureSnapshotBase64,
  } = usePracticeTracker(currentStepIndex);

  const telemetryRef = useRef(telemetry);
  useEffect(() => {
    telemetryRef.current = telemetry;
  }, [telemetry]);

  const pushFeed = useCallback(
    (source: LiveFeedEntry['source'], text: string, kind: LiveFeedEntry['kind']) => {
      const now = new Date();
      const time = now.toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      setFeed((prev) => [
        { id: `${Date.now()}-${Math.random()}`, time, source, text, kind },
        ...prev.slice(0, 5),
      ]);
    },
    []
  );

  const speakGuidance = useCallback(
    (text: string, minCooldownMs = 4500) => {
      if (
        !voiceEnabled ||
        typeof window === 'undefined' ||
        !('speechSynthesis' in window)
      ) {
        return;
      }
      const cleaned = text.trim();
      const now = Date.now();
      if (
        !cleaned ||
        (cleaned === lastSpokenRef.current.text &&
          now - lastSpokenRef.current.at < minCooldownMs)
      ) {
        return;
      }
      lastSpokenRef.current = { text: cleaned, at: now };
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(cleaned);
      utterance.rate = 1.04;
      window.speechSynthesis.speak(utterance);
    },
    [voiceEnabled]
  );

  const triggerWarningAlert = useCallback(
    (mistakeText: string, voiceText?: string) => {
      setActiveWarning(mistakeText);
      const now = Date.now();
      if (voiceEnabled && now - lastSoundAtRef.current >= 4000) {
        lastSoundAtRef.current = now;
        playToneSequence([440, 330], 0.11);
      }
      if (voiceText) {
        speakGuidance(voiceText, 4000);
      }
    },
    [voiceEnabled, speakGuidance]
  );

  useEffect(() => {
    return () => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  const buildStepContext = useCallback(() => {
    if (!activeStep) return undefined;
    return {
      stepTitle: activeStep.title,
      expectedAction:
        activeStep.expectedAction || activeStep.transcript || activeStep.title,
      toolsRequired: activeStep.toolsRequired ?? [],
      expectedPostureOrHandCue: activeStep.expectedPostureOrHandCue || '',
      commonMistakes: activeStep.commonMistakes ?? [],
      verificationCriteria:
        activeStep.verificationCriteria ||
        activeStep.expectedAction ||
        activeStep.title,
    };
  }, [activeStep]);

  const sendSnapshotRef = useRef<
    ((forceCheck: boolean) => Promise<void>) | null
  >(null);

  const handleWsEvent = useCallback(
    (event: PracticeWsEvent) => {
      if (event.type === 'coach_warning') {
        setLiveCue(event.instructionFeedback);
        pushFeed('Warning', event.detectedMistake, 'warning');
        triggerWarningAlert(event.detectedMistake, event.voicePrompt);
        return;
      }

      if (event.type === 'request_snapshot') {
        if (!evaluatingRef.current) {
          void sendSnapshotRef.current?.(false);
        }
        return;
      }

      if (event.type === 'evaluation_started') {
        evaluatingRef.current = true;
        setIsEvaluating(true);
        setStreamingText('');
        setStreamingMistake(null);
        return;
      }

      if (event.type === 'evaluation_chunk') {
        if (event.instructionFeedback) {
          setStreamingText(event.instructionFeedback);
          setLiveCue(event.instructionFeedback);
        }
        if (event.detectedMistake) {
          setStreamingMistake(event.detectedMistake);
          triggerWarningAlert(event.detectedMistake);
        }
        return;
      }

      if (event.type === 'evaluation_complete') {
        evaluatingRef.current = false;
        setIsEvaluating(false);
        setStreamingText('');
        setStreamingMistake(null);

        if (event.session) {
          setSession(event.session);
        }
        const ev = event.evaluation;
        setLastEvaluation(ev);
        setLiveCue(ev.instructionFeedback);

        if (ev.stepCompleted) {
          setActiveWarning(null);
          if (voiceEnabled) {
            playToneSequence([523.25, 659.25], 0.11);
          }
          pushFeed('AI Coach', ev.instructionFeedback, 'success');
          speakGuidance(ev.voicePrompt || 'Step completed!', 2500);

          if (event.session) {
            if (event.session.currentStepIndex !== currentStepIndex) {
              setCurrentStepIndex(event.session.currentStepIndex);
            }
          } else {
            setPreviewDoneIndices((prev) =>
              prev.includes(currentStepIndex) ? prev : [...prev, currentStepIndex]
            );
            if (currentStepIndex < steps.length - 1) {
              setCurrentStepIndex((idx) => idx + 1);
            }
          }
        } else if (ev.detectedMistake || ev.status === 'NEEDS_CORRECTION') {
          const mistakeMsg =
            ev.detectedMistake || ev.instructionFeedback;
          pushFeed('Warning', `${mistakeMsg} — ${ev.instructionFeedback}`, 'warning');
          triggerWarningAlert(
            mistakeMsg,
            ev.voicePrompt || ev.instructionFeedback
          );
        } else {
          setActiveWarning(null);
          pushFeed('AI Coach', ev.instructionFeedback, 'info');
          speakGuidance(ev.voicePrompt || ev.instructionFeedback, 4500);
        }
        return;
      }

      if (event.type === 'evaluation_error') {
        evaluatingRef.current = false;
        setIsEvaluating(false);
        setSessionError(event.message);
      }
    },
    [
      currentStepIndex,
      steps.length,
      voiceEnabled,
      pushFeed,
      speakGuidance,
      triggerWarningAlert,
    ]
  );

  const { wsConnected, sendTelemetry, sendSnapshot } = usePracticeSocket({
    enabled: true,
    onEvent: handleWsEvent,
  });

  // Load or initialize persisted practice session in PostgreSQL
  useEffect(() => {
    let cancelled = false;

    if (!twin.videoId) {
      void warmupPracticeModel().catch(() => {});
      return;
    }

    void (async () => {
      try {
        const s = await startPracticeSession(twin.videoId!, false);
        if (cancelled) return;
        setSession(s);
        setCurrentStepIndex(
          Math.min(Math.max(0, s.currentStepIndex), Math.max(0, steps.length - 1))
        );
      } catch (err) {
        if (!cancelled) {
          setSessionError(
            err instanceof Error
              ? err.message
              : 'Could not initialize practice session.'
          );
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [twin.videoId, steps.length]);

  // Speak step prompt whenever active step changes
  useEffect(() => {
    if (!activeStep) return;
    const action =
      activeStep.expectedAction || activeStep.transcript || activeStep.title;
    const intro = `Step ${currentStepIndex + 1}: ${activeStep.title}. ${action}`;
    setLiveCue(intro);
    setActiveWarning(null);
    pushFeed('AI Coach', intro, 'info');
    speakGuidance(intro, 2000);
  }, [currentStepIndex, activeStep, pushFeed, speakGuidance]);

  // Stream MediaPipe telemetry at 5 Hz over WebSocket + instant local cue updates
  useEffect(() => {
    if (!cameraReady || !trackerReady) return;
    const timer = window.setInterval(() => {
      const tel = telemetryRef.current;
      sendTelemetry({
        stepIndex: currentStepIndex,
        autoObserve,
        telemetry: tel,
      });

      if (!evaluatingRef.current && activeStep) {
        if (tel.handsDetectedCount === 0) {
          setLiveCue(
            `Show both hands clearly in frame for Step ${currentStepIndex + 1}: ${activeStep.title}.`
          );
        } else if (tel.workspaceZone === 'out_of_frame') {
          setLiveCue(
            'Move your hands and tools toward the center of the camera view.'
          );
        } else if (!lastEvaluation) {
          setLiveCue(
            `Hands tracked (${tel.handsDetectedCount}) · ${
              activeStep.expectedAction || activeStep.title
            }`
          );
        }
      }
    }, 200);
    return () => window.clearInterval(timer);
  }, [
    cameraReady,
    trackerReady,
    currentStepIndex,
    autoObserve,
    activeStep,
    lastEvaluation,
    sendTelemetry,
  ]);

  const runEvaluation = useCallback(
    async (forceCheck: boolean) => {
      if (!activeStep || evaluatingRef.current || !cameraReady) return;

      const snapshot = captureSnapshotBase64(256);
      if (!snapshot) return;

      const tel = telemetryRef.current;
      const stepContext = buildStepContext();

      // Prefer WebSocket streaming for real-time word-by-word warnings/instructions
      if (wsConnected) {
        const sent = sendSnapshot({
          sessionId: session?.id,
          stepIndex: currentStepIndex,
          frameBase64: snapshot,
          forceCheck,
          telemetry: tel,
          stepContext: session ? undefined : stepContext,
        });
        if (sent) {
          evaluatingRef.current = true;
          setIsEvaluating(true);
          return;
        }
      }

      // HTTP fallback if WebSocket is reconnecting
      evaluatingRef.current = true;
      setIsEvaluating(true);
      setSessionError(null);

      try {
        let evaluation: PracticeStepEvaluation;
        if (session) {
          const res = await evaluatePracticeStep(session.id, {
            stepIndex: currentStepIndex,
            frameBase64: snapshot,
            forceCheck,
            telemetry: tel,
          });
          setSession(res.session);
          evaluation = res.evaluation;
          if (
            evaluation.stepCompleted &&
            res.session.currentStepIndex !== currentStepIndex
          ) {
            setCurrentStepIndex(res.session.currentStepIndex);
          }
        } else if (stepContext) {
          const res = await evaluatePreviewStep({
            stepIndex: currentStepIndex,
            ...stepContext,
            frameBase64: snapshot,
            forceCheck,
            telemetry: tel,
          });
          evaluation = res.evaluation;
          if (evaluation.stepCompleted) {
            setPreviewDoneIndices((prev) =>
              prev.includes(currentStepIndex) ? prev : [...prev, currentStepIndex]
            );
            if (currentStepIndex < steps.length - 1) {
              setCurrentStepIndex((idx) => idx + 1);
            }
          }
        } else {
          return;
        }

        setLastEvaluation(evaluation);
        setLiveCue(evaluation.instructionFeedback);
        if (evaluation.detectedMistake || evaluation.status === 'NEEDS_CORRECTION') {
          const msg =
            evaluation.detectedMistake || evaluation.instructionFeedback;
          pushFeed('Warning', `${msg} — ${evaluation.instructionFeedback}`, 'warning');
          triggerWarningAlert(
            msg,
            evaluation.voicePrompt || evaluation.instructionFeedback
          );
        } else {
          setActiveWarning(null);
          pushFeed(
            'AI Coach',
            evaluation.instructionFeedback,
            evaluation.stepCompleted ? 'success' : 'info'
          );
          speakGuidance(
            evaluation.voicePrompt || evaluation.instructionFeedback,
            3500
          );
        }
      } catch (err) {
        setSessionError(
          err instanceof Error ? err.message : 'Step evaluation failed.'
        );
      } finally {
        evaluatingRef.current = false;
        setIsEvaluating(false);
      }
    },
    [
      activeStep,
      cameraReady,
      captureSnapshotBase64,
      buildStepContext,
      wsConnected,
      sendSnapshot,
      session,
      currentStepIndex,
      steps.length,
      pushFeed,
      speakGuidance,
      triggerWarningAlert,
    ]
  );

  useEffect(() => {
    sendSnapshotRef.current = runEvaluation;
  }, [runEvaluation]);

  // Fallback timer only if WebSocket is disconnected
  useEffect(() => {
    if (wsConnected || !autoObserve) return;
    const timer = window.setInterval(() => {
      const tel = telemetryRef.current;
      if (
        tel.handsDetectedCount > 0 &&
        tel.workspaceZone !== 'out_of_frame' &&
        tel.dwellSeconds >= 1.2
      ) {
        void runEvaluation(false);
      }
    }, 4500);
    return () => window.clearInterval(timer);
  }, [wsConnected, autoObserve, runEvaluation]);

  const handleSelectStep = async (idx: number) => {
    setCurrentStepIndex(idx);
    setLastEvaluation(null);
    setActiveWarning(null);
    setStreamingText('');
    setStreamingMistake(null);
    if (session) {
      try {
        const updated = await setPracticeStepIndex(session.id, idx);
        setSession(updated);
      } catch {
        // Non-fatal
      }
    }
  };

  const handleResetProgress = async () => {
    setPreviewDoneIndices([]);
    setLastEvaluation(null);
    setActiveWarning(null);
    setStreamingText('');
    setStreamingMistake(null);
    setFeed([]);
    lastSpokenRef.current = { text: '', at: 0 };

    if (!twin.videoId) {
      setCurrentStepIndex(0);
      return;
    }
    try {
      const fresh = await startPracticeSession(twin.videoId, true);
      setSession(fresh);
      setCurrentStepIndex(0);
    } catch (err) {
      setSessionError(
        err instanceof Error ? err.message : 'Could not reset progress.'
      );
    }
  };

  const stepResultsMap = new Map(
    (session?.stepResults ?? []).map((r) => [r.stepNumber, r])
  );
  const completedCount = session
    ? session.completedStepsCount
    : previewDoneIndices.length;
  const totalCount = steps.length;
  const allCompleted = session
    ? session.status === 'COMPLETED'
    : totalCount > 0 && completedCount >= totalCount;

  const displayedFeedback =
    streamingText || lastEvaluation?.instructionFeedback || liveCue;
  const displayedMistake =
    streamingMistake || activeWarning || lastEvaluation?.detectedMistake || null;

  return (
    <main className="app-container">
      <div className="page-header">
        <div>
          <h1 className="page-title">Try It Yourself · {twin.title}</h1>
          <p className="page-subtitle">
            Real-time WebSocket coaching with MediaPipe hand tracking and
            streaming local Qwen3-VL mistake correction.
          </p>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <span
            className="record-pill-right"
            style={{ position: 'static', display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <Radio size={13} color={wsConnected ? '#34d399' : '#fbbf24'} />
            {wsConnected ? 'Live Socket Connected' : 'Connecting Socket…'}
          </span>
          <button
            type="button"
            className="btn-blue-outline"
            onClick={() => {
              const next = !voiceEnabled;
              setVoiceEnabled(next);
              if (!next && 'speechSynthesis' in window) {
                window.speechSynthesis.cancel();
              } else if (next && activeStep) {
                lastSpokenRef.current = { text: '', at: 0 };
                speakGuidance(
                  `Voice guidance enabled. Step ${currentStepIndex + 1}: ${activeStep.title}`,
                  0
                );
              }
            }}
          >
            {voiceEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}
            {voiceEnabled ? 'Voice On' : 'Voice Muted'}
          </button>
          <button
            type="button"
            className="btn-blue-outline"
            onClick={onBackToReplay}
          >
            <ArrowLeft size={15} />
            Back to Video
          </button>
        </div>
      </div>

      <div className="two-col-layout">
        {/* Left Column: Live Webcam + MediaPipe Overlay + Real-Time Warning & Coach */}
        <div>
          <div
            className="record-stage-card"
            style={
              displayedMistake
                ? { borderColor: 'rgba(248, 113, 113, 0.7)' }
                : undefined
            }
          >
            <div className="record-viewport">
              <video
                ref={videoRef}
                autoPlay
                muted
                playsInline
                className="record-video-el"
                style={{ opacity: 1 }}
              />
              <canvas
                ref={canvasRef}
                style={{
                  position: 'absolute',
                  inset: 0,
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  pointerEvents: 'none',
                  zIndex: 2,
                }}
              />

              <div className="record-pill-left" style={{ zIndex: 3 }}>
                <span
                  className={`rec-dot ${
                    telemetry.handsDetectedCount > 0 ? 'pulsing' : ''
                  }`}
                  style={{
                    background:
                      telemetry.handsDetectedCount > 0 ? '#34d399' : '#f87171',
                  }}
                />
                <span>
                  {cameraError
                    ? 'Camera Error'
                    : trackerReady
                      ? `${telemetry.handsDetectedCount} ${
                          telemetry.handsDetectedCount === 1 ? 'Hand' : 'Hands'
                        } · ${telemetry.workspaceZone.replace('_', ' ')} · ${telemetry.handActivityLevel.replace('_', ' ')}`
                      : 'Loading MediaPipe…'}
                </span>
              </div>

              <div className="record-pill-right" style={{ zIndex: 3 }}>
                {isEvaluating
                  ? 'Streaming AI Coach…'
                  : autoObserve
                    ? 'Auto-Observe ON'
                    : 'Manual Check'}
              </div>

              {/* Warning Banner or Real-Time Coaching Overlay */}
              {!cameraError && (
                <div
                  className="cc-overlay-pill"
                  style={{
                    zIndex: 3,
                    maxWidth: '88%',
                    textAlign: 'center',
                    ...(displayedMistake
                      ? {
                          background: 'rgba(127, 29, 29, 0.92)',
                          border: '1px solid rgba(248, 113, 113, 0.75)',
                          color: '#fee2e2',
                        }
                      : {}),
                  }}
                >
                  {displayedMistake ? `⚠ ${displayedMistake} — ` : ''}
                  {displayedFeedback}
                </div>
              )}

              {cameraError && (
                <div className="record-guide-frame" style={{ zIndex: 4 }}>
                  <span className="record-guide-text">{cameraError}</span>
                </div>
              )}
            </div>

            <div className="live-controls-bar">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <button
                  type="button"
                  className={`live-source-btn ${autoObserve ? 'active' : ''}`}
                  onClick={() => setAutoObserve((v) => !v)}
                >
                  <Hand size={15} />
                  {autoObserve ? 'Auto-Observe: ON' : 'Auto-Observe: OFF'}
                </button>
                <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  {telemetry.poseVisible ? 'Pose OK' : 'Pose pending'} · dwell{' '}
                  {telemetry.dwellSeconds.toFixed(1)}s
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <button
                  type="button"
                  className="btn-blue-outline"
                  onClick={() => void handleResetProgress()}
                >
                  <RefreshCw size={14} />
                  Reset
                </button>
                <button
                  type="button"
                  className="btn-white"
                  disabled={isEvaluating || !cameraReady}
                  onClick={() => void runEvaluation(true)}
                >
                  <Sparkles size={15} />
                  {isEvaluating ? 'Checking…' : 'Check This Step'}
                </button>
              </div>
            </div>
          </div>

          {trackerWarning && (
            <p style={{ marginTop: 10, fontSize: 12.5, color: '#fbbf24' }}>
              {trackerWarning}
            </p>
          )}

          {sessionError && (
            <p style={{ marginTop: 10, fontSize: 13, color: '#f87171' }}>
              {sessionError}
            </p>
          )}

          {/* Real-Time AI Guidance & Mistake Correction Card */}
          <section className="sub-card">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                marginBottom: 8,
              }}
            >
              <h2 className="sub-card-title" style={{ marginBottom: 0 }}>
                Real-Time AI Coach
              </h2>
              {lastEvaluation && (
                <span
                  className={`status-badge ${
                    lastEvaluation.stepCompleted ? 'ready' : 'processing'
                  }`}
                  style={{ position: 'static' }}
                >
                  {lastEvaluation.stepCompleted
                    ? `Verified (${Math.round(lastEvaluation.confidence * 100)}%)`
                    : `${lastEvaluation.status.replace('_', ' ')} (${Math.round(
                        lastEvaluation.confidence * 100
                      )}%)`}
                </span>
              )}
            </div>

            {displayedMistake && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 8,
                  padding: '10px 12px',
                  marginBottom: 10,
                  borderRadius: 10,
                  background: 'rgba(239, 68, 68, 0.16)',
                  border: '1px solid rgba(248, 113, 113, 0.4)',
                  color: '#fecaca',
                  fontSize: 13.5,
                  fontWeight: 500,
                }}
              >
                <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                <div>
                  <strong>Warning — Mistake Detected:</strong> {displayedMistake}
                </div>
              </div>
            )}

            <p style={{ margin: '0 0 10px', fontSize: 14, lineHeight: 1.55 }}>
              {displayedFeedback}
            </p>

            {feed.length > 0 && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  marginTop: 8,
                  paddingTop: 10,
                  borderTop: '1px solid var(--border-subtle)',
                }}
              >
                {feed.map((item) => (
                  <div
                    key={item.id}
                    style={{
                      fontSize: 12.5,
                      color:
                        item.kind === 'warning'
                          ? '#fca5a5'
                          : item.kind === 'success'
                            ? '#86efac'
                            : 'var(--text-secondary)',
                      display: 'flex',
                      gap: 8,
                    }}
                  >
                    <span style={{ opacity: 0.65, flexShrink: 0 }}>
                      [{item.time} · {item.source}]
                    </span>
                    <span>{item.text}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Right Column: Active Step Guidance + Persisted Step Checklist */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          {activeStep && (
            <section className="panel-card">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 10,
                }}
              >
                <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  CURRENT STEP {currentStepIndex + 1} OF {totalCount}
                </span>
                <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  {completedCount}/{totalCount} completed
                </span>
              </div>

              <h2 className="panel-card-title" style={{ marginBottom: 10 }}>
                {activeStep.title}
              </h2>

              <p style={{ margin: '0 0 12px', fontSize: 14, lineHeight: 1.55 }}>
                <strong>Action:</strong>{' '}
                {activeStep.expectedAction || activeStep.transcript}
              </p>

              {activeStep.expectedPostureOrHandCue && (
                <p
                  style={{
                    margin: '0 0 12px',
                    fontSize: 13,
                    color: 'var(--text-secondary)',
                  }}
                >
                  <strong>Hand &amp; Posture Cue:</strong>{' '}
                  {activeStep.expectedPostureOrHandCue}
                </p>
              )}

              {activeStep.toolsRequired && activeStep.toolsRequired.length > 0 && (
                <div className="tools-chips" style={{ marginBottom: 12 }}>
                  {activeStep.toolsRequired.map((tool) => (
                    <span key={tool} className="tool-chip">
                      {tool}
                    </span>
                  ))}
                </div>
              )}

              {activeStep.verificationCriteria && (
                <p
                  style={{
                    margin: '0 0 10px',
                    fontSize: 13,
                    color: '#86efac',
                  }}
                >
                  <strong>Completion Check:</strong>{' '}
                  {activeStep.verificationCriteria}
                </p>
              )}

              {activeStep.commonMistakes &&
                activeStep.commonMistakes.length > 0 && (
                  <div
                    style={{
                      marginTop: 10,
                      padding: '10px 12px',
                      borderRadius: 10,
                      background: 'var(--bg-input)',
                      border: '1px solid var(--border-subtle)',
                      fontSize: 12.5,
                    }}
                  >
                    <div style={{ fontWeight: 600, marginBottom: 4 }}>
                      Avoid Common Mistakes
                    </div>
                    <ul
                      style={{
                        margin: 0,
                        paddingLeft: 18,
                        color: 'var(--text-secondary)',
                      }}
                    >
                      {activeStep.commonMistakes.map((m) => (
                        <li key={m}>{m}</li>
                      ))}
                    </ul>
                  </div>
                )}
            </section>
          )}

          <section className="panel-card">
            <h2 className="panel-card-title">
              Workflow Progress ({completedCount}/{totalCount})
            </h2>

            {allCompleted && (
              <motion.div
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                style={{
                  marginBottom: 12,
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: 'rgba(52, 211, 153, 0.14)',
                  border: '1px solid rgba(52, 211, 153, 0.3)',
                  color: '#6ee7b7',
                  fontSize: 13.5,
                  fontWeight: 600,
                }}
              >
                All workflow steps completed and saved!
              </motion.div>
            )}

            <div className="replay-steps-list">
              {steps.map((step, idx) => {
                const stepNum = step.stepNumber ?? idx + 1;
                const result = stepResultsMap.get(stepNum);
                const isDone = session
                  ? result?.status === 'COMPLETED'
                  : previewDoneIndices.includes(idx);
                const needsFix = result?.status === 'NEEDS_CORRECTION';
                const isActive = idx === currentStepIndex;

                return (
                  <button
                    key={step.id}
                    type="button"
                    className={`replay-step-btn ${isActive ? 'active' : ''}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                    onClick={() => void handleSelectStep(idx)}
                  >
                    <span>
                      {idx + 1}. {step.title}
                    </span>
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        fontSize: 12,
                        color: isDone
                          ? '#34d399'
                          : needsFix
                            ? '#f87171'
                            : 'inherit',
                      }}
                    >
                      {isDone && <CheckCircle2 size={14} />}
                      {isDone ? 'Done' : needsFix ? 'Fix' : 'Pending'}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
