import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { v2 as cloudinary } from 'cloudinary';

// Ensure required env vars exist before importing app/env
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://postgres:postgres@localhost:5432/skilltwin?schema=public';
process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test-jwt-secret-at-least-32-characters-long';
process.env.CLOUDINARY_CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME || 'test-cloud';
process.env.CLOUDINARY_API_KEY = process.env.CLOUDINARY_API_KEY || 'test-api-key';
process.env.CLOUDINARY_API_SECRET =
  process.env.CLOUDINARY_API_SECRET || 'test-api-secret';

const useLiveDb = process.env.TEST_USE_LIVE_DB === 'true';

// In-memory Prisma mock used when TEST_USE_LIVE_DB !== 'true' so route, validation,
// JWT auth, ownership, duplicate-completion, and service logic can be tested without
// requiring live DB credentials in CI/local sandboxes.
interface MockUser {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  role: 'EXPERT' | 'ADMIN' | 'VIEWER';
  createdAt: Date;
  updatedAt: Date;
}

interface MockRecordingSession {
  id: string;
  userId: string;
  title: string;
  description: string | null;
  status: 'RECORDING' | 'UPLOADING' | 'COMPLETED' | 'CANCELLED';
  startedAt: Date;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface MockVideo {
  id: string;
  title: string;
  description: string | null;
  expertName: string;
  category: string;
  publicId: string;
  secureUrl: string | null;
  thumbnailUrl: string | null;
  duration: number | null;
  format: string | null;
  fileSize: bigint | null;
  status: 'PENDING' | 'UPLOADING' | 'PROCESSING' | 'READY' | 'FAILED';
  source: 'UPLOAD' | 'RECORD';
  steps: unknown;
  tools: unknown;
  aiStatus: 'NOT_STARTED' | 'QUEUED' | 'COMPLETED' | 'FAILED';
  aiMetadata: unknown;
  uploadedBy: string;
  recordingSessionId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface MockPracticeSession {
  id: string;
  userId: string;
  videoId: string;
  status: 'IN_PROGRESS' | 'COMPLETED' | 'ABANDONED';
  currentStepIndex: number;
  completedStepsCount: number;
  totalStepsCount: number;
  startedAt: Date;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface MockPracticeStepResult {
  id: string;
  practiceSessionId: string;
  stepNumber: number;
  stepTitle: string;
  status: 'PENDING' | 'NEEDS_CORRECTION' | 'COMPLETED';
  confidence: number;
  attempts: number;
  feedback: string | null;
  detectedMistake: string | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const store = {
  users: [] as MockUser[],
  recordingSessions: [] as MockRecordingSession[],
  videos: [] as MockVideo[],
  practiceSessions: [] as MockPracticeSession[],
  practiceStepResults: [] as MockPracticeStepResult[],
};

function matchesStatusFilter(
  value: string,
  filter?: string | { in?: string[] }
): boolean {
  if (!filter) return true;
  if (typeof filter === 'string') return value === filter;
  if (Array.isArray(filter.in)) return filter.in.includes(value);
  return true;
}

function createMockPrismaClient() {
  const client = {
    $connect: async () => undefined,
    $disconnect: async () => undefined,
    $queryRaw: async () => [{ '?column?': 1 }],
    $transaction: async <T>(fn: (tx: typeof client) => Promise<T>) => fn(client),
    user: {
      findUnique: async ({
        where,
        select,
      }: {
        where: { id?: string; email?: string };
        select?: Record<string, boolean>;
      }) => {
        const found = store.users.find(
          (u) =>
            (where.id !== undefined && u.id === where.id) ||
            (where.email !== undefined && u.email === where.email)
        );
        if (!found) return null;
        if (!select) return { ...found };
        const picked: Record<string, unknown> = {};
        for (const key of Object.keys(select)) {
          if (select[key]) picked[key] = found[key as keyof MockUser];
        }
        return picked;
      },
      create: async ({
        data,
        select,
      }: {
        data: {
          name: string;
          email: string;
          passwordHash: string;
          role?: 'EXPERT' | 'ADMIN' | 'VIEWER';
        };
        select?: Record<string, boolean>;
      }) => {
        const now = new Date();
        const created: MockUser = {
          id: crypto.randomUUID(),
          name: data.name,
          email: data.email,
          passwordHash: data.passwordHash,
          role: data.role ?? 'EXPERT',
          createdAt: now,
          updatedAt: now,
        };
        store.users.push(created);
        if (!select) return { ...created };
        const picked: Record<string, unknown> = {};
        for (const key of Object.keys(select)) {
          if (select[key]) picked[key] = created[key as keyof MockUser];
        }
        return picked;
      },
      deleteMany: async ({ where }: { where: { id?: { in?: string[] } } }) => {
        const ids = where.id?.in ?? [];
        const before = store.users.length;
        store.users = store.users.filter((u) => !ids.includes(u.id));
        return { count: before - store.users.length };
      },
    },
    recordingSession: {
      create: async ({
        data,
      }: {
        data: {
          userId: string;
          title: string;
          description?: string | null;
          status?: MockRecordingSession['status'];
          startedAt?: Date;
        };
      }) => {
        const now = new Date();
        const created: MockRecordingSession = {
          id: crypto.randomUUID(),
          userId: data.userId,
          title: data.title,
          description: data.description ?? null,
          status: data.status ?? 'RECORDING',
          startedAt: data.startedAt ?? now,
          completedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        store.recordingSessions.push(created);
        return { ...created };
      },
      findUnique: async ({
        where,
        include,
      }: {
        where: { id: string };
        include?: { video?: unknown };
      }) => {
        const found = store.recordingSessions.find((s) => s.id === where.id);
        if (!found) return null;
        const result: Record<string, unknown> = { ...found };
        if (include?.video) {
          result.video =
            store.videos.find((v) => v.recordingSessionId === found.id) ?? null;
        }
        return result;
      },
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => {
        const found = store.recordingSessions.find((s) => s.id === where.id);
        if (!found) throw new Error('Not found');
        return { ...found };
      },
      findMany: async ({ where }: { where: { userId: string } }) => {
        return store.recordingSessions
          .filter((s) => s.userId === where.userId)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .map((s) => ({
            ...s,
            video: store.videos.find((v) => v.recordingSessionId === s.id) ?? null,
          }));
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<MockRecordingSession>;
      }) => {
        const idx = store.recordingSessions.findIndex((s) => s.id === where.id);
        if (idx === -1) throw new Error('Not found');
        store.recordingSessions[idx] = {
          ...store.recordingSessions[idx],
          ...data,
          updatedAt: new Date(),
        };
        return { ...store.recordingSessions[idx] };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: {
          id: string;
          userId?: string;
          status?: string | { in?: string[] };
        };
        data: Partial<MockRecordingSession>;
      }) => {
        let count = 0;
        store.recordingSessions = store.recordingSessions.map((s) => {
          if (
            s.id === where.id &&
            (where.userId === undefined || s.userId === where.userId) &&
            matchesStatusFilter(s.status, where.status)
          ) {
            count += 1;
            return { ...s, ...data, updatedAt: new Date() };
          }
          return s;
        });
        return { count };
      },
    },
    video: {
      create: async ({ data }: { data: Partial<MockVideo> & { title: string; publicId: string; uploadedBy: string } }) => {
        const now = new Date();
        const created: MockVideo = {
          id: crypto.randomUUID(),
          title: data.title,
          description: data.description ?? null,
          expertName: data.expertName ?? 'Expert',
          category: data.category ?? 'Assembly',
          publicId: data.publicId,
          secureUrl: data.secureUrl ?? null,
          thumbnailUrl: data.thumbnailUrl ?? null,
          duration: data.duration ?? null,
          format: data.format ?? null,
          fileSize: data.fileSize ?? null,
          status: data.status ?? 'PENDING',
          source: data.source ?? 'UPLOAD',
          steps: data.steps ?? null,
          tools: data.tools ?? null,
          aiStatus: 'NOT_STARTED',
          aiMetadata: null,
          uploadedBy: data.uploadedBy,
          recordingSessionId: data.recordingSessionId ?? null,
          createdAt: now,
          updatedAt: now,
        };
        store.videos.push(created);
        return { ...created };
      },
      findUnique: async ({ where }: { where: { id: string } }) => {
        const found = store.videos.find((v) => v.id === where.id);
        return found ? { ...found } : null;
      },
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => {
        const found = store.videos.find((v) => v.id === where.id);
        if (!found) throw new Error('Not found');
        return { ...found };
      },
      findMany: async ({
        where,
        take = 50,
        skip = 0,
      }: {
        where: { uploadedBy: string; status?: string; category?: string };
        take?: number;
        skip?: number;
      }) => {
        return store.videos
          .filter(
            (v) =>
              v.uploadedBy === where.uploadedBy &&
              (!where.status || v.status === where.status) &&
              (!where.category || v.category === where.category)
          )
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .slice(skip, skip + take)
          .map((v) => ({ ...v }));
      },
      count: async ({
        where,
      }: {
        where: { uploadedBy: string; status?: string; category?: string };
      }) => {
        return store.videos.filter(
          (v) =>
            v.uploadedBy === where.uploadedBy &&
            (!where.status || v.status === where.status) &&
            (!where.category || v.category === where.category)
        ).length;
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<MockVideo>;
      }) => {
        const idx = store.videos.findIndex((v) => v.id === where.id);
        if (idx === -1) throw new Error('Not found');
        store.videos[idx] = {
          ...store.videos[idx],
          ...data,
          updatedAt: new Date(),
        };
        return { ...store.videos[idx] };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: {
          id: string;
          uploadedBy?: string;
          status?: string | { in?: string[] };
        };
        data: Partial<MockVideo>;
      }) => {
        let count = 0;
        store.videos = store.videos.map((v) => {
          if (
            v.id === where.id &&
            (where.uploadedBy === undefined || v.uploadedBy === where.uploadedBy) &&
            matchesStatusFilter(v.status, where.status)
          ) {
            count += 1;
            return { ...v, ...data, updatedAt: new Date() };
          }
          return v;
        });
        return { count };
      },
      delete: async ({ where }: { where: { id: string } }) => {
        const idx = store.videos.findIndex((v) => v.id === where.id);
        if (idx === -1) throw new Error('Not found');
        const [removed] = store.videos.splice(idx, 1);
        return removed;
      },
    },
    practiceSession: {
      findFirst: async ({
        where,
        include,
      }: {
        where: { userId?: string; videoId?: string; status?: string };
        include?: { stepResults?: unknown };
      }) => {
        const matches = store.practiceSessions
          .filter(
            (s) =>
              (where.userId === undefined || s.userId === where.userId) &&
              (where.videoId === undefined || s.videoId === where.videoId) &&
              (where.status === undefined || s.status === where.status)
          )
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        const found = matches[0];
        if (!found) return null;
        return {
          ...found,
          ...(include?.stepResults
            ? {
                stepResults: store.practiceStepResults
                  .filter((r) => r.practiceSessionId === found.id)
                  .sort((a, b) => a.stepNumber - b.stepNumber),
              }
            : {}),
        };
      },
      findUnique: async ({
        where,
        include,
      }: {
        where: { id: string };
        include?: { video?: boolean; stepResults?: unknown };
      }) => {
        const found = store.practiceSessions.find((s) => s.id === where.id);
        if (!found) return null;
        return {
          ...found,
          ...(include?.video
            ? { video: store.videos.find((v) => v.id === found.videoId) ?? null }
            : {}),
          ...(include?.stepResults
            ? {
                stepResults: store.practiceStepResults
                  .filter((r) => r.practiceSessionId === found.id)
                  .sort((a, b) => a.stepNumber - b.stepNumber),
              }
            : {}),
        };
      },
      create: async ({
        data,
        include,
      }: {
        data: {
          userId: string;
          videoId: string;
          status: MockPracticeSession['status'];
          currentStepIndex: number;
          completedStepsCount: number;
          totalStepsCount: number;
          stepResults?: {
            create: Array<{
              stepNumber: number;
              stepTitle: string;
              status: MockPracticeStepResult['status'];
            }>;
          };
        };
        include?: { stepResults?: unknown };
      }) => {
        const now = new Date();
        const created: MockPracticeSession = {
          id: crypto.randomUUID(),
          userId: data.userId,
          videoId: data.videoId,
          status: data.status,
          currentStepIndex: data.currentStepIndex,
          completedStepsCount: data.completedStepsCount,
          totalStepsCount: data.totalStepsCount,
          startedAt: now,
          completedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        store.practiceSessions.push(created);
        for (const r of data.stepResults?.create ?? []) {
          store.practiceStepResults.push({
            id: crypto.randomUUID(),
            practiceSessionId: created.id,
            stepNumber: r.stepNumber,
            stepTitle: r.stepTitle,
            status: r.status,
            confidence: 0,
            attempts: 0,
            feedback: null,
            detectedMistake: null,
            completedAt: null,
            createdAt: now,
            updatedAt: now,
          });
        }
        return {
          ...created,
          ...(include?.stepResults
            ? {
                stepResults: store.practiceStepResults
                  .filter((r) => r.practiceSessionId === created.id)
                  .sort((a, b) => a.stepNumber - b.stepNumber),
              }
            : {}),
        };
      },
      update: async ({
        where,
        data,
        include,
      }: {
        where: { id: string };
        data: Partial<MockPracticeSession>;
        include?: { stepResults?: unknown };
      }) => {
        const idx = store.practiceSessions.findIndex((s) => s.id === where.id);
        if (idx === -1) throw new Error('Not found');
        store.practiceSessions[idx] = {
          ...store.practiceSessions[idx],
          ...data,
          updatedAt: new Date(),
        };
        const updated = store.practiceSessions[idx];
        return {
          ...updated,
          ...(include?.stepResults
            ? {
                stepResults: store.practiceStepResults
                  .filter((r) => r.practiceSessionId === updated.id)
                  .sort((a, b) => a.stepNumber - b.stepNumber),
              }
            : {}),
        };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { userId?: string; videoId?: string; status?: string };
        data: Partial<MockPracticeSession>;
      }) => {
        let count = 0;
        store.practiceSessions = store.practiceSessions.map((s) => {
          if (
            (where.userId === undefined || s.userId === where.userId) &&
            (where.videoId === undefined || s.videoId === where.videoId) &&
            (where.status === undefined || s.status === where.status)
          ) {
            count += 1;
            return { ...s, ...data, updatedAt: new Date() };
          }
          return s;
        });
        return { count };
      },
    },
    practiceStepResult: {
      findUnique: async ({
        where,
      }: {
        where: {
          practiceSessionId_stepNumber: {
            practiceSessionId: string;
            stepNumber: number;
          };
        };
      }) => {
        return (
          store.practiceStepResults.find(
            (r) =>
              r.practiceSessionId ===
                where.practiceSessionId_stepNumber.practiceSessionId &&
              r.stepNumber === where.practiceSessionId_stepNumber.stepNumber
          ) ?? null
        );
      },
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: {
          practiceSessionId_stepNumber: {
            practiceSessionId: string;
            stepNumber: number;
          };
        };
        create: Partial<MockPracticeStepResult> & {
          practiceSessionId: string;
          stepNumber: number;
          stepTitle: string;
          status: MockPracticeStepResult['status'];
        };
        update: Partial<MockPracticeStepResult> & {
          attempts?: { increment: number };
        };
      }) => {
        const idx = store.practiceStepResults.findIndex(
          (r) =>
            r.practiceSessionId ===
              where.practiceSessionId_stepNumber.practiceSessionId &&
            r.stepNumber === where.practiceSessionId_stepNumber.stepNumber
        );
        const now = new Date();
        if (idx === -1) {
          const created: MockPracticeStepResult = {
            id: crypto.randomUUID(),
            practiceSessionId: create.practiceSessionId,
            stepNumber: create.stepNumber,
            stepTitle: create.stepTitle,
            status: create.status,
            confidence: create.confidence ?? 0,
            attempts: create.attempts ?? 1,
            feedback: create.feedback ?? null,
            detectedMistake: create.detectedMistake ?? null,
            completedAt: create.completedAt ?? null,
            createdAt: now,
            updatedAt: now,
          };
          store.practiceStepResults.push(created);
          return created;
        }
        const cur = store.practiceStepResults[idx];
        const inc = update.attempts?.increment ?? 0;
        const { attempts: _ignored, ...restUpdate } = update;
        store.practiceStepResults[idx] = {
          ...cur,
          ...restUpdate,
          attempts: cur.attempts + inc,
          updatedAt: now,
        };
        return store.practiceStepResults[idx];
      },
      count: async ({
        where,
      }: {
        where: { practiceSessionId: string; status: string };
      }) => {
        return store.practiceStepResults.filter(
          (r) =>
            r.practiceSessionId === where.practiceSessionId &&
            r.status === where.status
        ).length;
      },
    },
  };
  return client;
}

if (!useLiveDb) {
  vi.mock('../src/config/database', () => ({
    prisma: createMockPrismaClient(),
  }));
}

import { app } from '../src/app';
import { prisma } from '../src/config/database';
import { aiService } from '../src/services/ai.service';
import { storageService } from '../src/services/storage.service';

describe('SkillTwin Backend API Integration & Security Tests', () => {
  const uniqueSuffix = Date.now();
  const userAEmail = `expert-a-${uniqueSuffix}@skilltwin.test`;
  const userBEmail = `expert-b-${uniqueSuffix}@skilltwin.test`;
  let userAToken = '';
  let userBToken = '';
  let userAId = '';
  let userBId = '';

  let recordingSessionId = '';
  let uploadedVideoId = '';
  let uploadedPublicId = '';

  beforeAll(async () => {
    await prisma.$connect();
  });

  afterAll(async () => {
    if (userAId || userBId) {
      await prisma.user.deleteMany({
        where: { id: { in: [userAId, userBId].filter(Boolean) } },
      });
    }
    await prisma.$disconnect();
  });

  it('GET /api/health returns healthy status and DB connectivity', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('ok');
    expect(res.body.data.database).toBe('connected');
  });

  it('registers users, supports login/demo session, and enforces auth on protected routes', async () => {
    const unauthRes = await request(app).get('/api/videos');
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.body.success).toBe(false);

    const regA = await request(app).post('/api/auth/register').send({
      name: 'Expert A',
      email: userAEmail,
      password: 'Password123!',
    });
    expect(regA.status).toBe(201);
    expect(regA.body.data.token).toBeTruthy();
    userAToken = regA.body.data.token;
    userAId = regA.body.data.user.id;

    const loginA = await request(app).post('/api/auth/login').send({
      email: userAEmail,
      password: 'Password123!',
    });
    expect(loginA.status).toBe(200);
    expect(loginA.body.data.token).toBeTruthy();

    const regB = await request(app).post('/api/auth/register').send({
      name: 'Expert B',
      email: userBEmail,
      password: 'Password123!',
    });
    expect(regB.status).toBe(201);
    userBToken = regB.body.data.token;
    userBId = regB.body.data.user.id;

    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${userAToken}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.user.email).toBe(userAEmail);
  });

  it('manages recording session lifecycle: start, cancel, complete, and prevent duplicate completion', async () => {
    const startCancel = await request(app)
      .post('/api/recordings/start')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ title: 'Cancelled take', description: 'Camera unfocused' });
    expect(startCancel.status).toBe(201);
    const cancelId = startCancel.body.data.session.id;

    const cancelRes = await request(app)
      .post(`/api/recordings/${cancelId}/cancel`)
      .set('Authorization', `Bearer ${userAToken}`);
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.session.status).toBe('CANCELLED');

    const completeAfterCancel = await request(app)
      .post(`/api/recordings/${cancelId}/complete`)
      .set('Authorization', `Bearer ${userAToken}`)
      .send({});
    expect(completeAfterCancel.status).toBe(400);

    const startComplete = await request(app)
      .post('/api/recordings/start')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ title: 'Standalone session' });
    expect(startComplete.status).toBe(201);
    const standaloneId = startComplete.body.data.session.id;

    const completeRes = await request(app)
      .post(`/api/recordings/${standaloneId}/complete`)
      .set('Authorization', `Bearer ${userAToken}`)
      .send({});
    expect(completeRes.status).toBe(200);
    expect(completeRes.body.data.session.status).toBe('COMPLETED');
    expect(completeRes.body.data.session.completedAt).toBeTruthy();

    const duplicateComplete = await request(app)
      .post(`/api/recordings/${standaloneId}/complete`)
      .set('Authorization', `Bearer ${userAToken}`)
      .send({});
    expect(duplicateComplete.status).toBe(409);

    const startMain = await request(app)
      .post('/api/recordings/start')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({
        title: 'Panel assembly torque check',
        description: 'Live recorded demonstration',
      });
    expect(startMain.status).toBe(201);
    recordingSessionId = startMain.body.data.session.id;
  });

  it('rejects invalid upload formats and oversized files during upload/init', async () => {
    const badMime = await request(app)
      .post('/api/videos/upload/init')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({
        title: 'Invalid file',
        fileName: 'malware.exe',
        fileSize: 1024,
        mimeType: 'application/x-msdownload',
      });
    expect(badMime.status).toBe(400);

    const badSize = await request(app)
      .post('/api/videos/upload/init')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({
        title: 'Too huge',
        fileName: 'huge.mp4',
        fileSize: 5 * 1024 * 1024 * 1024,
        mimeType: 'video/mp4',
      });
    expect(badSize.status).toBe(400);
  });

  it('generates valid Cloudinary signed parameters via StorageService', () => {
    const signed = storageService.generateSignedUploadParams('vid_test_slug');
    const expectedSig = cloudinary.utils.api_sign_request(
      {
        allowed_formats: signed.allowedFormats.join(','),
        folder: signed.folder,
        public_id: signed.publicId,
        timestamp: signed.timestamp,
      },
      process.env.CLOUDINARY_API_SECRET!
    );
    expect(signed.folder).toBe('skilltwin/videos');
    expect(signed.fullPublicId).toBe('skilltwin/videos/vid_test_slug');
    expect(signed.signature).toBe(expectedSig);
    expect(signed.uploadUrl).toContain('https://api.cloudinary.com/v1_1/');
  });

  it('initializes upload, verifies completion, lists, retrieves, updates, enforces ownership, and deletes video', async () => {
    const initRes = await request(app)
      .post('/api/videos/upload/init')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({
        title: 'Panel assembly demo',
        description: 'Torque sequence recording',
        expertName: 'R. Sharma',
        category: 'Assembly',
        fileName: 'panel_assembly.webm',
        fileSize: 4_500_000,
        mimeType: 'video/webm',
        source: 'record',
        recordingSessionId,
      });

    expect(initRes.status).toBe(201);
    expect(initRes.body.data.video.status).toBe('PENDING');
    expect(initRes.body.data.uploadParams.folder).toBe('skilltwin/videos');
    expect(initRes.body.data.uploadParams.signature).toMatch(/^[a-f0-9]{40}$/);

    uploadedVideoId = initRes.body.data.video.id;
    uploadedPublicId = initRes.body.data.video.publicId;

    const sessionCheck = await request(app)
      .get(`/api/recordings/${recordingSessionId}`)
      .set('Authorization', `Bearer ${userAToken}`);
    expect(sessionCheck.status).toBe(200);
    expect(sessionCheck.body.data.session.status).toBe('UPLOADING');

    const mismatchRes = await request(app)
      .post('/api/videos/upload/complete')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({
        videoId: uploadedVideoId,
        publicId: 'skilltwin/videos/tampered_id',
      });
    expect(mismatchRes.status).toBe(400);

    const unauthComplete = await request(app)
      .post('/api/videos/upload/complete')
      .set('Authorization', `Bearer ${userBToken}`)
      .send({ videoId: uploadedVideoId });
    expect(unauthComplete.status).toBe(403);

    const verifySpy = vi
      .spyOn(storageService, 'verifyAndFetchVideoAsset')
      .mockResolvedValue({
        publicId: uploadedPublicId,
        secureUrl: `https://res.cloudinary.com/test-cloud/video/upload/v1/${uploadedPublicId}.webm`,
        thumbnailUrl: `https://res.cloudinary.com/test-cloud/video/upload/v1/${uploadedPublicId}.jpg`,
        duration: 145,
        format: 'webm',
        fileSize: 4_500_000,
        width: 1280,
        height: 720,
      });

    const completeRes = await request(app)
      .post('/api/videos/upload/complete')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({
        videoId: uploadedVideoId,
        publicId: uploadedPublicId,
      });

    expect(completeRes.status).toBe(200);
    expect(completeRes.body.data.video.status).toBe('READY');
    expect(completeRes.body.data.video.secureUrl).toContain('https://');
    expect(completeRes.body.data.video.duration).toBe(145);
    verifySpy.mockRestore();

    const completedSession = await request(app)
      .get(`/api/recordings/${recordingSessionId}`)
      .set('Authorization', `Bearer ${userAToken}`);
    expect(completedSession.status).toBe(200);
    expect(completedSession.body.data.session.status).toBe('COMPLETED');

    const dupComplete = await request(app)
      .post('/api/videos/upload/complete')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ videoId: uploadedVideoId });
    expect(dupComplete.status).toBe(409);

    const listA = await request(app)
      .get('/api/videos')
      .set('Authorization', `Bearer ${userAToken}`);
    expect(listA.status).toBe(200);
    expect(
      listA.body.data.videos.some((v: { id: string }) => v.id === uploadedVideoId)
    ).toBe(true);

    const listB = await request(app)
      .get('/api/videos')
      .set('Authorization', `Bearer ${userBToken}`);
    expect(listB.status).toBe(200);
    expect(listB.body.data.videos).toHaveLength(0);

    const getA = await request(app)
      .get(`/api/videos/${uploadedVideoId}`)
      .set('Authorization', `Bearer ${userAToken}`);
    expect(getA.status).toBe(200);
    expect(getA.body.data.video.playbackUrl).toContain('https://');

    const getB = await request(app)
      .get(`/api/videos/${uploadedVideoId}`)
      .set('Authorization', `Bearer ${userBToken}`);
    expect(getB.status).toBe(403);

    const patchRes = await request(app)
      .patch(`/api/videos/${uploadedVideoId}`)
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ title: 'Updated panel assembly' });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.video.title).toBe('Updated panel assembly');

    // AI instruction generation & Q&A endpoints
    const enqueueSpy = vi
      .spyOn(aiService, 'enqueueVideoAnalysis')
      .mockImplementation(() => undefined);
    const analyzeB = await request(app)
      .post(`/api/videos/${uploadedVideoId}/analyze`)
      .set('Authorization', `Bearer ${userBToken}`);
    expect(analyzeB.status).toBe(403);

    const analyzeA = await request(app)
      .post(`/api/videos/${uploadedVideoId}/analyze`)
      .set('Authorization', `Bearer ${userAToken}`);
    expect(analyzeA.status).toBe(202);
    expect(analyzeA.body.data.video.aiStatus).toBe('QUEUED');
    expect(enqueueSpy).toHaveBeenCalledWith(uploadedVideoId);
    enqueueSpy.mockRestore();

    const askSpy = vi.spyOn(aiService, 'askQuestion').mockResolvedValue({
      answer: 'Torque to 1.5 Nm after hand-starting all fasteners [01:14].',
      citations: [
        {
          start: 74,
          end: 95,
          timestamp: '01:14',
          text: 'Tighten each fastener to 1.5 Nm.',
        },
      ],
      responseTimeSeconds: 0.42,
    });

    const askB = await request(app)
      .post(`/api/videos/${uploadedVideoId}/ask`)
      .set('Authorization', `Bearer ${userBToken}`)
      .send({ question: 'What torque spec is used?' });
    expect(askB.status).toBe(403);

    const askA = await request(app)
      .post(`/api/videos/${uploadedVideoId}/ask`)
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ question: 'What torque spec is used?', currentSeconds: 74 });
    expect(askA.status).toBe(200);
    expect(askA.body.data.answer).toContain('1.5 Nm');
    expect(askA.body.data.citations).toHaveLength(1);
    askSpy.mockRestore();

    // Try It Yourself Practice Session & Step Evaluation flow
    await request(app)
      .patch(`/api/videos/${uploadedVideoId}`)
      .set('Authorization', `Bearer ${userAToken}`)
      .send({
        steps: [
          {
            id: 'step-1',
            title: 'Place panel onto fixture',
            timestamp: '00:00',
            seconds: 0,
            transcript: 'Seat the panel onto the datum pins.',
            boxes: [],
            whyNote: 'Prevents misalignment.',
          },
        ],
      });

    const startPracticeB = await request(app)
      .post('/api/practice/start')
      .set('Authorization', `Bearer ${userBToken}`)
      .send({ videoId: uploadedVideoId });
    expect(startPracticeB.status).toBe(403);

    const startPracticeA = await request(app)
      .post('/api/practice/start')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ videoId: uploadedVideoId });
    expect(startPracticeA.status).toBe(201);
    const practiceSessionId = startPracticeA.body.data.session.id;
    expect(startPracticeA.body.data.session.totalStepsCount).toBe(1);

    const compareSpy = vi.spyOn(aiService, 'comparePracticeStep');

    // Uncertain detection must not mark step completed
    compareSpy.mockResolvedValueOnce({
      stepCompleted: false,
      status: 'NEEDS_CORRECTION',
      confidence: 0.42,
      matchedCriteria: 'Panel edge is misaligned.',
      detectedMistake: 'Panel is not seated flat on the fixture.',
      instructionFeedback: 'Align the panel corners with the fixture datum pins.',
      voicePrompt: 'Align the panel corners with the fixture pins.',
      usedVlm: true,
      latencySeconds: 1.2,
    });

    const evalFail = await request(app)
      .post(`/api/practice/${practiceSessionId}/evaluate`)
      .set('Authorization', `Bearer ${userAToken}`)
      .send({
        stepIndex: 0,
        frameBase64: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2w==',
        telemetry: {
          handsDetectedCount: 2,
          poseVisible: true,
          handActivityLevel: 'active_manipulation',
          bimanualCoordination: true,
          workspaceZone: 'centered',
          dwellSeconds: 2.4,
        },
      });
    expect(evalFail.status).toBe(200);
    expect(evalFail.body.data.evaluation.stepCompleted).toBe(false);
    expect(evalFail.body.data.session.completedStepsCount).toBe(0);

    // High-confidence verification completes the step and practice session
    compareSpy.mockResolvedValueOnce({
      stepCompleted: true,
      status: 'COMPLETED',
      confidence: 0.91,
      matchedCriteria: 'Panel sits flush on fixture.',
      detectedMistake: null,
      instructionFeedback: 'Great job! Panel is aligned.',
      voicePrompt: 'Great job, step completed.',
      usedVlm: true,
      latencySeconds: 1.1,
    });

    const evalPass = await request(app)
      .post(`/api/practice/${practiceSessionId}/evaluate`)
      .set('Authorization', `Bearer ${userAToken}`)
      .send({
        stepIndex: 0,
        frameBase64: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2w==',
        telemetry: {
          handsDetectedCount: 2,
          poseVisible: true,
          handActivityLevel: 'steady',
          bimanualCoordination: true,
          workspaceZone: 'centered',
          dwellSeconds: 3.1,
        },
      });
    expect(evalPass.status).toBe(200);
    expect(evalPass.body.data.evaluation.stepCompleted).toBe(true);
    expect(evalPass.body.data.session.completedStepsCount).toBe(1);
    expect(evalPass.body.data.session.status).toBe('COMPLETED');
    compareSpy.mockRestore();

    const latestPractice = await request(app)
      .get(`/api/practice/video/${uploadedVideoId}`)
      .set('Authorization', `Bearer ${userAToken}`);
    expect(latestPractice.status).toBe(200);
    expect(latestPractice.body.data.session.status).toBe('COMPLETED');

    const delB = await request(app)
      .delete(`/api/videos/${uploadedVideoId}`)
      .set('Authorization', `Bearer ${userBToken}`);
    expect(delB.status).toBe(403);

    const delSpy = vi
      .spyOn(storageService, 'deleteVideoAsset')
      .mockResolvedValue({ deleted: true, result: 'ok' });

    const delA = await request(app)
      .delete(`/api/videos/${uploadedVideoId}`)
      .set('Authorization', `Bearer ${userAToken}`);
    expect(delA.status).toBe(200);
    expect(delSpy).toHaveBeenCalledWith(uploadedPublicId);
    delSpy.mockRestore();

    const getAfterDel = await request(app)
      .get(`/api/videos/${uploadedVideoId}`)
      .set('Authorization', `Bearer ${userAToken}`);
    expect(getAfterDel.status).toBe(404);
  });
});
