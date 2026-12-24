import { Response } from 'express';
import { AuthRequest } from '../middleware/authMiddleware';
import { isMongoConnected } from '../config/db';
import { DetectionEvent } from '../models/DetectionEvent';
import { Case } from '../models/Case';
import { AuditLog } from '../models/AuditLog';

export const getMatches = async (req: AuthRequest, res: Response) => {
  try {
    const { status, caseId, minScore, cameraId } = req.query;

    let matches: any[] = [];

    if (isMongoConnected) {
      const filter: Record<string, any> = { matchingConfidence: { $exists: true }, evidenceRemovedAt: { $exists: false } };
      if (status && status !== 'All') filter.reviewStatus = status;
      if (caseId) filter.caseRef = caseId;
      if (cameraId && cameraId !== 'All') filter.cameraId = cameraId;
      if (minScore) filter.matchingConfidence = { $gte: Number(minScore) };
      if (!['Admin', 'Investigator', 'Analyst'].includes(req.user?.role || '')) {
        const ownedCases = await Case.find({ createdBy: req.user?.id }).select('caseId').lean();
        filter.caseRef = { $in: ownedCases.map((item: any) => item.caseId) };
      }

      const detections = await DetectionEvent.find(filter)
        .sort({ matchingConfidence: -1, sourceTimestamp: -1 })
        .limit(100)
        .lean();

      matches = detections.map((d: any) => ({
        matchId: d.detectionId,
        caseId: d.caseRef || '',
        missingPersonName: d.missingPersonName || '',
        missingPersonPhoto: d.missingPersonPhoto || '',
        detectedFrameUrl: d.evidenceImageUrl || '',
        cameraId: d.cameraId || '',
        cameraName: d.cameraName || '',
        location: d.cameraLocation || '',
        latitude: d.latitude,
        longitude: d.longitude,
        timestamp: d.sourceTimestamp ? new Date(d.sourceTimestamp).toISOString() : undefined,
        similarityScore: d.matchingConfidence,
        confidenceTier: d.confidenceTier,
        trackingId: d.trackingId || '',
        status: d.reviewStatus || 'Pending Review',
        reviewedBy: d.reviewedByName,
        reviewedAt: d.reviewedAt ? new Date(d.reviewedAt).toISOString() : undefined,
        notes: d.reviewNotes || '',
        createdAt: d.createdAt ? new Date(d.createdAt).toISOString() : undefined
      }));
    }
    if (!isMongoConnected) return res.status(503).json({ success: false, message: 'Candidate review data is unavailable while the database is offline.' });
    const allMatches = matches.sort((a, b) => b.similarityScore - a.similarityScore);

    return res.json({
      success: true,
      total: allMatches.length,
      matches: allMatches,
      disclaimer: 'Candidate records and generic image-feature similarities are unverified suggestions, not confirmed identities or sightings.'
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const getMatchById = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;

    let match: any = null;
    let relatedCase: any = null;

    if (isMongoConnected) {
      const filter = id.match(/^[0-9a-fA-F]{24}$/) ? { _id: id } : { detectionId: id };
      const d = await DetectionEvent.findOne({ ...filter, matchingConfidence: { $exists: true }, evidenceRemovedAt: { $exists: false } }).lean();
      if (d) {
        match = {
          matchId: (d as any).detectionId,
          caseId: (d as any).caseRef || '',
          missingPersonName: (d as any).missingPersonName || '',
          missingPersonPhoto: (d as any).missingPersonPhoto || '',
          detectedFrameUrl: (d as any).evidenceImageUrl || '',
          cameraId: (d as any).cameraId || '',
          cameraName: (d as any).cameraName || '',
          location: (d as any).cameraLocation || '',
          latitude: (d as any).latitude,
          longitude: (d as any).longitude,
          timestamp: (d as any).sourceTimestamp,
          similarityScore: (d as any).matchingConfidence,
          confidenceTier: (d as any).confidenceTier,
          trackingId: (d as any).trackingId || '',
          status: (d as any).reviewStatus || 'Pending Review',
          reviewedBy: (d as any).reviewedByName,
          reviewedAt: (d as any).reviewedAt,
          notes: (d as any).reviewNotes || '',
          createdAt: (d as any).createdAt
        };

        if ((d as any).caseId || (d as any).caseRef) {
          const caseFilter = (d as any).caseId ? { _id: (d as any).caseId } : { caseId: (d as any).caseRef };
          relatedCase = await Case.findOne(caseFilter).select('-faceEmbedding').lean();
        }
      }
    }

    if (!isMongoConnected) return res.status(503).json({ success: false, message: 'Candidate review data is unavailable while the database is offline.' });

    if (!match) {
      return res.status(404).json({ success: false, message: 'Candidate match record not found.' });
    }
    if (!['Admin', 'Investigator', 'Analyst'].includes(req.user?.role || '')) {
      if (!relatedCase || String(relatedCase.createdBy) !== req.user?.id) return res.status(403).json({ success: false, message: 'Access denied.' });
    }

    return res.json({
      success: true,
      match,
      case: relatedCase,
      disclaimer: 'Candidate records and generic image-feature similarities are unverified suggestions, not confirmed identities or sightings.'
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const reviewMatch = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { status } = req.body;
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim() : '';

    if (!status || !['Accepted Lead', 'Rejected', 'Escalated', 'Verified'].includes(status)) {
      return res.status(400).json({
        success: false,
        message: 'Valid review status is required (Accepted Lead, Rejected, Escalated, Verified).'
      });
    }
    if (!notes || notes.length > 4000) {
      return res.status(400).json({ success: false, message: 'Enter review notes (up to 4,000 characters) before saving this decision.' });
    }
    if (!isMongoConnected) return res.status(503).json({ success: false, message: 'Candidate review data is unavailable while the database is offline.' });

    const reviewerName = req.user?.name || 'Authorized Investigator';
    let updatedMatch: any = null;

    if (isMongoConnected) {
      const filter = id.match(/^[0-9a-fA-F]{24}$/) ? { _id: id } : { detectionId: id };
      const d = await DetectionEvent.findOneAndUpdate(
        { ...filter, matchingConfidence: { $exists: true }, evidenceRemovedAt: { $exists: false } },
        {
          reviewStatus: status,
          reviewedBy: req.user?.id,
          reviewedByName: reviewerName,
          reviewedAt: new Date(),
          reviewNotes: notes
        },
        { new: true }
      ).lean();

      if (d) {
        const caseFilter = (d as any).caseId ? { _id: (d as any).caseId } : { caseId: (d as any).caseRef };
        if ((d as any).caseId || (d as any).caseRef) {
          await Case.findOneAndUpdate(caseFilter, {
            $push: { activityLog: {
              timestamp: new Date(),
              userId: req.user?.id || 'system',
              userName: reviewerName,
              action: 'Candidate Review Recorded',
              description: `Candidate suggestion ${(d as any).detectionId} review status: ${status}. Notes: ${notes}`
            } }
          });
        }

        await AuditLog.create({
          userId: req.user?.id || 'system',
          userName: reviewerName,
          userRole: req.user?.role || 'Investigator',
          action: 'MATCH_VERIFY',
          resource: 'Matches',
          resourceId: (d as any).detectionId,
          ipAddress: req.ip || '127.0.0.1',
          details: `Match ${(d as any).detectionId} reviewed. Status: ${status}.`,
          timestamp: new Date()
        }).catch(() => undefined);

        updatedMatch = {
          matchId: (d as any).detectionId,
          caseId: (d as any).caseRef || '',
          missingPersonName: (d as any).missingPersonName || '',
          status,
          reviewedBy: reviewerName,
          reviewedAt: new Date().toISOString(),
          notes
        };
      }
    }

    if (!updatedMatch) {
      return res.status(404).json({ success: false, message: 'Match record not found.' });
    }

    return res.json({
      success: true,
      match: updatedMatch,
      message: `Candidate match review updated to '${status}'.`,
      disclaimer: 'Candidate records and generic image-feature similarities are unverified suggestions, not confirmed identities or sightings.'
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};
