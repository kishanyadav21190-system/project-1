import { ArrowLeft, Plus, Radio } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { AppView } from '../types/twin';

interface TopBarProps {
  currentView: AppView;
  onNavigateLibrary: () => void;
  onCreateClick: () => void;
  onOpenLive: () => void;
}

export function TopBar({
  currentView,
  onNavigateLibrary,
  onCreateClick,
  onOpenLive,
}: TopBarProps) {
  return (
    <header className="top-bar">
      <div className="top-bar-left">
        <AnimatePresence>
          {currentView !== 'library' && (
            <motion.button
              key="back-lib"
              type="button"
              className="back-library-btn"
              onClick={onNavigateLibrary}
              initial={{ opacity: 0, x: -12 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -12 }}
              whileHover={{ scale: 1.03 }}
              whileTap={{ scale: 0.96 }}
              transition={{ type: 'spring', stiffness: 420, damping: 28 }}
            >
              <ArrowLeft size={14} />
              Library
            </motion.button>
          )}
        </AnimatePresence>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <motion.button
          type="button"
          className={`create-pill-btn ${currentView === 'live' ? 'live-nav-active' : ''}`}
          onClick={onOpenLive}
          whileHover={{ scale: 1.04 }}
          whileTap={{ scale: 0.95 }}
          transition={{ type: 'spring', stiffness: 440, damping: 26 }}
        >
          <motion.span
            style={{ display: 'inline-flex', alignItems: 'center' }}
            animate={{ scale: [1, 1.18, 1] }}
            transition={{ duration: 2.2, repeat: Infinity, ease: 'easeInOut' }}
          >
            <Radio size={14} color="#ff0c36" />
          </motion.span>
          Live
        </motion.button>

        <motion.button
          type="button"
          className="create-pill-btn"
          onClick={onCreateClick}
          whileHover={{ scale: 1.04 }}
          whileTap={{ scale: 0.95 }}
          transition={{ type: 'spring', stiffness: 440, damping: 26 }}
        >
          <Plus size={15} />
          Create
        </motion.button>
      </div>
    </header>
  );
}
