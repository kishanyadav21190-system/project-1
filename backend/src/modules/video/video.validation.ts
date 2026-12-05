import { VideoStatus } from '@prisma/client';
import { z } from 'zod';
import { ALLOWED_VIDEO_FORMATS, env } from '../../config/env';

const boundingBoxSchema = z.object({
  id: z.string(),
  label: z.string(),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});

const twinStepSchema = z.object({
  id: z.string(),
  title: z.string(),
  timestamp: z.string(),
  seconds: z.number().nonnegative(),
  transcript: z.string(),
  boxes: z.array(boundingBoxSchema).default([]),
  whyNote: z.string().optional(),
});

export const videoIdParamsSchema = z.object({
  id: z.string().uuid('Invalid video ID'),
});

export const initUploadSchema = z.object({
  title: z.string().trim().min(1, 'Video title is required').max(200),
  description: z.string().trim().max(2000).optional(),
  expertName: z.string().trim().min(1).max(120).optional(),
  category: z.string().trim().min(1).max(100).optional(),
  fileName: z.string().trim().min(1, 'File name is required').max(255),
  fileSize: z
    .number()
    .int()
    .positive('File size must be greater than 0')
    .max(
      env.MAX_VIDEO_FILE_SIZE_BYTES,
      `File size cannot exceed ${env.MAX_VIDEO_FILE_SIZE_BYTES} bytes`
    ),
  mimeType: z.string().trim().optional(),
  format: z
    .string()
    .trim()
    .toLowerCase()
    .refine(
      (val) => ALLOWED_VIDEO_FORMATS.includes(val as (typeof ALLOWED_VIDEO_FORMATS)[number]),
      `Format must be one of: ${ALLOWED_VIDEO_FORMATS.join(', ')}`
    )
    .optional(),
  source: z.enum(['upload', 'record']).optional().default('upload'),
  recordingSessionId: z.string().uuid('Invalid recording session ID').optional(),
  steps: z.array(twinStepSchema).optional(),
  tools: z.array(z.string().trim().min(1).max(80)).optional(),
});

export const completeUploadSchema = z.object({
  videoId: z.string().uuid('Invalid video ID'),
  publicId: z.string().trim().optional(),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).optional(),
  expertName: z.string().trim().min(1).max(120).optional(),
  category: z.string().trim().min(1).max(100).optional(),
  duration: z
    .number()
    .nonnegative()
    .max(env.MAX_VIDEO_DURATION_SECONDS)
    .optional(),
  steps: z.array(twinStepSchema).optional(),
  tools: z.array(z.string().trim().min(1).max(80)).optional(),
});

export const updateVideoSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).optional(),
  expertName: z.string().trim().min(1).max(120).optional(),
  category: z.string().trim().min(1).max(100).optional(),
  steps: z.array(twinStepSchema).optional(),
  tools: z.array(z.string().trim().min(1).max(80)).optional(),
});

export const listVideosQuerySchema = z.object({
  status: z.nativeEnum(VideoStatus).optional(),
  category: z.string().trim().optional(),
  search: z.string().trim().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0),
});

export const askVideoSchema = z.object({
  question: z.string().trim().min(1, 'Question is required').max(1000),
  currentSeconds: z.number().nonnegative().optional(),
});

export type InitUploadInput = z.infer<typeof initUploadSchema>;
export type CompleteUploadInput = z.infer<typeof completeUploadSchema>;
export type UpdateVideoInput = z.infer<typeof updateVideoSchema>;
export type ListVideosQuery = z.infer<typeof listVideosQuerySchema>;
export type AskVideoInput = z.infer<typeof askVideoSchema>;
