import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware';
import { validateRequest } from '../../middleware/validate.middleware';
import { videoController } from './video.controller';
import {
  askVideoSchema,
  completeUploadSchema,
  initUploadSchema,
  listVideosQuerySchema,
  updateVideoSchema,
  videoIdParamsSchema,
} from './video.validation';

const router = Router();

router.use(requireAuth);

router.post(
  '/upload/init',
  validateRequest({ body: initUploadSchema }),
  (req, res, next) => videoController.initUpload(req, res, next)
);
router.post(
  '/upload/complete',
  validateRequest({ body: completeUploadSchema }),
  (req, res, next) => videoController.completeUpload(req, res, next)
);

router.get(
  '/',
  validateRequest({ query: listVideosQuerySchema }),
  (req, res, next) => videoController.list(req, res, next)
);
router.get(
  '/:id',
  validateRequest({ params: videoIdParamsSchema }),
  (req, res, next) => videoController.getById(req, res, next)
);
router.patch(
  '/:id',
  validateRequest({ params: videoIdParamsSchema, body: updateVideoSchema }),
  (req, res, next) => videoController.update(req, res, next)
);
router.delete(
  '/:id',
  validateRequest({ params: videoIdParamsSchema }),
  (req, res, next) => videoController.remove(req, res, next)
);
router.post(
  '/:id/analyze',
  validateRequest({ params: videoIdParamsSchema }),
  (req, res, next) => videoController.analyze(req, res, next)
);
router.post(
  '/:id/ask',
  validateRequest({ params: videoIdParamsSchema, body: askVideoSchema }),
  (req, res, next) => videoController.ask(req, res, next)
);

export const videoRoutes = router;
