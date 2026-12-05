import type { NextFunction, Request, Response } from 'express';
import { sendSuccess } from '../../utils/apiResponse';
import { videoService } from './video.service';
import type {
  AskVideoInput,
  CompleteUploadInput,
  InitUploadInput,
  ListVideosQuery,
  UpdateVideoInput,
} from './video.validation';

export class VideoController {
  async initUpload(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await videoService.initializeUpload(
        req.user!.id,
        req.user!.name,
        req.body as InitUploadInput
      );
      sendSuccess(res, result, 'Video upload initialized', 201);
    } catch (error) {
      next(error);
    }
  }

  async completeUpload(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const video = await videoService.completeUpload(
        req.user!.id,
        req.body as CompleteUploadInput
      );
      sendSuccess(res, { video }, 'Video upload verified and completed');
    } catch (error) {
      next(error);
    }
  }

  async list(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = req.query as unknown as ListVideosQuery;
      const result = await videoService.listUserVideos(req.user!.id, query);
      sendSuccess(
        res,
        { videos: result.videos },
        'Videos fetched successfully',
        200,
        {
          total: result.total,
          limit: result.limit,
          offset: result.offset,
        }
      );
    } catch (error) {
      next(error);
    }
  }

  async getById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const video = await videoService.getUserVideoById(
        String(req.params.id),
        req.user!.id
      );
      sendSuccess(res, { video }, 'Video fetched successfully');
    } catch (error) {
      next(error);
    }
  }

  async update(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const video = await videoService.updateUserVideo(
        String(req.params.id),
        req.user!.id,
        req.body as UpdateVideoInput
      );
      sendSuccess(res, { video }, 'Video metadata updated');
    } catch (error) {
      next(error);
    }
  }

  async remove(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const deleted = await videoService.deleteUserVideo(
        String(req.params.id),
        req.user!.id
      );
      sendSuccess(res, deleted, 'Video deleted successfully');
    } catch (error) {
      next(error);
    }
  }

  async analyze(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const video = await videoService.analyzeUserVideo(
        String(req.params.id),
        req.user!.id
      );
      sendSuccess(res, { video }, 'AI instruction generation queued', 202);
    } catch (error) {
      next(error);
    }
  }

  async ask(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const body = req.body as AskVideoInput;
      const result = await videoService.askUserVideoQuestion(
        String(req.params.id),
        req.user!.id,
        body.question,
        body.currentSeconds
      );
      sendSuccess(res, result, 'Question answered successfully');
    } catch (error) {
      next(error);
    }
  }
}

export const videoController = new VideoController();
