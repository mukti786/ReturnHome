import { Response } from 'express';
import { AuthRequest } from '../middleware/authMiddleware';
import { isMongoConnected } from '../config/db';
import { Case } from '../models/Case';
import { DetectionEvent } from '../models/DetectionEvent';
import { VideoJob } from '../models/VideoJob';
import { Sighting } from '../models/Sighting';

export const getDashboardStats = async (req: AuthRequest, res: Response) => {
  try {
    if (!isMongoConnected) {
      return res.status(503).json({ success: false, message: 'Investigation analytics are unavailable while the database is offline.' });
    }
    const parseDate = (value: unknown) => {
      if (typeof value !== 'string' || !value) return undefined;
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? undefined : date;
    };
    const from = parseDate(req.query.from);
    const to = parseDate(req.query.to);
    if (req.query.from && !from || req.query.to && !to || from && to && from > to) {
      return res.status(400).json({ success: false, message: 'Provide a valid date range with the start before the end.' });
    }
    const range = from || to ? { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) } : undefined;
    const dateFilter = (field: string) => range ? { [field]: range } : {};
    const caseDate = dateFilter('createdAt');
    const eventDate = dateFilter('sourceTimestamp');
    const sightingDate = dateFilter('createdAt');
    const jobDate = dateFilter('createdAt');
    const activeStatuses = ['Active', 'Under Investigation', 'Submitted', 'Under Review', 'Active Investigation'];
    const resolvedStatuses = ['Found', 'Closed', 'Located'];

    const [totalCases, activeCases, awaitingVerification, resolvedCases,
      sightingsReceived, evidenceProcessed, videoSucceeded, videoFailed, pendingCandidates,
      recentCases, recentMatches, recentJobs, recentSightings, caseActivityRecords] = await Promise.all([
      Case.countDocuments(caseDate),
      Case.countDocuments({ ...caseDate, status: { $in: activeStatuses } }),
      Case.countDocuments({ ...caseDate, status: { $in: ['Submitted', 'Under Review'] } }),
      Case.countDocuments({ ...caseDate, status: { $in: resolvedStatuses } }),
      Sighting.countDocuments(sightingDate),
      DetectionEvent.countDocuments({ ...eventDate, evidenceStorageKey: { $exists: true }, evidenceRemovedAt: { $exists: false } }),
      VideoJob.countDocuments({ ...jobDate, status: 'completed' }),
      VideoJob.countDocuments({ ...jobDate, status: 'failed' }),
      DetectionEvent.countDocuments({ ...eventDate, matchingConfidence: { $exists: true }, reviewStatus: 'Pending Review' }),
      Case.find(caseDate).sort({ createdAt: -1 }).limit(5).select('-faceEmbedding -activityLog').lean(),
      DetectionEvent.find({ ...eventDate, matchingConfidence: { $exists: true } }).sort({ sourceTimestamp: -1 }).limit(5).lean(),
      VideoJob.find(jobDate).sort({ createdAt: -1 }).limit(10).select('jobId caseRef status progress framesAnalyzed facesDetected createdAt completedAt error').lean(),
      Sighting.find(sightingDate).sort({ createdAt: -1 }).limit(10).select('sightingId caseRef status location dateTimeSeen createdAt reporterName').lean(),
      Case.find().sort({ updatedAt: -1 }).limit(100).select('caseId name createdAt activityLog').lean()
    ]);

    const recentMatchesMapped = recentMatches.map((d: any) => ({
      matchId: d.detectionId,
      caseId: d.caseRef || '',
      missingPersonName: d.missingPersonName || '',
      missingPersonPhoto: d.missingPersonPhoto || '',
      detectedFrameUrl: d.evidenceImageUrl || '',
      cameraId: d.cameraId || '', cameraName: d.cameraName || '', location: d.cameraLocation || '',
      timestamp: d.sourceTimestamp,
      similarityScore: d.matchingConfidence,
      confidenceTier: d.confidenceTier,
      status: d.reviewStatus || 'Pending Review'
    }));
    const recentTimeline = [
      ...recentJobs.map((job: any) => ({ id: `video-${job.jobId}`, timestamp: job.completedAt || job.createdAt, action: `CCTV processing ${job.status}`, caseId: job.caseRef, description: job.error || `${job.progress || 0}% complete; ${job.facesDetected || 0} faces detected.` })),
      ...recentSightings.map((sighting: any) => ({ id: `sighting-${sighting.sightingId}`, timestamp: sighting.createdAt, action: `Sighting ${sighting.status}`, caseId: sighting.caseRef, description: `${sighting.location} · reported by ${sighting.reporterName}` })),
      ...caseActivityRecords.flatMap((record: any) => [
        { id: `case-created-${record._id}`, timestamp: record.createdAt, action: 'Case created', caseId: record.caseId, actor: record.createdByName, description: record.name },
        ...(record.activityLog || []).map((event: any, index: number) => ({
          id: `case-activity-${record._id}-${index}`,
          timestamp: event.timestamp,
          action: event.action,
          caseId: record.caseId,
          actor: event.userName,
          description: event.description
        }))
      ])
    ].sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()).slice(0, 8);

    const monthlyTrends: Array<{ month: string; cases: number; matches: number }> = [];
    for (let offset = 5; offset >= 0; offset -= 1) {
      const monthStart = new Date();
      monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0); monthStart.setMonth(monthStart.getMonth() - offset);
      const monthEnd = new Date(monthStart); monthEnd.setMonth(monthEnd.getMonth() + 1);
      const [cases, matches] = await Promise.all([
        Case.countDocuments({ createdAt: { $gte: monthStart, $lt: monthEnd } }),
        DetectionEvent.countDocuments({ sourceTimestamp: { $gte: monthStart, $lt: monthEnd }, matchingConfidence: { $exists: true } })
      ]);
      monthlyTrends.push({ month: monthStart.toLocaleString('en', { month: 'short' }), cases, matches });
    }

    return res.json({
      success: true,
      stats: { totalCases, activeCases, awaitingVerification, sightingsReceived, evidenceProcessed, videoSucceeded, videoFailed, potentialMatches: pendingCandidates, resolvedCases },
      recentCases,
      recentMatches: recentMatchesMapped,
      recentTimeline,
      charts: {
        casesByStatus: [
          { name: 'Active', value: activeCases },
          { name: 'Awaiting verification', value: awaitingVerification },
          { name: 'Candidate suggestions', value: pendingCandidates },
          { name: 'Located / Closed', value: resolvedCases }
        ],
        monthlyTrends
      },
      disclaimer: 'Candidate records and similarity scores are unverified suggestions, not confirmed identities or sightings.'
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};
