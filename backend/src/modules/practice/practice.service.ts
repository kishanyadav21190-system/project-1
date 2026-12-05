import {
  PracticeSessionStatus,
  PracticeStepStatus,
  type Prisma,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { aiService, type PracticeCompareResponse } from '../../services/ai.service';
import { AppError } from '../../utils/AppError';
import type { EvaluateStepInput, StartPracticeInput } from './practice.validation';

interface StoredWorkflowStep {
  id?: string;
  stepNumber?: number;
  title?: string;
  expectedAction?: string;
  toolsRequired?: string[];
  expectedPostureOrHandCue?: string;
  commonMistakes?: string[];
  verificationCriteria?: string;
  transcript?: string;
  whyNote?: string;
}

function parseSteps(stepsJson: unknown): StoredWorkflowStep[] {
  if (!Array.isArray(stepsJson)) return [];
  return stepsJson.filter(
    (item): item is StoredWorkflowStep =>
      typeof item === 'object' && item !== null
  );
}

export class PracticeService {
  async startOrResumeSession(userId: string, input: StartPracticeInput) {
    const video = await prisma.video.findUnique({
      where: { id: input.videoId },
    });

    if (!video) {
      throw new AppError('Video not found', 404, 'VIDEO_NOT_FOUND');
    }
    if (video.uploadedBy !== userId) {
      throw new AppError(
        'You do not have permission to practice this video',
        403,
        'FORBIDDEN'
      );
    }

    const steps = parseSteps(video.steps);
    if (steps.length === 0) {
      throw new AppError(
        'This video does not have structured workflow instructions yet. Wait for AI analysis to complete.',
        400,
        'WORKFLOW_NOT_READY'
      );
    }

    aiService.warmupPracticeModel();

    if (input.reset) {
      await prisma.practiceSession.updateMany({
        where: {
          userId,
          videoId: video.id,
          status: PracticeSessionStatus.IN_PROGRESS,
        },
        data: { status: PracticeSessionStatus.ABANDONED },
      });
    } else {
      const existing = await prisma.practiceSession.findFirst({
        where: {
          userId,
          videoId: video.id,
          status: PracticeSessionStatus.IN_PROGRESS,
        },
        include: {
          stepResults: { orderBy: { stepNumber: 'asc' } },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (existing) {
        return existing;
      }
    }

    return prisma.practiceSession.create({
      data: {
        userId,
        videoId: video.id,
        status: PracticeSessionStatus.IN_PROGRESS,
        currentStepIndex: 0,
        completedStepsCount: 0,
        totalStepsCount: steps.length,
        stepResults: {
          create: steps.map((step, idx) => ({
            stepNumber: step.stepNumber ?? idx + 1,
            stepTitle: step.title?.trim() || `Step ${idx + 1}`,
            status: PracticeStepStatus.PENDING,
          })),
        },
      },
      include: {
        stepResults: { orderBy: { stepNumber: 'asc' } },
      },
    });
  }

  async getLatestForVideo(userId: string, videoId: string) {
    const video = await prisma.video.findUnique({
      where: { id: videoId },
      select: { id: true, uploadedBy: true },
    });

    if (!video) {
      throw new AppError('Video not found', 404, 'VIDEO_NOT_FOUND');
    }
    if (video.uploadedBy !== userId) {
      throw new AppError('Forbidden', 403, 'FORBIDDEN');
    }

    return prisma.practiceSession.findFirst({
      where: { userId, videoId },
      include: {
        stepResults: { orderBy: { stepNumber: 'asc' } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async evaluateStep(
    sessionId: string,
    userId: string,
    input: EvaluateStepInput
  ) {
    const session = await prisma.practiceSession.findUnique({
      where: { id: sessionId },
      include: {
        video: true,
        stepResults: { orderBy: { stepNumber: 'asc' } },
      },
    });

    if (!session) {
      throw new AppError('Practice session not found', 404, 'PRACTICE_NOT_FOUND');
    }
    if (session.userId !== userId) {
      throw new AppError('Forbidden', 403, 'FORBIDDEN');
    }
    if (session.status === PracticeSessionStatus.ABANDONED) {
      throw new AppError('Practice session was reset or abandoned', 400, 'SESSION_ABANDONED');
    }

    const steps = parseSteps(session.video.steps);
    const targetStep = steps[input.stepIndex];
    if (!targetStep) {
      throw new AppError('Requested workflow step does not exist', 400, 'INVALID_STEP_INDEX');
    }

    const stepNumber = targetStep.stepNumber ?? input.stepIndex + 1;
    const evaluation = await aiService.comparePracticeStep({
      stepNumber,
      stepTitle: targetStep.title?.trim() || `Step ${stepNumber}`,
      expectedAction:
        targetStep.expectedAction?.trim() ||
        targetStep.transcript?.trim() ||
        targetStep.title?.trim() ||
        `Complete step ${stepNumber}`,
      toolsRequired: Array.isArray(targetStep.toolsRequired)
        ? targetStep.toolsRequired
        : [],
      expectedPostureOrHandCue:
        targetStep.expectedPostureOrHandCue?.trim() ||
        'Keep hands visible and steady in the work zone.',
      commonMistakes: Array.isArray(targetStep.commonMistakes)
        ? targetStep.commonMistakes
        : [],
      verificationCriteria:
        targetStep.verificationCriteria?.trim() ||
        targetStep.expectedAction?.trim() ||
        targetStep.transcript?.trim() ||
        'Action is visibly completed.',
      frameBase64: input.frameBase64,
      telemetry: input.telemetry,
      forceCheck: input.forceCheck,
    });

    const updatedSession = await this.persistStepEvaluation(
      session.id,
      userId,
      input.stepIndex,
      steps,
      evaluation
    );

    return {
      session: updatedSession,
      evaluation,
    };
  }

  async getSessionStepContext(sessionId: string, userId: string, stepIndex: number) {
    const session = await prisma.practiceSession.findUnique({
      where: { id: sessionId },
      include: { video: true },
    });
    if (!session) {
      throw new AppError('Practice session not found', 404, 'PRACTICE_NOT_FOUND');
    }
    if (session.userId !== userId) {
      throw new AppError('Forbidden', 403, 'FORBIDDEN');
    }
    const steps = parseSteps(session.video.steps);
    const targetStep = steps[stepIndex];
    if (!targetStep) {
      throw new AppError('Requested workflow step does not exist', 400, 'INVALID_STEP_INDEX');
    }
    const stepNumber = targetStep.stepNumber ?? stepIndex + 1;
    return {
      steps,
      stepContext: {
        stepNumber,
        stepTitle: targetStep.title?.trim() || `Step ${stepNumber}`,
        expectedAction:
          targetStep.expectedAction?.trim() ||
          targetStep.transcript?.trim() ||
          targetStep.title?.trim() ||
          `Complete step ${stepNumber}`,
        toolsRequired: Array.isArray(targetStep.toolsRequired)
          ? targetStep.toolsRequired
          : [],
        expectedPostureOrHandCue:
          targetStep.expectedPostureOrHandCue?.trim() ||
          'Keep hands visible and steady in the work zone.',
        commonMistakes: Array.isArray(targetStep.commonMistakes)
          ? targetStep.commonMistakes
          : [],
        verificationCriteria:
          targetStep.verificationCriteria?.trim() ||
          targetStep.expectedAction?.trim() ||
          targetStep.transcript?.trim() ||
          'Action is visibly completed.',
      },
    };
  }

  async persistStepEvaluation(
    sessionId: string,
    userId: string,
    stepIndex: number,
    stepsList: StoredWorkflowStep[] | null,
    evaluation: PracticeCompareResponse
  ) {
    let steps = stepsList;
    if (!steps) {
      const s = await prisma.practiceSession.findUnique({
        where: { id: sessionId },
        include: { video: true },
      });
      if (!s || s.userId !== userId) {
        throw new AppError('Practice session not found', 404, 'PRACTICE_NOT_FOUND');
      }
      steps = parseSteps(s.video.steps);
    }

    const targetStep = steps[stepIndex];
    const stepNumber = targetStep?.stepNumber ?? stepIndex + 1;
    const mappedStepStatus: PracticeStepStatus = evaluation.stepCompleted
      ? PracticeStepStatus.COMPLETED
      : evaluation.status === 'NEEDS_CORRECTION'
        ? PracticeStepStatus.NEEDS_CORRECTION
        : PracticeStepStatus.PENDING;

    return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const existingResult = await tx.practiceStepResult.findUnique({
        where: {
          practiceSessionId_stepNumber: {
            practiceSessionId: sessionId,
            stepNumber,
          },
        },
      });

      const alreadyDone = existingResult?.status === PracticeStepStatus.COMPLETED;

      await tx.practiceStepResult.upsert({
        where: {
          practiceSessionId_stepNumber: {
            practiceSessionId: sessionId,
            stepNumber,
          },
        },
        create: {
          practiceSessionId: sessionId,
          stepNumber,
          stepTitle: targetStep?.title?.trim() || `Step ${stepNumber}`,
          status: mappedStepStatus,
          confidence: evaluation.confidence,
          attempts: 1,
          feedback: evaluation.instructionFeedback,
          detectedMistake: evaluation.detectedMistake,
          completedAt: evaluation.stepCompleted ? new Date() : null,
        },
        update: {
          status: alreadyDone ? PracticeStepStatus.COMPLETED : mappedStepStatus,
          confidence: evaluation.confidence,
          attempts: { increment: 1 },
          feedback: evaluation.instructionFeedback,
          detectedMistake: evaluation.detectedMistake,
          ...(evaluation.stepCompleted && !alreadyDone
            ? { completedAt: new Date() }
            : {}),
        },
      });

      const completedCount = await tx.practiceStepResult.count({
        where: {
          practiceSessionId: sessionId,
          status: PracticeStepStatus.COMPLETED,
        },
      });

      const allCompleted = completedCount >= steps!.length;
      const nextStepIndex = evaluation.stepCompleted
        ? Math.min(steps!.length - 1, stepIndex + 1)
        : stepIndex;

      return tx.practiceSession.update({
        where: { id: sessionId },
        data: {
          completedStepsCount: completedCount,
          currentStepIndex: nextStepIndex,
          status: allCompleted
            ? PracticeSessionStatus.COMPLETED
            : PracticeSessionStatus.IN_PROGRESS,
          completedAt: allCompleted ? new Date() : null,
        },
        include: {
          stepResults: { orderBy: { stepNumber: 'asc' } },
        },
      });
    });
  }

  async setCurrentStep(sessionId: string, userId: string, stepIndex: number) {
    const session = await prisma.practiceSession.findUnique({
      where: { id: sessionId },
    });
    if (!session) {
      throw new AppError('Practice session not found', 404, 'PRACTICE_NOT_FOUND');
    }
    if (session.userId !== userId) {
      throw new AppError('Forbidden', 403, 'FORBIDDEN');
    }
    const clamped = Math.max(
      0,
      Math.min(Math.max(0, session.totalStepsCount - 1), stepIndex)
    );
    return prisma.practiceSession.update({
      where: { id: sessionId },
      data: { currentStepIndex: clamped },
      include: { stepResults: { orderBy: { stepNumber: 'asc' } } },
    });
  }

  async evaluatePreviewStep(input: {
    stepIndex: number;
    stepTitle: string;
    expectedAction: string;
    toolsRequired: string[];
    expectedPostureOrHandCue: string;
    commonMistakes: string[];
    verificationCriteria: string;
    frameBase64: string;
    forceCheck?: boolean;
    telemetry: EvaluateStepInput['telemetry'];
  }) {
    const evaluation = await aiService.comparePracticeStep({
      stepNumber: input.stepIndex + 1,
      stepTitle: input.stepTitle,
      expectedAction: input.expectedAction,
      toolsRequired: input.toolsRequired,
      expectedPostureOrHandCue:
        input.expectedPostureOrHandCue ||
        'Keep hands visible and steady in the work zone.',
      commonMistakes: input.commonMistakes,
      verificationCriteria: input.verificationCriteria || input.expectedAction,
      frameBase64: input.frameBase64,
      telemetry: input.telemetry,
      forceCheck: input.forceCheck,
    });
    return { evaluation };
  }
}

export const practiceService = new PracticeService();
