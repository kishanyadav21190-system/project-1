import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { AiProcessingStatus, type Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { env } from '../config/env';
import { AppError } from '../utils/AppError';

export interface AiAnalyzeResponse {
  workflowVersion?: number;
  provider?: string;
  skillVideoId: string;
  language: string;
  duration: number;
  summary: string;
  tools: string[];
  steps: Array<{
    id: string;
    stepNumber?: number;
    title: string;
    timestamp: string;
    seconds: number;
    endSeconds?: number;
    expectedAction?: string;
    toolsRequired?: string[];
    expectedPostureOrHandCue?: string;
    commonMistakes?: string[];
    verificationCriteria?: string;
    transcript: string;
    boxes: unknown[];
    whyNote?: string;
  }>;
  suggestedQuestions: string[];
  transcript: string;
  chunkCount: number;
}

export interface AiCitation {
  start: number;
  end: number;
  timestamp: string;
  text: string;
}

export interface AiAskResponse {
  answer: string;
  citations: AiCitation[];
  responseTimeSeconds: number;
}

export interface PracticeCompareInput {
  stepNumber: number;
  stepTitle: string;
  expectedAction: string;
  toolsRequired: string[];
  expectedPostureOrHandCue: string;
  commonMistakes: string[];
  verificationCriteria: string;
  frameBase64: string;
  telemetry: {
    handsDetectedCount: number;
    poseVisible: boolean;
    handActivityLevel: string;
    bimanualCoordination: boolean;
    workspaceZone: string;
    dwellSeconds: number;
  };
  forceCheck?: boolean;
}

export interface PracticeCompareResponse {
  stepCompleted: boolean;
  status: 'PENDING' | 'NEEDS_CORRECTION' | 'COMPLETED';
  confidence: number;
  matchedCriteria: string;
  detectedMistake: string | null;
  instructionFeedback: string;
  voicePrompt: string;
  usedVlm: boolean;
  provider?: string;
  latencySeconds: number;
}

function resolveSkillDir(): string {
  // Works from both src/services and dist/services
  const candidates = [
    path.resolve(__dirname, '../../../skill'),
    path.resolve(process.cwd(), '../skill'),
    path.resolve(process.cwd(), 'skill'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'ai_server.py'))) {
      return dir;
    }
  }
  return candidates[0];
}

function resolvePythonExecutable(skillDir: string): string {
  const winVenv = path.join(skillDir, '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(winVenv)) return winVenv;
  const unixVenv = path.join(skillDir, '.venv', 'bin', 'python');
  if (fs.existsSync(unixVenv)) return unixVenv;
  return process.platform === 'win32' ? 'python' : 'python3';
}

export class AiService {
  private childProcess: ChildProcess | null = null;
  private startupPromise: Promise<void> | null = null;
  private readonly inFlightJobs = new Set<string>();

  private async isServiceHealthy(): Promise<boolean> {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);
      const resp = await fetch(`${env.AI_SERVICE_URL}/health`, {
        signal: controller.signal,
      });
      clearTimeout(timeout);
      return resp.ok;
    } catch {
      return false;
    }
  }

  async ensureAiServiceReady(): Promise<void> {
    if (await this.isServiceHealthy()) return;

    if (!env.AI_SERVICE_AUTO_START) {
      throw new AppError(
        'Skill AI service is not running. Start skill/ai_server.py first.',
        503,
        'AI_SERVICE_UNAVAILABLE'
      );
    }

    if (!this.startupPromise) {
      this.startupPromise = (async () => {
        const skillDir = resolveSkillDir();
        const serverScript = path.join(skillDir, 'ai_server.py');
        if (!fs.existsSync(serverScript)) {
          throw new AppError(
            'Skill AI server script (skill/ai_server.py) was not found.',
            503,
            'AI_SERVICE_UNAVAILABLE'
          );
        }

        const pythonExe = resolvePythonExecutable(skillDir);
        const parsedUrl = new URL(env.AI_SERVICE_URL);
        const port = parsedUrl.port || '8000';

        if (!this.childProcess || this.childProcess.killed) {
          this.childProcess = spawn(
            pythonExe,
            ['-m', 'uvicorn', 'ai_server:app', '--host', '127.0.0.1', '--port', port],
            {
              cwd: skillDir,
              stdio: ['ignore', 'pipe', 'pipe'],
              windowsHide: true,
            }
          );

          this.childProcess.stdout?.on('data', (chunk: Buffer) => {
            const text = chunk.toString().trim();
            if (text) console.log(`[skill-ai] ${text}`);
          });
          this.childProcess.stderr?.on('data', (chunk: Buffer) => {
            const text = chunk.toString().trim();
            if (text) console.log(`[skill-ai] ${text}`);
          });
          this.childProcess.on('exit', () => {
            this.childProcess = null;
          });
        }

        const deadline = Date.now() + 60_000;
        while (Date.now() < deadline) {
          if (await this.isServiceHealthy()) {
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 600));
        }

        throw new AppError(
          'Timed out waiting for the Skill AI service to start.',
          503,
          'AI_SERVICE_TIMEOUT'
        );
      })().finally(() => {
        this.startupPromise = null;
      });
    }

    return this.startupPromise;
  }

  enqueueVideoAnalysis(videoId: string): void {
    if (this.inFlightJobs.has(videoId)) return;
    this.inFlightJobs.add(videoId);

    void this.runVideoAnalysis(videoId).finally(() => {
      this.inFlightJobs.delete(videoId);
    });
  }

  async runVideoAnalysis(videoId: string): Promise<void> {
    const video = await prisma.video.findUnique({
      where: { id: videoId },
    });

    if (!video || !video.secureUrl) {
      return;
    }

    await prisma.video.update({
      where: { id: videoId },
      data: { aiStatus: AiProcessingStatus.QUEUED },
    });

    try {
      await this.ensureAiServiceReady();

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10 * 60_000);
      const response = await fetch(`${env.AI_SERVICE_URL}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoId: video.id,
          videoUrl: video.secureUrl,
          title: video.title,
          description: video.description,
        }),
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (!response.ok) {
        let detail = `AI analysis failed (${response.status})`;
        try {
          const errJson = (await response.json()) as { detail?: string };
          if (errJson.detail) detail = errJson.detail;
        } catch {
          // Ignore invalid JSON
        }
        throw new Error(detail);
      }

      const result = (await response.json()) as AiAnalyzeResponse;

      await prisma.video.update({
        where: { id: videoId },
        data: {
          steps: result.steps as unknown as Prisma.InputJsonValue,
          tools: result.tools as unknown as Prisma.InputJsonValue,
          duration: video.duration ?? result.duration,
          description: video.description?.trim() ? video.description : result.summary,
          aiStatus: AiProcessingStatus.COMPLETED,
          aiMetadata: {
            workflowVersion: result.workflowVersion ?? 1,
            provider: result.provider ?? 'ollama:qwen3-vl:2b',
            skillVideoId: result.skillVideoId,
            language: result.language,
            summary: result.summary,
            suggestedQuestions: result.suggestedQuestions,
            transcript: result.transcript,
            chunkCount: result.chunkCount,
            analyzedAt: new Date().toISOString(),
          } as Prisma.InputJsonValue,
        },
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unexpected AI analysis failure';
      console.error(`AI analysis failed for video ${videoId}:`, message);
      await prisma.video
        .update({
          where: { id: videoId },
          data: {
            aiStatus: AiProcessingStatus.FAILED,
            aiMetadata: {
              error: message,
              failedAt: new Date().toISOString(),
            } as Prisma.InputJsonValue,
          },
        })
        .catch(() => {});
    }
  }

  async askQuestion(
    video: {
      id: string;
      title: string;
      steps: unknown;
      aiMetadata: unknown;
    },
    question: string,
    currentSeconds?: number
  ): Promise<AiAskResponse> {
    await this.ensureAiServiceReady();

    const meta =
      video.aiMetadata && typeof video.aiMetadata === 'object'
        ? (video.aiMetadata as Record<string, unknown>)
        : {};

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60_000);
    const response = await fetch(`${env.AI_SERVICE_URL}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        videoId: video.id,
        skillVideoId:
          typeof meta.skillVideoId === 'string' ? meta.skillVideoId : undefined,
        question,
        currentSeconds,
        title: video.title,
        transcript: typeof meta.transcript === 'string' ? meta.transcript : undefined,
        steps: Array.isArray(video.steps) ? video.steps : undefined,
      }),
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!response.ok) {
      let detail = `AI Q&A failed (${response.status})`;
      try {
        const errJson = (await response.json()) as { detail?: string };
        if (errJson.detail) detail = errJson.detail;
      } catch {
        // Ignore invalid JSON
      }
      throw new AppError(detail, 502, 'AI_QA_FAILED');
    }

    return (await response.json()) as AiAskResponse;
  }

  async comparePracticeStep(
    input: PracticeCompareInput
  ): Promise<PracticeCompareResponse> {
    await this.ensureAiServiceReady();

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120_000);
    const response = await fetch(`${env.AI_SERVICE_URL}/compare-step`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!response.ok) {
      let detail = `Step comparison failed (${response.status})`;
      try {
        const errJson = (await response.json()) as { detail?: string };
        if (errJson.detail) detail = errJson.detail;
      } catch {
        // Ignore invalid JSON
      }
      throw new AppError(detail, 502, 'AI_COMPARE_FAILED');
    }

    return (await response.json()) as PracticeCompareResponse;
  }

  async streamComparePracticeStep(
    input: PracticeCompareInput,
    onChunk: (chunk: {
      status: 'PENDING' | 'NEEDS_CORRECTION' | 'COMPLETED';
      detectedMistake: string | null;
      instructionFeedback: string;
    }) => void
  ): Promise<PracticeCompareResponse> {
    await this.ensureAiServiceReady();

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120_000);
    const response = await fetch(`${env.AI_SERVICE_URL}/compare-step-stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!response.ok || !response.body) {
      return this.comparePracticeStep(input);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalResult: PracticeCompareResponse | null = null;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);
        if (line) {
          try {
            const event = JSON.parse(line) as
              | {
                  type: 'chunk';
                  status: 'PENDING' | 'NEEDS_CORRECTION' | 'COMPLETED';
                  detectedMistake: string | null;
                  instructionFeedback: string;
                }
              | { type: 'result'; evaluation: PracticeCompareResponse };
            if (event.type === 'chunk') {
              onChunk({
                status: event.status,
                detectedMistake: event.detectedMistake,
                instructionFeedback: event.instructionFeedback,
              });
            } else if (event.type === 'result') {
              finalResult = event.evaluation;
            }
          } catch {
            // Ignore malformed stream line
          }
        }
        newlineIdx = buffer.indexOf('\n');
      }
    }

    if (!finalResult) {
      throw new AppError(
        'Streaming step comparison ended without a final evaluation',
        502,
        'AI_COMPARE_FAILED'
      );
    }

    return finalResult;
  }

  warmupPracticeModel(): void {
    void (async () => {
      try {
        await this.ensureAiServiceReady();
        await fetch(`${env.AI_SERVICE_URL}/warmup`, { method: 'POST' });
      } catch {
        // Best-effort background warmup
      }
    })();
  }

  shutdown(): void {
    if (this.childProcess && !this.childProcess.killed) {
      this.childProcess.kill();
      this.childProcess = null;
    }
  }
}

export const aiService = new AiService();
