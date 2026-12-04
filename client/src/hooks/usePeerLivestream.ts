import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  LiveChatMessage,
  LiveRole,
  LiveSourceMode,
  LiveStepMarker,
} from '../types/twin';
import { formatRecTimer } from '../utils/format';

const CHANNEL_NAME = 'skilltwin-p2p-live-v1';

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
};

type SignalingMessage =
  | { type: 'announce'; roomId: string; peerId: string; title: string; expert: string }
  | { type: 'bye'; roomId: string; peerId: string }
  | { type: 'join-request'; roomId: string; viewerId: string }
  | {
      type: 'offer';
      roomId: string;
      fromId: string;
      targetId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'answer';
      roomId: string;
      fromId: string;
      targetId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'ice';
      roomId: string;
      fromId: string;
      targetId: string;
      candidate: RTCIceCandidateInit;
    };

type DataChannelPayload =
  | { type: 'sync-state'; steps: LiveStepMarker[]; title: string; expert: string }
  | { type: 'step-marker'; step: LiveStepMarker }
  | { type: 'chat'; message: LiveChatMessage };

export interface DiscoveredBroadcast {
  roomId: string;
  peerId: string;
  title: string;
  expert: string;
  lastSeen: number;
}

interface UsePeerLivestreamOptions {
  streamTitle: string;
  expertName: string;
}

function encodeSdpPayload(obj: RTCSessionDescriptionInit): string {
  return btoa(unescape(encodeURIComponent(JSON.stringify(obj))));
}

function decodeSdpPayload(code: string): RTCSessionDescriptionInit {
  const json = decodeURIComponent(escape(atob(code.trim())));
  return JSON.parse(json) as RTCSessionDescriptionInit;
}

function waitForIceGathering(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const timeout = window.setTimeout(resolve, 1800);
    const check = () => {
      if (pc.iceGatheringState === 'complete') {
        window.clearTimeout(timeout);
        pc.removeEventListener('icegatheringstatechange', check);
        resolve();
      }
    };
    pc.addEventListener('icegatheringstatechange', check);
  });
}

export function usePeerLivestream({
  streamTitle,
  expertName,
}: UsePeerLivestreamOptions) {
  const [peerId] = useState(
    () => `peer-${Math.random().toString(36).slice(2, 8)}`
  );
  const [roomId, setRoomId] = useState(
    () => `ST-${Math.floor(1000 + Math.random() * 9000)}`
  );
  const [role, setRole] = useState<LiveRole>('broadcaster');
  const [sourceMode, setSourceMode] = useState<LiveSourceMode>('camera');
  const [isLive, setIsLive] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [connectionState, setConnectionState] = useState<string>('idle');
  const [connectedPeersCount, setConnectedPeersCount] = useState(0);
  const [discoveredStreams, setDiscoveredStreams] = useState<
    DiscoveredBroadcast[]
  >([]);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [steps, setSteps] = useState<LiveStepMarker[]>([]);
  const [chatMessages, setChatMessages] = useState<LiveChatMessage[]>([
    {
      id: 'sys-welcome',
      sender: 'SkillTwin Live',
      role: 'system',
      text: 'Start broadcasting or open a second tab to auto-connect via WebRTC peer stream.',
      time: '00:00',
    },
  ]);

  // Manual P2P SDP strings (for cross-device pairing without a backend)
  const [manualOfferCode, setManualOfferCode] = useState('');
  const [manualAnswerCode, setManualAnswerCode] = useState('');
  const [recordedVideoUrl, setRecordedVideoUrl] = useState<string | undefined>(
    undefined
  );
  const [recordedBlob, setRecordedBlob] = useState<Blob | undefined>(undefined);

  const channelRef = useRef<BroadcastChannel | null>(null);
  const peersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const dataChannelsRef = useRef<Map<string, RTCDataChannel>>(new Map());
  const manualPcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const demoAnimRef = useRef<number | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<BlobPart[]>([]);
  const stepsRef = useRef<LiveStepMarker[]>(steps);
  const elapsedRef = useRef<number>(elapsedSeconds);
  const titleRef = useRef<string>(streamTitle);
  const expertRef = useRef<string>(expertName);

  useEffect(() => {
    stepsRef.current = steps;
  }, [steps]);
  useEffect(() => {
    elapsedRef.current = elapsedSeconds;
  }, [elapsedSeconds]);
  useEffect(() => {
    titleRef.current = streamTitle;
  }, [streamTitle]);
  useEffect(() => {
    expertRef.current = expertName;
  }, [expertName]);

  const updatePeerCount = useCallback(() => {
    let active = 0;
    peersRef.current.forEach((pc) => {
      if (
        pc.connectionState === 'connected' ||
        pc.iceConnectionState === 'connected'
      ) {
        active += 1;
      }
    });
    if (
      manualPcRef.current &&
      (manualPcRef.current.connectionState === 'connected' ||
        manualPcRef.current.iceConnectionState === 'connected')
    ) {
      active += 1;
    }
    setConnectedPeersCount(active);
  }, []);

  const broadcastDataPayload = useCallback((payload: DataChannelPayload) => {
    const serialized = JSON.stringify(payload);
    dataChannelsRef.current.forEach((dc) => {
      if (dc.readyState === 'open') {
        dc.send(serialized);
      }
    });
  }, []);

  const handleIncomingData = useCallback((raw: string) => {
    try {
      const payload = JSON.parse(raw) as DataChannelPayload;
      if (payload.type === 'sync-state') {
        setSteps(payload.steps);
      } else if (payload.type === 'step-marker') {
        setSteps((prev) =>
          prev.some((s) => s.id === payload.step.id)
            ? prev
            : [...prev, payload.step]
        );
      } else if (payload.type === 'chat') {
        setChatMessages((prev) =>
          prev.some((m) => m.id === payload.message.id)
            ? prev
            : [...prev, payload.message]
        );
      }
    } catch {
      // Ignore malformed data channel frame
    }
  }, []);

  const setupDataChannel = useCallback(
    (dc: RTCDataChannel, remotePeerId: string) => {
      dataChannelsRef.current.set(remotePeerId, dc);
      dc.onopen = () => {
        if (role === 'broadcaster') {
          dc.send(
            JSON.stringify({
              type: 'sync-state',
              steps: stepsRef.current,
              title: titleRef.current,
              expert: expertRef.current,
            } satisfies DataChannelPayload)
          );
        }
      };
      dc.onmessage = (ev) => {
        if (typeof ev.data === 'string') {
          handleIncomingData(ev.data);
        }
      };
      dc.onclose = () => {
        dataChannelsRef.current.delete(remotePeerId);
      };
    },
    [handleIncomingData, role]
  );

  // Create synthetic workbench live stream if no camera is available or user chooses demo feed
  const createSyntheticWorkbenchStream = useCallback((): MediaStream => {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext('2d');

    let frame = 0;
    const render = () => {
      if (!ctx) return;
      frame += 1;
      ctx.fillStyle = '#18181b';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      // Subtle workbench grid
      ctx.strokeStyle = 'rgba(255,255,255,0.05)';
      ctx.lineWidth = 1;
      for (let x = 0; x < canvas.width; x += 48) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, canvas.height);
        ctx.stroke();
      }
      for (let y = 0; y < canvas.height; y += 48) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(canvas.width, y);
        ctx.stroke();
      }

      // Animated panel & torque fixture
      const pulse = Math.sin(frame * 0.04) * 8;
      ctx.strokeStyle = '#4c8ef7';
      ctx.lineWidth = 3;
      ctx.strokeRect(240, 175 + pulse * 0.3, 420, 320);
      ctx.fillStyle = 'rgba(76, 142, 247, 0.1)';
      ctx.fillRect(240, 175 + pulse * 0.3, 420, 320);

      ctx.fillStyle = '#4c8ef7';
      ctx.fillRect(240, 145 + pulse * 0.3, 128, 30);
      ctx.fillStyle = '#ffffff';
      ctx.font = '600 16px Inter, sans-serif';
      ctx.fillText('Panel Datum', 254, 166 + pulse * 0.3);

      // Moving torque wrench bounding box
      const wx = 720 + Math.cos(frame * 0.03) * 36;
      const wy = 280 + Math.sin(frame * 0.05) * 24;
      ctx.strokeStyle = '#ff0c36';
      ctx.lineWidth = 3;
      ctx.strokeRect(wx, wy, 230, 180);
      ctx.fillStyle = '#ff0c36';
      ctx.fillRect(wx, wy - 30, 152, 30);
      ctx.fillStyle = '#ffffff';
      ctx.fillText('Torque wrench', wx + 12, wy - 9);

      // Telemetry footer on synthetic video feed
      ctx.fillStyle = 'rgba(255,255,255,0.68)';
      ctx.font = '500 18px monospace';
      ctx.fillText(
        `SKILLTWIN BENCH CAM · LIVE TELEMETRY · ${formatRecTimer(
          elapsedRef.current
        )}`,
        48,
        668
      );

      demoAnimRef.current = window.requestAnimationFrame(render);
    };

    render();
    return canvas.captureStream(30);
  }, []);

  const cleanupPeers = useCallback(() => {
    peersRef.current.forEach((pc) => pc.close());
    peersRef.current.clear();
    dataChannelsRef.current.clear();
    if (manualPcRef.current) {
      manualPcRef.current.close();
      manualPcRef.current = null;
    }
    setConnectedPeersCount(0);
  }, []);

  const stopBroadcast = useCallback(() => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    if (demoAnimRef.current !== null) {
      window.cancelAnimationFrame(demoAnimRef.current);
      demoAnimRef.current = null;
    }
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    setLocalStream(null);
    setIsLive(false);
    setConnectionState('idle');
    cleanupPeers();

    channelRef.current?.postMessage({
      type: 'bye',
      roomId,
      peerId,
    } satisfies SignalingMessage);
  }, [cleanupPeers, peerId, roomId]);

  const startBroadcast = useCallback(
    async (chosenMode: LiveSourceMode = sourceMode) => {
      stopBroadcast();
      setRole('broadcaster');
      setSourceMode(chosenMode);
      setRecordedVideoUrl(undefined);
      setRecordedBlob(undefined);
      setElapsedSeconds(0);

      let stream: MediaStream;
      if (chosenMode === 'screen' && navigator.mediaDevices?.getDisplayMedia) {
        try {
          stream = await navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: true,
          });
        } catch {
          stream = createSyntheticWorkbenchStream();
          setSourceMode('demo');
        }
      } else if (
        chosenMode === 'camera' &&
        navigator.mediaDevices?.getUserMedia
      ) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { width: { ideal: 1280 }, height: { ideal: 720 } },
            audio: true,
          });
        } catch {
          stream = createSyntheticWorkbenchStream();
          setSourceMode('demo');
        }
      } else {
        stream = createSyntheticWorkbenchStream();
        setSourceMode('demo');
      }

      localStreamRef.current = stream;
      setLocalStream(stream);
      setIsLive(true);
      setConnectionState('broadcasting');

      // Record broadcast locally so it can be converted into a Digital Twin
      if (typeof MediaRecorder !== 'undefined') {
        try {
          recordedChunksRef.current = [];
          const recorder = new MediaRecorder(stream);
          recorder.ondataavailable = (ev) => {
            if (ev.data.size > 0) recordedChunksRef.current.push(ev.data);
          };
          recorder.onstop = () => {
            if (recordedChunksRef.current.length > 0) {
              const blob = new Blob(recordedChunksRef.current, {
                type: 'video/webm',
              });
              setRecordedBlob(blob);
              setRecordedVideoUrl(URL.createObjectURL(blob));
            }
          };
          recorder.start(1000);
          recorderRef.current = recorder;
        } catch {
          // Recording optional if codec unsupported
        }
      }

      channelRef.current?.postMessage({
        type: 'announce',
        roomId,
        peerId,
        title: streamTitle,
        expert: expertName,
      } satisfies SignalingMessage);
    },
    [
      createSyntheticWorkbenchStream,
      expertName,
      peerId,
      roomId,
      sourceMode,
      stopBroadcast,
      streamTitle,
    ]
  );

  // Join a discovered BroadcastChannel room as a viewer
  const joinBroadcastRoom = useCallback(
    (targetRoomId: string) => {
      cleanupPeers();
      setRole('viewer');
      setRoomId(targetRoomId);
      setRemoteStream(null);
      setConnectionState('connecting');
      channelRef.current?.postMessage({
        type: 'join-request',
        roomId: targetRoomId,
        viewerId: peerId,
      } satisfies SignalingMessage);
    },
    [cleanupPeers, peerId]
  );

  // Signaling via BroadcastChannel (instant multi-tab WebRTC without server)
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const bc = new BroadcastChannel(CHANNEL_NAME);
    channelRef.current = bc;

    bc.onmessage = async (event: MessageEvent<SignalingMessage>) => {
      const msg = event.data;

      if (msg.type === 'announce' && msg.peerId !== peerId) {
        setDiscoveredStreams((prev) => {
          const rest = prev.filter((s) => s.roomId !== msg.roomId);
          return [
            {
              roomId: msg.roomId,
              peerId: msg.peerId,
              title: msg.title,
              expert: msg.expert,
              lastSeen: Date.now(),
            },
            ...rest,
          ];
        });
      } else if (msg.type === 'bye') {
        setDiscoveredStreams((prev) =>
          prev.filter((s) => s.roomId !== msg.roomId)
        );
        if (role === 'viewer' && msg.roomId === roomId) {
          setConnectionState('ended');
          setRemoteStream(null);
          cleanupPeers();
        }
      } else if (
        msg.type === 'join-request' &&
        role === 'broadcaster' &&
        isLive &&
        msg.roomId === roomId &&
        localStreamRef.current
      ) {
        const pc = new RTCPeerConnection(RTC_CONFIG);
        peersRef.current.set(msg.viewerId, pc);

        const dc = pc.createDataChannel('skilltwin-events');
        setupDataChannel(dc, msg.viewerId);

        localStreamRef.current.getTracks().forEach((track) => {
          pc.addTrack(track, localStreamRef.current!);
        });

        pc.onicecandidate = (ev) => {
          if (ev.candidate) {
            bc.postMessage({
              type: 'ice',
              roomId,
              fromId: peerId,
              targetId: msg.viewerId,
              candidate: ev.candidate.toJSON(),
            } satisfies SignalingMessage);
          }
        };

        pc.onconnectionstatechange = () => {
          updatePeerCount();
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        bc.postMessage({
          type: 'offer',
          roomId,
          fromId: peerId,
          targetId: msg.viewerId,
          sdp: offer,
        } satisfies SignalingMessage);
      } else if (
        msg.type === 'offer' &&
        role === 'viewer' &&
        msg.targetId === peerId
      ) {
        const pc = new RTCPeerConnection(RTC_CONFIG);
        peersRef.current.set(msg.fromId, pc);

        pc.ontrack = (ev) => {
          const inbound = ev.streams[0] ?? new MediaStream([ev.track]);
          setRemoteStream(inbound);
          setConnectionState('connected');
        };

        pc.ondatachannel = (ev) => {
          setupDataChannel(ev.channel, msg.fromId);
        };

        pc.onicecandidate = (ev) => {
          if (ev.candidate) {
            bc.postMessage({
              type: 'ice',
              roomId: msg.roomId,
              fromId: peerId,
              targetId: msg.fromId,
              candidate: ev.candidate.toJSON(),
            } satisfies SignalingMessage);
          }
        };

        pc.onconnectionstatechange = () => {
          updatePeerCount();
          if (pc.connectionState === 'connected') {
            setConnectionState('connected');
          }
        };

        await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        bc.postMessage({
          type: 'answer',
          roomId: msg.roomId,
          fromId: peerId,
          targetId: msg.fromId,
          sdp: answer,
        } satisfies SignalingMessage);
      } else if (
        msg.type === 'answer' &&
        role === 'broadcaster' &&
        msg.targetId === peerId
      ) {
        const pc = peersRef.current.get(msg.fromId);
        if (pc) {
          await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        }
      } else if (msg.type === 'ice' && msg.targetId === peerId) {
        const pc = peersRef.current.get(msg.fromId);
        if (pc && msg.candidate) {
          await pc.addIceCandidate(new RTCIceCandidate(msg.candidate)).catch(() => {});
        }
      }
    };

    return () => {
      bc.close();
    };
  }, [cleanupPeers, isLive, peerId, role, roomId, setupDataChannel, updatePeerCount]);

  // Periodic announce heartbeat while broadcaster is live
  useEffect(() => {
    if (!isLive || role !== 'broadcaster') return;
    const heartbeat = window.setInterval(() => {
      channelRef.current?.postMessage({
        type: 'announce',
        roomId,
        peerId,
        title: streamTitle,
        expert: expertName,
      } satisfies SignalingMessage);
    }, 2000);

    const clock = window.setInterval(() => {
      setElapsedSeconds((s) => s + 1);
    }, 1000);

    return () => {
      window.clearInterval(heartbeat);
      window.clearInterval(clock);
    };
  }, [expertName, isLive, peerId, role, roomId, streamTitle]);

  // Clean stale discovered streams
  useEffect(() => {
    const gc = window.setInterval(() => {
      const now = Date.now();
      setDiscoveredStreams((prev) =>
        prev.filter((s) => now - s.lastSeen < 6000)
      );
    }, 3000);
    return () => window.clearInterval(gc);
  }, []);

  // Mute / unmute local audio track
  useEffect(() => {
    localStreamRef.current?.getAudioTracks().forEach((track) => {
      track.enabled = !isMuted;
    });
  }, [isMuted]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (demoAnimRef.current !== null) {
        window.cancelAnimationFrame(demoAnimRef.current);
      }
      localStreamRef.current?.getTracks().forEach((t) => t.stop());
      peersRef.current.forEach((pc) => pc.close());
      manualPcRef.current?.close();
    };
  }, []);

  // Manual P2P: Broadcaster generates Offer code
  const createManualOffer = useCallback(async () => {
    if (!localStreamRef.current) return;
    if (manualPcRef.current) manualPcRef.current.close();

    const pc = new RTCPeerConnection(RTC_CONFIG);
    manualPcRef.current = pc;

    const dc = pc.createDataChannel('skilltwin-events');
    setupDataChannel(dc, 'manual-peer');

    localStreamRef.current.getTracks().forEach((track) => {
      pc.addTrack(track, localStreamRef.current!);
    });

    pc.onconnectionstatechange = () => updatePeerCount();

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceGathering(pc);

    if (pc.localDescription) {
      setManualOfferCode(encodeSdpPayload(pc.localDescription));
    }
  }, [setupDataChannel, updatePeerCount]);

  // Manual P2P: Broadcaster accepts Viewer's Answer code
  const applyManualAnswer = useCallback(async (answerCode: string) => {
    if (!manualPcRef.current) return;
    const answer = decodeSdpPayload(answerCode);
    await manualPcRef.current.setRemoteDescription(
      new RTCSessionDescription(answer)
    );
  }, []);

  // Manual P2P: Viewer accepts Broadcaster's Offer code & produces Answer code
  const acceptManualOffer = useCallback(
    async (offerCode: string) => {
      if (manualPcRef.current) manualPcRef.current.close();
      setRole('viewer');
      setConnectionState('connecting');

      const pc = new RTCPeerConnection(RTC_CONFIG);
      manualPcRef.current = pc;

      pc.ontrack = (ev) => {
        const inbound = ev.streams[0] ?? new MediaStream([ev.track]);
        setRemoteStream(inbound);
        setConnectionState('connected');
      };

      pc.ondatachannel = (ev) => {
        setupDataChannel(ev.channel, 'manual-peer');
      };

      pc.onconnectionstatechange = () => {
        updatePeerCount();
        if (pc.connectionState === 'connected') {
          setConnectionState('connected');
        }
      };

      const offer = decodeSdpPayload(offerCode);
      await pc.setRemoteDescription(new RTCSessionDescription(offer));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await waitForIceGathering(pc);

      if (pc.localDescription) {
        setManualAnswerCode(encodeSdpPayload(pc.localDescription));
      }
    },
    [setupDataChannel, updatePeerCount]
  );

  // Live features: Add timestamped step marker & broadcast over DataChannel
  const addLiveStepMarker = useCallback(
    (title: string, note = 'Captured live during peer demonstration.') => {
      const marker: LiveStepMarker = {
        id: `live-step-${Date.now()}`,
        title: title.trim() || `Live step ${stepsRef.current.length + 1}`,
        elapsedSeconds: elapsedRef.current,
        timestamp: formatRecTimer(elapsedRef.current),
        note,
      };
      setSteps((prev) => [...prev, marker]);
      broadcastDataPayload({ type: 'step-marker', step: marker });
    },
    [broadcastDataPayload]
  );

  // Send chat over DataChannel
  const sendChatMessage = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const msg: LiveChatMessage = {
        id: `chat-${Date.now()}`,
        sender: role === 'broadcaster' ? expertRef.current || 'Expert' : 'Peer Viewer',
        role,
        text: trimmed,
        time: formatRecTimer(elapsedRef.current),
      };
      setChatMessages((prev) => [...prev, msg]);
      broadcastDataPayload({ type: 'chat', message: msg });
    },
    [broadcastDataPayload, role]
  );

  return {
    peerId,
    roomId,
    role,
    setRole,
    sourceMode,
    isLive,
    isMuted,
    setIsMuted,
    elapsedSeconds,
    connectionState,
    connectedPeersCount,
    discoveredStreams,
    localStream,
    remoteStream,
    steps,
    chatMessages,
    manualOfferCode,
    manualAnswerCode,
    recordedVideoUrl,
    recordedBlob,
    startBroadcast,
    stopBroadcast,
    joinBroadcastRoom,
    createManualOffer,
    applyManualAnswer,
    acceptManualOffer,
    addLiveStepMarker,
    sendChatMessage,
  };
}
