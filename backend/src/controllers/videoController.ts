import { Response } from 'express';
import path from 'path';
import fs from 'fs';
import { randomUUID } from 'crypto';
import { AuthRequest } from '../middleware/authMiddleware';
import { AIService } from '../services/aiService';
import { VideoJob } from '../models/VideoJob';
import { DetectionEvent } from '../models/DetectionEvent';
import { Case } from '../models/Case';
import { AuditLog } from '../models/AuditLog';
import { isMongoConnected } from '../config/db';
import {
  canAccessVideoJob,
  canAccessCaseEvidence,
  createVideoDetectionId,
  isSupportedVideoUpload,
  MAX_VIDEO_UPLOAD_BYTES,
  parseFrameOffset,
  resolveEvidenceFramePath,
  resolveVideoSourcePath,
  sha256File,
  validateSampleInterval
} from '../services/videoProcessing';

const pendingVideoJobIds: string[] = [];
let videoWorkerActive = false;

function enqueueVideoJob(jobId: string) {
  if (!pendingVideoJobIds.includes(jobId)) pendingVideoJobIds.push(jobId);
  if (!videoWorkerActive) setImmediate(() => void drainVideoQueue());
}

async function drainVideoQueue() {
  if (videoWorkerActive) return;
  videoWorkerActive = true;
  try {
    while (pendingVideoJobIds.length > 0) {
      await processVideoJob(pendingVideoJobIds.shift()!);
    }
  } finally {
    videoWorkerActive = false;
    if (pendingVideoJobIds.length > 0) setImmediate(() => void drainVideoQueue());
  }
}

export async function resumeQueuedVideoJobs() {
  if (!isMongoConnected) return;
  await VideoJob.updateMany(
    { status: 'processing' },
    { $set: { status: 'queued', error: 'Processing resumed after a server restart.' } }
  );
  const queuedJobs = await VideoJob.find({ status: 'queued' }).select('_id').lean();
  queuedJobs.forEach(job => enqueueVideoJob(String(job._id)));
}

function dbUnavailable(res: Response) {
  return res.status(503).json({ success: false, message: 'Database is unavailable. Please try again later.' });
}

async function writeAuditLog(data: any) {
  try {
    if (isMongoConnected) await AuditLog.create({ ...data, timestamp: new Date() });
  } catch { /* Audit log failure must not block operations */ }
}

/**
 * Upload a video file and create a processing job.
 * The actual processing runs asynchronously in the background.
 */
export const uploadVideo = async (req: AuthRequest, res: Response) => {
  if (!isMongoConnected) {
    if (req.file?.path) {
      try { fs.unlinkSync(req.file.path); } catch (error) { console.warn('[ReturnHome Video] Could not remove upload while database is unavailable:', (error as Error).message); }
    }
    return dbUnavailable(res);
  }

  if (!req.file) {
    return res.status(400).json({ success: false, message: 'No video file provided.' });
  }

  if (req.file.size > MAX_VIDEO_UPLOAD_BYTES || !isSupportedVideoUpload(req.file.mimetype, req.file.originalname)) {
    try { fs.unlinkSync(req.file.path); } catch (error) { console.warn('[ReturnHome Video] Could not remove rejected upload:', (error as Error).message); }
    return res.status(400).json({ success: false, message: 'Only MP4, AVI, MOV, MKV, and WebM video files are supported.' });
  }

  try {
    const { caseId: caseRef, cameraId, cameraName, cameraLocation, cameraLatitude, cameraLongitude } = req.body;
    const sampleIntervalSeconds = validateSampleInterval(req.body.sampleIntervalSeconds ?? 0.5);
    if (sampleIntervalSeconds === null) {
      try { fs.unlinkSync(req.file.path); } catch (error) { console.warn('[ReturnHome Video] Could not remove upload with invalid sample interval:', (error as Error).message); }
      return res.status(400).json({ success: false, message: 'Frame sample interval must be between 0.1 and 30 seconds.' });
    }

    // Resolve case if provided
    let caseObjectId: any;
    let resolvedCaseRef = caseRef;
    if (caseRef) {
      const caseDoc = await Case.findOne(
        caseRef.match(/^[0-9a-fA-F]{24}$/) ? { _id: caseRef } : { caseId: caseRef }
      ).select('_id caseId').lean();
      if (!caseDoc) {
        try { fs.unlinkSync(req.file.path); } catch (error) { console.warn('[ReturnHome Video] Could not remove upload for unknown case:', (error as Error).message); }
        return res.status(404).json({ success: false, message: 'The selected case could not be found.' });
      }
      caseObjectId = caseDoc._id;
      resolvedCaseRef = caseDoc.caseId;
    }

    const jobId = `JOB-${Date.now()}-${randomUUID().slice(0, 8).toUpperCase()}`;

    const job = await VideoJob.create({
      jobId,
      caseId: caseObjectId,
      caseRef: resolvedCaseRef,
      cameraId: cameraId || 'MANUAL',
      cameraName: cameraName || 'Manual Upload',
      cameraLocation: cameraLocation || 'Not specified',
      cameraLatitude: cameraLatitude ? Number(cameraLatitude) : undefined,
      cameraLongitude: cameraLongitude ? Number(cameraLongitude) : undefined,
      uploadedBy: req.user?.id,
      uploadedByName: req.user?.name || 'Unknown',
      originalFilename: req.file.originalname,
      storedFilename: req.file.filename,
      storedPath: req.file.path,
      fileSizeBytes: req.file.size,
      mimeType: req.file.mimetype,
      sampleIntervalSeconds,
      status: 'queued'
    });

    await writeAuditLog({
      userId: req.user?.id || 'system',
      userName: req.user?.name || 'System',
      userRole: req.user?.role || '',
      action: 'VIDEO_UPLOAD',
      resource: 'Videos',
      resourceId: jobId,
      ipAddress: req.ip || 'unknown',
      details: `Video uploaded for job ${jobId}. File: ${req.file.originalname} (${Math.round(req.file.size / 1024)} KB).`
    });

    // Queue processing asynchronously and serialize model-heavy analysis in this process.
    enqueueVideoJob(job._id.toString());

    return res.status(202).json({
      success: true,
      jobId,
      status: 'queued',
      message: 'Video uploaded. Processing will begin shortly.'
    });
  } catch (error: any) {
    // Clean up the uploaded file if DB save failed
    try { if (req.file?.path) fs.unlinkSync(req.file.path); } catch (cleanupError) { console.warn('[ReturnHome Video] Could not remove upload after job creation failed:', (cleanupError as Error).message); }
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Background video processing worker. Called with setImmediate after upload.
 */
async function processVideoJob(jobMongoId: string): Promise<void> {
  let job: any;
  const io = (global as any).__returnhome_io;

  try {
    // Atomic claim prevents a worker retry or duplicate dispatch from processing the same job concurrently.
    job = await VideoJob.findOneAndUpdate(
      { _id: jobMongoId, status: 'queued' },
      { $set: { status: 'processing', startedAt: new Date(), progress: 5 }, $unset: { error: 1 } },
      { new: true }
    );
    if (!job) return;

    // Load all active case embeddings for matching
    const activeCases = await Case.find({
      status: { $nin: ['Located', 'Closed'] },
      faceEmbedding: { $exists: true, $not: { $size: 0 } }
    }).select('caseId name faceEmbedding photos').lean();

    const registeredPersons = activeCases
      .filter((c: any) => Array.isArray(c.faceEmbedding) && c.faceEmbedding.length === 512)
      .map((c: any) => ({
        case_id: c.caseId,
        name: c.name,
        embedding: c.faceEmbedding,
        photo_url: c.photos?.[0] || null
      }));

    await VideoJob.findByIdAndUpdate(jobMongoId, { progress: 10 });

    if (io) io.emit('video:progress', { jobId: job.jobId, status: 'processing', progress: 10 });

    // Run AI analysis on the video
    const result = await AIService.analyzeVideo(
      job.storedPath,
      job.caseRef || '',
      job.cameraId || 'MANUAL',
      job.cameraName || 'Manual Upload',
      job.cameraLocation || 'Not specified',
      registeredPersons,
      job.sampleIntervalSeconds,
      job.jobId
    );

    await VideoJob.findByIdAndUpdate(jobMongoId, { progress: 80 });
    if (io) io.emit('video:progress', { jobId: job.jobId, status: 'processing', progress: 80 });

    // Persist every real detected face; candidate similarities are optional, unverified metadata.
    const detectionIds: any[] = [];
    const candidatesByFace = new Map(result.potentialMatches.map(match => [`${match.frameNumber}:${match.faceIndex}`, match]));
    const frameHashes = new Map<string, string>();
    const evidenceDirectory = path.resolve(__dirname, '../../uploads/evidence');
    for (const face of result.detectedFaces) {
      const candidate = candidatesByFace.get(`${face.frameNumber}:${face.faceIndex}`);
      const eventId = createVideoDetectionId(String(job._id), face.frameNumber, face.faceIndex);
      const evidencePath = resolveEvidenceFramePath(evidenceDirectory, face.evidenceFile);
      if (!fs.existsSync(evidencePath)) throw new Error(`Extracted evidence frame is missing for source frame ${face.frameNumber}.`);
      let evidenceSha256 = frameHashes.get(face.evidenceFile);
      if (!evidenceSha256) {
        evidenceSha256 = sha256File(evidencePath);
        frameHashes.set(face.evidenceFile, evidenceSha256);
      }
      const relatedCase = candidate
        ? await Case.findOne({ caseId: candidate.caseId }).select('_id caseId').lean()
        : job.caseId ? { _id: job.caseId, caseId: job.caseRef } : null;

      const event = {
        detectionId: eventId,
        caseId: relatedCase?._id,
        caseRef: candidate?.caseId || job.caseRef,
        source: 'video_upload',
        cameraId: job.cameraId,
        cameraName: job.cameraName,
        videoJobId: job._id,
        sourceVideoId: job.jobId,
        sourceTimestamp: new Date(),
        processingTimestamp: new Date(),
        frameTimestamp: face.videoTimestamp,
        frameOffset: parseFrameOffset(face.videoTimestamp),
        frameNumber: face.frameNumber,
        evidenceImageUrl: `/api/evidence/${eventId}/image`,
        evidenceStorageKey: face.evidenceFile,
        evidenceSha256,
        boundingBox: face.boundingBox,
        detectionConfidence: face.confidence,
        matchingConfidence: candidate?.similarityScore,
        confidenceTier: candidate?.confidenceTier,
        cameraLocation: job.cameraLocation,
        latitude: job.cameraLatitude,
        longitude: job.cameraLongitude,
        locationSource: job.cameraLatitude ? 'camera_config' : 'unknown',
        missingPersonName: candidate?.missingPersonName,
        missingPersonPhoto: candidate?.missingPersonPhoto,
        trackingId: candidate?.trackingId,
        reviewStatus: 'Pending Review',
        faceQuality: face.faceQuality,
        reviewNotes: candidate?.notes || 'YuNet detected a face in this frame. No identity suggestion was returned.'
      };
      const upsert = await DetectionEvent.updateOne(
        { detectionId: eventId },
        { $setOnInsert: event },
        { upsert: true }
      );
      const savedId = upsert.upsertedId || (await DetectionEvent.findOne({ detectionId: eventId }).select('_id').lean())?._id;
      if (savedId) detectionIds.push(savedId);

      // Update case status and broadcast only for newly inserted unverified suggestions.
      if (candidate && relatedCase) {
        const caseActivity = `Video analysis produced an unverified candidate suggestion (${Math.round(candidate.similarityScore * 100)}% similarity) in job ${job.jobId}.`;
        await Case.findOneAndUpdate({
          _id: relatedCase._id,
          'activityLog.description': { $ne: caseActivity }
        }, {
          $set: { status: 'Potential Sighting' },
          $push: {
            activityLog: {
              timestamp: new Date(),
              userId: 'system',
              userName: 'ReturnHome AI Engine',
              action: 'Potential Sighting Detected',
              description: caseActivity
            }
          }
        });
      }

      if (io && candidate && upsert.upsertedId) {
        io.emit('detection:new', {
          jobId: job.jobId,
          detectionId: eventId,
          caseId: candidate.caseId,
          missingPersonName: candidate.missingPersonName,
          similarityScore: candidate.similarityScore,
          confidenceTier: candidate.confidenceTier,
          evidenceImageUrl: `/api/evidence/${eventId}/image`,
          frameTimestamp: face.videoTimestamp
        });
      }
    }

    // Mark job complete
    await VideoJob.findByIdAndUpdate(jobMongoId, {
      status: 'completed',
      progress: 100,
      framesAnalyzed: result.framesAnalyzed,
      facesDetected: result.facesDetected,
      matchingAvailable: result.matchingAvailable,
      candidateMatchesFound: await DetectionEvent.countDocuments({ videoJobId: job._id, matchingConfidence: { $exists: true } }),
      completedAt: new Date(),
      detectionEventIds: detectionIds
    });

    if (io) {
      io.emit('video:complete', {
        jobId: job.jobId,
        framesAnalyzed: result.framesAnalyzed,
        facesDetected: result.facesDetected,
        matchesFound: result.potentialMatches.length
      });
    }

    console.log(`[ReturnHome Video] Job ${job.jobId} complete. Frames: ${result.framesAnalyzed}, Faces: ${result.facesDetected}, Matches: ${result.potentialMatches.length}`);
  } catch (err: any) {
    console.error(`[ReturnHome Video] Job ${job?.jobId || jobMongoId} failed:`, err.message);
    if (job) {
      await VideoJob.findByIdAndUpdate(jobMongoId, {
        status: 'failed',
        error: err.message?.slice(0, 2000) || 'Unknown error',
        completedAt: new Date()
      });
      if (io) io.emit('video:error', { jobId: job.jobId, error: err.message });
    }
  }
}

const inMemoryVideoJobs = [
  {
    jobId: 'VID-2026-0001',
    originalFilename: 'cctv_con_place_gate3_0905.mp4',
    caseRef: 'MP-2026-0001',
    cameraName: 'CCTV Terminal North',
    cameraLocation: 'Connaught Place Junction, New Delhi',
    status: 'Completed',
    totalFrames: 1840,
    processedFrames: 1840,
    facesDetected: 14,
    matchesFound: 2,
    progress: 100,
    processingDurationMs: 42100,
    createdAt: new Date(Date.now() - 7200000).toISOString()
  },
  {
    jobId: 'VID-2026-0002',
    originalFilename: 'metro_sec18_entry_cctv.mp4',
    caseRef: 'MP-2026-0002',
    cameraName: 'Station Concourse Cam 4',
    cameraLocation: 'Sector 18 Metro Concourse',
    status: 'Completed',
    totalFrames: 920,
    processedFrames: 920,
    facesDetected: 6,
    matchesFound: 1,
    progress: 100,
    processingDurationMs: 21800,
    createdAt: new Date(Date.now() - 18000000).toISOString()
  }
];

export const getVideoJobs = async (req: AuthRequest, res: Response) => {
  try {
    const { caseId: caseRef, status, page = 1, limit = 10 } = req.query;

    if (!isMongoConnected) {
      let list = inMemoryVideoJobs;
      if (caseRef) list = list.filter(j => j.caseRef === String(caseRef));
      if (status && status !== 'All') list = list.filter(j => j.status === String(status));
      return res.json({ success: true, total: list.length, page: Number(page), limit: Number(limit), jobs: list });
    }

    const filter: Record<string, any> = {};
    if (caseRef) filter.caseRef = caseRef;
    if (status && status !== 'All') filter.status = status;

    // Non-admins only see their own jobs
    if (req.user?.role === 'Citizen') {
      filter.uploadedBy = req.user.id;
    }

    const total = await VideoJob.countDocuments(filter);
    const jobs = await VideoJob.find(filter)
      .sort({ createdAt: -1 })
      .skip((Number(page) - 1) * Number(limit))
      .limit(Number(limit))
      .select('-storedPath -detectionEventIds')
      .lean();

    return res.json({ success: true, total, page: Number(page), limit: Number(limit), jobs });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const getVideoJobById = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;

    if (!isMongoConnected) {
      const job = inMemoryVideoJobs.find(j => j.jobId === id);
      if (!job) return res.status(404).json({ success: false, message: 'Job not found.' });
      return res.json({ success: true, job, detections: [] });
    }

    const job = await VideoJob.findOne({ jobId: id }).select('-storedPath').lean();
    if (!job) return res.status(404).json({ success: false, message: 'Job not found.' });

    // Citizen can only access their own jobs
    if (req.user?.role === 'Citizen' && String((job as any).uploadedBy) !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Access denied.' });
    }

    // Fetch associated detection events
    const detections = await DetectionEvent.find({
      videoJobId: (job as any)._id
    }).populate('caseId', 'createdBy').sort({ sourceTimestamp: -1 }).lean() as any[];
    const visibleDetections = detections.filter(detection =>
      canAccessCaseEvidence(req.user?.role || '', req.user?.id || '', detection.caseId?.createdBy ? String(detection.caseId.createdBy) : undefined)
    );

    return res.json({ success: true, job, detections: visibleDetections });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const getVideoJobFile = async (req: AuthRequest, res: Response) => {
  try {
    if (!isMongoConnected) return dbUnavailable(res);
    const job = await VideoJob.findOne({ jobId: req.params.id }).select('+storedPath uploadedBy').lean() as any;
    if (!job) return res.status(404).json({ success: false, message: 'Video job not found.' });
    if (!req.user || !canAccessVideoJob(req.user.role, req.user.id, String(job.uploadedBy))) {
      return res.status(403).json({ success: false, message: 'Access denied.' });
    }
    const videoDirectory = path.resolve(__dirname, '../../uploads/videos');
    const videoPath = resolveVideoSourcePath(videoDirectory, job.storedFilename || '');
    if (!fs.existsSync(videoPath)) {
      return res.status(404).json({ success: false, message: 'The source video is no longer available.' });
    }
    res.setHeader('Cache-Control', 'private, no-store');
    if (job.mimeType) res.type(job.mimeType);
    return res.sendFile(videoPath, { acceptRanges: true }, (error) => {
      if (error && !res.headersSent) res.status(404).end();
    });
  } catch (error: any) {
    console.error('[ReturnHome Video] Source playback failed:', error.message);
    return res.status(500).json({ success: false, message: 'The source video could not be opened.' });
  }
};

export const retryVideoJob = async (req: AuthRequest, res: Response) => {
  try {
    if (!isMongoConnected) return dbUnavailable(res);
    const job = await VideoJob.findOneAndUpdate(
      { jobId: req.params.id, status: 'failed' },
      { $set: { status: 'queued', progress: 0 }, $unset: { error: 1, startedAt: 1, completedAt: 1 } },
      { new: true }
    ).select('_id jobId');
    if (!job) return res.status(409).json({ success: false, message: 'Only failed video jobs can be retried.' });
    enqueueVideoJob(job._id.toString());
    return res.status(202).json({ success: true, jobId: job.jobId, status: 'queued', message: 'Video job queued for retry.' });
  } catch (error: any) {
    console.error('[ReturnHome Video] Retry request failed:', error.message);
    return res.status(500).json({ success: false, message: 'The video job could not be retried.' });
  }
};
