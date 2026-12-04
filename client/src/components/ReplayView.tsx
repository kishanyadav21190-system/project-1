import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import {
  Check,
  Copy,
  Download,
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
import type { ChatMessage, DigitalTwin, TwinStep } from '../types/twin';
import { formatClock } from '../utils/format';

interface ReplayViewProps {
  twin: DigitalTwin;
  onDeleteTwin?: (twin: DigitalTwin) => Promise<void> | void;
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

export function ReplayView({ twin, onDeleteTwin }: ReplayViewProps) {
  const defaultStepIdx = Math.min(2, Math.max(0, twin.steps.length - 1));
  const [activeStepIndex, setActiveStepIndex] = useState(defaultStepIdx);
  const [currentSeconds, setCurrentSeconds] = useState(
    twin.steps[defaultStepIdx]?.seconds ?? 74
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
            id: 'default-q',
            sender: 'user',
            text: `Why is "${twin.steps[0]?.title ?? 'step 1'}" done first?`,
          },
          {
            id: 'default-a',
            sender: 'twin',
            text:
              twin.steps[0]?.whyNote ??
              'It establishes the datum reference before any load is applied.',
          },
        ]
  );
  const [draftQuestion, setDraftQuestion] = useState('');
  const [showSopModal, setShowSopModal] = useState(false);
  const [copiedSop, setCopiedSop] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const playerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const totalSeconds = Math.max(twin.durationSeconds || 250, 60);
  const activeStep = twin.steps[activeStepIndex] ?? twin.steps[0];

  // Reset when switching twins
  useEffect(() => {
    const idx = Math.min(2, Math.max(0, twin.steps.length - 1));
    setActiveStepIndex(idx);
    const startSec = twin.steps[idx]?.seconds ?? 0;
    setCurrentSeconds(startSec);
    setIsPlaying(false);
    setMessages(twin.initialMessages);
    if (videoRef.current) {
      videoRef.current.currentTime = startSec;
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

  const handleAskSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = draftQuestion.trim();
    if (!trimmed || !activeStep) return;

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      sender: 'user',
      text: trimmed,
    };
    const replyMsg: ChatMessage = {
      id: `t-${Date.now() + 1}`,
      sender: 'twin',
      text: generateTwinReply(trimmed, twin, activeStep),
    };

    setMessages((prev) => [...prev, userMsg, replyMsg]);
    setDraftQuestion('');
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

            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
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
                className="btn-white"
                onClick={() => setShowSopModal(true)}
              >
                Export SOP
              </button>
            </div>
          </div>

          <div className="about-twin-card">
            <strong>About this twin.</strong> {twin.about}
          </div>
        </div>

        {/* Right column: Steps + Ask the Twin */}
        <div>
          <section className="panel-card">
            <h2 className="panel-card-title">Steps</h2>
            <div className="replay-steps-list">
              {twin.steps.map((step, idx) => {
                const isActive = idx === activeStepIndex;
                return (
                  <button
                    key={step.id}
                    type="button"
                    className={`replay-step-btn ${isActive ? 'active' : ''}`}
                    style={{ position: 'relative' }}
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
                  </button>
                );
              })}
            </div>
          </section>

          <section className="ask-twin-card">
            <h2 className="panel-card-title" style={{ marginBottom: 14 }}>
              Ask the Twin
            </h2>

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
                    {msg.text}
                  </motion.div>
                ))}
              </AnimatePresence>
            </div>

            <form className="chat-input-row" onSubmit={handleAskSubmit}>
              <input
                type="text"
                className="dark-input"
                placeholder="Ask about this step"
                value={draftQuestion}
                onChange={(e) => setDraftQuestion(e.target.value)}
              />
              <button
                type="submit"
                className="btn-white"
                style={{ padding: '10px 20px' }}
                disabled={!draftQuestion.trim()}
              >
                Send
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
