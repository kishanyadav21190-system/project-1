import { DEFAULT_PREVIEW_STEPS } from '../data/mockTwins';
import type { VideoDto } from '../services/api';
import type { DigitalTwin, TwinStep } from '../types/twin';
import { formatClock } from './format';

export function mapVideoDtoToDigitalTwin(video: VideoDto): DigitalTwin {
  const durationSeconds = Math.max(Math.round(video.duration ?? 0), 0);
  const parsedSteps = Array.isArray(video.steps)
    ? (video.steps as TwinStep[])
    : DEFAULT_PREVIEW_STEPS;
  const parsedTools = Array.isArray(video.tools)
    ? (video.tools as string[])
    : ['Torque wrench', 'Panel', 'Fasteners', 'Fixture'];

  return {
    id: video.id,
    videoId: video.id,
    publicId: video.publicId,
    thumbnailUrl: video.thumbnailUrl ?? undefined,
    title: video.title,
    expert: video.expertName || 'R. Sharma',
    category: video.category || 'Assembly',
    status: video.status === 'READY' ? 'Ready' : 'Processing',
    stepsCount: parsedSteps.length,
    duration: formatClock(durationSeconds || 60),
    durationSeconds: durationSeconds || 60,
    verifiedByExpert: video.status === 'READY',
    about:
      video.description ||
      'Uploaded expert demonstration stored in SkillTwin video library.',
    tools: parsedTools,
    steps: parsedSteps,
    videoUrl: video.playbackUrl ?? video.secureUrl ?? undefined,
    initialMessages: [
      {
        id: `m-${video.id}-1`,
        sender: 'user',
        text: `Why is "${parsedSteps[0]?.title ?? 'step 1'}" done first?`,
      },
      {
        id: `m-${video.id}-2`,
        sender: 'twin',
        text:
          parsedSteps[0]?.whyNote ??
          'It establishes the datum reference before any load is applied.',
      },
    ],
  };
}
