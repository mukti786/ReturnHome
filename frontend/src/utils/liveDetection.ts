export interface FaceBox { x: number; y: number; width: number; height: number; }
export interface FaceTrackInput {
  boundingBox: FaceBox;
  confidence: number;
  faceQuality?: { blur_score?: number; lighting_score?: number; overall_quality?: number };
}
export interface FaceTrack extends FaceTrackInput {
  trackingId: string;
  firstSeenAt: number;
  lastSeenAt: number;
  durationMs: number;
}
export interface NormalizedRegion extends FaceBox {}
export const FACE_TRACK_RETENTION_MS = 2500;

export function intersectionOverUnion(a: FaceBox, b: FaceBox): number {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  const intersection = Math.max(0, right - left) * Math.max(0, bottom - top);
  const union = a.width * a.height + b.width * b.height - intersection;
  return union > 0 ? intersection / union : 0;
}

export function assignFaceTracks(detections: FaceTrackInput[], previous: FaceTrack[], now: number, nextId: { value: number }, retentionMs = FACE_TRACK_RETENTION_MS): FaceTrack[] {
  const available = new Set(previous.filter(track => now - track.lastSeenAt <= retentionMs).map(track => track.trackingId));
  return detections.map(detection => {
    let best: FaceTrack | undefined;
    let bestOverlap = 0.25;
    for (const track of previous) {
      if (!available.has(track.trackingId)) continue;
      const overlap = intersectionOverUnion(detection.boundingBox, track.boundingBox);
      if (overlap > bestOverlap) { best = track; bestOverlap = overlap; }
    }
    if (best) available.delete(best.trackingId);
    const firstSeenAt = best?.firstSeenAt ?? now;
    return { ...detection, trackingId: best?.trackingId ?? `FACE-${String(nextId.value++).padStart(3, '0')}`, firstSeenAt, lastSeenAt: now, durationMs: Math.max(0, now - firstSeenAt) };
  });
}

export function updateFaceTracks(detections: FaceTrackInput[], history: FaceTrack[], now: number, nextId: { value: number }, retentionMs = FACE_TRACK_RETENTION_MS): { visible: FaceTrack[]; history: FaceTrack[]; entered: FaceTrack[]; exited: FaceTrack[] } {
  const recent = history.filter(track => now - track.lastSeenAt <= retentionMs);
  const visible = assignFaceTracks(detections, recent, now, nextId, retentionMs);
  const visibleIds = new Set(visible.map(track => track.trackingId));
  return {
    visible,
    history: [...visible, ...recent.filter(track => !visibleIds.has(track.trackingId))],
    entered: visible.filter(track => !recent.some(previous => previous.trackingId === track.trackingId)),
    exited: history.filter(track => now - track.lastSeenAt > retentionMs)
  };
}

export function isFaceInRegion(box: FaceBox, region?: NormalizedRegion): boolean {
  if (!region) return true;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  return cx >= region.x && cx <= region.x + region.width && cy >= region.y && cy <= region.y + region.height;
}

export function mapVideoBoxToViewport(box: FaceBox, frame: { width: number; height: number }, viewport: { width: number; height: number }): FaceBox {
  if (!frame.width || !frame.height || !viewport.width || !viewport.height) return { x: 0, y: 0, width: 0, height: 0 };
  const scale = Math.max(viewport.width / frame.width, viewport.height / frame.height);
  const offsetX = (viewport.width - frame.width * scale) / 2;
  const offsetY = (viewport.height - frame.height * scale) / 2;
  return { x: offsetX + box.x * scale, y: offsetY + box.y * scale, width: box.width * scale, height: box.height * scale };
}

export function getFaceQualityLabels(face: FaceTrackInput, frame: { width: number; height: number }): string[] {
  const labels: string[] = [];
  if (face.boundingBox.width < Math.max(48, frame.width * 0.055) || face.boundingBox.height < Math.max(48, frame.height * 0.055)) labels.push('Small');
  if (face.faceQuality?.blur_score !== undefined && face.faceQuality.blur_score < 28) labels.push('Blurry');
  if (face.faceQuality?.lighting_score !== undefined && (face.faceQuality.lighting_score < 22 || face.faceQuality.lighting_score > 88)) labels.push('Poor lighting');
  return labels;
}
