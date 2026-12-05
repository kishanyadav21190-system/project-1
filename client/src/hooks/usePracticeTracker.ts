import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FilesetResolver,
  HandLandmarker,
  PoseLandmarker,
} from '@mediapipe/tasks-vision';
import type { PracticeTelemetry } from '../types/twin';

const HAND_CONNECTIONS: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

const UPPER_POSE_CONNECTIONS: Array<[number, number]> = [
  [11, 12],
  [11, 13],
  [13, 15],
  [12, 14],
  [14, 16],
];

const INITIAL_TELEMETRY: PracticeTelemetry = {
  handsDetectedCount: 0,
  poseVisible: false,
  handActivityLevel: 'idle',
  bimanualCoordination: false,
  workspaceZone: 'out_of_frame',
  dwellSeconds: 0,
};

export function usePracticeTracker(activeStepKey: number) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const snapshotCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [trackerReady, setTrackerReady] = useState(false);
  const [trackerWarning, setTrackerWarning] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<PracticeTelemetry>(INITIAL_TELEMETRY);

  const handLandmarkerRef = useRef<HandLandmarker | null>(null);
  const poseLandmarkerRef = useRef<PoseLandmarker | null>(null);
  const prevWristsRef = useRef<Array<{ x: number; y: number }>>([]);
  const activityWindowRef = useRef<number[]>([]);
  const activeStartRef = useRef<number | null>(null);
  const lastSampleTsRef = useRef<number>(0);

  // Reset dwell clock when moving to a new step
  useEffect(() => {
    activeStartRef.current = null;
    activityWindowRef.current = [];
  }, [activeStepKey]);

  // Open webcam and load local MediaPipe models
  useEffect(() => {
    let cancelled = false;

    const initCameraAndMediaPipe = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('Webcam access requires localhost or HTTPS.');
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setCameraReady(true);
      } catch (err) {
        setCameraError(
          err instanceof Error
            ? err.message
            : 'Camera permission denied or webcam not available.'
        );
        return;
      }

      try {
        const vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
        if (cancelled) return;

        const createHands = async (delegate: 'GPU' | 'CPU') =>
          HandLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: '/mediapipe/models/hand_landmarker.task',
              delegate,
            },
            runningMode: 'VIDEO',
            numHands: 2,
            minHandDetectionConfidence: 0.45,
            minHandPresenceConfidence: 0.45,
            minTrackingConfidence: 0.45,
          });

        const createPose = async (delegate: 'GPU' | 'CPU') =>
          PoseLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: '/mediapipe/models/pose_landmarker_lite.task',
              delegate,
            },
            runningMode: 'VIDEO',
            numPoses: 1,
            minPoseDetectionConfidence: 0.45,
            minPosePresenceConfidence: 0.45,
            minTrackingConfidence: 0.45,
          });

        try {
          handLandmarkerRef.current = await createHands('GPU');
        } catch {
          handLandmarkerRef.current = await createHands('CPU');
        }

        try {
          poseLandmarkerRef.current = await createPose('GPU');
        } catch {
          poseLandmarkerRef.current = await createPose('CPU');
        }

        if (!cancelled) {
          setTrackerReady(true);
        }
      } catch (err) {
        if (!cancelled) {
          setTrackerWarning(
            err instanceof Error
              ? `MediaPipe fallback mode: ${err.message}`
              : 'MediaPipe models could not load; using manual snapshot checking.'
          );
        }
      }
    };

    void initCameraAndMediaPipe();

    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      handLandmarkerRef.current?.close();
      poseLandmarkerRef.current?.close();
      handLandmarkerRef.current = null;
      poseLandmarkerRef.current = null;
    };
  }, []);

  // Throttled ~10 FPS local MediaPipe tracking + canvas landmark overlay
  useEffect(() => {
    if (!cameraReady) return;
    let rafId = 0;

    const loop = (now: number) => {
      rafId = window.requestAnimationFrame(loop);

      if (now - lastSampleTsRef.current < 100) return;
      lastSampleTsRef.current = now;

      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!video || !canvas || video.readyState < 2 || video.videoWidth === 0) {
        return;
      }

      if (
        canvas.width !== video.videoWidth ||
        canvas.height !== video.videoHeight
      ) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      let handsDetectedCount = 0;
      let poseVisible = false;
      const wristPoints: Array<{ x: number; y: number }> = [];

      if (poseLandmarkerRef.current) {
        try {
          const poseRes = poseLandmarkerRef.current.detectForVideo(video, now);
          const pose = poseRes.landmarks?.[0];
          if (pose && pose.length >= 17) {
            poseVisible = true;
            ctx.strokeStyle = 'rgba(76, 142, 247, 0.55)';
            ctx.lineWidth = 2.5;
            for (const [a, b] of UPPER_POSE_CONNECTIONS) {
              const pa = pose[a];
              const pb = pose[b];
              if (pa && pb) {
                ctx.beginPath();
                ctx.moveTo(pa.x * canvas.width, pa.y * canvas.height);
                ctx.lineTo(pb.x * canvas.width, pb.y * canvas.height);
                ctx.stroke();
              }
            }
          }
        } catch {
          // Ignore single-frame detection errors
        }
      }

      if (handLandmarkerRef.current) {
        try {
          const handRes = handLandmarkerRef.current.detectForVideo(video, now);
          const hands = handRes.landmarks ?? [];
          handsDetectedCount = hands.length;

          for (const landmarks of hands) {
            if (landmarks[0]) {
              wristPoints.push({ x: landmarks[0].x, y: landmarks[0].y });
            }

            ctx.strokeStyle = 'rgba(52, 211, 153, 0.85)';
            ctx.lineWidth = 2;
            for (const [startIdx, endIdx] of HAND_CONNECTIONS) {
              const s = landmarks[startIdx];
              const e = landmarks[endIdx];
              if (s && e) {
                ctx.beginPath();
                ctx.moveTo(s.x * canvas.width, s.y * canvas.height);
                ctx.lineTo(e.x * canvas.width, e.y * canvas.height);
                ctx.stroke();
              }
            }

            ctx.fillStyle = '#ffffff';
            for (const lm of landmarks) {
              ctx.beginPath();
              ctx.arc(
                lm.x * canvas.width,
                lm.y * canvas.height,
                3,
                0,
                Math.PI * 2
              );
              ctx.fill();
            }
          }
        } catch {
          // Ignore single-frame detection errors
        }
      }

      // Compute deterministic motion & workspace telemetry
      let frameMotion = 0;
      if (wristPoints.length > 0 && prevWristsRef.current.length > 0) {
        const count = Math.min(wristPoints.length, prevWristsRef.current.length);
        for (let i = 0; i < count; i++) {
          const dx = wristPoints[i].x - prevWristsRef.current[i].x;
          const dy = wristPoints[i].y - prevWristsRef.current[i].y;
          frameMotion += Math.hypot(dx, dy);
        }
        frameMotion /= count;
      }
      prevWristsRef.current = wristPoints;

      activityWindowRef.current.push(frameMotion);
      if (activityWindowRef.current.length > 15) {
        activityWindowRef.current.shift();
      }
      const avgMotion =
        activityWindowRef.current.reduce((acc, v) => acc + v, 0) /
        Math.max(1, activityWindowRef.current.length);

      let handActivityLevel: PracticeTelemetry['handActivityLevel'] = 'idle';
      if (handsDetectedCount > 0) {
        handActivityLevel =
          avgMotion > 0.012 ? 'active_manipulation' : 'steady';
      }

      let workspaceZone: PracticeTelemetry['workspaceZone'] = 'out_of_frame';
      if (wristPoints.length > 0) {
        const avgX =
          wristPoints.reduce((acc, p) => acc + p.x, 0) / wristPoints.length;
        const avgY =
          wristPoints.reduce((acc, p) => acc + p.y, 0) / wristPoints.length;
        if (avgX < 0.08 || avgX > 0.92 || avgY < 0.08 || avgY > 0.96) {
          workspaceZone = 'out_of_frame';
        } else if (avgX < 0.34) {
          workspaceZone = 'left';
        } else if (avgX > 0.66) {
          workspaceZone = 'right';
        } else {
          workspaceZone = 'centered';
        }
      }

      if (handsDetectedCount > 0 && workspaceZone !== 'out_of_frame') {
        if (activeStartRef.current === null) {
          activeStartRef.current = now;
        }
      } else {
        activeStartRef.current = null;
      }

      const dwellSeconds =
        activeStartRef.current !== null
          ? Math.round(((now - activeStartRef.current) / 1000) * 10) / 10
          : 0;

      setTelemetry({
        handsDetectedCount,
        poseVisible,
        handActivityLevel,
        bimanualCoordination: handsDetectedCount >= 2,
        workspaceZone,
        dwellSeconds,
      });
    };

    rafId = window.requestAnimationFrame(loop);
    return () => window.cancelAnimationFrame(rafId);
  }, [cameraReady]);

  const captureSnapshotBase64 = useCallback((maxDim = 320): string | null => {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || video.videoWidth === 0) return null;

    if (!snapshotCanvasRef.current) {
      snapshotCanvasRef.current = document.createElement('canvas');
    }
    const snap = snapshotCanvasRef.current;
    const scale = Math.min(
      1,
      maxDim / Math.max(video.videoWidth, video.videoHeight)
    );
    snap.width = Math.max(2, Math.round(video.videoWidth * scale));
    snap.height = Math.max(2, Math.round(video.videoHeight * scale));

    const ctx = snap.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, snap.width, snap.height);
    return snap.toDataURL('image/jpeg', 0.8);
  }, []);

  return {
    videoRef,
    canvasRef,
    cameraReady,
    cameraError,
    trackerReady,
    trackerWarning,
    telemetry,
    captureSnapshotBase64,
  };
}
