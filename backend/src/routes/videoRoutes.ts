import { Router } from 'express';
import { uploadVideo, getVideoJobs, getVideoJobById, getVideoJobFile, retryVideoJob } from '../controllers/videoController';
import { protect, restrictTo } from '../middleware/authMiddleware';
import { uploadVideoFile } from '../middleware/uploadMiddleware';

const router = Router();
router.use(protect);

// Upload a video for processing
router.post('/upload', restrictTo('Admin', 'Investigator', 'Analyst'), uploadVideoFile.single('video'), uploadVideo);

// Get all processing jobs (admin/investigator sees all, citizen sees own)
router.get('/', getVideoJobs);
router.get('/:id/file', getVideoJobFile);
router.post('/:id/retry', restrictTo('Admin', 'Investigator', 'Analyst'), retryVideoJob);
router.get('/:id', getVideoJobById);

export default router;
