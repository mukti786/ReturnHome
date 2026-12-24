import {
  createVideoDetectionId,
  createCameraCaptureDetectionId,
  canTransitionCameraSession,
  canAccessCaseEvidence,
  canAccessVideoJob,
  formatVideoTimestamp,
  isSupportedVideoUpload,
  parseFrameOffset,
  resolveEvidenceFramePath,
  resolveVideoSourcePath,
  sha256File,
  validateSampleInterval
} from '../services/videoProcessing';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

describe('Video processing helpers', () => {
  it('validates supported formats against both extension and MIME type', () => {
    expect(isSupportedVideoUpload('video/mp4', 'camera.mp4')).toBe(true);
    expect(isSupportedVideoUpload('video/webm', 'camera.mp4')).toBe(false);
    expect(isSupportedVideoUpload('image/jpeg', 'camera.jpg')).toBe(false);
  });

  it('accepts only finite sample intervals inside the configured bounds', () => {
    expect(validateSampleInterval('0.5')).toBe(0.5);
    expect(validateSampleInterval('31')).toBeNull();
    expect(validateSampleInterval('NaN')).toBeNull();
  });

  it('keeps frame time tied to its source frame number and FPS', () => {
    const timestamp = formatVideoTimestamp(1234, 25);
    expect(timestamp).toBe('00:00:49.360');
    expect(parseFrameOffset(timestamp)).toBeCloseTo(49.36, 3);
  });

  it('creates the same event key when a video frame is retried', () => {
    expect(createVideoDetectionId('job-1', 150, 2)).toBe(createVideoDetectionId('job-1', 150, 2));
    expect(createVideoDetectionId('job-1', 150, 2)).not.toBe(createVideoDetectionId('job-1', 150, 3));
  });

  it('keeps camera snapshot keys idempotent and prevents resuming stopped sessions', () => {
    expect(createCameraCaptureDetectionId('session-1', 'capture-12345678')).toBe(createCameraCaptureDetectionId('session-1', 'capture-12345678'));
    expect(canTransitionCameraSession('active', 'paused')).toBe(true);
    expect(canTransitionCameraSession('paused', 'active')).toBe(true);
    expect(canTransitionCameraSession('stopped', 'active')).toBe(false);
  });

  it('rejects evidence filenames that try to escape the evidence directory', () => {
    expect(() => resolveEvidenceFramePath('D:/evidence', '../secret.jpg')).toThrow('Invalid evidence filename');
  });

  it('rejects source video filenames that try to escape the upload directory', () => {
    expect(() => resolveVideoSourcePath('D:/videos', '../secret.mp4')).toThrow('Invalid source video filename');
  });

  it('computes the SHA-256 digest for the bytes stored as evidence', () => {
    const temporaryPath = path.join(os.tmpdir(), `returnhome-evidence-${Date.now()}.jpg`);
    const evidenceBytes = Buffer.from('evidence-frame-bytes');
    fs.writeFileSync(temporaryPath, evidenceBytes);
    try {
      expect(sha256File(temporaryPath)).toBe(crypto.createHash('sha256').update(evidenceBytes).digest('hex'));
    } finally {
      fs.rmSync(temporaryPath, { force: true });
    }
  });

  it('limits source video and case evidence access by role and ownership', () => {
    expect(canAccessVideoJob('Citizen', 'citizen-1', 'citizen-1')).toBe(true);
    expect(canAccessVideoJob('Citizen', 'citizen-1', 'citizen-2')).toBe(false);
    expect(canAccessCaseEvidence('Citizen', 'citizen-1', 'citizen-1')).toBe(true);
    expect(canAccessCaseEvidence('Citizen', 'citizen-1', 'citizen-2')).toBe(false);
    expect(canAccessCaseEvidence('Investigator', 'investigator-1')).toBe(true);
  });
});
