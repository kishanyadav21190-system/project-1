import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { CloudUpload, Play, Radio, Search, Video, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { CATEGORIES } from '../data/mockTwins';
import type { DigitalTwin } from '../types/twin';
import { isValidVideoFile } from '../utils/format';

interface LibraryViewProps {
  twins: DigitalTwin[];
  onSelectTwin: (twin: DigitalTwin) => void;
  onOpenUpload: () => void;
  onOpenRecord: () => void;
  onOpenLive: () => void;
  onDropVideoFile: (file: File) => void;
  onSearchChange?: (search: string, category: string) => void;
}

export function LibraryView({
  twins,
  onSelectTwin,
  onOpenUpload,
  onOpenRecord,
  onOpenLive,
  onDropVideoFile,
  onSearchChange,
}: LibraryViewProps) {
  const [isDragOver, setIsDragOver] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('');
  const [livePeerInfo, setLivePeerInfo] = useState<{
    title: string;
    expert: string;
    roomId: string;
  } | null>(null);

  const didMountSearchRef = useRef(false);

  useEffect(() => {
    if (!onSearchChange) return;
    if (!didMountSearchRef.current) {
      didMountSearchRef.current = true;
      return;
    }
    const timer = window.setTimeout(() => {
      onSearchChange(searchQuery, selectedCategory);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchQuery, selectedCategory, onSearchChange]);

  const filteredTwins = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return twins.filter((twin) => {
      if (selectedCategory && twin.category !== selectedCategory) {
        return false;
      }
      if (!q) return true;
      return (
        twin.title.toLowerCase().includes(q) ||
        twin.expert.toLowerCase().includes(q) ||
        twin.category.toLowerCase().includes(q) ||
        twin.about.toLowerCase().includes(q) ||
        twin.tools.some((tool) => tool.toLowerCase().includes(q))
      );
    });
  }, [twins, searchQuery, selectedCategory]);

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
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 14,
            flexWrap: 'wrap',
            marginBottom: 18,
          }}
        >
          <h2 className="section-heading" style={{ marginBottom: 0 }}>
            Your Digital Twins
          </h2>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ position: 'relative', minWidth: 260 }}>
              <Search
                size={15}
                style={{
                  position: 'absolute',
                  left: 12,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'var(--text-secondary)',
                  pointerEvents: 'none',
                }}
              />
              <input
                type="search"
                aria-label="Search videos"
                className="dark-input"
                style={{ paddingLeft: 36, paddingRight: searchQuery ? 34 : 14 }}
                placeholder="Search videos, expert, tools…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear search"
                  className="icon-close-btn"
                  style={{
                    position: 'absolute',
                    right: 8,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    padding: 4,
                  }}
                  onClick={() => setSearchQuery('')}
                >
                  <X size={14} />
                </button>
              )}
            </div>

            <select
              aria-label="Filter by category"
              className="dark-select"
              style={{ width: 'auto', minWidth: 170 }}
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
            >
              <option value="">All categories</option>
              {CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>
        </div>

        {filteredTwins.length === 0 ? (
          <div className="panel-card" style={{ textAlign: 'center', padding: '36px 20px' }}>
            <p style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>
              No matching videos found
            </p>
            <p style={{ margin: '8px 0 16px', fontSize: 13.5, color: 'var(--text-secondary)' }}>
              Try a different keyword or clear the active filters.
            </p>
            <button
              type="button"
              className="btn-blue-outline"
              onClick={() => {
                setSearchQuery('');
                setSelectedCategory('');
              }}
            >
              Clear search
            </button>
          </div>
        ) : (
        <div className="twins-grid">
          {filteredTwins.map((twin, cardIdx) => {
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
                  {twin.thumbnailUrl && (
                    <img
                      src={twin.thumbnailUrl}
                      alt=""
                      style={{
                        position: 'absolute',
                        inset: 0,
                        width: '100%',
                        height: '100%',
                        objectFit: 'cover',
                        opacity: 0.45,
                        pointerEvents: 'none',
                      }}
                    />
                  )}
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
        )}
      </section>
    </main>
  );
}
