import { Router } from 'express';
import { protect, restrictTo } from '../middleware/authMiddleware';
import { uploadLiveFrame } from '../middleware/uploadMiddleware';
import {
  captureCameraEvidence,
  getCameraSession,
  listCameraSessions,
  removeCameraEvidence,
  saveCameraObservations,
  startCameraSession,
  updateCameraSession
} from '../controllers/cameraSessionController';

const router = Router();
router.use(protect, restrictTo('Admin', 'Investigator'));
router.get('/', listCameraSessions);
router.post('/', startCameraSession);
router.get('/:id', getCameraSession);
router.patch('/:id', updateCameraSession);
router.put('/:id/observations', saveCameraObservations);
router.delete('/:id/evidence/:detectionId', removeCameraEvidence);
router.post('/:id/evidence', uploadLiveFrame.single('frame'), captureCameraEvidence);

export default router;
