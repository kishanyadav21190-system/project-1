import { useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { LibraryView } from './components/LibraryView';
import { LiveStreamView } from './components/LiveStreamView';
import { PreviewView } from './components/PreviewView';
import { RecordView } from './components/RecordView';
import { ReplayView } from './components/ReplayView';
import { TopBar } from './components/TopBar';
import { UploadView } from './components/UploadView';
import {
  DEFAULT_PREVIEW_STEPS,
  INITIAL_TWINS,
  INITIAL_UPLOAD_DRAFT,
} from './data/mockTwins';
import type {
  AppView,
  DigitalTwin,
  LiveStepMarker,
  TwinStep,
  UploadDraft,
} from './types/twin';
import { formatClock, formatFileSize } from './utils/format';

export function App() {
  const [view, setView] = useState<AppView>('library');
  const [twins, setTwins] = useState<DigitalTwin[]>(INITIAL_TWINS);
  const [activeTwinId, setActiveTwinId] = useState<string>(INITIAL_TWINS[0].id);
  const [draft, setDraft] = useState<UploadDraft>(INITIAL_UPLOAD_DRAFT);
  const [previewSteps, setPreviewSteps] = useState<TwinStep[]>(
    DEFAULT_PREVIEW_STEPS
  );
  const [previewTools] = useState<string[]>([
    'Torque wrench',
    'Panel',
    'Fasteners',
    'Fixture',
  ]);

  const activeTwin =
    twins.find((t) => t.id === activeTwinId) ?? twins[0];

  const handleOpenCreate = () => {
    setDraft(INITIAL_UPLOAD_DRAFT);
    setPreviewSteps(DEFAULT_PREVIEW_STEPS);
    setView('upload');
  };

  const handleDropFileFromLibrary = (file: File) => {
    const url = URL.createObjectURL(file);
    const titleBase = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
    setDraft({
      ...INITIAL_UPLOAD_DRAFT,
      fileName: file.name,
      fileSizeLabel: formatFileSize(file.size),
      uploadProgress: 38,
      isUploading: true,
      twinName: titleBase || 'New demonstration',
      videoUrl: url,
      source: 'upload',
    });
    setPreviewSteps(DEFAULT_PREVIEW_STEPS);
    setView('upload');
  };

  const handleSelectUploadFile = (file: File) => {
    const url = URL.createObjectURL(file);
    const titleBase = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
    setDraft((prev) => ({
      ...prev,
      fileName: file.name,
      fileSizeLabel: formatFileSize(file.size),
      uploadProgress: 25,
      isUploading: true,
      twinName: prev.twinName === 'Panel assembly' ? titleBase : prev.twinName,
      videoUrl: url,
      source: 'upload',
    }));
  };

  const handleUseRecording = (recordingInfo: {
    fileName: string;
    durationSeconds: number;
    videoUrl?: string;
  }) => {
    setDraft((prev) => ({
      ...prev,
      fileName: recordingInfo.fileName,
      fileSizeLabel: 'Recorded WebM',
      uploadProgress: 100,
      isUploading: false,
      videoUrl: recordingInfo.videoUrl,
      source: 'record',
      durationSeconds: Math.max(recordingInfo.durationSeconds, 250),
      durationLabel: formatClock(Math.max(recordingInfo.durationSeconds, 250)),
    }));
    setView('preview');
  };

  const handleBuildTwin = () => {
    const newId = `twin-${Date.now()}`;
    const newTwin: DigitalTwin = {
      id: newId,
      title: draft.twinName.trim() || 'Panel assembly',
      expert: draft.expert.trim() || 'R. Sharma',
      category: draft.category,
      status: 'Ready',
      stepsCount: previewSteps.length,
      duration: draft.durationLabel || '4:10',
      durationSeconds: draft.durationSeconds || 250,
      verifiedByExpert: true,
      about:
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

    setTwins((prev) => [newTwin, ...prev]);
    setActiveTwinId(newId);
    setView('replay');
  };

  const handleSaveStreamAsTwin = (payload: {
    title: string;
    expert: string;
    durationSeconds: number;
    steps: LiveStepMarker[];
    videoUrl?: string;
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

    setDraft({
      ...INITIAL_UPLOAD_DRAFT,
      fileName: `${payload.title.toLowerCase().replace(/[^a-z0-9]+/g, '_')}.webm`,
      fileSizeLabel: 'Live WebRTC stream',
      uploadProgress: 100,
      isUploading: false,
      twinName: payload.title,
      expert: payload.expert,
      videoUrl: payload.videoUrl,
      source: 'record',
      durationSeconds: Math.max(payload.durationSeconds, 60),
      durationLabel: formatClock(Math.max(payload.durationSeconds, 60)),
    });
    setPreviewSteps(convertedSteps);
    setView('preview');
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
                onUseRecording={handleUseRecording}
              />
            )}

            {view === 'preview' && (
              <PreviewView
                draft={draft}
                steps={previewSteps}
                tools={previewTools}
                onUpdateSteps={setPreviewSteps}
                onBack={() =>
                  setView(draft.source === 'record' ? 'record' : 'upload')
                }
                onBuildTwin={handleBuildTwin}
              />
            )}

            {view === 'replay' && <ReplayView twin={activeTwin} />}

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
