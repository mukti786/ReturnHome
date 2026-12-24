import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export const MIN_VIDEO_SAMPLE_INTERVAL_SECONDS = 0.1;
export const MAX_VIDEO_SAMPLE_INTERVAL_SECONDS = 30;
export const MAX_VIDEO_UPLOAD_BYTES = 250 * 1024 * 1024;

const VIDEO_MIME_TYPES: Record<string, string[]> = {
  '.mp4': ['video/mp4'],
  '.avi': ['video/x-msvideo', 'video/avi'],
  '.mov': ['video/quicktime'],
  '.mkv': ['video/x-matroska'],
  '.webm': ['video/webm']
};

export function isSupportedVideoUpload(mimeType: string, originalName: string): boolean {
  const extension = path.extname(originalName).toLowerCase();
  return !!VIDEO_MIME_TYPES[extension]?.includes(mimeType.toLowerCase());
}

export function validateSampleInterval(value: unknown): number | null {
  const interval = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(interval)
    && interval >= MIN_VIDEO_SAMPLE_INTERVAL_SECONDS
    && interval <= MAX_VIDEO_SAMPLE_INTERVAL_SECONDS
    ? interval
    : null;
}

export function formatVideoTimestamp(frameNumber: number, fps: number): string {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const totalMilliseconds = Math.max(0, Math.round((frameNumber / safeFps) * 1000));
  const hours = Math.floor(totalMilliseconds / 3_600_000);
  const minutes = Math.floor((totalMilliseconds % 3_600_000) / 60_000);
  const seconds = Math.floor((totalMilliseconds % 60_000) / 1000);
  const milliseconds = totalMilliseconds % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(milliseconds).padStart(3, '0')}`;
}

export function parseFrameOffset(timestamp: string): number {
  const match = /^(\d{2,}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/.exec(timestamp);
  if (!match) return 0;
  const [, hours, minutes, seconds, milliseconds = '0'] = match;
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds) + Number(milliseconds.padEnd(3, '0')) / 1000;
}

export function createVideoDetectionId(videoJobId: string, frameNumber: number, faceIndex: number): string {
  const key = `${videoJobId}:${frameNumber}:${faceIndex}`;
  return `DET-VID-${crypto.createHash('sha256').update(key).digest('hex').slice(0, 40).toUpperCase()}`;
}

export function createCameraCaptureDetectionId(sessionId: string, captureKey: string): string {
  return `DET-CAP-${crypto.createHash('sha256').update(`${sessionId}:${captureKey}`).digest('hex').slice(0, 40).toUpperCase()}`;
}

export function canTransitionCameraSession(current: string, next: string): boolean {
  if (!['active', 'paused', 'stopped'].includes(current) || !['active', 'paused', 'stopped'].includes(next)) return false;
  return current !== 'stopped' || next === 'stopped';
}

export function canAccessVideoJob(role: string, userId: string, uploadedBy: string): boolean {
  return ['Admin', 'Investigator', 'Analyst'].includes(role) || userId === uploadedBy;
}

export function canAccessCaseEvidence(role: string, userId: string, caseOwnerId?: string): boolean {
  return ['Admin', 'Investigator', 'Analyst'].includes(role) || (!!caseOwnerId && userId === caseOwnerId);
}

export function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

export function resolveEvidenceFramePath(evidenceDirectory: string, evidenceFile: string): string {
  const filename = path.basename(evidenceFile);
  if (!filename || filename !== evidenceFile) throw new Error('Invalid evidence filename returned by the AI service.');
  const directory = path.resolve(evidenceDirectory);
  const resolved = path.resolve(directory, filename);
  if (!resolved.startsWith(`${directory}${path.sep}`)) throw new Error('Evidence path is outside the evidence directory.');
  return resolved;
}

export function resolveVideoSourcePath(videoDirectory: string, storedFilename: string): string {
  const filename = path.basename(storedFilename);
  if (!filename || filename !== storedFilename) throw new Error('Invalid source video filename.');
  const directory = path.resolve(videoDirectory);
  const resolved = path.resolve(directory, filename);
  if (!resolved.startsWith(`${directory}${path.sep}`)) throw new Error('Source video path is outside the upload directory.');
  return resolved;
}
