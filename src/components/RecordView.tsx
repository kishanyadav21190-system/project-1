import { useEffect, useRef, useState } from 'react';
import { Check, FileVideo, Mic, Pause, Play } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { formatRecTimer } from '../utils/format';
import { Stepper } from './Stepper';

interface RecordViewProps {
  defaultTwinName: string;
  onUseRecording: (recordingInfo: {
    fileName: string;
    durationSeconds: number;
    videoUrl?: string;
  }) => void;
}

const RECORDING_TIPS = [
  'Keep your hands and tools in the frame',
  'Light the work area, avoid shadows',
  'Narrate each step out loud',
  'Do the task once, start to finish',
];

const BASE_WAVE_HEIGHTS = [10, 18, 24, 14, 22, 26, 16, 12, 8, 6];

export function RecordView({ defaultTwinName, onUseRecording }: RecordViewProps) {
  const [isRecording, setIsRecording] = useState(true);
  const [isPaused, setIsPaused] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(42);
  const [takeNumber, setTakeNumber] = useState(1);
  const [cameraDevice, setCameraDevice] = useState('Built-in camera');
  const [micDevice, setMicDevice] = useState('Default microphone');
  const [countdownSetting, setCountdownSetting] = useState('3 seconds');
  const [countdownLeft, setCountdownLeft] = useState<number | null>(null);
  const [waveHeights, setWaveHeights] = useState<number[]>(BASE_WAVE_HEIGHTS);
  const [recordedUrl, setRecordedUrl] = useState<string | undefined>(undefined);
  const [hasLiveStream, setHasLiveStream] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);

  const sanitizedSlug =
    defaultTwinName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '') || 'panel_assembly';
  const fileName = `${sanitizedSlug}.webm`;

  // Attempt optional live camera preview if permissions already exist or user starts a fresh retake
  const attachCameraStream = async () => {
    if (!navigator.mediaDevices?.getUserMedia) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true,
      });
      mediaStreamRef.current = stream;
      setHasLiveStream(true);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }

      if (typeof MediaRecorder !== 'undefined') {
        chunksRef.current = [];
        const recorder = new MediaRecorder(stream);
        recorder.ondataavailable = (ev) => {
          if (ev.data.size > 0) chunksRef.current.push(ev.data);
        };
        recorder.onstop = () => {
          if (chunksRef.current.length > 0) {
            const blob = new Blob(chunksRef.current, { type: 'video/webm' });
            setRecordedUrl(URL.createObjectURL(blob));
          }
        };
        recorder.start(500);
        recorderRef.current = recorder;
      }
    } catch {
      // Camera permission denied or no hardware camera; simulated studio feed continues seamlessly
      setHasLiveStream(false);
    }
  };

  useEffect(() => {
    return () => {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop();
      }
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  // Recording timer + animated audio waveform
  useEffect(() => {
    if (!isRecording || isPaused || countdownLeft !== null) return;

    const timer = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);

    const waveTimer = window.setInterval(() => {
      setWaveHeights(
        BASE_WAVE_HEIGHTS.map((base, idx) => {
          if (idx > 6) return Math.max(4, Math.floor(Math.random() * 10));
          return Math.max(6, Math.min(26, base + Math.floor(Math.random() * 12 - 6)));
        })
      );
    }, 180);

    return () => {
      window.clearInterval(timer);
      window.clearInterval(waveTimer);
    };
  }, [isRecording, isPaused, countdownLeft]);

  // Countdown tick
  useEffect(() => {
    if (countdownLeft === null) return;
    if (countdownLeft <= 0) {
      setCountdownLeft(null);
      setIsRecording(true);
      setIsPaused(false);
      setElapsedSeconds(0);
      void attachCameraStream();
      return;
    }
    const timer = window.setTimeout(() => {
      setCountdownLeft((prev) => (prev !== null ? prev - 1 : null));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [countdownLeft]);

  const handleToggleRecord = () => {
    if (isRecording) {
      setIsRecording(false);
      setIsPaused(false);
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop();
      }
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      setHasLiveStream(false);
    } else {
      const secs =
        countdownSetting === 'Off'
          ? 0
          : Number.parseInt(countdownSetting, 10) || 3;
      if (secs > 0) {
        setCountdownLeft(secs);
      } else {
        setIsRecording(true);
        setIsPaused(false);
        setElapsedSeconds(0);
        void attachCameraStream();
      }
    }
  };

  const handleTogglePause = () => {
    if (!isRecording) return;
    const nextPaused = !isPaused;
    setIsPaused(nextPaused);
    if (recorderRef.current) {
      if (nextPaused && recorderRef.current.state === 'recording') {
        recorderRef.current.pause();
      } else if (!nextPaused && recorderRef.current.state === 'paused') {
        recorderRef.current.resume();
      }
    }
  };

  const handleRetake = () => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    setHasLiveStream(false);
    setRecordedUrl(undefined);
    setTakeNumber((n) => n + 1);
    setIsRecording(false);
    setIsPaused(false);
    setElapsedSeconds(0);

    const secs =
      countdownSetting === 'Off'
        ? 0
        : Number.parseInt(countdownSetting, 10) || 3;
    if (secs > 0) {
      setCountdownLeft(secs);
    } else {
      setIsRecording(true);
      void attachCameraStream();
    }
  };

  return (
    <main className="app-container">
      <div className="page-header">
        <div>
          <h1 className="page-title">Record a demo</h1>
          <p className="page-subtitle">
            Record the expert performing the task. It uploads automatically when
            you stop.
          </p>
        </div>
        <Stepper activeStep={1} step1Label="Upload or record" />
      </div>

      <div className="two-col-layout">
        {/* Left column: Camera stage + device settings */}
        <div>
          <div className="record-stage-card">
            <div className="record-viewport">
              {hasLiveStream && (
                <video
                  ref={videoRef}
                  autoPlay
                  muted
                  playsInline
                  className="record-video-el"
                />
              )}

              <div className="record-pill-left">
                <span
                  className={`rec-dot ${
                    isRecording && !isPaused ? 'pulsing' : ''
                  }`}
                />
                <span>
                  {isRecording
                    ? isPaused
                      ? `PAUSED ${formatRecTimer(elapsedSeconds)}`
                      : `REC ${formatRecTimer(elapsedSeconds)}`
                    : `READY ${formatRecTimer(elapsedSeconds)}`}
                </span>
              </div>

              <div className="record-pill-right">Camera 1080p</div>

              <div className="record-guide-frame">
                <span className="record-guide-text">
                  Keep hands and tools inside this frame
                </span>
              </div>

              <AnimatePresence mode="wait">
                {countdownLeft !== null && (
                  <motion.div
                    key={countdownLeft}
                    className="countdown-overlay"
                    initial={{ opacity: 0, scale: 1.7 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.7 }}
                    transition={{ type: 'spring', stiffness: 360, damping: 22 }}
                  >
                    {countdownLeft}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <div className="record-controls-bar">
              <div className="waveform-wrap">
                <Mic size={17} />
                <div className="waveform-bars" aria-hidden="true">
                  {waveHeights.map((h, i) => (
                    <motion.span
                      key={i}
                      className={`wave-bar ${
                        !isRecording || isPaused || i > 6 ? 'muted' : ''
                      }`}
                      animate={{ height: isRecording && !isPaused ? h : 6 }}
                      transition={{ type: 'spring', stiffness: 500, damping: 24 }}
                    />
                  ))}
                </div>
              </div>

              <div className="record-center-controls">
                <motion.button
                  type="button"
                  className="pause-circle-btn"
                  aria-label={isPaused ? 'Resume recording' : 'Pause recording'}
                  whileHover={{ scale: 1.08 }}
                  whileTap={{ scale: 0.92 }}
                  onClick={handleTogglePause}
                >
                  {isPaused ? (
                    <Play size={16} fill="#ffffff" />
                  ) : (
                    <Pause size={16} fill="#ffffff" />
                  )}
                </motion.button>

                <motion.button
                  type="button"
                  className="shutter-outer-btn"
                  aria-label={isRecording ? 'Stop recording' : 'Start recording'}
                  whileHover={{ scale: 1.06 }}
                  whileTap={{ scale: 0.92 }}
                  onClick={handleToggleRecord}
                >
                  <motion.span
                    layout
                    className={
                      isRecording ? 'shutter-stop-square' : 'shutter-rec-circle'
                    }
                    transition={{ type: 'spring', stiffness: 450, damping: 26 }}
                  />
                </motion.button>
              </div>

              <div className="record-hint-right">
                {isRecording ? 'Tap to stop' : 'Tap to record'}
              </div>
            </div>
          </div>

          <div className="record-device-row">
            <div>
              <label className="field-label" htmlFor="camera-select">
                Camera
              </label>
              <select
                id="camera-select"
                className="dark-select"
                value={cameraDevice}
                onChange={(e) => setCameraDevice(e.target.value)}
              >
                <option value="Built-in camera">Built-in camera</option>
                <option value="Overhead bench cam (4K)">
                  Overhead bench cam (4K)
                </option>
                <option value="USB inspection camera">
                  USB inspection camera
                </option>
              </select>
            </div>

            <div>
              <label className="field-label" htmlFor="mic-select">
                Microphone
              </label>
              <select
                id="mic-select"
                className="dark-select"
                value={micDevice}
                onChange={(e) => setMicDevice(e.target.value)}
              >
                <option value="Default microphone">Default microphone</option>
                <option value="Wireless lapel mic">Wireless lapel mic</option>
                <option value="Headset boom mic">Headset boom mic</option>
              </select>
            </div>

            <div>
              <label className="field-label" htmlFor="countdown-select">
                Countdown
              </label>
              <select
                id="countdown-select"
                className="dark-select"
                value={countdownSetting}
                onChange={(e) => setCountdownSetting(e.target.value)}
              >
                <option value="Off">Off</option>
                <option value="3 seconds">3 seconds</option>
                <option value="5 seconds">5 seconds</option>
                <option value="10 seconds">10 seconds</option>
              </select>
            </div>
          </div>
        </div>

        {/* Right column: Recording tips + Your recording */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <section className="panel-card">
            <h2 className="panel-card-title">Recording tips</h2>
            <div className="tips-list">
              {RECORDING_TIPS.map((tip) => (
                <div key={tip} className="tips-list-item">
                  <span className="red-check-circle sm">
                    <Check size={13} strokeWidth={2.8} />
                  </span>
                  <span>{tip}</span>
                </div>
              ))}
            </div>
          </section>

          <section className="panel-card">
            <h2 className="panel-card-title">Your recording</h2>

            <div className="recording-summary-box">
              <span className="file-red-badge">
                <FileVideo size={19} />
              </span>
              <div style={{ minWidth: 0 }}>
                <div className="upload-file-name">
                  Take {takeNumber} · {fileName}
                </div>
                <div className="upload-file-meta">
                  {formatRecTimer(elapsedSeconds)} ·{' '}
                  {isRecording
                    ? isPaused
                      ? 'paused'
                      : 'recording…'
                    : 'ready to review'}
                </div>
              </div>
            </div>

            <div className="recording-actions-row">
              <button
                type="button"
                className="btn-blue-outline"
                onClick={handleRetake}
              >
                Retake
              </button>
              <button
                type="button"
                className="btn-white"
                style={{ flex: 1 }}
                onClick={() =>
                  onUseRecording({
                    fileName,
                    durationSeconds: Math.max(elapsedSeconds, 12),
                    videoUrl: recordedUrl,
                  })
                }
              >
                Use this recording
              </button>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
