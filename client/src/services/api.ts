export interface ApiResponse<T> {
  success: boolean;
  message: string;
  data: T;
  meta?: Record<string, unknown>;
  error?: {
    code: string;
    details?: unknown;
  };
}

export interface SignedUploadParamsDto {
  cloudName: string;
  apiKey: string;
  timestamp: number;
  signature: string;
  folder: string;
  publicId: string;
  fullPublicId: string;
  uploadUrl: string;
  resourceType: 'video';
  allowedFormats: string[];
  maxFileSizeBytes: number;
  maxDurationSeconds: number;
  chunkSizeBytes: number;
}

export interface VideoDto {
  id: string;
  title: string;
  description: string | null;
  expertName: string;
  category: string;
  publicId: string;
  secureUrl: string | null;
  playbackUrl: string | null;
  thumbnailUrl: string | null;
  duration: number | null;
  format: string | null;
  fileSize: number | null;
  status: 'PENDING' | 'UPLOADING' | 'PROCESSING' | 'READY' | 'FAILED';
  source: 'UPLOAD' | 'RECORD';
  steps: unknown;
  tools: unknown;
  aiStatus: string;
  aiMetadata: unknown;
  uploadedBy: string;
  recordingSessionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RecordingSessionDto {
  id: string;
  userId: string;
  title: string;
  description: string | null;
  status: 'RECORDING' | 'UPLOADING' | 'COMPLETED' | 'CANCELLED';
  startedAt: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(message: string, status: number, code = 'API_ERROR') {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
  }
}

const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL?.replace(/\/+$/, '') ||
  'http://localhost:4000/api';

const TOKEN_STORAGE_KEY = 'skilltwin_auth_token';
let authBootstrapPromise: Promise<string> | null = null;

export function getStoredAuthToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredAuthToken(token: string | null): void {
  try {
    if (token) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

export async function ensureAuthToken(): Promise<string> {
  const existing = getStoredAuthToken();
  if (existing) return existing;

  if (!authBootstrapPromise) {
    authBootstrapPromise = (async () => {
      const response = await fetch(`${API_BASE_URL}/auth/demo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const json = (await response.json()) as ApiResponse<{ token: string }>;
      if (!response.ok || !json.success || !json.data?.token) {
        throw new ApiClientError(
          json.message || 'Failed to initialize session',
          response.status,
          json.error?.code
        );
      }
      setStoredAuthToken(json.data.token);
      return json.data.token;
    })().finally(() => {
      authBootstrapPromise = null;
    });
  }

  return authBootstrapPromise;
}

async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
  retryOnUnauthorized = true
): Promise<T> {
  const token = await ensureAuthToken();

  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('Authorization', `Bearer ${token}`);

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers,
  });

  if (response.status === 401 && retryOnUnauthorized) {
    setStoredAuthToken(null);
    await ensureAuthToken();
    return apiRequest<T>(path, options, false);
  }

  const json = (await response.json()) as ApiResponse<T>;
  if (!response.ok || !json.success) {
    throw new ApiClientError(
      json.message || 'Request failed',
      response.status,
      json.error?.code
    );
  }

  return json.data;
}

export async function listVideos(params?: {
  search?: string;
  category?: string;
  status?: string;
}): Promise<VideoDto[]> {
  const qs = new URLSearchParams();
  if (params?.search?.trim()) qs.set('search', params.search.trim());
  if (params?.category?.trim()) qs.set('category', params.category.trim());
  if (params?.status?.trim()) qs.set('status', params.status.trim());
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  const data = await apiRequest<{ videos: VideoDto[] }>(`/videos${suffix}`);
  return data.videos;
}

export async function getVideoById(videoId: string): Promise<VideoDto> {
  const data = await apiRequest<{ video: VideoDto }>(`/videos/${videoId}`);
  return data.video;
}

export async function initVideoUpload(payload: {
  title: string;
  description?: string;
  expertName?: string;
  category?: string;
  fileName: string;
  fileSize: number;
  mimeType?: string;
  source?: 'upload' | 'record';
  recordingSessionId?: string;
  steps?: unknown[];
  tools?: string[];
}): Promise<{ video: VideoDto; uploadParams: SignedUploadParamsDto }> {
  return apiRequest<{ video: VideoDto; uploadParams: SignedUploadParamsDto }>(
    '/videos/upload/init',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}

export async function completeVideoUpload(payload: {
  videoId: string;
  publicId?: string;
  title?: string;
  description?: string;
  expertName?: string;
  category?: string;
  duration?: number;
  steps?: unknown[];
  tools?: string[];
}): Promise<VideoDto> {
  const data = await apiRequest<{ video: VideoDto }>('/videos/upload/complete', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return data.video;
}

export async function updateVideoMetadata(
  videoId: string,
  payload: {
    title?: string;
    description?: string;
    expertName?: string;
    category?: string;
    steps?: unknown[];
    tools?: string[];
  }
): Promise<VideoDto> {
  const data = await apiRequest<{ video: VideoDto }>(`/videos/${videoId}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
  return data.video;
}

export async function deleteVideo(videoId: string): Promise<void> {
  await apiRequest(`/videos/${videoId}`, {
    method: 'DELETE',
  });
}

export async function startRecordingSession(payload: {
  title: string;
  description?: string;
}): Promise<RecordingSessionDto> {
  const data = await apiRequest<{ session: RecordingSessionDto }>(
    '/recordings/start',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
  return data.session;
}

export async function cancelRecordingSession(
  sessionId: string
): Promise<RecordingSessionDto> {
  const data = await apiRequest<{ session: RecordingSessionDto }>(
    `/recordings/${sessionId}/cancel`,
    {
      method: 'POST',
    }
  );
  return data.session;
}

export async function completeRecordingSession(
  sessionId: string
): Promise<RecordingSessionDto> {
  const data = await apiRequest<{ session: RecordingSessionDto }>(
    `/recordings/${sessionId}/complete`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    }
  );
  return data.session;
}
