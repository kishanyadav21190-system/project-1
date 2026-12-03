import { useEffect, useState, type DragEvent } from 'react';
import { CloudUpload, Play, Radio, Video } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { DigitalTwin } from '../types/twin';
import { isValidVideoFile } from '../utils/format';

interface LibraryViewProps {
  twins: DigitalTwin[];
  onSelectTwin: (twin: DigitalTwin) => void;
  onOpenUpload: () => void;
  onOpenRecord: () => void;
  onOpenLive: () => void;
  onDropVideoFile: (file: File) => void;
}

export function LibraryView({
  twins,
  onSelectTwin,
  onOpenUpload,
  onOpenRecord,
  onOpenLive,
  onDropVideoFile,
}: LibraryViewProps) {
  const [isDragOver, setIsDragOver] = useState(false);
  const [livePeerInfo, setLivePeerInfo] = useState<{
    title: string;
    expert: string;
    roomId: string;
  } | null>(null);

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const bc = new BroadcastChannel('skilltwin-p2p-live-v1');
    bc.onmessage = (ev: MessageEvent<{ type: string; title?: string; expert?: string; roomId?: string }>) => {
      if (ev.data.type === 'announce' && ev.data.roomId) {
        setLivePeerInfo({
          title: ev.data.title ?? 'Live expert demo',
          expert: ev.data.expert ?? 'Expert',
          roomId: ev.data.roomId,
        });
      } else if (ev.data.type === 'bye') {
        setLivePeerInfo(null);
      }
    };
    return () => bc.close();
  }, []);

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(true);
  };

  const handleDragLeave = () => {
    setIsDragOver(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file && isValidVideoFile(file)) {
      onDropVideoFile(file);
    } else if (file) {
      onOpenUpload();
    }
  };

  return (
    <main className="app-container">
      <AnimatePresence>
        {livePeerInfo && (
          <motion.div
            key="live-banner"
            className="live-banner-alert"
            initial={{ opacity: 0, y: -14, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -12, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 360, damping: 26 }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className="rec-dot pulsing" />
              <span style={{ fontSize: 14, fontWeight: 500 }}>
                <strong>Live now:</strong> {livePeerInfo.title} ·{' '}
                {livePeerInfo.expert}
              </span>
            </div>
            <motion.button
              type="button"
              className="btn-white"
              style={{ padding: '7px 14px', fontSize: 13 }}
              whileHover={{ scale: 1.04 }}
              whileTap={{ scale: 0.96 }}
              onClick={onOpenLive}
            >
              <Radio size={14} />
              Join Live Stream
            </motion.button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Hero section */}
      <section className="library-hero">
        <motion.div
          initial={{ opacity: 0, x: -18 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
        >
          <p className="hero-eyebrow">DIGITAL TWIN LIBRARY</p>
          <h1 className="hero-heading">
            Expert know-how,
            <br />
            ready to replay.
          </h1>
        </motion.div>

        <motion.div
          className={`hero-dropzone ${isDragOver ? 'drag-over' : ''}`}
          initial={{ opacity: 0, y: 16, scale: 0.98 }}
          animate={{
            opacity: 1,
            y: 0,
            scale: isDragOver ? 1.02 : 1,
          }}
          transition={{ type: 'spring', stiffness: 300, damping: 26 }}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <motion.div
            className="red-icon-circle"
            animate={{ y: isDragOver ? -4 : [0, -3, 0] }}
            transition={
              isDragOver
                ? { type: 'spring', stiffness: 400, damping: 20 }
                : { duration: 3.2, repeat: Infinity, ease: 'easeInOut' }
            }
          >
            <CloudUpload size={24} strokeWidth={2.2} />
          </motion.div>
          <p className="dropzone-title">Drop a demo video to create a twin</p>
          <p className="dropzone-sub">MP4, MOV or WebM with audio</p>

          <div className="dropzone-actions">
            <motion.button
              type="button"
              className="btn-white"
              whileHover={{ scale: 1.04 }}
              whileTap={{ scale: 0.96 }}
              onClick={onOpenUpload}
            >
              Upload video
            </motion.button>
            <motion.button
              type="button"
              className="btn-blue-outline"
              whileHover={{ scale: 1.04 }}
              whileTap={{ scale: 0.96 }}
              onClick={onOpenRecord}
            >
              <Video size={16} />
              Record video
            </motion.button>
          </div>
        </motion.div>
      </section>

      {/* Digital Twins grid */}
      <section>
        <h2 className="section-heading">Your Digital Twins</h2>
        <div className="twins-grid">
          {twins.map((twin, cardIdx) => {
            const segmentCount = Math.min(Math.max(twin.stepsCount, 4), 20);
            const isProcessing = twin.status === 'Processing';

            return (
              <motion.div
                key={twin.id}
                role="button"
                tabIndex={0}
                className="twin-card"
                initial={{ opacity: 0, y: 20, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{
                  delay: Math.min(cardIdx * 0.055, 0.35),
                  type: 'spring',
                  stiffness: 320,
                  damping: 26,
                }}
                whileHover={{ y: -4, scale: 1.014 }}
                whileTap={{ scale: 0.985 }}
                onClick={() => onSelectTwin(twin)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectTwin(twin);
                  }
                }}
              >
                <div className="twin-thumb">
                  <span
                    className={`status-badge ${
                      isProcessing ? 'processing' : 'ready'
                    }`}
                  >
                    {twin.status}
                  </span>

                  <motion.span
                    className="play-circle-btn"
                    aria-hidden="true"
                    whileHover={{ scale: 1.12 }}
                    transition={{ type: 'spring', stiffness: 450, damping: 20 }}
                  >
                    <Play size={20} fill="#ffffff" style={{ marginLeft: 2 }} />
                  </motion.span>

                  <div className="thumb-segments" aria-hidden="true">
                    {Array.from({ length: segmentCount }).map((_, idx) => (
                      <motion.span
                        key={idx}
                        className={`thumb-segment ${
                          isProcessing && idx >= Math.ceil(segmentCount * 0.6)
                            ? 'dim'
                            : ''
                        }`}
                        initial={{ scaleX: 0 }}
                        animate={{ scaleX: 1 }}
                        transition={{
                          delay: Math.min(cardIdx * 0.05, 0.25) + idx * 0.02,
                          duration: 0.25,
                        }}
                        style={{ transformOrigin: 'left center' }}
                      />
                    ))}
                  </div>
                </div>

                <div className="twin-card-body">
                  <h3 className="twin-card-title">{twin.title}</h3>
                  <p className="twin-card-meta">
                    {twin.expert} · {twin.stepsCount} steps · {twin.duration}
                  </p>
                </div>
              </motion.div>
            );
          })}
        </div>
      </section>
    </main>
  );
}
