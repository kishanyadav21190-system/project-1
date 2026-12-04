import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { Check, CloudUpload, FileVideo, Video, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { CATEGORIES } from '../data/mockTwins';
import type { UploadDraft } from '../types/twin';
import { formatFileSize, isValidVideoFile } from '../utils/format';
import { Stepper } from './Stepper';

interface UploadViewProps {
  draft: UploadDraft;
  onChangeDraft: (patch: Partial<UploadDraft>) => void;
  onSelectFile: (file: File) => void;
  onOpenRecord: () => void;
  onContinueToPreview: () => void;
}

const TIPS = [
  {
    title: 'Clear camera view',
    desc: 'Keep the hands and tools in frame.',
  },
  {
    title: 'Good lighting',
    desc: 'Avoid shadows over the work area.',
  },
  {
    title: 'Narrate as you go',
    desc: 'Speech helps the twin learn the why.',
  },
];

export function UploadView({
  draft,
  onChangeDraft,
  onSelectFile,
  onOpenRecord,
  onContinueToPreview,
}: UploadViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [hasFile, setHasFile] = useState(Boolean(draft.fileName));

  useEffect(() => {
    setHasFile(Boolean(draft.fileName));
  }, [draft.fileName]);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file && isValidVideoFile(file)) {
      onSelectFile(file);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file && isValidVideoFile(file)) {
      onSelectFile(file);
    }
  };

  const handleRemoveFile = () => {
    setHasFile(false);
    onChangeDraft({
      fileName: '',
      fileSizeLabel: '',
      uploadProgress: 0,
      isUploading: false,
      videoUrl: undefined,
    });
  };

  return (
    <main className="app-container">
      <div className="page-header">
        <div>
          <h1 className="page-title">Create a new Digital Twin</h1>
          <p className="page-subtitle">
            Upload one expert demonstration. SkillTwin does the rest.
          </p>
        </div>
        <Stepper activeStep={1} step1Label="Upload video" />
      </div>

      <div className="two-col-layout">
        {/* Left column: dropzone + progress card */}
        <div>
          <motion.div
            className={`upload-dropzone-lg ${isDragOver ? 'drag-over' : ''}`}
            animate={{ scale: isDragOver ? 1.015 : 1 }}
            transition={{ type: 'spring', stiffness: 360, damping: 24 }}
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragOver(true);
            }}
            onDragLeave={() => setIsDragOver(false)}
            onDrop={handleDrop}
          >
            <motion.div
              className="red-icon-circle lg"
              animate={{ y: isDragOver ? -5 : [0, -3, 0] }}
              transition={
                isDragOver
                  ? { type: 'spring', stiffness: 400, damping: 20 }
                  : { duration: 3, repeat: Infinity, ease: 'easeInOut' }
              }
            >
              <CloudUpload size={30} strokeWidth={2.2} />
            </motion.div>

            <p className="dropzone-title">Drag &amp; drop your demo video here</p>
            <p className="dropzone-sub">
              MP4, MOV or WebM · video with audio · up to 2 GB
            </p>

            <div className="dropzone-actions">
              <motion.button
                type="button"
                className="btn-white"
                whileHover={{ scale: 1.04 }}
                whileTap={{ scale: 0.96 }}
                onClick={() => fileInputRef.current?.click()}
              >
                Browse files
              </motion.button>
              <span className="upload-or">or</span>
              <motion.button
                type="button"
                className="btn-blue-outline"
                whileHover={{ scale: 1.04 }}
                whileTap={{ scale: 0.96 }}
                onClick={onOpenRecord}
              >
                <Video size={16} />
                Record a video
              </motion.button>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept="video/mp4,video/quicktime,video/webm,video/*"
              style={{ display: 'none' }}
              onChange={handleFileChange}
            />
          </motion.div>

          <AnimatePresence>
            {hasFile && (
              <motion.div
                key="upload-progress"
                className="upload-progress-card"
                initial={{ opacity: 0, y: 12, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -8, scale: 0.97 }}
                transition={{ type: 'spring', stiffness: 360, damping: 26 }}
              >
                <div className="upload-file-row">
                  <div className="upload-file-left">
                    <span className="file-red-badge">
                      <FileVideo size={20} />
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <div className="upload-file-name">{draft.fileName}</div>
                      <div className="upload-file-meta">
                        {draft.fileSizeLabel || formatFileSize(248 * 1024 * 1024)} ·{' '}
                        {draft.uploadError
                          ? 'upload failed'
                          : draft.uploadProgress >= 100
                            ? 'uploaded 100%'
                            : `uploading ${draft.uploadProgress}%`}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    className="icon-close-btn"
                    aria-label="Remove file"
                    onClick={handleRemoveFile}
                  >
                    <X size={18} />
                  </button>
                </div>

                <div className="progress-track">
                  <motion.div
                    className="progress-fill"
                    initial={{ width: 0 }}
                    animate={{ width: `${draft.uploadProgress}%` }}
                    transition={{ type: 'spring', stiffness: 180, damping: 24 }}
                  />
                </div>
                {draft.uploadError && (
                  <p
                    style={{
                      margin: '10px 0 0',
                      fontSize: 12.5,
                      color: '#f87171',
                    }}
                  >
                    {draft.uploadError}
                  </p>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Right column: Twin details */}
        <aside className="panel-card">
          <h2 className="panel-card-title">Twin details</h2>

          <div className="field-group">
            <label className="field-label" htmlFor="twin-name-input">
              Twin name
            </label>
            <input
              id="twin-name-input"
              type="text"
              className="dark-input"
              value={draft.twinName}
              placeholder="e.g. Panel assembly"
              onChange={(e) => onChangeDraft({ twinName: e.target.value })}
            />
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="twin-expert-input">
              Expert
            </label>
            <input
              id="twin-expert-input"
              type="text"
              className="dark-input"
              value={draft.expert}
              placeholder="e.g. R. Sharma"
              onChange={(e) => onChangeDraft({ expert: e.target.value })}
            />
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="twin-category-select">
              Category
            </label>
            <select
              id="twin-category-select"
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

          <div className="field-group" style={{ marginBottom: 22 }}>
            <label className="field-label" htmlFor="twin-desc-input">
              Video info / description
            </label>
            <textarea
              id="twin-desc-input"
              className="dark-input"
              rows={3}
              style={{ resize: 'vertical', minHeight: 74 }}
              value={draft.description}
              placeholder="Add notes, safety checks, or context about this video…"
              onChange={(e) => onChangeDraft({ description: e.target.value })}
            />
          </div>

          <button
            type="button"
            className="btn-white"
            style={{ width: '100%', padding: '12px 20px' }}
            disabled={!draft.twinName.trim() || (Boolean(draft.videoUrl) && draft.isUploading)}
            onClick={onContinueToPreview}
          >
            {Boolean(draft.videoUrl) && draft.isUploading
              ? `Uploading (${draft.uploadProgress}%)…`
              : 'Continue to preview'}
          </button>
        </aside>
      </div>

      {/* Bottom 3 tips */}
      <section className="tips-row-3">
        {TIPS.map((tip, idx) => (
          <motion.div
            key={tip.title}
            className="tip-card"
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{
              delay: 0.08 + idx * 0.07,
              type: 'spring',
              stiffness: 340,
              damping: 26,
            }}
            whileHover={{ y: -2, borderColor: '#3a3a44' }}
          >
            <span className="red-check-circle">
              <Check size={15} strokeWidth={2.7} />
            </span>
            <div>
              <div className="tip-title">{tip.title}</div>
              <div className="tip-desc">{tip.desc}</div>
            </div>
          </motion.div>
        ))}
      </section>
    </main>
  );
}
