import mongoose, { Schema, Document, Types } from 'mongoose';

export type CameraSessionStatus = 'active' | 'paused' | 'stopped';

export interface ICameraSession extends Document {
  sessionId: string;
  cameraId: string;
  cameraName: string;
  cameraLocation: string;
  caseId?: Types.ObjectId;
  caseRef?: string;
  createdBy: string;
  createdByName: string;
  status: CameraSessionStatus;
  startedAt: Date;
  endedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const CameraSessionSchema = new Schema<ICameraSession>({
  sessionId: { type: String, required: true, unique: true, index: true },
  cameraId: { type: String, required: true, maxlength: 60 },
  cameraName: { type: String, required: true, maxlength: 200 },
  cameraLocation: { type: String, required: true, maxlength: 500 },
  caseId: { type: Schema.Types.ObjectId, ref: 'Case', index: true },
  caseRef: { type: String, maxlength: 40, index: true },
  createdBy: { type: String, required: true, maxlength: 80, index: true },
  createdByName: { type: String, required: true, maxlength: 160 },
  status: { type: String, enum: ['active', 'paused', 'stopped'], default: 'active', index: true },
  startedAt: { type: Date, required: true, default: Date.now },
  endedAt: Date
}, { timestamps: true });

CameraSessionSchema.index({ createdBy: 1, startedAt: -1 });

export const CameraSession = mongoose.model<ICameraSession>('CameraSession', CameraSessionSchema);
