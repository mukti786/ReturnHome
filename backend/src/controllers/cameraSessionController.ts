import { randomUUID, createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { Response } from 'express';
import { AuthRequest } from '../middleware/authMiddleware';
import { CameraSession } from '../models/CameraSession';
import { CameraObservation } from '../models/CameraObservation';
import { DetectionEvent } from '../models/DetectionEvent';
import { Case } from '../models/Case';
import { AuditLog } from '../models/AuditLog';
import { isMongoConnected } from '../config/db';
import { canTransitionCameraSession, createCameraCaptureDetectionId, resolveEvidenceFramePath, sha256File } from '../services/videoProcessing';

const investigatorRoles = ['Admin', 'Investigator'];
const evidenceDirectory = path.resolve(__dirname, '../../uploads/evidence');

function canManageSessions(user?: AuthRequest['user']) {
  return !!user && investigatorRoles.includes(user.role);
}

async function writeAudit(user: NonNullable<AuthRequest['user']>, action: string, details: string, ipAddress = 'unknown') {
  await AuditLog.create({
    userId: user.id,
    userName: user.name,
    userRole: user.role,
    action,
    resource: 'CameraSessions',
    ipAddress,
    details,
    timestamp: new Date()
  });
}

async function getOwnedSession(sessionId: string, user: NonNullable<AuthRequest['user']>) {
  return CameraSession.findOne({ sessionId, createdBy: user.id });
}

export const listCameraSessions = async (req: AuthRequest, res: Response) => {
  try {
    if (!canManageSessions(req.user)) return res.status(403).json({ success: false, message: 'Investigator access is required.' });
    if (!isMongoConnected) return res.status(503).json({ success: false, message: 'Camera session storage is unavailable.' });
    const sessions = await CameraSession.find({ createdBy: req.user!.id }).sort({ startedAt: -1 }).limit(100).lean();
    return res.json({ success: true, sessions });
  } catch (error: any) {
    console.error('[ReturnHome Camera] Session list failed:', error.message);
    return res.status(500).json({ success: false, message: 'Camera sessions could not be loaded.' });
  }
};

export const startCameraSession = async (req: AuthRequest, res: Response) => {
  try {
    const user = req.user;
    if (!canManageSessions(user)) return res.status(403).json({ success: false, message: 'Investigator access is required.' });
    if (!isMongoConnected) return res.status(503).json({ success: false, message: 'Camera session storage is unavailable.' });
    const cameraId = String(req.body.cameraId || '').trim();
    const cameraName = String(req.body.cameraName || '').trim();
    const cameraLocation = String(req.body.cameraLocation || '').trim();
    if (!cameraId || !cameraName || cameraId.length > 60 || cameraName.length > 200 || cameraLocation.length > 500) {
      return res.status(400).json({ success: false, message: 'Provide a valid camera and location for this session.' });
    }

    let linkedCase: any;
    if (req.body.caseId) {
      const caseRef = String(req.body.caseId).trim();
      linkedCase = await Case.findOne(/^[0-9a-fA-F]{24}$/.test(caseRef) ? { _id: caseRef } : { caseId: caseRef }).select('_id caseId').lean();
      if (!linkedCase) return res.status(404).json({ success: false, message: 'The selected case could not be found.' });
    }

    await CameraSession.updateMany({ createdBy: user!.id, status: { $in: ['active', 'paused'] } }, { $set: { status: 'stopped', endedAt: new Date() } });

    const session = await CameraSession.create({
      sessionId: `CAMSESSION-${randomUUID().toUpperCase()}`,
      cameraId,
      cameraName,
      cameraLocation: cameraLocation || 'Location not recorded',
      caseId: linkedCase?._id,
      caseRef: linkedCase?.caseId,
      createdBy: user!.id,
      createdByName: user!.name,
      status: 'active',
      startedAt: new Date()
    });
    await writeAudit(user!, 'CAMERA_SESSION_STARTED', `Started ${session.sessionId} for ${cameraName}${session.caseRef ? `, case ${session.caseRef}` : ''}.`, req.ip);
    if (session.caseId) {
      await Case.findByIdAndUpdate(session.caseId, { $push: { activityLog: {
        timestamp: new Date(), userId: user!.id, userName: user!.name, action: 'Camera Session Started',
        description: `Camera session ${session.sessionId} started using ${cameraName}.`
      } } });
    }
    return res.status(201).json({ success: true, session });
  } catch (error: any) {
    console.error('[ReturnHome Camera] Session start failed:', error.message);
    return res.status(500).json({ success: false, message: 'The camera session could not be started.' });
  }
};

export const updateCameraSession = async (req: AuthRequest, res: Response) => {
  try {
    const user = req.user;
    if (!canManageSessions(user)) return res.status(403).json({ success: false, message: 'Investigator access is required.' });
    if (!isMongoConnected) return res.status(503).json({ success: false, message: 'Camera session storage is unavailable.' });
    const session = await getOwnedSession(req.params.id, user!);
    if (!session) return res.status(404).json({ success: false, message: 'Camera session not found.' });
    const status = req.body.status;
    if (!['active', 'paused', 'stopped'].includes(status)) return res.status(400).json({ success: false, message: 'Choose active, paused, or stopped.' });
    if (!canTransitionCameraSession(session.status, status)) return res.status(409).json({ success: false, message: 'A stopped session cannot be resumed.' });
    session.status = status;
    if (status === 'stopped') session.endedAt = new Date();
    await session.save();
    await writeAudit(user!, `CAMERA_SESSION_${status.toUpperCase()}`, `Camera session ${session.sessionId} changed to ${status}.`, req.ip);
    return res.json({ success: true, session });
  } catch (error: any) {
    console.error('[ReturnHome Camera] Session update failed:', error.message);
    return res.status(500).json({ success: false, message: 'The camera session could not be updated.' });
  }
};

export const getCameraSession = async (req: AuthRequest, res: Response) => {
  try {
    const user = req.user;
    if (!canManageSessions(user)) return res.status(403).json({ success: false, message: 'Investigator access is required.' });
    if (!isMongoConnected) return res.status(503).json({ success: false, message: 'Camera session storage is unavailable.' });
    const session = await getOwnedSession(req.params.id, user!);
    if (!session) return res.status(404).json({ success: false, message: 'Camera session not found.' });
    const detections = await DetectionEvent.find({ cameraSessionId: session.sessionId }).sort({ processingTimestamp: 1 }).lean();
    const observations = await CameraObservation.find({ sessionId: session.sessionId }).sort({ firstSeenAt: 1 }).lean();
    return res.json({ success: true, session, detections, observations });
  } catch (error: any) {
    console.error('[ReturnHome Camera] Session history failed:', error.message);
    return res.status(500).json({ success: false, message: 'Session history could not be loaded.' });
  }
};

export const saveCameraObservations = async (req: AuthRequest, res: Response) => {
  try {
    const user = req.user;
    if (!canManageSessions(user)) return res.status(403).json({ success: false, message: 'Investigator access is required.' });
    if (!isMongoConnected) return res.status(503).json({ success: false, message: 'Camera session storage is unavailable.' });
    const session = await getOwnedSession(req.params.id, user!);
    if (!session) return res.status(404).json({ success: false, message: 'Camera session not found.' });
    if (session.status !== 'active') return res.status(409).json({ success: false, message: 'Only active sessions can update observations.' });
    const observations: any[] = Array.isArray(req.body.observations) ? req.body.observations.slice(0, 20) : [];
    const savedAt = new Date();
    const operations = observations.filter(item =>
      item && /^[A-Z0-9-]{1,80}$/.test(String(item.trackingId || '')) &&
      Number.isFinite(Number(item.firstSeenAt)) &&
      Number.isFinite(Number(item.lastSeenAt)) &&
      item.boundingBox && [item.boundingBox.x, item.boundingBox.y, item.boundingBox.width, item.boundingBox.height].every((value: unknown) => Number.isFinite(Number(value)))
    ).map(item => {
      const observationId = `OBS-${createHash('sha256').update(`${session.sessionId}:${item.trackingId}`).digest('hex').slice(0, 40).toUpperCase()}`;
      const quality = item.faceQuality && typeof item.faceQuality === 'object' ? item.faceQuality : {};
      const safeScore = (value: unknown) => Number.isFinite(Number(value)) ? Number(value) : undefined;
      const firstSeenAt = new Date(Math.max(session.startedAt.getTime(), Math.min(savedAt.getTime(), Number(item.firstSeenAt))));
      const lastSeenAt = new Date(Math.max(firstSeenAt.getTime(), Math.min(savedAt.getTime(), Number(item.lastSeenAt))));
      return {
        updateOne: {
          filter: { observationId },
          update: { $setOnInsert: { observationId, sessionId: session.sessionId, caseRef: session.caseRef, trackingId: item.trackingId, firstSeenAt, confidence: Math.max(0, Math.min(1, Number(item.confidence) || 0)), boundingBox: item.boundingBox }, $max: {
            lastSeenAt,
            durationMs: Math.max(0, Math.min(12 * 60 * 60 * 1000, Number(item.durationMs) || 0))
          }, $set: {
            faceQuality: { blur_score: safeScore(quality.blur_score), lighting_score: safeScore(quality.lighting_score), overall_quality: safeScore(quality.overall_quality) },
            qualityWarnings: Array.isArray(item.qualityWarnings) ? item.qualityWarnings.map(String).map((value: string) => value.slice(0, 40)).slice(0, 5) : []
          } },
          upsert: true
        }
      };
    });
    if (operations.length) await CameraObservation.bulkWrite(operations, { ordered: false });
    return res.json({ success: true, saved: operations.length });
  } catch (error: any) {
    console.error('[ReturnHome Camera] Observation persistence failed:', error.message);
    return res.status(500).json({ success: false, message: 'Detection observations could not be saved.' });
  }
};

export const captureCameraEvidence = async (req: AuthRequest, res: Response) => {
  let uploadedPath = req.file?.path;
  try {
    const user = req.user;
    if (!canManageSessions(user)) return res.status(403).json({ success: false, message: 'Investigator access is required.' });
    if (!isMongoConnected) return res.status(503).json({ success: false, message: 'Evidence storage is unavailable.' });
    if (!req.file) return res.status(400).json({ success: false, message: 'Capture an image before saving evidence.' });
    const session = await getOwnedSession(req.params.id, user!);
    if (!session) return res.status(404).json({ success: false, message: 'Camera session not found.' });
    if (session.status === 'stopped') return res.status(409).json({ success: false, message: 'Evidence cannot be added to a stopped session.' });

    const captureKey = String(req.body.captureKey || '').trim();
    if (!/^[a-zA-Z0-9-]{8,80}$/.test(captureKey)) return res.status(400).json({ success: false, message: 'A valid capture request ID is required.' });
    const detectionId = createCameraCaptureDetectionId(session.sessionId, captureKey);
    const existing = await DetectionEvent.findOne({ detectionId }).lean();
    if (existing) {
      if (uploadedPath && fs.existsSync(uploadedPath)) fs.unlinkSync(uploadedPath);
      uploadedPath = undefined;
      return res.status(200).json({ success: true, detection: existing, duplicate: true });
    }

    const evidenceKey = path.basename(req.file.filename);
    const safeEvidencePath = resolveEvidenceFramePath(evidenceDirectory, evidenceKey);
    const evidenceSha256 = sha256File(safeEvidencePath);
    let faceMetadata: any[] = [];
    try {
      const parsed = JSON.parse(String(req.body.detections || '[]'));
      if (Array.isArray(parsed)) faceMetadata = parsed.slice(0, 20).filter(item => item && typeof item === 'object');
    } catch { return res.status(400).json({ success: false, message: 'Capture metadata could not be read.' }); }

    const detectedFaceCount = Math.min(50, Math.max(0, Number(req.body.detectedFaceCount) || faceMetadata.length));
    const trackingIds = faceMetadata.map(face => String(face.trackingId || '')).filter(id => /^[a-zA-Z0-9-]{1,80}$/.test(id));
    const capturedFaces = faceMetadata.flatMap(face => {
      const box = face.boundingBox;
      const coords = box && [box.x, box.y, box.width, box.height].map(Number);
      if (!coords || !coords.every(Number.isFinite) || coords[0] < 0 || coords[1] < 0 || coords[2] <= 0 || coords[3] <= 0 || coords.some((value: number) => value > 8192)) return [];
      const quality = face.faceQuality && typeof face.faceQuality === 'object' ? face.faceQuality : {};
      const score = (value: unknown) => Number.isFinite(Number(value)) ? Math.max(0, Math.min(100, Number(value))) : undefined;
      return [{
        trackingId: /^[a-zA-Z0-9-]{1,80}$/.test(String(face.trackingId || '')) ? String(face.trackingId) : undefined,
        boundingBox: { x: coords[0], y: coords[1], width: coords[2], height: coords[3] },
        confidence: Number.isFinite(Number(face.confidence)) ? Math.max(0, Math.min(1, Number(face.confidence))) : undefined,
        faceQuality: { blur_score: score(quality.blur_score), lighting_score: score(quality.lighting_score), overall_quality: score(Number(quality.overall_quality) * 100) }
      }];
    });
    const event = await DetectionEvent.create({
      detectionId,
      caseId: session.caseId,
      caseRef: session.caseRef,
      source: 'live_camera',
      cameraId: session.cameraId,
      cameraName: session.cameraName,
      cameraSessionId: session.sessionId,
      manualCapture: true,
      detectedFaceCount,
      sessionTrackingIds: [...new Set(trackingIds)],
      capturedFaces,
      sourceTimestamp: new Date(),
      processingTimestamp: new Date(),
      evidenceImageUrl: `/api/evidence/${detectionId}/image`,
      evidenceStorageKey: evidenceKey,
      evidenceSha256,
      detectionConfidence: 0,
      cameraLocation: session.cameraLocation,
      reviewStatus: 'Pending Review',
      reviewNotes: 'Investigator-captured session snapshot. Face detections are observations and do not confirm identity.'
    });
    uploadedPath = undefined;
    await writeAudit(user!, 'CAMERA_EVIDENCE_CAPTURED', `Captured evidence ${detectionId} in ${session.sessionId}; SHA-256 ${evidenceSha256}.`, req.ip);
    if (session.caseId) {
      await Case.findByIdAndUpdate(session.caseId, { $push: { activityLog: {
        timestamp: new Date(), userId: user!.id, userName: user!.name, action: 'Camera Evidence Captured',
        description: `Evidence ${detectionId} captured during camera session ${session.sessionId}.`
      } } });
    }
    return res.status(201).json({ success: true, detection: event, duplicate: false });
  } catch (error: any) {
    console.error('[ReturnHome Camera] Evidence capture failed:', error.message);
    return res.status(500).json({ success: false, message: 'Evidence could not be saved securely.' });
  } finally {
    if (uploadedPath && fs.existsSync(uploadedPath)) {
      try { fs.unlinkSync(uploadedPath); } catch (error) { console.warn('[ReturnHome Camera] Could not remove temporary capture:', (error as Error).message); }
    }
  }
};

export const removeCameraEvidence = async (req: AuthRequest, res: Response) => {
  try {
    const user = req.user;
    if (!canManageSessions(user)) return res.status(403).json({ success: false, message: 'Investigator access is required.' });
    if (!isMongoConnected) return res.status(503).json({ success: false, message: 'Evidence storage is unavailable.' });
    const session = await getOwnedSession(req.params.id, user!);
    if (!session) return res.status(404).json({ success: false, message: 'Camera session not found.' });
    const reason = String(req.body.reason || '').trim();
    if (reason.length < 8 || reason.length > 500) return res.status(400).json({ success: false, message: 'Enter an audit note between 8 and 500 characters.' });
    const detection = await DetectionEvent.findOneAndUpdate(
      { detectionId: req.params.detectionId, cameraSessionId: session.sessionId, manualCapture: true, evidenceRemovedAt: { $exists: false } },
      { $set: { evidenceRemovedAt: new Date(), evidenceRemovedByName: user!.name, reviewStatus: 'Rejected', reviewNotes: reason } },
      { new: true }
    );
    if (!detection) return res.status(404).json({ success: false, message: 'Active investigator snapshot not found.' });
    await writeAudit(user!, 'CAMERA_EVIDENCE_REMOVED', `Removed evidence ${detection.detectionId} from active review. Reason: ${reason}`, req.ip);
    if (session.caseId) {
      await Case.findByIdAndUpdate(session.caseId, { $push: { activityLog: {
        timestamp: new Date(), userId: user!.id, userName: user!.name, action: 'Camera Evidence Removed',
        description: `Evidence ${detection.detectionId} removed from active review. Reason: ${reason}`
      } } });
    }
    return res.json({ success: true, detection, message: 'Evidence removed from active review and retained in the audit trail.' });
  } catch (error: any) {
    console.error('[ReturnHome Camera] Evidence removal failed:', error.message);
    return res.status(500).json({ success: false, message: 'Evidence could not be removed from active review.' });
  }
};
