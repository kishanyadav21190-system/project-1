import { RecordingSessionStatus, type Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../utils/AppError';
import type { CompleteRecordingInput, StartRecordingInput } from './recording.validation';

function serializeVideoSummary(
  video: {
    id: string;
    title: string;
    status: string;
    secureUrl: string | null;
    thumbnailUrl: string | null;
    duration: number | null;
    format: string | null;
    fileSize: bigint | null;
  } | null
) {
  if (!video) return null;
  return {
    ...video,
    fileSize: video.fileSize !== null ? Number(video.fileSize) : null,
  };
}

export class RecordingService {
  async startSession(userId: string, input: StartRecordingInput) {
    return prisma.recordingSession.create({
      data: {
        userId,
        title: input.title,
        description: input.description ?? null,
        status: RecordingSessionStatus.RECORDING,
        startedAt: new Date(),
      },
    });
  }

  async listUserSessions(userId: string) {
    const sessions = await prisma.recordingSession.findMany({
      where: { userId },
      include: {
        video: {
          select: {
            id: true,
            title: true,
            status: true,
            secureUrl: true,
            thumbnailUrl: true,
            duration: true,
            format: true,
            fileSize: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return sessions.map((session) => ({
      ...session,
      video: serializeVideoSummary(session.video),
    }));
  }

  async getSessionById(sessionId: string, userId: string) {
    const session = await prisma.recordingSession.findUnique({
      where: { id: sessionId },
      include: {
        video: {
          select: {
            id: true,
            title: true,
            status: true,
            secureUrl: true,
            thumbnailUrl: true,
            duration: true,
            format: true,
            fileSize: true,
          },
        },
      },
    });

    if (!session) {
      throw new AppError('Recording session not found', 404, 'RECORDING_SESSION_NOT_FOUND');
    }

    if (session.userId !== userId) {
      throw new AppError(
        'You do not have permission to access this recording session',
        403,
        'FORBIDDEN'
      );
    }

    return {
      ...session,
      video: serializeVideoSummary(session.video),
    };
  }

  async markUploading(sessionId: string, userId: string) {
    const session = await prisma.recordingSession.findUnique({
      where: { id: sessionId },
    });

    if (!session) {
      throw new AppError('Recording session not found', 404, 'RECORDING_SESSION_NOT_FOUND');
    }
    if (session.userId !== userId) {
      throw new AppError('You do not have permission to modify this session', 403, 'FORBIDDEN');
    }
    if (session.status === RecordingSessionStatus.COMPLETED) {
      throw new AppError('Recording session is already completed', 409, 'SESSION_ALREADY_COMPLETED');
    }
    if (session.status === RecordingSessionStatus.CANCELLED) {
      throw new AppError('Cannot upload for a cancelled recording session', 400, 'SESSION_CANCELLED');
    }
    if (session.status === RecordingSessionStatus.UPLOADING) {
      return session;
    }

    return prisma.recordingSession.update({
      where: { id: sessionId },
      data: { status: RecordingSessionStatus.UPLOADING },
    });
  }

  async completeSession(
    sessionId: string,
    userId: string,
    input: CompleteRecordingInput = {}
  ) {
    return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const existing = await tx.recordingSession.findUnique({
        where: { id: sessionId },
      });

      if (!existing) {
        throw new AppError('Recording session not found', 404, 'RECORDING_SESSION_NOT_FOUND');
      }

      if (existing.userId !== userId) {
        throw new AppError(
          'You do not have permission to complete this recording session',
          403,
          'FORBIDDEN'
        );
      }

      if (existing.status === RecordingSessionStatus.COMPLETED) {
        throw new AppError(
          'Recording session has already been completed',
          409,
          'SESSION_ALREADY_COMPLETED'
        );
      }

      if (existing.status === RecordingSessionStatus.CANCELLED) {
        throw new AppError(
          'Cannot complete a cancelled recording session',
          400,
          'SESSION_CANCELLED'
        );
      }

      const updated = await tx.recordingSession.updateMany({
        where: {
          id: sessionId,
          userId,
          status: {
            in: [RecordingSessionStatus.RECORDING, RecordingSessionStatus.UPLOADING],
          },
        },
        data: {
          status: RecordingSessionStatus.COMPLETED,
          completedAt: new Date(),
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
        },
      });

      if (updated.count === 0) {
        throw new AppError(
          'Recording session could not be completed due to concurrent state change',
          409,
          'SESSION_ALREADY_COMPLETED'
        );
      }

      return tx.recordingSession.findUniqueOrThrow({
        where: { id: sessionId },
      });
    });
  }

  async cancelSession(sessionId: string, userId: string) {
    const existing = await prisma.recordingSession.findUnique({
      where: { id: sessionId },
    });

    if (!existing) {
      throw new AppError('Recording session not found', 404, 'RECORDING_SESSION_NOT_FOUND');
    }

    if (existing.userId !== userId) {
      throw new AppError(
        'You do not have permission to cancel this recording session',
        403,
        'FORBIDDEN'
      );
    }

    if (existing.status === RecordingSessionStatus.COMPLETED) {
      throw new AppError(
        'Cannot cancel an already completed recording session',
        409,
        'SESSION_ALREADY_COMPLETED'
      );
    }

    if (existing.status === RecordingSessionStatus.CANCELLED) {
      throw new AppError(
        'Recording session is already cancelled',
        409,
        'SESSION_ALREADY_CANCELLED'
      );
    }

    return prisma.recordingSession.update({
      where: { id: sessionId },
      data: {
        status: RecordingSessionStatus.CANCELLED,
      },
    });
  }
}

export const recordingService = new RecordingService();
