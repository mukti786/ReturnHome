import path from 'path';
import fs from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);
const AI_SERVICE_URL = process.env.AI_SERVICE_URL || 'http://127.0.0.1:8000';
const CLI_RUNNER_PATH = path.resolve(__dirname, '../../../ai-service/cli_runner.py');

export interface AIEmbeddingResult {
  embedding: number[];
  quality: {
    blur_score: number;
    lighting_score: number;
    pose_angle: number;
    overall_quality: number;
  };
  confidence: number;
  box?: { x: number; y: number; width: number; height: number };
}

export interface CandidateMatchResult {
  matchId: string;
  caseId: string;
  missingPersonName: string;
  missingPersonPhoto: string;
  detectedFrameUrl: string;
  cameraId: string;
  cameraName: string;
  location: string;
  timestamp: string;
  videoTimestamp?: string;
  similarityScore: number;
  confidenceTier: 'HIGH' | 'MEDIUM' | 'LOW';
  trackingId: string;
  boundingBox?: { x: number; y: number; width: number; height: number };
  faceQuality?: any;
  status: 'Pending Review';
  notes: string;
  frameNumber?: number;
  faceIndex?: number;
}

export interface VideoFaceDetectionResult {
  frameNumber: number;
  faceIndex: number;
  videoTimestamp: string;
  boundingBox: { x: number; y: number; width: number; height: number };
  confidence: number;
  faceQuality?: any;
  evidenceFile: string;
}

export interface DetectedFaceResult {
  boundingBox: { x: number; y: number; width: number; height: number };
  confidence: number;
  faceQuality?: { blur_score: number; lighting_score: number; overall_quality: number };
}

export class AIService {
  /**
   * Checks if FastAPI AI microservice is responsive
   */
  static async isServiceOnline(): Promise<boolean> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 1200);
    try {
      const res = await fetch(`${AI_SERVICE_URL}/health`, { signal: controller.signal });
      return res.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Extracts a generic 512-dimensional image feature vector; this is not validated face recognition.
   */
  static async extractEmbedding(imagePath: string): Promise<AIEmbeddingResult> {
    const isOnline = await this.isServiceOnline();

    if (isOnline) {
      try {
        const fileBuffer = fs.readFileSync(imagePath);
        const blob = new Blob([fileBuffer]);
        const formData = new FormData();
        formData.append('file', blob, path.basename(imagePath));

        const response = await fetch(`${AI_SERVICE_URL}/api/ai/generate-embedding`, {
          method: 'POST',
          body: formData,
        });

        if (response.ok) {
          const data: any = await response.json();
          if (!Array.isArray(data.embedding) || data.embedding.length !== 512 || !data.quality || !Number.isFinite(data.confidence)) {
            throw new Error('AI service returned an invalid embedding response.');
          }
          return {
            embedding: data.embedding,
            quality: data.quality,
            confidence: data.confidence,
          };
        }
      } catch (err: any) {
        console.warn(`[ReturnHome AI] HTTP request failed (${err.message}). Using Python CLI pipeline fallback.`);
      }
    }

    // Direct Python CLI Runner Fallback
    try {
      const { stdout } = await execFileAsync('python', [
        CLI_RUNNER_PATH,
        'embed',
        '--image',
        imagePath
      ]);
      const parsed = JSON.parse(stdout.trim());
      if (parsed.success && parsed.embedding) {
        return {
          embedding: parsed.embedding,
          quality: parsed.quality,
          confidence: parsed.confidence,
          box: parsed.box
        };
      }
    } catch (cliErr: any) {
      console.warn(`[ReturnHome AI] CLI runner error: ${cliErr.message}`);
    }

    throw new Error('AI embedding service unavailable; no embedding was generated.');
  }

  /**
   * Processes a single CCTV/Webcam frame for real-time detection & matching
   */
  static async processFrame(
    framePath: string,
    registeredPersons: any[],
    cameraId: string = 'CAM-04',
    cameraName: string = 'Live Investigator Station',
    cameraLocation: string = 'Command Center',
    threshold: number = 0.65,
    includeCandidates: boolean = true
  ): Promise<{ facesDetected: number; detectedFaces: DetectedFaceResult[]; candidateMatches: CandidateMatchResult[] }> {
    const isOnline = await this.isServiceOnline();

    if (isOnline) {
      try {
        const fileBuffer = fs.readFileSync(framePath);
        const blob = new Blob([fileBuffer]);
        const formData = new FormData();
        formData.append('frame', blob, path.basename(framePath));
        formData.append('camera_id', cameraId);
        formData.append('camera_name', cameraName);
        formData.append('camera_location', cameraLocation);
        formData.append('min_confidence', String(threshold));
        formData.append('registered_data', JSON.stringify(registeredPersons));
        formData.append('detect_only', String(!includeCandidates));

        const res = await fetch(`${AI_SERVICE_URL}/api/ai/process-frame`, {
          method: 'POST',
          body: formData,
        });

        if (res.ok) {
          const data: any = await res.json();
          if (!Array.isArray(data.candidate_matches) || !Array.isArray(data.detected_faces) || !Number.isInteger(data.faces_detected)) {
            throw new Error('AI service returned an invalid frame analysis response.');
          }
          return {
            facesDetected: data.faces_detected,
            detectedFaces: data.detected_faces.map((face: any) => ({
              boundingBox: face.bounding_box,
              confidence: face.confidence,
              faceQuality: face.face_quality,
            })),
            candidateMatches: data.candidate_matches,
          };
        }
      } catch (err: any) {
        console.warn(`[ReturnHome AI] Process frame HTTP error (${err.message}). Using CLI fallback.`);
      }
    }

    // CLI Runner Fallback
    try {
      const regTempPath = path.resolve(__dirname, `../../data/reg_temp_${Date.now()}.json`);
      fs.writeFileSync(regTempPath, JSON.stringify(registeredPersons), 'utf-8');

      const { stdout } = await execFileAsync('python', [
        CLI_RUNNER_PATH,
        'process-frame',
        '--frame', framePath,
        '--registered', regTempPath,
        '--camera-id', cameraId,
        '--camera-name', cameraName,
        '--camera-loc', cameraLocation,
        '--threshold', String(threshold)
      ]);

      if (fs.existsSync(regTempPath)) {
        fs.unlinkSync(regTempPath);
      }

      const parsed = JSON.parse(stdout.trim());
      return {
        facesDetected: parsed.faces_detected || 0,
        detectedFaces: (parsed.detected_faces || []).map((face: any) => ({
          boundingBox: face.bounding_box,
          confidence: face.confidence,
          faceQuality: face.face_quality,
        })),
        candidateMatches: parsed.candidate_matches || []
      };
    } catch (cliErr: any) {
      console.warn(`[ReturnHome AI] Process frame CLI error: ${cliErr.message}`);
    }

    throw new Error('AI frame analysis is unavailable; no frame results were generated.');
  }

  /**
   * Analyzes an uploaded CCTV video file
   */
  static async analyzeVideo(
    videoPath: string,
    caseId: string,
    cameraId: string,
    cameraName: string,
    cameraLocation: string,
    registeredPersons: any[],
    sampleIntervalSeconds: number = 0.5,
    sourceVideoId?: string
  ): Promise<{
    framesAnalyzed: number;
    facesDetected: number;
    tracksCreated: number;
    matchingAvailable: boolean;
    detectedFaces: VideoFaceDetectionResult[];
    potentialMatches: CandidateMatchResult[];
  }> {
    const isOnline = await this.isServiceOnline();

    if (isOnline) {
      try {
        const fileBuffer = await fs.promises.readFile(videoPath);
        const blob = new Blob([fileBuffer]);
        const formData = new FormData();
        formData.append('video', blob, path.basename(videoPath));
        formData.append('case_id', caseId);
        formData.append('camera_id', cameraId);
        formData.append('camera_name', cameraName);
        formData.append('camera_location', cameraLocation);
        formData.append('sample_interval_seconds', String(sampleIntervalSeconds));
        if (sourceVideoId) formData.append('source_video_id', sourceVideoId);
        formData.append('registered_data', JSON.stringify(registeredPersons));

        const res = await fetch(`${AI_SERVICE_URL}/api/ai/analyze-video`, {
          method: 'POST',
          body: formData,
        });

        if (res.ok) {
          const data: any = await res.json();
          if (!Number.isInteger(data.frames_analyzed) || !Number.isInteger(data.faces_detected) || !Number.isInteger(data.tracks_created) || !Array.isArray(data.detected_faces) || !Array.isArray(data.potential_matches)) {
            throw new Error('AI service returned an invalid video analysis response.');
          }
          return {
            framesAnalyzed: data.frames_analyzed,
            facesDetected: data.faces_detected,
            tracksCreated: data.tracks_created,
            matchingAvailable: data.matching_available === true,
            detectedFaces: data.detected_faces.map((face: any) => ({
              frameNumber: face.frame_number,
              faceIndex: face.face_index,
              videoTimestamp: face.video_timestamp,
              boundingBox: face.bounding_box,
              confidence: face.confidence,
              faceQuality: face.face_quality,
              evidenceFile: face.evidence_file,
            })),
            potentialMatches: data.potential_matches,
          };
        }
      } catch (err: any) {
        console.warn(`[ReturnHome AI] Video analysis HTTP error (${err.message}).`);
      }
    }

    throw new Error('Video analysis service unavailable; no video metrics were generated.');
  }
}

