import type { NextFunction, Request, Response } from 'express';
import { sendSuccess } from '../../utils/apiResponse';
import { recordingService } from './recording.service';
import type { CompleteRecordingInput, StartRecordingInput } from './recording.validation';

export class RecordingController {
  async start(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const session = await recordingService.startSession(
        req.user!.id,
        req.body as StartRecordingInput
      );
      sendSuccess(res, { session }, 'Recording session started', 201);
    } catch (error) {
      next(error);
    }
  }

  async list(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const sessions = await recordingService.listUserSessions(req.user!.id);
      sendSuccess(res, { sessions }, 'Recording sessions fetched');
    } catch (error) {
      next(error);
    }
  }

  async getById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const session = await recordingService.getSessionById(
        String(req.params.id),
        req.user!.id
      );
      sendSuccess(res, { session }, 'Recording session fetched');
    } catch (error) {
      next(error);
    }
  }

  async markUploading(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const session = await recordingService.markUploading(
        String(req.params.id),
        req.user!.id
      );
      sendSuccess(res, { session }, 'Recording session marked as uploading');
    } catch (error) {
      next(error);
    }
  }

  async complete(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const session = await recordingService.completeSession(
        String(req.params.id),
        req.user!.id,
        req.body as CompleteRecordingInput
      );
      sendSuccess(res, { session }, 'Recording session completed');
    } catch (error) {
      next(error);
    }
  }

  async cancel(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const session = await recordingService.cancelSession(
        String(req.params.id),
        req.user!.id
      );
      sendSuccess(res, { session }, 'Recording session cancelled');
    } catch (error) {
      next(error);
    }
  }
}

export const recordingController = new RecordingController();
