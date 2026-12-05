import { Router } from 'express';
import { isCloudinaryConfigured } from '../config/cloudinary';
import { prisma } from '../config/database';
import { authRoutes } from '../modules/auth/auth.routes';
import { practiceRoutes } from '../modules/practice/practice.routes';
import { recordingRoutes } from '../modules/recording/recording.routes';
import { videoRoutes } from '../modules/video/video.routes';
import { sendSuccess } from '../utils/apiResponse';

const router = Router();

router.get('/health', async (_req, res, next) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    sendSuccess(
      res,
      {
        status: 'ok',
        database: 'connected',
        cloudinaryConfigured: isCloudinaryConfigured(),
        timestamp: new Date().toISOString(),
      },
      'SkillTwin backend is healthy'
    );
  } catch (error) {
    next(error);
  }
});

router.use('/auth', authRoutes);
router.use('/recordings', recordingRoutes);
router.use('/videos', videoRoutes);
router.use('/practice', practiceRoutes);

export const apiRouter = router;
