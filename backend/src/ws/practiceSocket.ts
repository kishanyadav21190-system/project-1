import type { Server as HttpServer } from 'node:http';
import jwt from 'jsonwebtoken';
import { WebSocket, WebSocketServer } from 'ws';
import { prisma } from '../config/database';
import { env } from '../config/env';
import { practiceService } from '../modules/practice/practice.service';
import { aiService } from '../services/ai.service';

interface TelemetryPayload {
  handsDetectedCount: number;
  poseVisible: boolean;
  handActivityLevel: 'idle' | 'steady' | 'active_manipulation';
  bimanualCoordination: boolean;
  workspaceZone: 'centered' | 'left' | 'right' | 'out_of_frame';
  dwellSeconds: number;
}

type ClientWsMessage =
  | {
      type: 'telemetry';
      stepIndex: number;
      autoObserve: boolean;
      telemetry: TelemetryPayload;
    }
  | {
      type: 'snapshot';
      sessionId?: string;
      stepIndex: number;
      frameBase64: string;
      forceCheck?: boolean;
      telemetry: TelemetryPayload;
      stepContext?: {
        stepTitle: string;
        expectedAction: string;
        toolsRequired: string[];
        expectedPostureOrHandCue: string;
        commonMistakes: string[];
        verificationCriteria: string;
      };
    };

function sendJson(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

export function attachPracticeWebSocket(server: HttpServer): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', async (req, socket, head) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      if (url.pathname !== '/ws/practice') {
        return;
      }

      const token = url.searchParams.get('token')?.trim();
      if (!token) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      const decoded = jwt.verify(token, env.JWT_SECRET) as { sub: string };
      const user = await prisma.user.findUnique({
        where: { id: decoded.sub },
        select: { id: true, name: true },
      });

      if (!user) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, user.id);
      });
    } catch {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
    }
  });

  wss.on('connection', (ws: WebSocket, userId: string) => {
    let isEvaluating = false;
    let lastEvaluationAt = 0;
    let lastWarningAt = 0;
    let prevActivityLevel: TelemetryPayload['handActivityLevel'] = 'idle';

    aiService.warmupPracticeModel();
    sendJson(ws, { type: 'connected', message: 'Real-time AI coach connected' });

    ws.on('message', async (rawData) => {
      let msg: ClientWsMessage;
      try {
        msg = JSON.parse(rawData.toString()) as ClientWsMessage;
      } catch {
        return;
      }

      if (msg.type === 'telemetry') {
        const tel = msg.telemetry;
        const now = Date.now();

        // Instant server-side warning if hands disappear or drift out of frame
        if (
          (tel.handsDetectedCount === 0 || tel.workspaceZone === 'out_of_frame') &&
          now - lastWarningAt >= 6500
        ) {
          lastWarningAt = now;
          const mistake =
            tel.handsDetectedCount === 0
              ? 'Hands are not visible in the camera frame.'
              : 'Hands are too close to the edge of the frame.';
          const feedback =
            tel.handsDetectedCount === 0
              ? 'Bring both hands and your tools into the center of the camera view.'
              : 'Center your hands and parts in the middle of the camera view.';
          sendJson(ws, {
            type: 'coach_warning',
            status: 'NEEDS_CORRECTION',
            detectedMistake: mistake,
            instructionFeedback: feedback,
            voicePrompt: feedback,
          });
        }

        // Smart motion-event trigger: evaluate when hand motion settles OR every 4s during steady/active work
        const settledAfterAction =
          prevActivityLevel === 'active_manipulation' &&
          tel.handActivityLevel === 'steady';
        prevActivityLevel = tel.handActivityLevel;

        if (
          msg.autoObserve &&
          !isEvaluating &&
          tel.handsDetectedCount > 0 &&
          tel.workspaceZone !== 'out_of_frame' &&
          tel.dwellSeconds >= 1.0
        ) {
          const minGap = settledAfterAction ? 2500 : 4200;
          if (now - lastEvaluationAt >= minGap) {
            lastEvaluationAt = now;
            sendJson(ws, { type: 'request_snapshot', stepIndex: msg.stepIndex });
          }
        }
        return;
      }

      if (msg.type === 'snapshot') {
        if (isEvaluating) return;
        isEvaluating = true;
        lastEvaluationAt = Date.now();

        try {
          let stepsList = null;
          let stepCtx = msg.stepContext
            ? {
                stepNumber: msg.stepIndex + 1,
                ...msg.stepContext,
              }
            : null;

          if (msg.sessionId) {
            const loaded = await practiceService.getSessionStepContext(
              msg.sessionId,
              userId,
              msg.stepIndex
            );
            stepsList = loaded.steps;
            stepCtx = loaded.stepContext;
          }

          if (!stepCtx) {
            sendJson(ws, {
              type: 'evaluation_error',
              message: 'Missing step context for evaluation.',
            });
            return;
          }

          sendJson(ws, { type: 'evaluation_started', stepIndex: msg.stepIndex });

          const evaluation = await aiService.streamComparePracticeStep(
            {
              ...stepCtx,
              frameBase64: msg.frameBase64,
              telemetry: msg.telemetry,
              forceCheck: msg.forceCheck,
            },
            (chunk) => {
              sendJson(ws, {
                type: 'evaluation_chunk',
                stepIndex: msg.stepIndex,
                ...chunk,
              });
            }
          );

          let updatedSession = null;
          if (msg.sessionId) {
            updatedSession = await practiceService.persistStepEvaluation(
              msg.sessionId,
              userId,
              msg.stepIndex,
              stepsList,
              evaluation
            );
          }

          sendJson(ws, {
            type: 'evaluation_complete',
            stepIndex: msg.stepIndex,
            session: updatedSession,
            evaluation,
          });
        } catch (error) {
          sendJson(ws, {
            type: 'evaluation_error',
            message:
              error instanceof Error
                ? error.message
                : 'Real-time evaluation failed.',
          });
        } finally {
          isEvaluating = false;
        }
      }
    });
  });

  return wss;
}
