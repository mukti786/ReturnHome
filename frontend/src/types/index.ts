export type UserRole = 'Admin' | 'Investigator' | 'Analyst' | 'Viewer' | 'Citizen' | 'Public';

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  organization: string;
  phone?: string;
  status: 'Active' | 'Inactive' | 'Pending';
  avatarUrl?: string;
  bio?: string;
  approvedByName?: string;
  approvedAt?: string;
  rejectedReason?: string;
  createdAt: string;
  isDemo?: boolean;
}

export interface PublicReportItem {
  _id: string;
  referenceId: string;
  status: 'Pending Review' | 'Reviewed';
  createdAt: string;
  missingPerson: {
    fullName: string;
    age?: number;
    dateOfBirth?: string;
    gender?: string;
    photoUrl?: string;
    physicalDescription?: string;
    identifyingMarks?: string;
    clothing?: string;
    additionalInformation?: string;
  };
  lastSeen: {
    date?: string;
    time?: string;
    address: string;
    city?: string;
    state?: string;
    country?: string;
    latitude?: number;
    longitude?: number;
    circumstances?: string;
  };
  reporter: {
    name: string;
    phone?: string;
    email?: string;
    relationship?: string;
    preferredContact?: string;
  };
}

export type CaseStatus =
  | 'Submitted'
  | 'Under Review'
  | 'Active Investigation'
  | 'Potential Sighting'
  | 'Match Under Verification'
  | 'Located'
  | 'Closed'
  | 'Active'
  | 'Under Investigation'
  | 'Potential Match'
  | 'Found';

export type CasePriority = 'Low' | 'Medium' | 'High' | 'Critical';

export interface MissingPersonCase {
  _id?: string;
  caseId: string;
  name: string;
  age: number;
  gender: 'Male' | 'Female' | 'Other' | 'Not Specified';
  height: string;
  weight: string;
  hairColor: string;
  eyeColor: string;
  distinguishingFeatures: string;
  lastSeenDate: string;
  lastSeenTime: string;
  lastSeenLocation: string;
  latitude?: number;
  longitude?: number;
  description: string;
  clothingDescription: string;
  status: CaseStatus;
  priority: CasePriority;
  photos: string[];
  contactName?: string;
  contactPhone?: string;
  contactEmail?: string;
  contactAuthority: string;
  contactNumber: string;
  createdBy: string;
  createdByName?: string;
  createdAt: string;
  updatedAt: string;
}

export type MatchStatus = 'Pending Review' | 'Accepted Lead' | 'Rejected' | 'Escalated' | 'Verified';
export type ConfidenceTier = 'HIGH' | 'MEDIUM' | 'LOW';

export interface CandidateMatch {
  matchId: string;
  caseId: string;
  missingPersonName: string;
  missingPersonPhoto: string;
  detectedFrameUrl: string;
  cameraId: string;
  cameraName: string;
  location: string;
  latitude: number;
  longitude: number;
  timestamp: string;
  similarityScore: number;
  confidenceTier: ConfidenceTier;
  trackingId: string;
  status: MatchStatus;
  reviewedBy?: string;
  reviewedAt?: string;
  notes?: string;
  createdAt: string;
}

export interface VideoJob {
  _id: string;
  jobId: string;
  caseRef?: string;
  cameraId?: string;
  cameraName?: string;
  cameraLocation?: string;
  originalFilename: string;
  fileSizeBytes: number;
  sampleIntervalSeconds?: number;
  matchingAvailable?: boolean;
  status: 'queued' | 'processing' | 'completed' | 'failed';
  progress: number;
  framesAnalyzed: number;
  facesDetected: number;
  candidateMatchesFound: number;
  error?: string;
  startedAt?: string;
  completedAt?: string;
  createdAt: string;
}

export interface DetectionEvent {
  _id: string;
  detectionId: string;
  caseRef?: string;
  source: 'live_camera' | 'video_upload' | 'manual_upload';
  videoJobId?: string;
  sourceVideoId?: string;
  cameraSessionId?: string;
  manualCapture?: boolean;
  detectedFaceCount?: number;
  sessionTrackingIds?: string[];
  capturedFaces?: Array<{ trackingId?: string; boundingBox: { x: number; y: number; width: number; height: number }; confidence?: number }>;
  cameraId?: string;
  cameraName?: string;
  sourceTimestamp: string;
  processingTimestamp: string;
  frameTimestamp?: string;
  frameOffset?: number;
  frameNumber?: number;
  evidenceSha256?: string;
  evidenceRemovedAt?: string;
  evidenceRemovedByName?: string;
  evidenceImageUrl?: string;
  boundingBox?: { x: number; y: number; width: number; height: number };
  detectionConfidence: number;
  matchingConfidence?: number;
  confidenceTier?: ConfidenceTier;
  cameraLocation?: string;
  latitude?: number;
  longitude?: number;
  locationSource?: string;
  missingPersonName?: string;
  missingPersonPhoto?: string;
  trackingId?: string;
  reviewStatus: MatchStatus;
  reviewedByName?: string;
  reviewedAt?: string;
  reviewNotes?: string;
}

export interface CameraSessionRecord {
  _id: string;
  sessionId: string;
  cameraId: string;
  cameraName: string;
  cameraLocation: string;
  caseRef?: string;
  status: 'active' | 'paused' | 'stopped';
  startedAt: string;
  endedAt?: string;
}

export interface CameraObservationRecord {
  observationId: string;
  trackingId: string;
  firstSeenAt: string;
  lastSeenAt: string;
  durationMs: number;
  confidence: number;
  qualityWarnings: string[];
}

export interface CameraFeed {
  cameraId: string;
  name: string;
  description?: string;
  location: string;
  latitude: number;
  longitude: number;
  status: 'Online' | 'Offline' | 'Maintenance';
  cameraType?: string;
  resolution: string;
  fps: number;
}

export interface TimelineEvent {
  id: string;
  caseId: string;
  timestamp: string;
  user: string;
  action: string;
  description: string;
}

export interface AuditLogItem {
  id: string;
  userId: string;
  userName: string;
  userRole: string;
  action: string;
  resource: string;
  resourceId?: string;
  ipAddress: string;
  details: string;
  timestamp: string;
}

export interface DashboardStats {
  [key: string]: number;
}

export interface SightingItem {
  _id?: string;
  sightingId: string;
  caseId: string | { _id: string; caseId: string; name: string; status: string; photos?: string[]; priority?: string; lastSeenLocation?: string };
  caseRef: string;
  reportedBy: string;
  reporterName: string;
  reporterEmail?: string;
  reporterPhone?: string;
  photoUrl?: string;
  dateTimeSeen: string;
  location: string;
  latitude?: number;
  longitude?: number;
  locationSource: 'citizen_gps' | 'manual_entry';
  notes: string;
  clothingSeen?: string;
  status: 'Pending Review' | 'Verified' | 'Rejected';
  reviewNotes?: string;
  reviewedByName?: string;
  reviewedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationItem {
  _id?: string;
  notificationId: string;
  recipient?: string;
  recipientRole?: string;
  title: string;
  message: string;
  type: 'case_status' | 'sighting_received' | 'sighting_reviewed' | 'detection_match' | 'system';
  caseRef?: string;
  link?: string;
  read: boolean;
  createdAt: string;
}

export interface UnifiedEvidenceItem {
  id: string;
  evidenceType: 'detection_frame' | 'sighting_photo' | 'reference_photo';
  caseRef?: string;
  missingPersonName?: string;
  source: string;
  sourceLabel: string;
  imageUrl: string;
  timestamp: string;
  location?: string;
  latitude?: number;
  longitude?: number;
  locationSource?: string;
  confidence?: number;
  confidenceTier?: ConfidenceTier;
  boundingBox?: { x: number; y: number; width: number; height: number };
  frameOffset?: number;
  frameTimestamp?: string;
  reviewStatus: string;
  reviewedByName?: string;
  reviewedAt?: string;
  notes?: string;
  cameraId?: string;
  cameraName?: string;
}
