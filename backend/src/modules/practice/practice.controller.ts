import type { NextFunction, Request, Response } from 'express';
import { sendSuccess } from '../../utils/apiResponse';
import { aiService } from '../../services/ai.service';
import { practiceService } from './practice.service';
import type {
  AdvanceStepInput,
  EvaluatePreviewInput,
  EvaluateStepInput,
  StartPracticeInput,
} from './practice.validation';

export class PracticeController {
  async start(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const session = await practiceService.startOrResumeSession(
        req.user!.id,
        req.body as StartPracticeInput
      );
      sendSuccess(res, { session }, 'Practice session ready', 201);
    } catch (error) {
      next(error);
    }
  }

  async getLatestForVideo(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const session = await practiceService.getLatestForVideo(
        req.user!.id,
        String(req.params.videoId)
      );
      sendSuccess(res, { session }, 'Latest practice progress fetched');
    } catch (error) {
      next(error);
    }
  }

  async evaluateStep(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const result = await practiceService.evaluateStep(
        String(req.params.id),
        req.user!.id,
        req.body as EvaluateStepInput
      );
      sendSuccess(res, result, 'Step evaluated');
    } catch (error) {
      next(error);
    }
  }

  async setStep(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const body = req.body as AdvanceStepInput;
      const session = await practiceService.setCurrentStep(
        String(req.params.id),
        req.user!.id,
        body.stepIndex
      );
      sendSuccess(res, { session }, 'Active step updated');
    } catch (error) {
      next(error);
    }
  }

  async warmup(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      aiService.warmupPracticeModel();
      sendSuccess(res, { warmingUp: true }, 'Local AI model warmup triggered');
    } catch (error) {
      next(error);
    }
  }

  async evaluatePreview(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const result = await practiceService.evaluatePreviewStep(
        req.body as EvaluatePreviewInput
      );
      sendSuccess(res, result, 'Preview step evaluated');
    } catch (error) {
      next(error);
    }
  }
}

export const practiceController = new PracticeController();
