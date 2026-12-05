import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware';
import { validateRequest } from '../../middleware/validate.middleware';
import { practiceController } from './practice.controller';
import {
  advanceStepSchema,
  evaluatePreviewSchema,
  evaluateStepSchema,
  practiceSessionIdParamsSchema,
  practiceVideoIdParamsSchema,
  startPracticeSchema,
} from './practice.validation';

const router = Router();

router.use(requireAuth);

router.post('/warmup', (req, res, next) =>
  practiceController.warmup(req, res, next)
);
router.post(
  '/evaluate-preview',
  validateRequest({ body: evaluatePreviewSchema }),
  (req, res, next) => practiceController.evaluatePreview(req, res, next)
);
router.post(
  '/start',
  validateRequest({ body: startPracticeSchema }),
  (req, res, next) => practiceController.start(req, res, next)
);
router.get(
  '/video/:videoId',
  validateRequest({ params: practiceVideoIdParamsSchema }),
  (req, res, next) => practiceController.getLatestForVideo(req, res, next)
);
router.post(
  '/:id/evaluate',
  validateRequest({
    params: practiceSessionIdParamsSchema,
    body: evaluateStepSchema,
  }),
  (req, res, next) => practiceController.evaluateStep(req, res, next)
);
router.patch(
  '/:id/step',
  validateRequest({
    params: practiceSessionIdParamsSchema,
    body: advanceStepSchema,
  }),
  (req, res, next) => practiceController.setStep(req, res, next)
);

export const practiceRoutes = router;
