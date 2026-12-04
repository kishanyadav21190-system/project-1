import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware';
import { validateRequest } from '../../middleware/validate.middleware';
import { authController } from './auth.controller';
import { loginSchema, registerSchema } from './auth.validation';

const router = Router();

router.post('/register', validateRequest({ body: registerSchema }), (req, res, next) =>
  authController.register(req, res, next)
);
router.post('/login', validateRequest({ body: loginSchema }), (req, res, next) =>
  authController.login(req, res, next)
);
router.post('/demo', (req, res, next) => authController.demoSession(req, res, next));
router.get('/me', requireAuth, (req, res, next) => authController.me(req, res, next));

export const authRoutes = router;
