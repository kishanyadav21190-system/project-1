import crypto from 'node:crypto';
import {
  AiProcessingStatus,
  RecordingSessionStatus,
  VideoSource,
  VideoStatus,
  type Prisma,
  type Video,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { ALLOWED_VIDEO_FORMATS, ALLOWED_VIDEO_MIME_TYPES, env } from '../../config/env';
import { aiService } from '../../services/ai.service';
import { storageService } from '../../services/storage.service';
import { AppError } from '../../utils/AppError';
import type {
  CompleteUploadInput,
  InitUploadInput,
  ListVideosQuery,
  UpdateVideoInput,
} from './video.validation';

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
  status: VideoStatus;
  source: VideoSource;
  steps: unknown;
  tools: unknown;
  aiStatus: string;
  aiMetadata: unknown;
  uploadedBy: string;
  recordingSessionId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function toVideoDto(video: Video): VideoDto {
  return {
    id: video.id,
    title: video.title,
    description: video.description,
    expertName: video.expertName,
    category: video.category,
    publicId: video.publicId,
    secureUrl: video.secureUrl,
    playbackUrl: video.secureUrl,
    thumbnailUrl: video.thumbnailUrl,
    duration: video.duration,
    format: video.format,
    fileSize: video.fileSize !== null ? Number(video.fileSize) : null,
    status: video.status,
    source: video.source,
    steps: video.steps,
    tools: video.tools,
    aiStatus: video.aiStatus,
    aiMetadata: video.aiMetadata,
    uploadedBy: video.uploadedBy,
    recordingSessionId: video.recordingSessionId,
    createdAt: video.createdAt,
    updatedAt: video.updatedAt,
  };
}

function resolveAndValidateFormat(
  fileName: string,
  mimeType?: string,
  explicitFormat?: string
): string {
  if (mimeType) {
    const normalizedMime = mimeType.toLowerCase().split(';')[0].trim();
    const isAllowedMime =
      ALLOWED_VIDEO_MIME_TYPES.includes(
        normalizedMime as (typeof ALLOWED_VIDEO_MIME_TYPES)[number]
      ) || normalizedMime.startsWith('video/');

    if (!isAllowedMime) {
      throw new AppError(
        `Invalid MIME type "${mimeType}". Only valid video uploads are allowed.`,
        400,
        'INVALID_VIDEO_MIME_TYPE'
      );
    }
  }

  const extMatch = fileName.toLowerCase().match(/\.([a-z0-9]+)$/);
  const ext = extMatch?.[1];
  const candidate = (explicitFormat ?? ext ?? '').toLowerCase();

  if (
    !candidate ||
    !ALLOWED_VIDEO_FORMATS.includes(candidate as (typeof ALLOWED_VIDEO_FORMATS)[number])
  ) {
    throw new AppError(
      `Unsupported video format "${candidate || 'unknown'}". Allowed formats: ${ALLOWED_VIDEO_FORMATS.join(', ')}`,
      400,
      'UNSUPPORTED_VIDEO_FORMAT'
    );
  }

  return candidate;
}

export class VideoService {
  async initializeUpload(
    userId: string,
    userName: string,
    input: InitUploadInput
  ) {
    const resolvedFormat = resolveAndValidateFormat(
      input.fileName,
      input.mimeType,
      input.format
    );

    const publicIdSlug = `vid_${crypto.randomUUID()}`;
    const uploadParams = storageService.generateSignedUploadParams(publicIdSlug);

    const video = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      if (input.recordingSessionId) {
        const session = await tx.recordingSession.findUnique({
          where: { id: input.recordingSessionId },
          include: { video: { select: { id: true } } },
        });

        if (!session) {
          throw new AppError(
            'Referenced recording session was not found',
            404,
            'RECORDING_SESSION_NOT_FOUND'
          );
        }

        if (session.userId !== userId) {
          throw new AppError(
            'You do not have permission to attach a video to this recording session',
            403,
            'FORBIDDEN'
          );
        }

        if (session.status === RecordingSessionStatus.CANCELLED) {
          throw new AppError(
            'Cannot upload a video for a cancelled recording session',
            400,
            'SESSION_CANCELLED'
          );
        }

        if (session.status === RecordingSessionStatus.COMPLETED || session.video) {
          throw new AppError(
            'Recording session already has an uploaded video or is completed',
            409,
            'SESSION_ALREADY_USED'
          );
        }

        await tx.recordingSession.update({
          where: { id: session.id },
          data: { status: RecordingSessionStatus.UPLOADING },
        });
      }

      return tx.video.create({
        data: {
          title: input.title,
          description: input.description ?? null,
          expertName: input.expertName ?? userName,
          category: input.category ?? 'Assembly',
          publicId: uploadParams.fullPublicId,
          format: resolvedFormat,
          fileSize: BigInt(input.fileSize),
          status: VideoStatus.PENDING,
          source: input.source === 'record' ? VideoSource.RECORD : VideoSource.UPLOAD,
          steps: input.steps ? (input.steps as Prisma.InputJsonValue) : undefined,
          tools: input.tools ? (input.tools as Prisma.InputJsonValue) : undefined,
          uploadedBy: userId,
          recordingSessionId: input.recordingSessionId ?? null,
        },
      });
    });

    return {
      video: toVideoDto(video),
      uploadParams,
    };
  }

  async completeUpload(userId: string, input: CompleteUploadInput) {
    const existing = await prisma.video.findUnique({
      where: { id: input.videoId },
    });

    if (!existing) {
      throw new AppError('Video record not found', 404, 'VIDEO_NOT_FOUND');
    }

    if (existing.uploadedBy !== userId) {
      throw new AppError(
        'You do not have permission to complete this video upload',
        403,
        'FORBIDDEN'
      );
    }

    if (existing.status === VideoStatus.READY) {
      throw new AppError(
        'This video upload has already been completed',
        409,
        'VIDEO_ALREADY_COMPLETED'
      );
    }

    if (
      input.publicId &&
      input.publicId !== existing.publicId &&
      !existing.publicId.endsWith(`/${input.publicId}`)
    ) {
      throw new AppError(
        'Provided publicId does not match the initialized upload session',
        400,
        'PUBLIC_ID_MISMATCH'
      );
    }

    let verifiedAsset;
    try {
      verifiedAsset = await storageService.verifyAndFetchVideoAsset(existing.publicId);
    } catch (error) {
      if (
        error instanceof AppError &&
        (error.code === 'UNSUPPORTED_VIDEO_FORMAT' ||
          error.code === 'VIDEO_FILE_SIZE_EXCEEDED' ||
          error.code === 'VIDEO_DURATION_EXCEEDED' ||
          error.code === 'INVALID_ASSET_TYPE')
      ) {
        await prisma.video.update({
          where: { id: existing.id },
          data: { status: VideoStatus.FAILED },
        });
      }
      throw error;
    }

    const updatedVideo = await prisma.$transaction(
      async (tx: Prisma.TransactionClient) => {
        const result = await tx.video.updateMany({
          where: {
            id: existing.id,
            uploadedBy: userId,
            status: {
              in: [VideoStatus.PENDING, VideoStatus.UPLOADING, VideoStatus.PROCESSING],
            },
          },
          data: {
            secureUrl: verifiedAsset.secureUrl,
            thumbnailUrl: verifiedAsset.thumbnailUrl,
            duration: verifiedAsset.duration ?? input.duration ?? existing.duration,
            format: verifiedAsset.format,
            fileSize: BigInt(verifiedAsset.fileSize),
            status: VideoStatus.READY,
            ...(env.NODE_ENV !== 'test'
              ? { aiStatus: AiProcessingStatus.QUEUED }
              : {}),
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
            ...(input.expertName !== undefined ? { expertName: input.expertName } : {}),
            ...(input.category !== undefined ? { category: input.category } : {}),
            ...(input.steps !== undefined
              ? { steps: input.steps as Prisma.InputJsonValue }
              : {}),
            ...(input.tools !== undefined
              ? { tools: input.tools as Prisma.InputJsonValue }
              : {}),
          },
        });

        if (result.count === 0) {
          throw new AppError(
            'Video upload could not be finalized due to concurrent completion',
            409,
            'VIDEO_ALREADY_COMPLETED'
          );
        }

        if (existing.recordingSessionId) {
          await tx.recordingSession.updateMany({
            where: {
              id: existing.recordingSessionId,
              userId,
              status: {
                in: [RecordingSessionStatus.RECORDING, RecordingSessionStatus.UPLOADING],
              },
            },
            data: {
              status: RecordingSessionStatus.COMPLETED,
              completedAt: new Date(),
            },
          });
        }

        return tx.video.findUniqueOrThrow({
          where: { id: existing.id },
        });
      }
    );

    if (env.NODE_ENV !== 'test') {
      aiService.enqueueVideoAnalysis(updatedVideo.id);
    }

    return toVideoDto(updatedVideo);
  }

  async listUserVideos(userId: string, query: ListVideosQuery) {
    const where: Prisma.VideoWhereInput = {
      uploadedBy: userId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(query.search
        ? {
            OR: [
              { title: { contains: query.search, mode: 'insensitive' } },
              { description: { contains: query.search, mode: 'insensitive' } },
              { expertName: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [videos, total] = await Promise.all([
      prisma.video.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: query.limit,
        skip: query.offset,
      }),
      prisma.video.count({ where }),
    ]);

    return {
      videos: videos.map(toVideoDto),
      total,
      limit: query.limit,
      offset: query.offset,
    };
  }

  async getUserVideoById(videoId: string, userId: string): Promise<VideoDto> {
    const video = await prisma.video.findUnique({
      where: { id: videoId },
    });

    if (!video) {
      throw new AppError('Video not found', 404, 'VIDEO_NOT_FOUND');
    }

    if (video.uploadedBy !== userId) {
      throw new AppError(
        'You do not have permission to access this video',
        403,
        'FORBIDDEN'
      );
    }

    return toVideoDto(video);
  }

  async updateUserVideo(
    videoId: string,
    userId: string,
    input: UpdateVideoInput
  ): Promise<VideoDto> {
    const existing = await prisma.video.findUnique({
      where: { id: videoId },
    });

    if (!existing) {
      throw new AppError('Video not found', 404, 'VIDEO_NOT_FOUND');
    }

    if (existing.uploadedBy !== userId) {
      throw new AppError(
        'You do not have permission to update this video',
        403,
        'FORBIDDEN'
      );
    }

    const updated = await prisma.video.update({
      where: { id: videoId },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.expertName !== undefined ? { expertName: input.expertName } : {}),
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(input.steps !== undefined
          ? { steps: input.steps as Prisma.InputJsonValue }
          : {}),
        ...(input.tools !== undefined
          ? { tools: input.tools as Prisma.InputJsonValue }
          : {}),
      },
    });

    return toVideoDto(updated);
  }

  async deleteUserVideo(videoId: string, userId: string) {
    const existing = await prisma.video.findUnique({
      where: { id: videoId },
    });

    if (!existing) {
      throw new AppError('Video not found', 404, 'VIDEO_NOT_FOUND');
    }

    if (existing.uploadedBy !== userId) {
      throw new AppError(
        'You do not have permission to delete this video',
        403,
        'FORBIDDEN'
      );
    }

    if (existing.secureUrl || existing.status === VideoStatus.READY) {
      await storageService.deleteVideoAsset(existing.publicId);
    }

    await prisma.video.delete({
      where: { id: videoId },
    });

    return { id: videoId, publicId: existing.publicId };
  }

  async analyzeUserVideo(videoId: string, userId: string): Promise<VideoDto> {
    const existing = await prisma.video.findUnique({
      where: { id: videoId },
    });

    if (!existing) {
      throw new AppError('Video not found', 404, 'VIDEO_NOT_FOUND');
    }

    if (existing.uploadedBy !== userId) {
      throw new AppError(
        'You do not have permission to analyze this video',
        403,
        'FORBIDDEN'
      );
    }

    if (!existing.secureUrl || existing.status !== VideoStatus.READY) {
      throw new AppError(
        'Video upload must be completed before AI analysis can run',
        400,
        'VIDEO_NOT_READY'
      );
    }

    const queued = await prisma.video.update({
      where: { id: videoId },
      data: { aiStatus: AiProcessingStatus.QUEUED },
    });

    aiService.enqueueVideoAnalysis(videoId);
    return toVideoDto(queued);
  }

  async askUserVideoQuestion(
    videoId: string,
    userId: string,
    question: string,
    currentSeconds?: number
  ) {
    const existing = await prisma.video.findUnique({
      where: { id: videoId },
    });

    if (!existing) {
      throw new AppError('Video not found', 404, 'VIDEO_NOT_FOUND');
    }

    if (existing.uploadedBy !== userId) {
      throw new AppError(
        'You do not have permission to access this video',
        403,
        'FORBIDDEN'
      );
    }

    return aiService.askQuestion(existing, question, currentSeconds);
  }
}

export const videoService = new VideoService();
