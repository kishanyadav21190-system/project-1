export type AppView = 'library' | 'upload' | 'record' | 'preview' | 'replay' | 'live';

export type TwinStatus = 'Ready' | 'Processing';

export type LiveRole = 'broadcaster' | 'viewer';

export type LiveSourceMode = 'camera' | 'screen' | 'demo';

export interface LiveStepMarker {
  id: string;
  title: string;
  elapsedSeconds: number;
  timestamp: string;
  note: string;
}

export interface LiveChatMessage {
  id: string;
  sender: string;
  role: LiveRole | 'system';
  text: string;
  time: string;
}

export interface BoundingBox {
  id: string;
  label: string;
  x: number; // percentage 0-100
  y: number; // percentage 0-100
  width: number; // percentage 0-100
  height: number; // percentage 0-100
}

export interface TwinStep {
  id: string;
  title: string;
  timestamp: string;
  seconds: number;
  transcript: string;
  boxes: BoundingBox[];
  whyNote?: string;
}

export interface ChatMessage {
  id: string;
  sender: 'user' | 'twin';
  text: string;
}

export interface DigitalTwin {
  id: string;
  videoId?: string;
  publicId?: string;
  thumbnailUrl?: string;
  title: string;
  expert: string;
  category: string;
  status: TwinStatus;
  stepsCount: number;
  duration: string;
  durationSeconds: number;
  verifiedByExpert: boolean;
  about: string;
  tools: string[];
  steps: TwinStep[];
  initialMessages: ChatMessage[];
  videoUrl?: string;
}

export interface UploadDraft {
  videoId?: string;
  recordingSessionId?: string;
  fileName: string;
  fileSizeLabel: string;
  uploadProgress: number;
  isUploading: boolean;
  uploadError?: string;
  twinName: string;
  description: string;
  expert: string;
  category: string;
  videoUrl?: string;
  source: 'upload' | 'record';
  durationLabel: string;
  durationSeconds: number;
}
