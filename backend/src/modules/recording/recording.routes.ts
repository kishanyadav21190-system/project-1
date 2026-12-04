import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware';
import { validateRequest } from '../../middleware/validate.middleware';
import { recordingController } from './recording.controller';
import {
  completeRecordingSchema,
  recordingIdParamsSchema,
  startRecordingSchema,
} from './recording.validation';

const router = Router();

router.use(requireAuth);

router.get('/', (req, res, next) => recordingController.list(req, res, next));
router.get(
  '/:id',
  validateRequest({ params: recordingIdParamsSchema }),
  (req, res, next) => recordingController.getById(req, res, next)
);
router.post(
  '/start',
  validateRequest({ body: startRecordingSchema }),
  (req, res, next) => recordingController.start(req, res, next)
);
router.post(
  '/:id/uploading',
  validateRequest({ params: recordingIdParamsSchema }),
  (req, res, next) => recordingController.markUploading(req, res, next)
);
router.post(
  '/:id/complete',
  validateRequest({ params: recordingIdParamsSchema, body: completeRecordingSchema }),
  (req, res, next) => recordingController.complete(req, res, next)
);
router.post(
  '/:id/cancel',
  validateRequest({ params: recordingIdParamsSchema }),
  (req, res, next) => recordingController.cancel(req, res, next)
);

export const recordingRoutes = router;
