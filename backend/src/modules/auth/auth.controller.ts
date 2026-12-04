import type { NextFunction, Request, Response } from 'express';
import { sendSuccess } from '../../utils/apiResponse';
import { authService } from './auth.service';
import type { LoginInput, RegisterInput } from './auth.validation';

export class AuthController {
  async register(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await authService.register(req.body as RegisterInput);
      sendSuccess(res, result, 'User registered successfully', 201);
    } catch (error) {
      next(error);
    }
  }

  async login(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await authService.login(req.body as LoginInput);
      sendSuccess(res, result, 'Authenticated successfully');
    } catch (error) {
      next(error);
    }
  }

  async demoSession(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await authService.getOrCreateDemoExpertSession();
      sendSuccess(res, result, 'Demo expert session ready');
    } catch (error) {
      next(error);
    }
  }

  async me(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = await authService.getMe(req.user!.id);
      sendSuccess(res, { user }, 'Current user profile fetched');
    } catch (error) {
      next(error);
    }
  }
}

export const authController = new AuthController();
