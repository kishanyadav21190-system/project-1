import { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { LibraryView } from './components/LibraryView';
import { LiveStreamView } from './components/LiveStreamView';
import { PreviewView } from './components/PreviewView';
import { RecordView } from './components/RecordView';
import { ReplayView } from './components/ReplayView';
import { TopBar } from './components/TopBar';
import { TryItYourselfView } from './components/TryItYourselfView';
import { UploadView } from './components/UploadView';
import {
  DEFAULT_PREVIEW_STEPS,
  INITIAL_TWINS,
  INITIAL_UPLOAD_DRAFT,
} from './data/mockTwins';
import {
  completeVideoUpload,
  deleteVideo,
  getVideoById,
  initVideoUpload,
  listVideos,
  triggerVideoAnalysis,
  updateVideoMetadata,
} from './services/api';
import { uploadVideoToCloudinary } from './services/cloudinaryUpload';
import type {
  AppView,
  DigitalTwin,
  LiveStepMarker,
  TwinStep,
  UploadDraft,
} from './types/twin';
import { formatClock, formatFileSize } from './utils/format';
import { mapVideoDtoToDigitalTwin } from './utils/mappers';

export function App() {
  const [view, setView] = useState<AppView>('library');
  const [twins, setTwins] = useState<DigitalTwin[]>(INITIAL_TWINS);
  const [activeTwinId, setActiveTwinId] = useState<string>(INITIAL_TWINS[0].id);
  const [draft, setDraft] = useState<UploadDraft>(INITIAL_UPLOAD_DRAFT);
  const [previewSteps, setPreviewSteps] = useState<TwinStep[]>(
    DEFAULT_PREVIEW_STEPS
  );
  const [previewTools, setPreviewTools] = useState<string[]>([
    'Torque wrench',
    'Panel',
    'Fasteners',
    'Fixture',
  ]);

  const activeTwin =
    twins.find((t) => t.id === activeTwinId) ?? twins[0];

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const backendVideos = await listVideos();
        if (cancelled) return;
        const mapped = backendVideos
          .filter((v) => v.status === 'READY' || v.status === 'PROCESSING')
          .map(mapVideoDtoToDigitalTwin);
        if (mapped.length > 0) {
          setTwins([...mapped, ...INITIAL_TWINS]);
          setActiveTwinId(mapped[0].id);
        }
      } catch {
        // Keep local showcase twins if backend is not yet reachable
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Poll backend whenever any uploaded video or active draft is awaiting AI instructions
  const queuedVideoIdsKey = [
    ...(draft.videoId && draft.aiStatus === 'QUEUED' ? [draft.videoId] : []),
    ...twins
      .filter((t) => t.videoId && t.aiStatus === 'QUEUED')
      .map((t) => t.videoId!),
  ]
    .filter((id, idx, arr) => arr.indexOf(id) === idx)
    .join(',');

  useEffect(() => {
    if (!queuedVideoIdsKey) return;
    const ids = queuedVideoIdsKey.split(',').filter(Boolean);

    const interval = window.setInterval(() => {
      void (async () => {
        for (const id of ids) {
          try {
            const latest = await getVideoById(id);
            const mapped = mapVideoDtoToDigitalTwin(latest);

            setTwins((prev) =>
              prev.map((t) => (t.id === mapped.id ? mapped : t))
            );

            if (draft.videoId === latest.id) {
              setDraft((prev) => ({
                ...prev,
                aiStatus: latest.aiStatus,
                aiMetadata: latest.aiMetadata ?? undefined,
                description:
                  prev.description.trim() ||
                  latest.aiMetadata?.summary?.trim() ||
                  prev.description,
              }));
              if (
                latest.aiStatus === 'COMPLETED' &&
                Array.isArray(latest.steps) &&
                latest.steps.length > 0
              ) {
                setPreviewSteps(latest.steps as TwinStep[]);
                if (Array.isArray(latest.tools) && latest.tools.length > 0) {
                  setPreviewTools(latest.tools as string[]);
                }
              }
            }
          } catch {
            // Ignore transient polling errors
          }
        }
      })();
    }, 2500);

    return () => window.clearInterval(interval);
  }, [queuedVideoIdsKey, draft.videoId]);

  const handleRetryAnalysis = useCallback(async (videoId: string) => {
    const queued = await triggerVideoAnalysis(videoId);
    const mapped = mapVideoDtoToDigitalTwin(queued);
    setTwins((prev) => prev.map((t) => (t.id === mapped.id ? mapped : t)));
    if (draft.videoId === videoId) {
      setDraft((prev) => ({
        ...prev,
        aiStatus: queued.aiStatus,
        aiMetadata: queued.aiMetadata ?? undefined,
      }));
    }
  }, [draft.videoId]);

  const handleLibrarySearch = useCallback(async (search: string, category: string) => {
    try {
      const backendVideos = await listVideos({ search, category });
      const mapped = backendVideos
        .filter((v) => v.status === 'READY' || v.status === 'PROCESSING')
        .map(mapVideoDtoToDigitalTwin);
      setTwins([...mapped, ...INITIAL_TWINS]);
    } catch {
      // Fall back to local client-side filtering of loaded twins when backend is offline
    }
  }, []);

  const runCloudinaryUploadPipeline = async (params: {
    blob: Blob;
    fileName: string;
    title: string;
    description?: string;
    expert: string;
    category: string;
    source: 'upload' | 'record';
    recordingSessionId?: string;
    durationSeconds?: number;
    steps?: TwinStep[];
    tools?: string[];
  }) => {
    try {
      const { video, uploadParams } = await initVideoUpload({
        title: params.title,
        description: params.description?.trim() || undefined,
        expertName: params.expert,
        category: params.category,
        fileName: params.fileName,
        fileSize: params.blob.size,
        mimeType: params.blob.type || undefined,
        source: params.source,
        recordingSessionId: params.recordingSessionId,
        ...(params.steps ? { steps: params.steps } : {}),
        ...(params.tools ? { tools: params.tools } : {}),
      });

      setDraft((prev) => ({
        ...prev,
        videoId: video.id,
        uploadProgress: 5,
        isUploading: true,
        uploadError: undefined,
      }));

      await uploadVideoToCloudinary(
        params.blob,
        params.fileName,
        uploadParams,
        (percent) => {
          setDraft((prev) => ({
            ...prev,
            uploadProgress: Math.max(5, percent),
            isUploading: true,
          }));
        }
      );

      const completed = await completeVideoUpload({
        videoId: video.id,
        publicId: uploadParams.fullPublicId,
        title: params.title,
        description: params.description?.trim() || undefined,
        expertName: params.expert,
        category: params.category,
        duration: params.durationSeconds,
        ...(params.steps ? { steps: params.steps } : {}),
        ...(params.tools ? { tools: params.tools } : {}),
      });

      const resolvedDuration = Math.max(
        Math.round(completed.duration ?? params.durationSeconds ?? 60),
        12
      );

      setDraft((prev) => ({
        ...prev,
        videoId: completed.id,
        videoUrl: completed.playbackUrl ?? completed.secureUrl ?? prev.videoUrl,
        uploadProgress: 100,
        isUploading: false,
        uploadError: undefined,
        aiStatus: completed.aiStatus,
        aiMetadata: completed.aiMetadata ?? undefined,
        durationSeconds: resolvedDuration,
        durationLabel: formatClock(resolvedDuration),
      }));

      const mappedTwin = mapVideoDtoToDigitalTwin(completed);
      setTwins((prev) => [
        mappedTwin,
        ...prev.filter((t) => t.id !== mappedTwin.id),
      ]);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Video upload failed';
      setDraft((prev) => ({
        ...prev,
        isUploading: false,
        uploadError: message,
      }));
    }
  };

  const handleOpenCreate = () => {
    setDraft(INITIAL_UPLOAD_DRAFT);
    setPreviewSteps([]);
    setPreviewTools([]);
    setView('upload');
  };

  const handleDropFileFromLibrary = (file: File) => {
    const url = URL.createObjectURL(file);
    const titleBase = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
    const title = titleBase || 'New demonstration';
    setDraft({
      ...INITIAL_UPLOAD_DRAFT,
      fileName: file.name,
      fileSizeLabel: formatFileSize(file.size),
      uploadProgress: 2,
      isUploading: true,
      uploadError: undefined,
      twinName: title,
      videoUrl: url,
      source: 'upload',
    });
    setPreviewSteps([]);
    setPreviewTools([]);
    setView('upload');

    void runCloudinaryUploadPipeline({
      blob: file,
      fileName: file.name,
      title,
      expert: INITIAL_UPLOAD_DRAFT.expert,
      category: INITIAL_UPLOAD_DRAFT.category,
      source: 'upload',
    });
  };

  const handleSelectUploadFile = (file: File) => {
    const url = URL.createObjectURL(file);
    const titleBase = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
    const nextTitle =
      draft.twinName === 'Panel assembly' ? titleBase || draft.twinName : draft.twinName;

    setDraft((prev) => ({
      ...prev,
      videoId: undefined,
      fileName: file.name,
      fileSizeLabel: formatFileSize(file.size),
      uploadProgress: 2,
      isUploading: true,
      uploadError: undefined,
      twinName: nextTitle,
      videoUrl: url,
      source: 'upload',
    }));
    setPreviewSteps([]);
    setPreviewTools([]);

    void runCloudinaryUploadPipeline({
      blob: file,
      fileName: file.name,
      title: nextTitle,
      description: draft.description,
      expert: draft.expert,
      category: draft.category,
      source: 'upload',
    });
  };

  const handleUseRecording = (recordingInfo: {
    title: string;
    description: string;
    expert: string;
    category: string;
    fileName: string;
    durationSeconds: number;
    videoUrl?: string;
    blob?: Blob;
    recordingSessionId?: string;
  }) => {
    const resolvedDuration = Math.max(recordingInfo.durationSeconds, 12);
    setDraft((prev) => ({
      ...prev,
      videoId: undefined,
      recordingSessionId: recordingInfo.recordingSessionId,
      twinName: recordingInfo.title,
      description: recordingInfo.description,
      expert: recordingInfo.expert,
      category: recordingInfo.category,
      fileName: recordingInfo.fileName,
      fileSizeLabel: recordingInfo.blob
        ? formatFileSize(recordingInfo.blob.size)
        : 'Recorded WebM',
      uploadProgress: recordingInfo.blob ? 2 : 100,
      isUploading: Boolean(recordingInfo.blob),
      uploadError: undefined,
      videoUrl: recordingInfo.videoUrl,
      source: 'record',
      durationSeconds: Math.max(resolvedDuration, 60),
      durationLabel: formatClock(Math.max(resolvedDuration, 60)),
    }));
    if (recordingInfo.blob) {
      setPreviewSteps([]);
      setPreviewTools([]);
    }
    setView('preview');

    if (recordingInfo.blob) {
      void runCloudinaryUploadPipeline({
        blob: recordingInfo.blob,
        fileName: recordingInfo.fileName,
        title: recordingInfo.title,
        description: recordingInfo.description,
        expert: recordingInfo.expert,
        category: recordingInfo.category,
        source: 'record',
        recordingSessionId: recordingInfo.recordingSessionId,
        durationSeconds: recordingInfo.durationSeconds,
      });
    }
  };

  const handleBuildTwin = async () => {
    const title = draft.twinName.trim() || 'Panel assembly';
    const description = draft.description.trim();
    const expert = draft.expert.trim() || 'R. Sharma';

    if (draft.videoId) {
      try {
        const updated = await updateVideoMetadata(draft.videoId, {
          title,
          description: description || undefined,
          expertName: expert,
          category: draft.category,
          ...(previewSteps.length > 0 ? { steps: previewSteps } : {}),
          ...(previewTools.length > 0 ? { tools: previewTools } : {}),
        });
        const mapped = mapVideoDtoToDigitalTwin(updated);
        setTwins((prev) => [mapped, ...prev.filter((t) => t.id !== mapped.id)]);
        setActiveTwinId(mapped.id);
        setView('replay');
        return;
      } catch {
        // Fall through to local twin update if backend metadata patch fails
      }
    }

    const newId = draft.videoId ?? `twin-${Date.now()}`;
    const newTwin: DigitalTwin = {
      id: newId,
      videoId: draft.videoId,
      title,
      expert,
      category: draft.category,
      status: 'Ready',
      stepsCount: previewSteps.length,
      duration: draft.durationLabel || '4:10',
      durationSeconds: draft.durationSeconds || 250,
      verifiedByExpert: true,
      about:
        description ||
        'Learned from one expert demonstration. Follow the steps, ask why, or run a what-if.',
      tools: previewTools,
      steps: previewSteps,
      videoUrl: draft.videoUrl,
      initialMessages: [
        {
          id: `m-${Date.now()}`,
          sender: 'user',
          text: 'Why torque before the alignment check?',
        },
        {
          id: `m-${Date.now() + 1}`,
          sender: 'twin',
          text: 'Torque seats the panel first; the alignment check afterwards catches any shift.',
        },
      ],
    };

    setTwins((prev) => [newTwin, ...prev.filter((t) => t.id !== newId)]);
    setActiveTwinId(newId);
    setView('replay');
  };

  const handleDeleteTwin = async (twin: DigitalTwin) => {
    if (!twin.videoId) return;
    await deleteVideo(twin.videoId);
    setTwins((prev) => {
      const next = prev.filter((t) => t.id !== twin.id);
      if (next[0]) setActiveTwinId(next[0].id);
      return next;
    });
    setView('library');
  };

  const handleSaveStreamAsTwin = (payload: {
    title: string;
    description: string;
    expert: string;
    category: string;
    durationSeconds: number;
    steps: LiveStepMarker[];
    videoUrl?: string;
    blob?: Blob;
  }) => {
    const convertedSteps: TwinStep[] =
      payload.steps.length > 0
        ? payload.steps.map((s, idx) => ({
            id: s.id,
            title: s.title,
            timestamp: s.timestamp,
            seconds: s.elapsedSeconds,
            transcript: `“Live narration captured at ${s.timestamp}: ${s.title}.”`,
            boxes:
              DEFAULT_PREVIEW_STEPS[idx % DEFAULT_PREVIEW_STEPS.length]?.boxes ??
              [],
            whyNote: s.note,
          }))
        : DEFAULT_PREVIEW_STEPS;

    const fileName = `${payload.title.toLowerCase().replace(/[^a-z0-9]+/g, '_')}.webm`;

    setDraft({
      ...INITIAL_UPLOAD_DRAFT,
      videoId: undefined,
      fileName,
      fileSizeLabel: payload.blob
        ? formatFileSize(payload.blob.size)
        : 'Live WebRTC stream',
      uploadProgress: payload.blob ? 2 : 100,
      isUploading: Boolean(payload.blob),
      uploadError: undefined,
      twinName: payload.title,
      description: payload.description,
      expert: payload.expert,
      category: payload.category,
      videoUrl: payload.videoUrl,
      source: 'record',
      durationSeconds: Math.max(payload.durationSeconds, 60),
      durationLabel: formatClock(Math.max(payload.durationSeconds, 60)),
    });
    setPreviewSteps(convertedSteps);
    setView('preview');

    if (payload.blob) {
      void runCloudinaryUploadPipeline({
        blob: payload.blob,
        fileName,
        title: payload.title,
        description: payload.description,
        expert: payload.expert,
        category: payload.category,
        source: 'record',
        durationSeconds: payload.durationSeconds,
        steps: convertedSteps,
      });
    }
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className="app-shell">
        <TopBar
          currentView={view}
          onNavigateLibrary={() => setView('library')}
          onCreateClick={handleOpenCreate}
          onOpenLive={() => setView('live')}
        />

        <AnimatePresence mode="wait">
          <motion.div
            key={view === 'replay' ? `replay-${activeTwin.id}` : view}
            initial={{ opacity: 0, y: 14, filter: 'blur(4px)' }}
            animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
            exit={{ opacity: 0, y: -10, filter: 'blur(4px)' }}
            transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
          >
            {view === 'library' && (
              <LibraryView
                twins={twins}
                onSelectTwin={(twin) => {
                  setActiveTwinId(twin.id);
                  setView('replay');
                }}
                onOpenUpload={handleOpenCreate}
                onOpenRecord={() => setView('record')}
                onOpenLive={() => setView('live')}
                onDropVideoFile={handleDropFileFromLibrary}
                onSearchChange={handleLibrarySearch}
              />
            )}

            {view === 'upload' && (
              <UploadView
                draft={draft}
                onChangeDraft={(patch) => setDraft((prev) => ({ ...prev, ...patch }))}
                onSelectFile={handleSelectUploadFile}
                onOpenRecord={() => setView('record')}
                onContinueToPreview={() => setView('preview')}
              />
            )}

            {view === 'record' && (
              <RecordView
                defaultTwinName={draft.twinName}
                defaultExpert={draft.expert}
                defaultCategory={draft.category}
                defaultDescription={draft.description}
                onUseRecording={handleUseRecording}
              />
            )}

            {view === 'preview' && (
              <PreviewView
                draft={draft}
                steps={previewSteps}
                tools={previewTools}
                onChangeDraft={(patch) => setDraft((prev) => ({ ...prev, ...patch }))}
                onUpdateSteps={setPreviewSteps}
                onBack={() =>
                  setView(draft.source === 'record' ? 'record' : 'upload')
                }
                onBuildTwin={handleBuildTwin}
                onRetryAnalysis={
                  draft.videoId
                    ? () => void handleRetryAnalysis(draft.videoId!)
                    : undefined
                }
              />
            )}

            {view === 'replay' && (
              <ReplayView
                twin={activeTwin}
                onDeleteTwin={handleDeleteTwin}
                onRetryAnalysis={handleRetryAnalysis}
                onTryItYourself={() => setView('practice')}
              />
            )}

            {view === 'practice' && (
              <TryItYourselfView
                twin={activeTwin}
                onBackToReplay={() => setView('replay')}
              />
            )}

            {view === 'live' && (
              <LiveStreamView onSaveStreamAsTwin={handleSaveStreamAsTwin} />
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}

export default App;
