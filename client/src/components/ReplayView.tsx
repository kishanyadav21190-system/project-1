import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import {
  Check,
  Copy,
  Download,
  Hand,
  Maximize2,
  Pause,
  Play,
  SkipForward,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { askVideoQuestion } from '../services/api';
import type { ChatMessage, DigitalTwin, TwinStep } from '../types/twin';
import { formatClock } from '../utils/format';

interface ReplayViewProps {
  twin: DigitalTwin;
  onDeleteTwin?: (twin: DigitalTwin) => Promise<void> | void;
  onRetryAnalysis?: (videoId: string) => Promise<void> | void;
  onTryItYourself?: () => void;
}

function generateTwinReply(
  question: string,
  twin: DigitalTwin,
  activeStep: TwinStep
): string {
  const q = question.toLowerCase();

  if (q.includes('what if') || q.includes('skip') || q.includes('fail')) {
    return `If you alter "${activeStep.title}", downstream alignment or preload tolerances can drift. ${
      activeStep.whyNote ??
      'Verify measurements with the primary gauge before continuing to the next step.'
    }`;
  }

  if (q.includes('why') || q.includes('reason') || q.includes('before')) {
    return (
      activeStep.whyNote ??
      `In step "${activeStep.title}", the expert completes this sequence to stabilize the assembly before verification.`
    );
  }

  if (q.includes('tool') || q.includes('equipment')) {
    return `Tools used in this twin: ${twin.tools.join(', ')}. Active step (${
      activeStep.title
    }) starts at ${activeStep.timestamp}.`;
  }

  return `For "${activeStep.title}" (${activeStep.timestamp}): ${
    activeStep.whyNote ?? activeStep.transcript.replace(/[“”]/g, '')
  }`;
}

export function ReplayView({ twin, onDeleteTwin, onRetryAnalysis, onTryItYourself }: ReplayViewProps) {
  const defaultStepIdx = Math.min(2, Math.max(0, twin.steps.length - 1));
  const [activeStepIndex, setActiveStepIndex] = useState(defaultStepIdx);
  const [currentSeconds, setCurrentSeconds] = useState(
    twin.steps[defaultStepIdx]?.seconds ?? 0
  );
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [is3DMode, setIs3DMode] = useState(false);
  const [showCaptions, setShowCaptions] = useState(true);
  const [messages, setMessages] = useState<ChatMessage[]>(
    twin.initialMessages.length > 0
      ? twin.initialMessages
      : [
          {
            id: 'default-a',
            sender: 'twin',
            text:
              twin.aiStatus === 'QUEUED'
                ? 'AI is analyzing this video. Once ready, you can ask any question about what is happening in the video.'
                : `Ask any question about "${twin.title}".`,
          },
        ]
  );
  const [draftQuestion, setDraftQuestion] = useState('');
  const [isAsking, setIsAsking] = useState(false);
  const [showSopModal, setShowSopModal] = useState(false);
  const [copiedSop, setCopiedSop] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isRetryingAi, setIsRetryingAi] = useState(false);

  const playerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const totalSeconds = Math.max(twin.durationSeconds || 250, 60);
  const activeStep = twin.steps[activeStepIndex] ?? twin.steps[0];

  // Reset when switching twins (preserve chat when same twin receives AI updates)
  const prevTwinIdRef = useRef<string>(twin.id);
  useEffect(() => {
    if (prevTwinIdRef.current !== twin.id) {
      prevTwinIdRef.current = twin.id;
      const idx = Math.min(2, Math.max(0, twin.steps.length - 1));
      setActiveStepIndex(idx);
      const startSec = twin.steps[idx]?.seconds ?? 0;
      setCurrentSeconds(startSec);
      setIsPlaying(false);
      setMessages(
        twin.initialMessages.length > 0
          ? twin.initialMessages
          : [
              {
                id: 'default-a',
                sender: 'twin',
                text: `Ask any question about "${twin.title}".`,
              },
            ]
      );
      if (videoRef.current) {
        videoRef.current.currentTime = startSec;
      }
    }
  }, [twin]);

  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.muted = isMuted;
    if (isPlaying && !is3DMode) {
      void vid.play().catch(() => {});
    } else {
      vid.pause();
    }
  }, [isPlaying, isMuted, is3DMode]);

  // Playback timer
  useEffect(() => {
    if (!isPlaying) return;
    const timer = window.setInterval(() => {
      setCurrentSeconds((prev) => {
        const next = prev + 1;
        if (next >= totalSeconds) {
          setIsPlaying(false);
          return totalSeconds;
        }
        // Sync active step index
        for (let i = twin.steps.length - 1; i >= 0; i--) {
          if (next >= twin.steps[i].seconds) {
            setActiveStepIndex(i);
            break;
          }
        }
        return next;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isPlaying, totalSeconds, twin.steps]);

  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [messages]);

  const handleSelectStep = (idx: number) => {
    setActiveStepIndex(idx);
    const step = twin.steps[idx];
    if (step) {
      setCurrentSeconds(step.seconds);
      if (videoRef.current) {
        videoRef.current.currentTime = step.seconds;
      }
    }
  };

  const handleScrubberClick = (e: MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const secs = Math.round(ratio * totalSeconds);
    setCurrentSeconds(secs);
    if (videoRef.current) {
      videoRef.current.currentTime = secs;
    }
    for (let i = twin.steps.length - 1; i >= 0; i--) {
      if (secs >= twin.steps[i].seconds) {
        setActiveStepIndex(i);
        break;
      }
    }
  };

  const handleNextStep = () => {
    const nextIdx = Math.min(twin.steps.length - 1, activeStepIndex + 1);
    handleSelectStep(nextIdx);
  };

  const handleFullscreen = () => {
    const el = playerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void el.requestFullscreen?.();
    }
  };

  const seekToSeconds = (secs: number) => {
    const clamped = Math.max(0, Math.min(totalSeconds, secs));
    setCurrentSeconds(clamped);
    if (videoRef.current) {
      videoRef.current.currentTime = clamped;
    }
    for (let i = twin.steps.length - 1; i >= 0; i--) {
      if (clamped >= twin.steps[i].seconds) {
        setActiveStepIndex(i);
        break;
      }
    }
  };

  const submitQuestionText = async (questionText: string) => {
    const trimmed = questionText.trim();
    if (!trimmed || isAsking) return;

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      sender: 'user',
      text: trimmed,
    };
    setMessages((prev) => [...prev, userMsg]);
    setDraftQuestion('');

    if (twin.videoId) {
      setIsAsking(true);
      try {
        const res = await askVideoQuestion(twin.videoId, trimmed, currentSeconds);
        const replyMsg: ChatMessage = {
          id: `t-${Date.now() + 1}`,
          sender: 'twin',
          text: res.answer,
          citations: res.citations,
        };
        setMessages((prev) => [...prev, replyMsg]);
      } catch (err) {
        const errMsg: ChatMessage = {
          id: `t-${Date.now() + 1}`,
          sender: 'twin',
          text:
            err instanceof Error
              ? `Could not get AI answer: ${err.message}`
              : 'Could not get AI answer right now.',
        };
        setMessages((prev) => [...prev, errMsg]);
      } finally {
        setIsAsking(false);
      }
      return;
    }

    if (!activeStep) return;
    const replyMsg: ChatMessage = {
      id: `t-${Date.now() + 1}`,
      sender: 'twin',
      text: generateTwinReply(trimmed, twin, activeStep),
    };
    setMessages((prev) => [...prev, replyMsg]);
  };

  const handleAskSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitQuestionText(draftQuestion);
  };

  const sopMarkdown = [
    `# SOP: ${twin.title}`,
    `**Expert:** ${twin.expert} | **Category:** ${twin.category} | **Duration:** ${twin.duration}`,
    `**Tools:** ${twin.tools.join(', ')}`,
    '',
    '## Procedure Steps',
    ...twin.steps.map(
      (s, i) =>
        `${i + 1}. **${s.title}** (${s.timestamp})\n   - Narration: ${s.transcript}\n   - Rationale: ${
          s.whyNote ?? 'Follow standard alignment check.'
        }`
    ),
  ].join('\n');

  const handleCopySop = async () => {
    try {
      await navigator.clipboard.writeText(sopMarkdown);
      setCopiedSop(true);
      window.setTimeout(() => setCopiedSop(false), 1800);
    } catch {
      // Clipboard blocked in some headless contexts
    }
  };

  const handleDownloadSop = () => {
    const blob = new Blob([sopMarkdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${twin.title.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_sop.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const progressPct = Math.min(100, (currentSeconds / totalSeconds) * 100);
  const displayStepNumber = activeStepIndex + 1;
  const displayStepTotal = Math.max(twin.stepsCount, twin.steps.length);

  return (
    <main className="app-container">
      <div className="replay-layout">
        {/* Left column: 3D replay player + Header + About */}
        <div>
          <div className="player-card" ref={playerRef}>
            <div className="player-stage">
              {twin.videoUrl && !is3DMode && (
                <video
                  ref={videoRef}
                  src={twin.videoUrl}
                  muted={isMuted}
                  playsInline
                  style={{
                    position: 'absolute',
                    inset: 0,
                    width: '100%',
                    height: '100%',
                    objectFit: 'cover',
                    opacity: 0.75,
                  }}
                />
              )}

              {/* Subtle 3D spatial wireframe overlay when 3D mode is active */}
              <AnimatePresence>
                {is3DMode && (
                  <motion.svg
                    key="scene-3d"
                    className="scene-3d-canvas"
                    viewBox="0 0 800 450"
                    aria-hidden="true"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.25 }}
                  >
                    <defs>
                      <pattern
                        id="iso-grid"
                        width="40"
                        height="40"
                        patternUnits="userSpaceOnUse"
                      >
                        <path
                          d="M 40 0 L 0 0 0 40"
                          fill="none"
                          stroke="rgba(255,255,255,0.06)"
                          strokeWidth="1"
                        />
                      </pattern>
                    </defs>
                    <rect width="800" height="450" fill="url(#iso-grid)" />
                    <motion.g
                      animate={{
                        x: 180 + (activeStepIndex % 3) * 18,
                        y: [
                          112 + (activeStepIndex % 2) * 10,
                          118 + (activeStepIndex % 2) * 10,
                          112 + (activeStepIndex % 2) * 10,
                        ],
                      }}
                      transition={{
                        x: { type: 'spring', stiffness: 200, damping: 22 },
                        y: { duration: 3.2, repeat: Infinity, ease: 'easeInOut' },
                      }}
                    >
                      <polygon
                        points="40,140 220,70 400,140 220,210"
                        fill="rgba(76, 142, 247, 0.14)"
                        stroke="#4c8ef7"
                        strokeWidth="2"
                      />
                      <polygon
                        points="40,140 220,210 220,245 40,175"
                        fill="rgba(76, 142, 247, 0.08)"
                        stroke="#3b82f6"
                        strokeWidth="1.5"
                      />
                      <polygon
                        points="400,140 220,210 220,245 400,175"
                        fill="rgba(255, 12, 54, 0.12)"
                        stroke="#ff0c36"
                        strokeWidth="1.5"
                      />
                      <circle cx="150" cy="140" r="7" fill="#ff0c36" />
                      <circle cx="290" cy="140" r="7" fill="#ff0c36" />
                      <circle cx="220" cy="112" r="7" fill="#4c8ef7" />
                      <circle cx="220" cy="168" r="7" fill="#4c8ef7" />
                    </motion.g>
                  </motion.svg>
                )}
              </AnimatePresence>

              <div className="player-top-pill">
                3D replay · Step {displayStepNumber} of {displayStepTotal}
              </div>

              <AnimatePresence>
                {!isPlaying && (
                  <motion.button
                    key="center-play"
                    type="button"
                    className="play-circle-btn lg"
                    aria-label="Play replay"
                    initial={{ scale: 0.85, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 1.18, opacity: 0 }}
                    whileHover={{ scale: 1.09 }}
                    whileTap={{ scale: 0.94 }}
                    transition={{ type: 'spring', stiffness: 400, damping: 24 }}
                    onClick={() => setIsPlaying(true)}
                    style={{ zIndex: 4 }}
                  >
                    <Play size={24} fill="#ffffff" style={{ marginLeft: 3 }} />
                  </motion.button>
                )}
              </AnimatePresence>

              <AnimatePresence>
                {showCaptions && isPlaying && activeStep && (
                  <motion.div
                    key={activeStep.id}
                    className="cc-overlay-pill"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 6 }}
                    transition={{ duration: 0.2 }}
                  >
                    {activeStep.transcript}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <div className="player-controls-wrap">
              <div
                className="scrubber-bar"
                role="slider"
                aria-label="Replay timeline"
                aria-valuemin={0}
                aria-valuemax={totalSeconds}
                aria-valuenow={currentSeconds}
                tabIndex={0}
                onClick={handleScrubberClick}
              >
                <div className="scrubber-track">
                  <div
                    className="scrubber-fill"
                    style={{ width: `${progressPct}%` }}
                  />
                  {twin.steps.map((step) => {
                    const leftPct = Math.min(
                      99,
                      Math.max(1, (step.seconds / totalSeconds) * 100)
                    );
                    return (
                      <span
                        key={step.id}
                        className="scrubber-tick"
                        style={{ left: `${leftPct}%` }}
                        title={`${step.title} (${step.timestamp})`}
                      />
                    );
                  })}
                </div>
              </div>

              <div className="player-controls-row">
                <div className="player-controls-left">
                  <button
                    type="button"
                    className="player-icon-btn"
                    aria-label={isPlaying ? 'Pause' : 'Play'}
                    onClick={() => setIsPlaying((p) => !p)}
                  >
                    {isPlaying ? (
                      <Pause size={17} fill="#ffffff" />
                    ) : (
                      <Play size={17} fill="#ffffff" />
                    )}
                  </button>

                  <button
                    type="button"
                    className="player-icon-btn"
                    aria-label="Next step"
                    onClick={handleNextStep}
                  >
                    <SkipForward size={17} fill="#ffffff" />
                  </button>

                  <button
                    type="button"
                    className="player-icon-btn"
                    aria-label={isMuted ? 'Unmute' : 'Mute'}
                    onClick={() => setIsMuted((m) => !m)}
                  >
                    {isMuted ? <VolumeX size={17} /> : <Volume2 size={17} />}
                  </button>

                  <span className="player-time">
                    {formatClock(currentSeconds)} / {formatClock(totalSeconds)}
                  </span>
                </div>

                <div className="player-controls-right">
                  <button
                    type="button"
                    className={`player-chip-btn ${is3DMode ? 'active' : ''}`}
                    onClick={() => setIs3DMode((v) => !v)}
                    title="Toggle 3D spatial view"
                  >
                    3D
                  </button>

                  <button
                    type="button"
                    className={`player-cc-badge ${showCaptions ? '' : 'off'}`}
                    onClick={() => setShowCaptions((c) => !c)}
                    title="Toggle captions"
                  >
                    CC
                  </button>

                  <button
                    type="button"
                    className="player-icon-btn"
                    aria-label="Fullscreen"
                    onClick={handleFullscreen}
                  >
                    <Maximize2 size={16} />
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="replay-header-bar">
            <div>
              <h1 className="replay-title">{twin.title}</h1>
              <p className="replay-meta">
                {twin.expert} · {twin.stepsCount} steps
                {twin.verifiedByExpert ? ' · verified by expert' : ''}
              </p>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              {onTryItYourself && (
                <button
                  type="button"
                  className="btn-white"
                  disabled={twin.steps.length === 0}
                  title={
                    twin.steps.length === 0
                      ? 'Waiting for workflow instructions to finish generating'
                      : 'Open webcam and practice with real-time AI guidance'
                  }
                  onClick={onTryItYourself}
                >
                  <Hand size={15} />
                  Try It Yourself
                </button>
              )}
              {twin.videoId && onDeleteTwin && (
                <button
                  type="button"
                  className="btn-blue-outline"
                  disabled={isDeleting}
                  onClick={async () => {
                    setIsDeleting(true);
                    try {
                      await onDeleteTwin(twin);
                    } finally {
                      setIsDeleting(false);
                    }
                  }}
                >
                  <Trash2 size={15} />
                  {isDeleting ? 'Deleting…' : 'Delete'}
                </button>
              )}
              <button
                type="button"
                className="btn-blue-outline"
                onClick={() => setShowSopModal(true)}
              >
                Export SOP
              </button>
            </div>
          </div>

          <div className="about-twin-card">
            <strong>About this video.</strong> {twin.about}
            {twin.tools.length > 0 && (
              <div className="tools-chips" style={{ marginTop: 12 }}>
                {twin.tools.map((tool) => (
                  <span key={tool} className="tool-chip">
                    {tool}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right column: Instructions + Ask about this video */}
        <div>
          <section className="panel-card">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                marginBottom: 14,
              }}
            >
              <h2 className="panel-card-title" style={{ marginBottom: 0 }}>
                AI Instructions ({twin.steps.length})
              </h2>
              {twin.videoId &&
                onRetryAnalysis &&
                (twin.aiStatus === 'FAILED' ||
                  twin.aiStatus === 'NOT_STARTED' ||
                  (twin.steps.length === 0 && twin.aiStatus !== 'QUEUED')) && (
                  <button
                    type="button"
                    className="btn-blue-outline"
                    style={{ padding: '6px 12px', fontSize: 12.5 }}
                    disabled={isRetryingAi}
                    onClick={async () => {
                      setIsRetryingAi(true);
                      try {
                        await onRetryAnalysis(twin.videoId!);
                      } finally {
                        setIsRetryingAi(false);
                      }
                    }}
                  >
                    {isRetryingAi ? 'Starting…' : 'Generate AI Instructions'}
                  </button>
                )}
            </div>

            {twin.aiStatus === 'QUEUED' && (
              <p
                style={{
                  marginTop: 0,
                  marginBottom: 12,
                  fontSize: 13,
                  color: 'var(--text-secondary)',
                }}
              >
                AI is analyzing this video and generating step-by-step instructions…
              </p>
            )}

            {twin.steps.length === 0 && twin.aiStatus !== 'QUEUED' ? (
              <p
                style={{
                  margin: 0,
                  fontSize: 13.5,
                  color: 'var(--text-secondary)',
                }}
              >
                {twin.aiMetadata?.error
                  ? `AI analysis error: ${twin.aiMetadata.error}`
                  : 'No instructions generated yet for this video.'}
              </p>
            ) : (
              <div className="replay-steps-list">
                {twin.steps.map((step, idx) => {
                  const isActive = idx === activeStepIndex;
                  return (
                    <button
                      key={step.id}
                      type="button"
                      className={`replay-step-btn ${isActive ? 'active' : ''}`}
                      style={{
                        position: 'relative',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                      }}
                      onClick={() => handleSelectStep(idx)}
                    >
                      {isActive && (
                        <motion.span
                          layoutId="replay-active-step-pill"
                          style={{
                            position: 'absolute',
                            inset: 0,
                            background: '#ffffff',
                            borderRadius: 10,
                            zIndex: 0,
                          }}
                          transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                        />
                      )}
                      <span style={{ position: 'relative', zIndex: 1 }}>
                        {idx + 1}. {step.title}
                      </span>
                      <span
                        style={{
                          position: 'relative',
                          zIndex: 1,
                          fontSize: 12,
                          opacity: 0.72,
                        }}
                      >
                        {step.timestamp}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {activeStep && (
              <div
                style={{
                  marginTop: 14,
                  padding: '12px 14px',
                  borderRadius: 12,
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border-subtle)',
                  fontSize: 13.5,
                  lineHeight: 1.5,
                }}
              >
                <div style={{ fontWeight: 600, marginBottom: 4 }}>
                  Step {activeStepIndex + 1} · {activeStep.timestamp}
                </div>
                <div style={{ color: 'var(--text-primary)' }}>
                  {activeStep.transcript}
                </div>
                {activeStep.whyNote && (
                  <div
                    style={{
                      marginTop: 6,
                      fontSize: 12.5,
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <strong>Why:</strong> {activeStep.whyNote}
                  </div>
                )}
              </div>
            )}
          </section>

          <section className="ask-twin-card">
            <h2 className="panel-card-title" style={{ marginBottom: 14 }}>
              Ask about this video
            </h2>

            {twin.aiMetadata?.suggestedQuestions &&
              twin.aiMetadata.suggestedQuestions.length > 0 && (
                <div className="tools-chips" style={{ marginBottom: 12 }}>
                  {twin.aiMetadata.suggestedQuestions.slice(0, 4).map((q) => (
                    <button
                      key={q}
                      type="button"
                      className="quick-step-chip"
                      disabled={isAsking}
                      onClick={() => void submitQuestionText(q)}
                    >
                      {q}
                    </button>
                  ))}
                </div>
              )}

            <div className="chat-messages" ref={chatScrollRef}>
              <AnimatePresence initial={false}>
                {messages.map((msg) => (
                  <motion.div
                    key={msg.id}
                    className={`chat-bubble ${msg.sender === 'user' ? 'user' : 'twin'}`}
                    initial={{ opacity: 0, y: 10, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    transition={{ type: 'spring', stiffness: 380, damping: 28 }}
                  >
                    <div>{msg.text}</div>
                    {msg.citations && msg.citations.length > 0 && (
                      <div
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: 6,
                          marginTop: 8,
                        }}
                      >
                        {msg.citations.map((cit, idx) => (
                          <button
                            key={`${msg.id}-cit-${idx}`}
                            type="button"
                            className="tool-chip"
                            style={{ padding: '2px 8px', fontSize: 11.5 }}
                            onClick={() => seekToSeconds(cit.start)}
                            title={cit.text}
                          >
                            Jump {cit.timestamp}
                          </button>
                        ))}
                      </div>
                    )}
                  </motion.div>
                ))}
                {isAsking && (
                  <motion.div
                    key="asking-indicator"
                    className="chat-bubble twin"
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                  >
                    Thinking…
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <form className="chat-input-row" onSubmit={handleAskSubmit}>
              <input
                type="text"
                className="dark-input"
                placeholder="Ask any question about this video…"
                value={draftQuestion}
                disabled={isAsking}
                onChange={(e) => setDraftQuestion(e.target.value)}
              />
              <button
                type="submit"
                className="btn-white"
                style={{ padding: '10px 20px' }}
                disabled={!draftQuestion.trim() || isAsking}
              >
                {isAsking ? 'Asking…' : 'Send'}
              </button>
            </form>
          </section>
        </div>
      </div>

      {/* Export SOP Modal */}
      <AnimatePresence>
        {showSopModal && (
          <motion.div
            key="sop-backdrop"
            className="modal-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setShowSopModal(false)}
            role="dialog"
            aria-modal="true"
            aria-label="Export SOP"
          >
            <motion.div
              key="sop-panel"
              className="modal-panel"
              initial={{ opacity: 0, scale: 0.94, y: 14 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 10 }}
              transition={{ type: 'spring', stiffness: 380, damping: 28 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <h2 className="panel-card-title" style={{ marginBottom: 0 }}>
                  Standard Operating Procedure
                </h2>
                <button
                  type="button"
                  className="icon-close-btn"
                  onClick={() => setShowSopModal(false)}
                >
                  <X size={18} />
                </button>
              </div>

              <pre className="sop-pre">{sopMarkdown}</pre>

              <div
                style={{
                  marginTop: 16,
                  display: 'flex',
                  justifyContent: 'flex-end',
                  gap: 10,
                }}
              >
                <button
                  type="button"
                  className="btn-blue-outline"
                  onClick={handleCopySop}
                >
                  {copiedSop ? <Check size={15} /> : <Copy size={15} />}
                  {copiedSop ? 'Copied' : 'Copy Markdown'}
                </button>
                <button
                  type="button"
                  className="btn-white"
                  onClick={handleDownloadSop}
                >
                  <Download size={15} />
                  Download .md
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </main>
  );
}
