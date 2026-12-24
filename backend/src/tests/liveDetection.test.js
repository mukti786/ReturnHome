const { updateFaceTracks, getFaceQualityLabels, intersectionOverUnion, isFaceInRegion, mapVideoBoxToViewport } = require('../../../frontend/src/utils/liveDetection.ts');

const face = (x, extra = {}) => ({ boundingBox: { x, y: 20, width: 80, height: 90 }, confidence: 0.94, ...extra });

describe('live detection workspace helpers', () => {
  it('retains temporary IDs while present and creates a new ID after frame exit', () => {
    const ids = { value: 1 };
    const first = updateFaceTracks([face(40)], [], 1000, ids);
    const momentarilyMissing = updateFaceTracks([], first.history, 2000, ids);
    const continued = updateFaceTracks([face(43)], momentarilyMissing.history, 3000, ids);
    const afterExit = updateFaceTracks([face(430)], continued.history, 6000, ids);
    expect(continued.visible[0].trackingId).toBe(first.visible[0].trackingId);
    expect(continued.visible[0].durationMs).toBe(2000);
    expect(afterExit.visible[0].trackingId).not.toBe(first.visible[0].trackingId);
    expect(afterExit.exited.map(track => track.trackingId)).toContain(first.visible[0].trackingId);
  });
  it('maps source coordinates into an object-cover viewport', () => {
    expect(mapVideoBoxToViewport({ x: 100, y: 50, width: 80, height: 90 }, { width: 640, height: 480 }, { width: 960, height: 540 })).toEqual({ x: 150, y: -15, width: 120, height: 135 });
  });
  it('assigns separate temporary tracks to multiple faces in one frame', () => {
    const result = updateFaceTracks([face(10), face(400)], [], 1000, { value: 1 });
    expect(result.visible).toHaveLength(2);
    expect(result.visible[0].trackingId).not.toBe(result.visible[1].trackingId);
  });
  it('filters regions and computes box overlap', () => {
    expect(isFaceInRegion({ x: 0.2, y: 0.3, width: 0.1, height: 0.1 }, { x: 0.1, y: 0.2, width: 0.3, height: 0.3 })).toBe(true);
    expect(isFaceInRegion({ x: 0.8, y: 0.8, width: 0.1, height: 0.1 }, { x: 0.1, y: 0.2, width: 0.3, height: 0.3 })).toBe(false);
    expect(intersectionOverUnion({ x: 0, y: 0, width: 10, height: 10 }, { x: 0, y: 0, width: 10, height: 10 })).toBe(1);
  });
  it('flags small, blurry, and poorly lit detections', () => {
    const labels = getFaceQualityLabels(face(10, { boundingBox: { x: 10, y: 20, width: 40, height: 40 }, faceQuality: { blur_score: 15, lighting_score: 12 } }), { width: 640, height: 480 });
    expect(labels).toEqual(['Small', 'Blurry', 'Poor lighting']);
  });
});
