import { z } from 'zod';

export const recordingIdParamsSchema = z.object({
  id: z.string().uuid('Invalid recording session ID'),
});

export const startRecordingSchema = z.object({
  title: z.string().trim().min(1, 'Recording title is required').max(200),
  description: z.string().trim().max(2000).optional(),
});

export const completeRecordingSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).optional(),
});

export type StartRecordingInput = z.infer<typeof startRecordingSchema>;
export type CompleteRecordingInput = z.infer<typeof completeRecordingSchema>;
