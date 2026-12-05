import type { VideoDto } from '../services/api';
import type { DigitalTwin, TwinStep } from '../types/twin';
import { formatClock } from './format';

export function mapVideoDtoToDigitalTwin(video: VideoDto): DigitalTwin {
  const durationSeconds = Math.max(Math.round(video.duration ?? 0), 0);
  const parsedSteps = Array.isArray(video.steps)
    ? (video.steps as TwinStep[])
    : [];
  const parsedTools = Array.isArray(video.tools)
    ? (video.tools as string[])
    : [];

  const summary =
    video.aiMetadata?.summary?.trim() ||
    video.description?.trim() ||
    (video.aiStatus === 'QUEUED'
      ? 'AI is currently analyzing this video to generate step-by-step instructions.'
      : 'Uploaded expert demonstration stored in SkillTwin video library.');

  return {
    id: video.id,
    videoId: video.id,
    publicId: video.publicId,
    thumbnailUrl: video.thumbnailUrl ?? undefined,
    title: video.title,
    expert: video.expertName || 'R. Sharma',
    category: video.category || 'Assembly',
    status:
      video.status === 'READY' && video.aiStatus !== 'QUEUED'
        ? 'Ready'
        : 'Processing',
    aiStatus: video.aiStatus,
    aiMetadata: video.aiMetadata ?? undefined,
    stepsCount: parsedSteps.length,
    duration: formatClock(durationSeconds || 60),
    durationSeconds: durationSeconds || 60,
    verifiedByExpert: video.status === 'READY' && video.aiStatus === 'COMPLETED',
    about: summary,
    tools: parsedTools,
    steps: parsedSteps,
    videoUrl: video.playbackUrl ?? video.secureUrl ?? undefined,
    initialMessages:
      parsedSteps.length > 0
        ? [
            {
              id: `m-${video.id}-intro`,
              sender: 'twin',
              text:
                video.aiMetadata?.summary?.trim() ||
                `AI generated ${parsedSteps.length} step-by-step instructions for "${video.title}". Ask any question about this video below.`,
            },
          ]
        : [],
  };
}
