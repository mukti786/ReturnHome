import request from 'supertest';
import { app } from '../server';
import { isMongoConnected } from '../config/db';

describe('Cameras & Live Detection Pipeline Tests', () => {
  let authCookie: string = '';

  beforeAll(async () => {
    if (!isMongoConnected) return;

    // Register & login citizen or use demo
    const email = `cam.tester.${Date.now()}@example.com`;
    const password = 'Password123456!';

    await request(app)
      .post('/api/auth/register-citizen')
      .send({ name: 'Cam Tester', email, password });

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email, password });

    if (loginRes.headers['set-cookie']) {
      authCookie = loginRes.headers['set-cookie'][0];
    }
  });

  it('GET /api/cameras should return list of cameras', async () => {
    if (!isMongoConnected) return;

    const res = await request(app)
      .get('/api/cameras')
      .set('Cookie', authCookie);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.cameras)).toBe(true);
  });

  it('GET /api/detections should return detections requiring review', async () => {
    if (!isMongoConnected) return;

    const res = await request(app)
      .get('/api/detections')
      .set('Cookie', authCookie);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.detections)).toBe(true);
    expect(res.body.disclaimer).toBeDefined();
  });

  it('GET /api/videos should list video investigation jobs', async () => {
    if (!isMongoConnected) return;

    const res = await request(app)
      .get('/api/videos')
      .set('Cookie', authCookie);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.jobs)).toBe(true);
  });

  it('GET /api/videos/:id/file should reject unauthenticated source video access', async () => {
    const res = await request(app).get('/api/videos/private-job/file');
    expect(res.status).toBe(401);
  });

  it('POST /api/videos/:id/retry should reject unauthenticated retries', async () => {
    const res = await request(app).post('/api/videos/private-job/retry');
    expect(res.status).toBe(401);
  });

  it('does not serve source videos through the generic uploads path', async () => {
    const res = await request(app).get('/uploads/videos/cctv-private.mp4');
    expect(res.status).toBe(404);
  });

  it('does not serve extracted CCTV frames through the generic uploads path', async () => {
    const res = await request(app).get('/uploads/evidence/evd-video-private-f15.jpg');
    expect(res.status).toBe(404);
  });

  it('requires authentication for camera session history and evidence capture', async () => {
    expect((await request(app).get('/api/camera-sessions')).status).toBe(401);
    expect((await request(app).post('/api/camera-sessions')).status).toBe(401);
    expect((await request(app).post('/api/camera-sessions/test-session/evidence')).status).toBe(401);
  });

  it('requires authentication to change camera session state', async () => {
    const res = await request(app).patch('/api/camera-sessions/test-session').send({ status: 'stopped' });
    expect(res.status).toBe(401);
  });

  it('does not serve live camera evidence snapshots from the generic uploads path', async () => {
    const res = await request(app).get('/uploads/evidence/live-frame-private.jpg');
    expect(res.status).toBe(404);
  });
});
