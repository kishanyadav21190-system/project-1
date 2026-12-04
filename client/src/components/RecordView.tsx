import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, FileVideo, Mic, Pause, Play } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { CATEGORIES } from '../data/mockTwins';
import {
  cancelRecordingSession,
  startRecordingSession,
} from '../services/api';
import { formatRecTimer } from '../utils/format';
import { Stepper } from './Stepper';

interface RecordViewProps {
  defaultTwinName: string;
  defaultExpert?: string;
  defaultCategory?: string;
  defaultDescription?: string;
  onUseRecording: (recordingInfo: {
    title: string;
    description: string;
    expert: string;
    category: string;
    fileName: string;
    durationSeconds: number;
    videoUrl?: string;
    blob?: Blob;
    recordingSessionId?: string;
  }) => void;
}

const RECORDING_TIPS = [
  'Keep your hands and tools in the frame',
  'Light the work area, avoid shadows',
  'Narrate each step out loud',
  'Do the task once, start to finish',
];

const BASE_WAVE_HEIGHTS = [10, 18, 24, 14, 22, 26, 16, 12, 8, 6];

function pickSupportedMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  const candidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
    'video/mp4',
  ];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type));
}

export function RecordView({
  defaultTwinName,
  defaultExpert = 'R. Sharma',
  defaultCategory = CATEGORIES[0],
  defaultDescription = '',
  onUseRecording,
}: RecordViewProps) {
  const [videoTitle, setVideoTitle] = useState(defaultTwinName || 'Panel assembly');
  const [videoDescription, setVideoDescription] = useState(defaultDescription);
  const [expertName, setExpertName] = useState(defaultExpert);
  const [category, setCategory] = useState(defaultCategory);
  const [isRecording, setIsRecording] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [takeNumber, setTakeNumber] = useState(1);
  const [cameraDevices, setCameraDevices] = useState<MediaDeviceInfo[]>([]);
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');
  const [selectedMicId, setSelectedMicId] = useState('');
  const [countdownSetting, setCountdownSetting] = useState('3 seconds');
  const [countdownLeft, setCountdownLeft] = useState<number | null>(null);
  const [waveHeights, setWaveHeights] = useState<number[]>(BASE_WAVE_HEIGHTS);
  const [recordedUrl, setRecordedUrl] = useState<string | undefined>(undefined);
  const [recordedBlob, setRecordedBlob] = useState<Blob | undefined>(undefined);
  const [recordingSessionId, setRecordingSessionId] = useState<string | undefined>(
    undefined
  );
  const [liveStream, setLiveStream] = useState<MediaStream | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const activeSessionIdRef = useRef<string | undefined>(undefined);
  const usedSessionRef = useRef(false);
  const stopPromiseResolveRef = useRef<
    ((result: { blob?: Blob; url?: string; mimeType?: string }) => void) | null
  >(null);

  const sanitizedSlug =
    videoTitle
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '') || 'panel_assembly';
  const [recordedMimeType, setRecordedMimeType] = useState('video/webm');
  const fileName = `${sanitizedSlug}.${recordedMimeType.includes('mp4') ? 'mp4' : 'webm'}`;

  const refreshMediaDeviceList = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cams = devices.filter((d) => d.kind === 'videoinput');
      const mics = devices.filter((d) => d.kind === 'audioinput');
      setCameraDevices(cams);
      setMicDevices(mics);
      if (cams.length > 0 && !selectedCameraId) {
        setSelectedCameraId(cams[0].deviceId);
      }
      if (mics.length > 0 && !selectedMicId) {
        setSelectedMicId(mics[0].deviceId);
      }
    } catch {
      // Ignore device enumeration errors
    }
  }, [selectedCameraId, selectedMicId]);

  const stopStreamTracks = useCallback(() => {
    mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    mediaStreamRef.current = null;
    setLiveStream(null);
  }, []);

  const ensureCameraStream = useCallback(
    async (camId = selectedCameraId, micId = selectedMicId): Promise<MediaStream | null> => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          'Camera capture is unavailable in this browser context (requires HTTPS or localhost).'
        );
        return null;
      }

      if (
        mediaStreamRef.current &&
        mediaStreamRef.current.getVideoTracks().some((t) => t.readyState === 'live')
      ) {
        return mediaStreamRef.current;
      }

      setCameraError(null);
      const videoConstraint: MediaTrackConstraints = {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        ...(camId ? { deviceId: { exact: camId } } : {}),
      };
      const audioConstraint: boolean | MediaTrackConstraints = micId
        ? { deviceId: { exact: micId } }
        : true;

      let stream: MediaStream | null = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraint,
          audio: audioConstraint,
        });
      } catch {
        // Fallback to video-only if microphone is missing or blocked
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: videoConstraint,
            audio: false,
          });
        } catch (err) {
          const message =
            err instanceof Error
              ? err.message
              : 'Camera permission denied or no camera detected.';
          setCameraError(message);
          return null;
        }
      }

      mediaStreamRef.current = stream;
      setLiveStream(stream);
      void refreshMediaDeviceList();
      return stream;
    },
    [refreshMediaDeviceList, selectedCameraId, selectedMicId]
  );

  // Attach live MediaStream to <video> whenever stream or preview visibility updates
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) return;
    if (liveStream && !(recordedUrl && !isRecording)) {
      videoEl.srcObject = liveStream;
      void videoEl.play().catch(() => {});
    } else {
      videoEl.srcObject = null;
    }
  }, [liveStream, recordedUrl, isRecording]);

  // Open live camera preview immediately when entering RecordView
  useEffect(() => {
    void ensureCameraStream();

    return () => {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop();
      }
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
      if (activeSessionIdRef.current && !usedSessionRef.current) {
        void cancelRecordingSession(activeSessionIdRef.current).catch(() => {});
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const beginRecordingCapture = useCallback(async () => {
    setRecordedUrl(undefined);
    setRecordedBlob(undefined);

    try {
      const session = await startRecordingSession({
        title: videoTitle.trim() || 'Panel assembly recording',
        description: videoDescription.trim() || undefined,
      });
      activeSessionIdRef.current = session.id;
      setRecordingSessionId(session.id);
      usedSessionRef.current = false;
    } catch {
      // Backend optional if offline; local recording still works
    }

    const stream = await ensureCameraStream();
    if (!stream || typeof MediaRecorder === 'undefined') {
      setIsRecording(false);
      return;
    }

    chunksRef.current = [];
    const mimeType = pickSupportedMimeType();
    const recorder = mimeType
      ? new MediaRecorder(stream, { mimeType })
      : new MediaRecorder(stream);

    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunksRef.current.push(ev.data);
    };

    recorder.onstop = () => {
      if (chunksRef.current.length > 0) {
        const blobType = mimeType?.split(';')[0] || 'video/webm';
        setRecordedMimeType(blobType);
        const blob = new Blob(chunksRef.current, { type: blobType });
        const url = URL.createObjectURL(blob);
        setRecordedBlob(blob);
        setRecordedUrl(url);
        stopPromiseResolveRef.current?.({ blob, url, mimeType: blobType });
      } else {
        stopPromiseResolveRef.current?.({});
      }
      stopPromiseResolveRef.current = null;
    };

    recorder.start(500);
    recorderRef.current = recorder;
  }, [videoTitle, videoDescription, ensureCameraStream]);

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
      void beginRecordingCapture();
      return;
    }
    const timer = window.setTimeout(() => {
      setCountdownLeft((prev) => (prev !== null ? prev - 1 : null));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [countdownLeft, beginRecordingCapture]);

  const stopActiveRecorder = (): Promise<{
    blob?: Blob;
    url?: string;
    mimeType?: string;
  }> => {
    return new Promise((resolve) => {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        stopPromiseResolveRef.current = resolve;
        recorderRef.current.stop();
      } else {
        resolve({ blob: recordedBlob, url: recordedUrl, mimeType: recordedMimeType });
      }
    });
  };

  const handleToggleRecord = () => {
    if (isRecording) {
      setIsRecording(false);
      setIsPaused(false);
      void stopActiveRecorder();
    } else {
      setRecordedUrl(undefined);
      setRecordedBlob(undefined);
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
        void beginRecordingCapture();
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
    if (activeSessionIdRef.current) {
      void cancelRecordingSession(activeSessionIdRef.current).catch(() => {});
      activeSessionIdRef.current = undefined;
      setRecordingSessionId(undefined);
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    setRecordedUrl(undefined);
    setRecordedBlob(undefined);
    setTakeNumber((n) => n + 1);
    setIsRecording(false);
    setIsPaused(false);
    setElapsedSeconds(0);
    void ensureCameraStream();

    const secs =
      countdownSetting === 'Off'
        ? 0
        : Number.parseInt(countdownSetting, 10) || 3;
    if (secs > 0) {
      setCountdownLeft(secs);
    } else {
      setIsRecording(true);
      void beginRecordingCapture();
    }
  };

  const handleDeviceChange = async (nextCamId: string, nextMicId: string) => {
    if (isRecording) return;
    stopStreamTracks();
    await ensureCameraStream(nextCamId, nextMicId);
  };

  const handleUseThisRecording = async () => {
    let finalBlob = recordedBlob;
    let finalUrl = recordedUrl;
    let finalMime = recordedMimeType;
    if (isRecording) {
      setIsRecording(false);
      setIsPaused(false);
      const stopped = await stopActiveRecorder();
      finalBlob = stopped.blob ?? finalBlob;
      finalUrl = stopped.url ?? finalUrl;
      finalMime = stopped.mimeType ?? finalMime;
    }

    const finalExt = finalMime.includes('mp4') ? 'mp4' : 'webm';
    const finalFileName = `${sanitizedSlug}.${finalExt}`;

    usedSessionRef.current = true;
    stopStreamTracks();
    onUseRecording({
      title: videoTitle.trim() || 'Recorded demonstration',
      description: videoDescription.trim(),
      expert: expertName.trim() || 'R. Sharma',
      category,
      fileName: finalFileName,
      durationSeconds: Math.max(elapsedSeconds, 12),
      videoUrl: finalUrl,
      blob: finalBlob,
      recordingSessionId,
    });
  };

  const showRecordedPlayback = Boolean(recordedUrl && !isRecording);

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
              {showRecordedPlayback ? (
                <video
                  key={recordedUrl}
                  src={recordedUrl}
                  controls
                  playsInline
                  className="record-video-el"
                  style={{ opacity: 1, zIndex: 3 }}
                />
              ) : (
                liveStream && (
                  <video
                    ref={videoRef}
                    autoPlay
                    muted
                    playsInline
                    className="record-video-el"
                    style={{ opacity: 0.95 }}
                  />
                )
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
                    : showRecordedPlayback
                      ? `RECORDED ${formatRecTimer(elapsedSeconds)}`
                      : `READY ${formatRecTimer(elapsedSeconds)}`}
                </span>
              </div>

              <div className="record-pill-right">
                {liveStream ? 'Camera Live' : 'Camera 1080p'}
              </div>

              {!showRecordedPlayback && (
                <div className="record-guide-frame">
                  <span className="record-guide-text">
                    {cameraError
                      ? `Camera unavailable: ${cameraError}`
                      : 'Keep hands and tools inside this frame'}
                  </span>
                </div>
              )}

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
                value={selectedCameraId}
                disabled={isRecording}
                onChange={(e) => {
                  const nextCam = e.target.value;
                  setSelectedCameraId(nextCam);
                  void handleDeviceChange(nextCam, selectedMicId);
                }}
              >
                {cameraDevices.length > 0 ? (
                  cameraDevices.map((cam, idx) => (
                    <option key={cam.deviceId} value={cam.deviceId}>
                      {cam.label || `Camera ${idx + 1}`}
                    </option>
                  ))
                ) : (
                  <option value="">Built-in camera</option>
                )}
              </select>
            </div>

            <div>
              <label className="field-label" htmlFor="mic-select">
                Microphone
              </label>
              <select
                id="mic-select"
                className="dark-select"
                value={selectedMicId}
                disabled={isRecording}
                onChange={(e) => {
                  const nextMic = e.target.value;
                  setSelectedMicId(nextMic);
                  void handleDeviceChange(selectedCameraId, nextMic);
                }}
              >
                {micDevices.length > 0 ? (
                  micDevices.map((mic, idx) => (
                    <option key={mic.deviceId} value={mic.deviceId}>
                      {mic.label || `Microphone ${idx + 1}`}
                    </option>
                  ))
                ) : (
                  <option value="">Default microphone</option>
                )}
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
                    : recordedBlob
                      ? 'ready to review'
                      : 'tap record to capture'}
                </div>
              </div>
            </div>

            <div className="field-group" style={{ marginTop: 14 }}>
              <label className="field-label" htmlFor="rec-title-input">
                Video name
              </label>
              <input
                id="rec-title-input"
                type="text"
                className="dark-input"
                value={videoTitle}
                placeholder="e.g. Panel assembly"
                onChange={(e) => setVideoTitle(e.target.value)}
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
                <label className="field-label" htmlFor="rec-expert-input">
                  Expert
                </label>
                <input
                  id="rec-expert-input"
                  type="text"
                  className="dark-input"
                  value={expertName}
                  placeholder="e.g. R. Sharma"
                  onChange={(e) => setExpertName(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label" htmlFor="rec-category-select">
                  Category
                </label>
                <select
                  id="rec-category-select"
                  className="dark-select"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                >
                  {CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="rec-desc-input">
                Video info / description
              </label>
              <textarea
                id="rec-desc-input"
                className="dark-input"
                rows={2}
                style={{ resize: 'vertical', minHeight: 62 }}
                value={videoDescription}
                placeholder="Add notes or context about this recording…"
                onChange={(e) => setVideoDescription(e.target.value)}
              />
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
                disabled={!isRecording && !recordedBlob}
                onClick={() => void handleUseThisRecording()}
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
