import { useEffect, useRef, useState, type MouseEvent } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Maximize2,
  Pause,
  Pencil,
  Play,
  SkipForward,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { CATEGORIES } from '../data/mockTwins';
import type { TwinStep, UploadDraft } from '../types/twin';
import { formatClock } from '../utils/format';
import { Stepper } from './Stepper';

interface PreviewViewProps {
  draft: UploadDraft;
  steps: TwinStep[];
  tools: string[];
  onChangeDraft: (patch: Partial<UploadDraft>) => void;
  onUpdateSteps: (steps: TwinStep[]) => void;
  onBack: () => void;
  onBuildTwin: () => void;
  onRetryAnalysis?: () => void;
}

export function PreviewView({
  draft,
  steps,
  tools,
  onChangeDraft,
  onUpdateSteps,
  onBack,
  onBuildTwin,
  onRetryAnalysis,
}: PreviewViewProps) {
  const [currentSeconds, setCurrentSeconds] = useState(
    steps[2]?.seconds ?? steps[0]?.seconds ?? (draft.videoUrl ? 0 : 74)
  );
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [showCaptions, setShowCaptions] = useState(true);
  const [selectedTool, setSelectedTool] = useState<string | null>(null);
  const [editingStepId, setEditingStepId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [isBuilding, setIsBuilding] = useState(false);

  const playerContainerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const totalSeconds = Math.max(draft.durationSeconds || 250, 60);

  // Determine active step from currentSeconds
  let activeStepIndex = 0;
  for (let i = 0; i < steps.length; i++) {
    if (currentSeconds >= steps[i].seconds) {
      activeStepIndex = i;
    }
  }
  const activeStep = steps[activeStepIndex] ?? steps[0];

  // Simulated playback clock when no HTMLVideoElement or alongside video
  useEffect(() => {
    if (!isPlaying) return;
    const timer = window.setInterval(() => {
      setCurrentSeconds((prev) => {
        if (prev + 1 >= totalSeconds) {
          setIsPlaying(false);
          return totalSeconds;
        }
        return prev + 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isPlaying, totalSeconds]);

  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.muted = isMuted;
    if (isPlaying) {
      void vid.play().catch(() => {});
    } else {
      vid.pause();
    }
  }, [isPlaying, isMuted]);

  const seekTo = (secs: number) => {
    const clamped = Math.max(0, Math.min(totalSeconds, secs));
    setCurrentSeconds(clamped);
    if (videoRef.current) {
      videoRef.current.currentTime = clamped;
    }
  };

  const handleScrubberClick = (e: MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    seekTo(Math.round(ratio * totalSeconds));
  };

  const handleNextStep = () => {
    const nextIdx = Math.min(steps.length - 1, activeStepIndex + 1);
    if (steps[nextIdx]) {
      seekTo(steps[nextIdx].seconds);
    }
  };

  const handleFullscreen = () => {
    const el = playerContainerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void el.requestFullscreen?.();
    }
  };

  const startRename = (step: TwinStep) => {
    setEditingStepId(step.id);
    setEditingText(step.title);
  };

  const commitRename = () => {
    if (!editingStepId) return;
    const trimmed = editingText.trim();
    if (trimmed) {
      onUpdateSteps(
        steps.map((s) => (s.id === editingStepId ? { ...s, title: trimmed } : s))
      );
    }
    setEditingStepId(null);
  };

  const moveStep = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= steps.length) return;
    const next = [...steps];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    onUpdateSteps(next);
  };

  const removeStep = (id: string) => {
    if (steps.length <= 1) return;
    onUpdateSteps(steps.filter((s) => s.id !== id));
  };

  const handleBuildClick = () => {
    setIsBuilding(true);
    window.setTimeout(() => {
      onBuildTwin();
    }, 650);
  };

  const progressPct = Math.min(100, (currentSeconds / totalSeconds) * 100);

  return (
    <main className="app-container">
      <div className="page-header">
        <div>
          <h1 className="page-title">Preview &amp; review</h1>
          <p className="page-subtitle">
            Check the steps SkillTwin detected before building the twin.
          </p>
        </div>
        <Stepper
          activeStep={isBuilding ? 3 : 2}
          step1Label="Upload video"
          onStepClick={(s) => {
            if (s === 1) onBack();
          }}
        />
      </div>

      <div className="two-col-layout">
        {/* Left column: Player + Detected tools + Speech transcript */}
        <div>
          <div className="player-card" ref={playerContainerRef}>
            <div className="player-stage">
              {draft.videoUrl && (
                <video
                  ref={videoRef}
                  src={draft.videoUrl}
                  playsInline
                  style={{
                    position: 'absolute',
                    inset: 0,
                    width: '100%',
                    height: '100%',
                    objectFit: 'cover',
                  }}
                />
              )}

              <div className="player-top-pill">
                Preview · {draft.fileName || 'panel_assembly_demo.mp4'}
              </div>

              {activeStep?.boxes.map((box) => {
                const isHighlighted =
                  selectedTool !== null &&
                  box.label.toLowerCase().includes(selectedTool.toLowerCase());
                return (
                  <motion.div
                    key={box.id}
                    className={`bbox-overlay ${isHighlighted ? 'highlighted' : ''}`}
                    initial={false}
                    animate={{
                      left: `${box.x}%`,
                      top: `${box.y}%`,
                      width: `${box.width}%`,
                      height: `${box.height}%`,
                      scale: isHighlighted ? 1.03 : 1,
                    }}
                    transition={{ type: 'spring', stiffness: 260, damping: 24 }}
                  >
                    <span className="bbox-label">{box.label}</span>
                  </motion.div>
                );
              })}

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
                aria-label="Video timeline"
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
                  {steps.map((step) => {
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

          <section className="sub-card">
            <h2 className="sub-card-title">Detected tools</h2>
            <div className="tools-chips">
              {tools.map((tool) => {
                const active = selectedTool === tool;
                return (
                  <button
                    key={tool}
                    type="button"
                    className={`tool-chip ${active ? 'active' : ''}`}
                    onClick={() => setSelectedTool(active ? null : tool)}
                  >
                    {tool}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="sub-card">
            <h2 className="sub-card-title">Speech transcript</h2>
            <AnimatePresence mode="wait">
              <motion.p
                key={activeStep?.id ?? 'default'}
                className="transcript-quote"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.2 }}
              >
                {activeStep?.transcript ??
                  (draft.aiStatus === 'QUEUED'
                    ? 'AI is transcribing speech and analyzing video frames to generate instructions…'
                    : 'No speech transcript detected yet for this segment.')}
              </motion.p>
            </AnimatePresence>
          </section>
        </div>

        {/* Right column: Video details + Detected steps */}
        <aside className="panel-card">
          <h2 className="panel-card-title" style={{ marginBottom: 12 }}>
            Video details
          </h2>

          <div className="field-group">
            <label className="field-label" htmlFor="preview-title-input">
              Video name
            </label>
            <input
              id="preview-title-input"
              type="text"
              className="dark-input"
              value={draft.twinName}
              placeholder="e.g. Panel assembly"
              onChange={(e) => onChangeDraft({ twinName: e.target.value })}
            />
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 10,
              marginBottom: 14,
            }}
          >
            <div>
              <label className="field-label" htmlFor="preview-expert-input">
                Expert
              </label>
              <input
                id="preview-expert-input"
                type="text"
                className="dark-input"
                value={draft.expert}
                placeholder="e.g. R. Sharma"
                onChange={(e) => onChangeDraft({ expert: e.target.value })}
              />
            </div>
            <div>
              <label className="field-label" htmlFor="preview-category-select">
                Category
              </label>
              <select
                id="preview-category-select"
                className="dark-select"
                value={draft.category}
                onChange={(e) => onChangeDraft({ category: e.target.value })}
              >
                {CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="field-group" style={{ marginBottom: 18 }}>
            <label className="field-label" htmlFor="preview-desc-input">
              Video info / description
            </label>
            <textarea
              id="preview-desc-input"
              className="dark-input"
              rows={2}
              style={{ resize: 'vertical', minHeight: 58 }}
              value={draft.description}
              placeholder="Add notes, safety checks, or context about this video…"
              onChange={(e) => onChangeDraft({ description: e.target.value })}
            />
          </div>

          <h2 className="panel-card-title" style={{ marginBottom: 6 }}>
            AI Instructions ({steps.length})
          </h2>
          <p className="page-subtitle" style={{ marginTop: 0, fontSize: 13.5 }}>
            {draft.aiStatus === 'QUEUED'
              ? 'Generating step-by-step instructions from your video…'
              : draft.aiStatus === 'COMPLETED'
                ? 'Generated by AI from your video. Rename, reorder or remove steps if needed.'
                : 'Rename, reorder or remove steps if needed.'}
          </p>
          {draft.videoId && draft.aiStatus === 'FAILED' && (
            <div
              style={{
                marginBottom: 12,
                padding: '10px 12px',
                borderRadius: 10,
                background: 'rgba(248, 113, 113, 0.1)',
                border: '1px solid rgba(248, 113, 113, 0.25)',
                fontSize: 12.5,
                color: '#fca5a5',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
              }}
            >
              <span>
                {draft.aiMetadata?.error || 'AI instruction generation failed.'}
              </span>
              {onRetryAnalysis && (
                <button
                  type="button"
                  className="btn-blue-outline"
                  style={{ padding: '5px 10px', fontSize: 12 }}
                  onClick={onRetryAnalysis}
                >
                  Retry AI
                </button>
              )}
            </div>
          )}

          <div className="detected-steps-list">
            <AnimatePresence initial={false}>
              {steps.map((step, index) => {
                const isActive = activeStep?.id === step.id;
                const isEditing = editingStepId === step.id;

                return (
                  <motion.div
                    layout
                    key={step.id}
                    className={`detected-step-row ${isActive ? 'active' : ''}`}
                    initial={{ opacity: 0, x: 12 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -16, height: 0 }}
                    transition={{ type: 'spring', stiffness: 360, damping: 28 }}
                    onClick={() => {
                      if (!isEditing) seekTo(step.seconds);
                    }}
                  >
                  <div className="detected-step-left">
                    <span className="step-num-pill">{index + 1}</span>
                    {isEditing ? (
                      <input
                        className="step-edit-input"
                        value={editingText}
                        autoFocus
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setEditingText(e.target.value)}
                        onBlur={commitRename}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitRename();
                          if (e.key === 'Escape') setEditingStepId(null);
                        }}
                      />
                    ) : (
                      <span className="step-title-text">{step.title}</span>
                    )}
                  </div>

                  <div
                    className="detected-step-right"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="step-row-actions">
                      <button
                        type="button"
                        className="tiny-action-btn"
                        aria-label="Rename step"
                        title="Rename"
                        onClick={() => startRename(step)}
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        type="button"
                        className="tiny-action-btn"
                        aria-label="Move step up"
                        title="Move up"
                        disabled={index === 0}
                        onClick={() => moveStep(index, -1)}
                      >
                        <ArrowUp size={13} />
                      </button>
                      <button
                        type="button"
                        className="tiny-action-btn"
                        aria-label="Move step down"
                        title="Move down"
                        disabled={index === steps.length - 1}
                        onClick={() => moveStep(index, 1)}
                      >
                        <ArrowDown size={13} />
                      </button>
                      <button
                        type="button"
                        className="tiny-action-btn"
                        aria-label="Remove step"
                        title="Remove"
                        disabled={steps.length <= 1}
                        onClick={() => removeStep(step.id)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                    <span className="step-time-text">{step.timestamp}</span>
                  </div>
                </motion.div>
              );
            })}
            </AnimatePresence>
          </div>

          <div className="preview-footer-actions">
            <button
              type="button"
              className="btn-blue-outline"
              onClick={onBack}
            >
              ← Back
            </button>
            <button
              type="button"
              className="btn-white"
              style={{ flex: 1 }}
              disabled={isBuilding || (Boolean(draft.videoUrl) && draft.isUploading)}
              onClick={handleBuildClick}
            >
              {Boolean(draft.videoUrl) && draft.isUploading
                ? `Uploading (${draft.uploadProgress}%)…`
                : isBuilding
                  ? 'Building Digital Twin…'
                  : 'Build Digital Twin'}
            </button>
          </div>
        </aside>
      </div>
    </main>
  );
}
