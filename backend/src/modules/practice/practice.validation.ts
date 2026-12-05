import { z } from 'zod';

export const practiceSessionIdParamsSchema = z.object({
  id: z.string().uuid('Invalid practice session ID'),
});

export const practiceVideoIdParamsSchema = z.object({
  videoId: z.string().uuid('Invalid video ID'),
});

export const startPracticeSchema = z.object({
  videoId: z.string().uuid('Invalid video ID'),
  reset: z.boolean().optional().default(false),
});

export const evaluateStepSchema = z.object({
  stepIndex: z.number().int().min(0),
  frameBase64: z.string().min(20, 'Snapshot image is required').max(2_000_000),
  forceCheck: z.boolean().optional().default(false),
  telemetry: z.object({
    handsDetectedCount: z.number().int().min(0).max(4).default(0),
    poseVisible: z.boolean().default(false),
    handActivityLevel: z
      .enum(['idle', 'steady', 'active_manipulation'])
      .default('idle'),
    bimanualCoordination: z.boolean().default(false),
    workspaceZone: z
      .enum(['centered', 'left', 'right', 'out_of_frame'])
      .default('centered'),
    dwellSeconds: z.number().min(0).max(3600).default(0),
  }),
});

export const advanceStepSchema = z.object({
  stepIndex: z.number().int().min(0),
});

export const evaluatePreviewSchema = evaluateStepSchema.extend({
  stepTitle: z.string().trim().min(1).max(200),
  expectedAction: z.string().trim().min(1).max(1000),
  toolsRequired: z.array(z.string()).optional().default([]),
  expectedPostureOrHandCue: z.string().optional().default(''),
  commonMistakes: z.array(z.string()).optional().default([]),
  verificationCriteria: z.string().optional().default(''),
});

export type StartPracticeInput = z.infer<typeof startPracticeSchema>;
export type EvaluateStepInput = z.infer<typeof evaluateStepSchema>;
export type AdvanceStepInput = z.infer<typeof advanceStepSchema>;
export type EvaluatePreviewInput = z.infer<typeof evaluatePreviewSchema>;
