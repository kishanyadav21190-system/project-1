export type AppView = 'library' | 'upload' | 'record' | 'preview' | 'replay' | 'live' | 'practice';

export type TwinStatus = 'Ready' | 'Processing';

export type AiProcessingStatus = 'NOT_STARTED' | 'QUEUED' | 'COMPLETED' | 'FAILED';

export interface AiMetadata {
  skillVideoId?: string;
  language?: string;
  summary?: string;
  suggestedQuestions?: string[];
  transcript?: string;
  chunkCount?: number;
  error?: string;
}

export interface ChatCitation {
  start: number;
  end: number;
  timestamp: string;
  text: string;
}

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
  stepNumber?: number;
  title: string;
  timestamp: string;
  seconds: number;
  endSeconds?: number;
  expectedAction?: string;
  toolsRequired?: string[];
  expectedPostureOrHandCue?: string;
  commonMistakes?: string[];
  verificationCriteria?: string;
  transcript: string;
  boxes: BoundingBox[];
  whyNote?: string;
}

export interface PracticeTelemetry {
  handsDetectedCount: number;
  poseVisible: boolean;
  handActivityLevel: 'idle' | 'steady' | 'active_manipulation';
  bimanualCoordination: boolean;
  workspaceZone: 'centered' | 'left' | 'right' | 'out_of_frame';
  dwellSeconds: number;
}

export interface PracticeStepEvaluation {
  stepCompleted: boolean;
  status: 'PENDING' | 'NEEDS_CORRECTION' | 'COMPLETED';
  confidence: number;
  matchedCriteria: string;
  detectedMistake: string | null;
  instructionFeedback: string;
  voicePrompt: string;
  usedVlm: boolean;
  provider?: string;
  latencySeconds: number;
}

export interface ChatMessage {
  id: string;
  sender: 'user' | 'twin';
  text: string;
  citations?: ChatCitation[];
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
  aiStatus?: AiProcessingStatus;
  aiMetadata?: AiMetadata;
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
  aiStatus?: AiProcessingStatus;
  aiMetadata?: AiMetadata;
  twinName: string;
  description: string;
  expert: string;
  category: string;
  videoUrl?: string;
  source: 'upload' | 'record';
  durationLabel: string;
  durationSeconds: number;
}
