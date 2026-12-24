import mongoose, { Schema, Document } from 'mongoose';

export interface ICameraObservation extends Document {
  observationId: string;
  sessionId: string;
  caseRef?: string;
  trackingId: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
  durationMs: number;
  confidence: number;
  boundingBox: { x: number; y: number; width: number; height: number };
  faceQuality?: { blur_score?: number; lighting_score?: number; overall_quality?: number };
  qualityWarnings: string[];
}

const CameraObservationSchema = new Schema<ICameraObservation>({
  observationId: { type: String, required: true, unique: true, index: true },
  sessionId: { type: String, required: true, index: true },
  caseRef: { type: String, maxlength: 40, index: true },
  trackingId: { type: String, required: true, maxlength: 80 },
  firstSeenAt: { type: Date, required: true },
  lastSeenAt: { type: Date, required: true },
  durationMs: { type: Number, min: 0, required: true },
  confidence: { type: Number, min: 0, max: 1, required: true },
  boundingBox: { x: Number, y: Number, width: Number, height: Number, _id: false },
  faceQuality: { blur_score: Number, lighting_score: Number, overall_quality: Number, _id: false },
  qualityWarnings: [{ type: String, maxlength: 40 }]
}, { timestamps: true });
CameraObservationSchema.index({ sessionId: 1, firstSeenAt: 1 });

export const CameraObservation = mongoose.model<ICameraObservation>('CameraObservation', CameraObservationSchema);
