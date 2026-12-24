import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Camera, CameraOff, Video, AlertCircle, Shield,
  RefreshCw, MapPin, AlertTriangle, Eye, Radio,
  Pause, Play, Download, CircleDot, Target, ImagePlus, Clock3
} from 'lucide-react';
import { io, Socket } from 'socket.io-client';
import Sidebar from '../components/layout/Sidebar';
import Navbar from '../components/layout/Navbar';
import Footer from '../components/layout/Footer';
import BrandDisclaimer from '../components/branding/BrandDisclaimer';
import { apiService } from '../services/api';
import { CameraFeed, CameraSessionRecord, DetectionEvent, MissingPersonCase } from '../types';
import { FaceTrack, getFaceQualityLabels, isFaceInRegion, mapVideoBoxToViewport, NormalizedRegion, updateFaceTracks } from '../utils/liveDetection';

interface DetectedFace {
  boundingBox: { x: number; y: number; width: number; height: number };
  confidence: number;
  faceQuality?: { blur_score?: number; lighting_score?: number; overall_quality?: number };
}

interface CameraStreamResult {
  requestId?: string;
  success: boolean;
  error?: string;
  facesDetected?: number;
  detectedFaces?: DetectedFace[];
}

export const LiveCameraPage: React.FC = () => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);

  const [cameraStatus, setCameraStatus] = useState<'Initializing' | 'Active' | 'Stopped'>('Stopped');
  const [permissionError, setPermissionError] = useState('');
  const [detectionError, setDetectionError] = useState('');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');

  // Registered camera association
  const [registeredCameras, setRegisteredCameras] = useState<CameraFeed[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string>('CAM-04');
  const [customLocation, setCustomLocation] = useState<string>('Command Center Inspection Station');

  // Stream state & metrics
  const [socketConnected, setSocketConnected] = useState(false);
  const [processingStatus, setProcessingStatus] = useState<'idle' | 'analyzing' | 'matched'>('idle');
  const [facesDetectedCount, setFacesDetectedCount] = useState<number>(0);
  const [hasFrameResult, setHasFrameResult] = useState(false);
  const [fpsCount, setFpsCount] = useState<number>(0);
  const [isPaused, setIsPaused] = useState(false);
  const [cameraSession, setCameraSession] = useState<CameraSessionRecord | null>(null);
  const [sessionOptions, setSessionOptions] = useState<CameraSessionRecord[]>([]);
  const [viewSessionId, setViewSessionId] = useState('');
  const [historyLoading, setHistoryLoading] = useState(false);
  const [caseOptions, setCaseOptions] = useState<MissingPersonCase[]>([]);
  const [selectedCaseRef, setSelectedCaseRef] = useState('');
  const [sessionSeconds, setSessionSeconds] = useState(0);
  const [processingErrors, setProcessingErrors] = useState(0);
  const [sessionMessage, setSessionMessage] = useState('');
  const [sessionDetections, setSessionDetections] = useState<DetectionEvent[]>([]);
  const [faceTracks, setFaceTracks] = useState<FaceTrack[]>([]);
  const [recentDetectionTimeline, setRecentDetectionTimeline] = useState<Array<{ id: string; trackingId: string; timestamp: string; labels: string[]; faceCount: number }>>([]);
  const [roi, setRoi] = useState<NormalizedRegion | null>(null);
  const [isEditingRoi, setIsEditingRoi] = useState(false);
  const [autoCapture, setAutoCapture] = useState(false);
  const [timeFilter, setTimeFilter] = useState('all');
  const [qualityFilter, setQualityFilter] = useState('all');
  const [captureBusy, setCaptureBusy] = useState(false);

  const socketRef = useRef<Socket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraRequestRef = useRef(0);
  const cameraStartingRef = useRef(false);
  const mountedRef = useRef(false);
  const frameInFlightRef = useRef(false);
  const frameTimeoutRef = useRef<number | null>(null);
  const requestSequenceRef = useRef(0);
  const activeRequestIdRef = useRef<string | null>(null);
  const lastFrameSizeRef = useRef({ width: 0, height: 0 });
  const latestFacesRef = useRef<DetectedFace[]>([]);
  const overlayResizeObserverRef = useRef<ResizeObserver | null>(null);
  const frameCounterRef = useRef<number>(0);
  const captureBusyRef = useRef(false);
  const isCameraActive = cameraStatus === 'Active';
  const isStreaming = isCameraActive && !isPaused;
  const sessionRef = useRef<CameraSessionRecord | null>(null);
  const tracksRef = useRef<FaceTrack[]>([]);
  const trackHistoryRef = useRef<FaceTrack[]>([]);
  const nextTrackIdRef = useRef({ value: 1 });
  const autoCapturedTrackIdsRef = useRef(new Set<string>());
  const roiDragStartRef = useRef<{ x: number; y: number } | null>(null);
  const roiRef = useRef<NormalizedRegion | null>(null);
  const autoCaptureRef = useRef(false);
  const captureEvidenceRef = useRef<((automatic: boolean) => void) | null>(null);
  const viewSessionIdRef = useRef('');

  // Fetch registered cameras
  useEffect(() => {
    async function loadCameras() {
      try {
        const res = await apiService.getCameras();
        if (res.cameras?.length) {
          setRegisteredCameras(res.cameras);
          const cam4 = res.cameras.find(c => c.cameraId === 'CAM-04') || res.cameras[0];
          setSelectedCameraId(cam4.cameraId);
          setCustomLocation(cam4.location);
        }
      } catch {
        // Cameras optional fallback
      }
    }
    void loadCameras();
  }, []);

  useEffect(() => {
    let mounted = true;
    void apiService.getCases({ limit: '100' }).then(result => {
      if (mounted) setCaseOptions(result.cases || []);
    }).catch(() => { if (mounted) setSessionMessage('Case list is unavailable. You can still run a session without a case link.'); });
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    let mounted = true;
    void apiService.getCameraSessions().then(result => {
      if (!mounted) return;
      setSessionOptions(result.sessions || []);
      if (result.sessions?.[0]) setViewSessionId(current => current || result.sessions[0].sessionId);
    }).catch(() => { if (mounted) setSessionMessage('Saved camera sessions could not be loaded.'); });
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    roiRef.current = roi;
    autoCaptureRef.current = autoCapture;
    drawBoundingBoxes(latestFacesRef.current as FaceTrack[]);
  }, [roi, autoCapture]);

  useEffect(() => {
    if (!cameraSession) return;
    const updateDuration = () => {
      const end = cameraSession.endedAt ? new Date(cameraSession.endedAt).getTime() : Date.now();
      setSessionSeconds(Math.max(0, Math.floor((end - new Date(cameraSession.startedAt).getTime()) / 1000)));
    };
    updateDuration();
    const timer = window.setInterval(updateDuration, 1000);
    return () => window.clearInterval(timer);
  }, [cameraSession?.sessionId, cameraSession?.endedAt]);

  useEffect(() => {
    viewSessionIdRef.current = viewSessionId;
    if (!viewSessionId) return;
    setHistoryLoading(true);
    void apiService.getCameraSession(viewSessionId).then(result => {
      setSessionDetections(result.detections || []);
      setRecentDetectionTimeline((result.observations || []).map(item => ({ id: item.observationId, trackingId: item.trackingId, timestamp: item.firstSeenAt, labels: item.qualityWarnings || [], faceCount: 1 })));
    }).catch(error => setSessionMessage(error instanceof Error ? `Session history could not be loaded: ${error.message}` : 'Session history could not be loaded.'))
      .finally(() => setHistoryLoading(false));
  }, [viewSessionId]);

  // Initialize Socket.IO connection
  useEffect(() => {
    const socket = io({
      path: '/socket.io',
      transports: ['websocket', 'polling'],
      withCredentials: true
    });

    socketRef.current = socket;

    socket.on('connect', () => {
      setSocketConnected(true);
      setDetectionError('');
    });

    socket.on('disconnect', () => {
      setSocketConnected(false);
      setProcessingErrors(count => count + 1);
      activeRequestIdRef.current = null;
      frameInFlightRef.current = false;
      if (frameTimeoutRef.current !== null) {
        window.clearTimeout(frameTimeoutRef.current);
        frameTimeoutRef.current = null;
      }
      setProcessingStatus('idle');
      setDetectionError('Connection to the analysis service was lost. Reconnecting…');
    });

    socket.on('camera:stream_result', (data: CameraStreamResult) => {
      if (!data.requestId || data.requestId !== activeRequestIdRef.current) return;
      activeRequestIdRef.current = null;
      frameInFlightRef.current = false;
      if (frameTimeoutRef.current !== null) {
        window.clearTimeout(frameTimeoutRef.current);
        frameTimeoutRef.current = null;
      }

      if (!data.success) {
        setProcessingErrors(count => count + 1);
        setProcessingStatus('idle');
        setDetectionError(data.error || 'Frame analysis failed. Check the AI service and try again.');
        return;
      }

      setDetectionError('');
      const now = Date.now();
      const rawFaces = data.detectedFaces || [];
      const viewWidth = viewportRef.current?.clientWidth || lastFrameSizeRef.current.width;
      const viewHeight = viewportRef.current?.clientHeight || lastFrameSizeRef.current.height;
      const faces = rawFaces.filter(face => {
        const activeRegion = roiRef.current;
        if (!activeRegion || !lastFrameSizeRef.current.width || !lastFrameSizeRef.current.height) return true;
        const mapped = mapVideoBoxToViewport(face.boundingBox, lastFrameSizeRef.current, { width: viewWidth, height: viewHeight });
        return isFaceInRegion({ x: mapped.x / viewWidth, y: mapped.y / viewHeight, width: mapped.width / viewWidth, height: mapped.height / viewHeight }, activeRegion);
      });
      setHasFrameResult(true);
      setFacesDetectedCount(faces.length);
      setProcessingStatus('idle');
      const tracked = updateFaceTracks(faces, trackHistoryRef.current, now, nextTrackIdRef.current);
      const tracks = tracked.visible;
      trackHistoryRef.current = tracked.history;
      tracksRef.current = tracks;
      setFaceTracks(tracks);
      latestFacesRef.current = tracks;
      drawBoundingBoxes(tracks);
      const newTracks = tracked.entered;
      const expired = tracked.exited;
      const currentSession = sessionRef.current;
      if (expired.length && currentSession) {
        void apiService.saveCameraObservations(currentSession.sessionId, expired.map(track => ({
          trackingId: track.trackingId, firstSeenAt: track.firstSeenAt, lastSeenAt: track.lastSeenAt,
          durationMs: track.durationMs, confidence: track.confidence, boundingBox: track.boundingBox,
          faceQuality: track.faceQuality, qualityWarnings: [...getFaceQualityLabels(track, lastFrameSizeRef.current), 'Left frame']
        }))).catch(() => setSessionMessage('An ended detection could not be synchronized to session history.'));
      }
      if ((newTracks.length || expired.length) && sessionRef.current?.sessionId === viewSessionIdRef.current) {
        setRecentDetectionTimeline(prev => [...expired.map(track => ({
          id: `${track.trackingId}-left-${now}`,
          trackingId: track.trackingId,
          timestamp: new Date(track.lastSeenAt).toISOString(),
          labels: [...getFaceQualityLabels(track, lastFrameSizeRef.current), 'Left frame'],
          faceCount: tracks.length
        })), ...newTracks.map(track => ({
          id: `${track.trackingId}-${track.firstSeenAt}`,
          trackingId: track.trackingId,
          timestamp: new Date(track.firstSeenAt).toISOString(),
          labels: getFaceQualityLabels(track, lastFrameSizeRef.current),
          faceCount: tracks.length
        })), ...prev].slice(0, 100));
        if (autoCaptureRef.current && sessionRef.current && newTracks.some(track => !autoCapturedTrackIdsRef.current.has(track.trackingId))) {
          newTracks.forEach(track => autoCapturedTrackIdsRef.current.add(track.trackingId));
          captureEvidenceRef.current?.(true);
        }
      }

    });

    return () => {
      socket.off('camera:stream_result');
      socket.disconnect();
      socketRef.current = null;
    };
  }, []);

  // Enumerate video devices
  const updateDeviceList = useCallback(async () => {
    try {
      const devList = await navigator.mediaDevices.enumerateDevices();
      const videoDevs = devList.filter(d => d.kind === 'videoinput');
      setDevices(videoDevs);
      if (videoDevs.length > 0 && !selectedDeviceId) {
        setSelectedDeviceId(videoDevs[0].deviceId);
      }
    } catch (err) {
      setPermissionError(err instanceof Error ? `Camera started, but device details could not be loaded: ${err.message}` : 'Camera started, but device details could not be loaded.');
    }
  }, [selectedDeviceId]);

  // Request Camera Access and Start Stream
  const startCamera = async () => {
    if (cameraStartingRef.current || streamRef.current) return;
    cameraStartingRef.current = true;
    const requestId = ++cameraRequestRef.current;
    setCameraStatus('Initializing');
    setProcessingErrors(0);
    setHasFrameResult(false);
    setPermissionError('');
    setDetectionError('');
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('This browser does not support webcam access. Use a current browser over HTTPS or localhost.');
      }
      const constraints: MediaStreamConstraints = {
        video: selectedDeviceId ? { deviceId: { exact: selectedDeviceId } } : true,
        audio: false
      };

      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      if (!mountedRef.current || requestId !== cameraRequestRef.current) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      streamRef.current = stream;

      if (!videoRef.current) throw new Error('The camera preview is not ready. Please try again.');
      videoRef.current.srcObject = stream;
      await videoRef.current.play();
      if (!mountedRef.current || requestId !== cameraRequestRef.current) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }

      const camera = registeredCameras.find(item => item.cameraId === selectedCameraId);
      const sessionResult = await apiService.startCameraSession({
        cameraId: selectedCameraId,
        cameraName: camera?.name || 'Browser Live Stream',
        cameraLocation: customLocation,
        caseId: selectedCaseRef || undefined
      });
      sessionRef.current = sessionResult.session;
      setCameraSession(sessionResult.session);
      setSessionOptions(prev => [sessionResult.session, ...prev.filter(item => item.sessionId !== sessionResult.session.sessionId)]);
      setViewSessionId(sessionResult.session.sessionId);
      setSessionSeconds(0);
      setSessionDetections([]);
      setRecentDetectionTimeline([]);
      setFaceTracks([]);
      tracksRef.current = [];
      trackHistoryRef.current = [];
      autoCapturedTrackIdsRef.current.clear();
      setSessionMessage('');

      setCameraStatus('Active');
      stream.getVideoTracks().forEach(track => track.addEventListener('ended', () => {
        setPermissionError('The camera stream ended. Check the camera connection and restart the stream.');
        stopCamera();
      }, { once: true }));
      await updateDeviceList();
    } catch (err) {
      if (!mountedRef.current || requestId !== cameraRequestRef.current) return;
      const name = err instanceof DOMException ? err.name : '';
      const message = name === 'NotAllowedError' || name === 'SecurityError'
        ? 'Camera permission was denied. Allow camera access in your browser settings and try again.'
        : name === 'NotFoundError' || name === 'DevicesNotFoundError'
          ? 'No camera is available. Connect a webcam and try again.'
          : name === 'NotReadableError' || name === 'TrackStartError'
            ? 'The camera is unavailable or being used by another app. Close other camera apps and try again.'
            : err instanceof Error ? err.message : 'The camera could not be initialized. Please try again.';
      setPermissionError(message);
      stopCamera();
    } finally {
      cameraStartingRef.current = false;
    }
  };

  // Stop Camera Stream
  const stopCamera = () => {
    cameraRequestRef.current += 1;
    activeRequestIdRef.current = null;
    frameInFlightRef.current = false;
    if (frameTimeoutRef.current !== null) {
      window.clearTimeout(frameTimeoutRef.current);
      frameTimeoutRef.current = null;
    }
    const stream = streamRef.current;
    streamRef.current = null;
    const activeSession = sessionRef.current;
    sessionRef.current = null;
    if (activeSession && activeSession.status !== 'stopped') {
      const endingTracks = tracksRef.current;
      const persistFinal = activeSession.status === 'active' && endingTracks.length ? apiService.saveCameraObservations(activeSession.sessionId, endingTracks.map(track => ({
        trackingId: track.trackingId, firstSeenAt: track.firstSeenAt, lastSeenAt: track.lastSeenAt, durationMs: track.durationMs, confidence: track.confidence,
        boundingBox: track.boundingBox, faceQuality: track.faceQuality, qualityWarnings: getFaceQualityLabels(track, lastFrameSizeRef.current)
      }))) : Promise.resolve();
      void persistFinal.then(() => apiService.updateCameraSession(activeSession.sessionId, 'stopped')).then(result => {
        setCameraSession(result.session);
        setSessionOptions(prev => prev.map(item => item.sessionId === result.session.sessionId ? result.session : item));
      }).catch(() => setSessionMessage('Camera stopped locally, but the server could not record the session end.'));
    }
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }

    // Clear overlay canvas
    if (overlayCanvasRef.current) {
      const ctx = overlayCanvasRef.current.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, overlayCanvasRef.current.width, overlayCanvasRef.current.height);
    }

    setCameraStatus('Stopped');
    setProcessingStatus('idle');
    setFacesDetectedCount(0);
    setHasFrameResult(false);
    setFaceTracks([]);
    tracksRef.current = [];
    trackHistoryRef.current = [];
    setIsPaused(false);
  };

  const captureEvidence = useCallback(async (automatic: boolean) => {
    const session = sessionRef.current;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!session || !video || !canvas || captureBusyRef.current || video.videoWidth === 0) return;
    captureBusyRef.current = true;
    setCaptureBusy(true);
    try {
      const snapshotScale = Math.min(1, 1920 / video.videoWidth);
      canvas.width = Math.max(1, Math.round(video.videoWidth * snapshotScale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * snapshotScale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('The camera snapshot could not be prepared.');
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('The camera snapshot could not be encoded.')), 'image/jpeg', 0.9));
      const formData = new FormData();
      const currentTracks = tracksRef.current;
      const scaleX = lastFrameSizeRef.current.width ? canvas.width / lastFrameSizeRef.current.width : 1;
      const scaleY = lastFrameSizeRef.current.height ? canvas.height / lastFrameSizeRef.current.height : 1;
      const captureKey = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `capture-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      formData.append('captureKey', captureKey);
      formData.append('detectedFaceCount', String(currentTracks.length));
      formData.append('detections', JSON.stringify(currentTracks.map(track => ({ trackingId: track.trackingId, boundingBox: { x: track.boundingBox.x * scaleX, y: track.boundingBox.y * scaleY, width: track.boundingBox.width * scaleX, height: track.boundingBox.height * scaleY }, confidence: track.confidence, faceQuality: track.faceQuality, durationMs: track.durationMs }))));
      formData.append('frame', blob, `camera-capture-${Date.now()}.jpg`);
      const result = await apiService.captureCameraEvidence(session.sessionId, formData);
      if (viewSessionIdRef.current === session.sessionId) setSessionDetections(prev => prev.some(item => item.detectionId === result.detection.detectionId) ? prev : [...prev, result.detection]);
      setSessionMessage(automatic ? 'Automatic evidence captured for a new temporary face track.' : 'Evidence snapshot saved securely with an integrity hash.');
    } catch (error) {
      setSessionMessage(error instanceof Error ? `Evidence capture failed: ${error.message}` : 'Evidence capture failed. Please try again.');
    } finally {
      captureBusyRef.current = false;
      setCaptureBusy(false);
    }
  }, []);

  useEffect(() => { captureEvidenceRef.current = automatic => void captureEvidence(automatic); }, [captureEvidence]);

  const togglePause = async () => {
    const session = sessionRef.current;
    if (!session) return;
    const nextStatus = isPaused ? 'active' : 'paused';
    try {
      const result = await apiService.updateCameraSession(session.sessionId, nextStatus);
      sessionRef.current = result.session;
      setCameraSession(result.session);
      setIsPaused(!isPaused);
      setSessionMessage('');
    } catch (error) {
      setSessionMessage(error instanceof Error ? `Session could not be updated: ${error.message}` : 'Session could not be updated.');
    }
  };

  const downloadSessionReport = () => {
    const reportSession = sessionOptions.find(item => item.sessionId === viewSessionId) || cameraSession;
    if (!reportSession) return;
    const sessionDuration = Math.max(0, Math.floor(((reportSession.endedAt ? new Date(reportSession.endedAt).getTime() : Date.now()) - new Date(reportSession.startedAt).getTime()) / 1000));
    const uniqueTracks = new Set([...recentDetectionTimeline.map(item => item.trackingId), ...sessionDetections.flatMap(item => item.sessionTrackingIds || [])]);
    const rows = [
      ['ReturnHome camera session report', ''],
      ['Session ID', reportSession.sessionId],
      ['Camera', `${reportSession.cameraId} ${reportSession.cameraName}`],
      ['Case', reportSession.caseRef || 'Not associated'],
      ['Started', reportSession.startedAt],
      ['Ended', reportSession.endedAt || new Date().toISOString()],
      ['Duration seconds', String(sessionDuration)],
      ['Detection events', String(recentDetectionTimeline.length)],
      ['Unique temporary tracking IDs', String(uniqueTracks.size)],
      ['Evidence captures', String(sessionDetections.length)],
      ['Processing errors', String(processingErrors)],
      [],
      ['Time', 'Tracking ID', 'Quality notes'],
      ...recentDetectionTimeline.map(item => [item.timestamp, item.trackingId, item.labels.join('; ') || 'No quality warnings']),
      ...sessionDetections.map(item => [item.processingTimestamp, item.detectionId, item.evidenceSha256 || 'Hash unavailable'])
    ];
    const csv = rows.map(row => row.map(value => `"${String(value ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${reportSession.sessionId}-report.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const beginRoiDrag = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isEditingRoi) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const rect = event.currentTarget.getBoundingClientRect();
    roiDragStartRef.current = { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
    const start = roiDragStartRef.current;
    const next = { x: start.x, y: start.y, width: 0.01, height: 0.01 };
    roiRef.current = next;
    setRoi(next);
  };

  const moveRoiDrag = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const start = roiDragStartRef.current;
    if (!isEditingRoi || !start) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    const next = { x: Math.min(start.x, x), y: Math.min(start.y, y), width: Math.max(0.01, Math.abs(x - start.x)), height: Math.max(0.01, Math.abs(y - start.y)) };
    roiRef.current = next;
    setRoi(next);
  };

  const endRoiDrag = () => { roiDragStartRef.current = null; setIsEditingRoi(false); };

  // Capture frame from video element and emit via WebSocket
  const captureAndSendFrame = useCallback(() => {
    if (!videoRef.current || !canvasRef.current || !socketRef.current) return;
    if (frameInFlightRef.current || socketRef.current.disconnected) return;
    const video = videoRef.current;
    if (video.videoWidth === 0 || video.videoHeight === 0) return;

    const canvas = canvasRef.current;
    canvas.width = Math.min(640, video.videoWidth);
    canvas.height = Math.round((canvas.width / video.videoWidth) * video.videoHeight);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const frameBase64 = canvas.toDataURL('image/jpeg', 0.85);

    const requestId = `camera-frame-${++requestSequenceRef.current}`;
    frameInFlightRef.current = true;
    activeRequestIdRef.current = requestId;
    lastFrameSizeRef.current = { width: canvas.width, height: canvas.height };
    setProcessingStatus('analyzing');
    frameCounterRef.current += 1;

    socketRef.current.emit('camera:stream_frame', {
      requestId,
      frameBase64,
      cameraId: selectedCameraId,
      cameraName: registeredCameras.find(c => c.cameraId === selectedCameraId)?.name || 'Browser Live Stream',
      cameraLocation: customLocation,
      cameraSessionId: sessionRef.current?.sessionId
    });
    frameTimeoutRef.current = window.setTimeout(() => {
      if (activeRequestIdRef.current !== requestId) return;
      activeRequestIdRef.current = null;
      frameInFlightRef.current = false;
      frameTimeoutRef.current = null;
      setProcessingStatus('idle');
      setDetectionError('Frame analysis timed out. Check the server connection; scanning will retry.');
      setProcessingErrors(count => count + 1);
    }, 15000);
  }, [selectedCameraId, customLocation, registeredCameras]);

  useEffect(() => {
    if (!isStreaming) return;
    const frameTimer = window.setInterval(captureAndSendFrame, 750);
    const fpsTimer = window.setInterval(() => {
      setFpsCount(frameCounterRef.current);
      frameCounterRef.current = 0;
    }, 1000);
    return () => {
      window.clearInterval(frameTimer);
      window.clearInterval(fpsTimer);
    };
  }, [captureAndSendFrame, isStreaming]);

  useEffect(() => {
    if (!isStreaming) return;
    const timer = window.setInterval(() => {
      const session = sessionRef.current;
      const tracks = tracksRef.current;
      if (!session || tracks.length === 0) return;
      void apiService.saveCameraObservations(session.sessionId, tracks.map(track => ({
        trackingId: track.trackingId,
        firstSeenAt: track.firstSeenAt,
        lastSeenAt: track.lastSeenAt,
        durationMs: track.durationMs,
        confidence: track.confidence,
        boundingBox: track.boundingBox,
        faceQuality: track.faceQuality,
        qualityWarnings: getFaceQualityLabels(track, lastFrameSizeRef.current)
      }))).catch(() => setSessionMessage('The live observations are visible, but session history could not be synchronized.'));
    }, 5000);
    return () => window.clearInterval(timer);
  }, [isStreaming]);

  // Draw all detected faces and temporary track labels.
  const drawBoundingBoxes = (faces: FaceTrack[]) => {
    if (!overlayCanvasRef.current || !videoRef.current) return;
    const canvas = overlayCanvasRef.current;
    const video = videoRef.current;
    const viewWidth = video.clientWidth;
    const viewHeight = video.clientHeight;
    if (!viewWidth || !viewHeight) return;
    const pixelRatio = window.devicePixelRatio || 1;
    const backingWidth = Math.round(viewWidth * pixelRatio);
    const backingHeight = Math.round(viewHeight * pixelRatio);
    if (canvas.width !== backingWidth || canvas.height !== backingHeight) {
      canvas.width = backingWidth;
      canvas.height = backingHeight;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const frame = lastFrameSizeRef.current;
    if (!frame.width || !frame.height) return;
    const scale = Math.max(viewWidth / frame.width, viewHeight / frame.height);
    const offsetX = (viewWidth - frame.width * scale) / 2;
    const offsetY = (viewHeight - frame.height * scale) / 2;
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    ctx.font = '600 12px Inter, sans-serif';
    ctx.lineWidth = 2.5;

    const activeRegion = roiRef.current;
    if (activeRegion) {
      ctx.save();
      ctx.fillStyle = 'rgba(16, 185, 129, 0.08)';
      ctx.strokeStyle = '#6ee7b7';
      ctx.setLineDash([7, 5]);
      ctx.lineWidth = 2;
      ctx.fillRect(activeRegion.x * viewWidth, activeRegion.y * viewHeight, activeRegion.width * viewWidth, activeRegion.height * viewHeight);
      ctx.strokeRect(activeRegion.x * viewWidth, activeRegion.y * viewHeight, activeRegion.width * viewWidth, activeRegion.height * viewHeight);
      ctx.restore();
    }

    faces.forEach((face) => {
      const box = face.boundingBox;
      if (!box) return;
      const x = offsetX + box.x * scale;
      const y = offsetY + box.y * scale;
      const width = box.width * scale;
      const height = box.height * scale;
      const qualityLabels = getFaceQualityLabels(face, frame);
      const color = qualityLabels.length ? '#fbbf24' : '#34d399';
      ctx.strokeStyle = color;
      ctx.strokeRect(x, y, width, height);

      const confidence = Number.isFinite(face.confidence) ? `${Math.round(face.confidence * 100)}%` : '—';
      const duration = `${Math.floor(face.durationMs / 1000)}s`;
      const labelText = `${face.trackingId} · ${confidence} · ${duration}${qualityLabels.length ? ` · ${qualityLabels.join(', ')}` : ''}`;
      const textWidth = ctx.measureText(labelText).width;
      const labelY = Math.max(0, y - 24);
      ctx.fillStyle = color;
      ctx.fillRect(x, labelY, textWidth + 14, 22);
      ctx.fillStyle = '#0f172a';
      ctx.fillText(labelText, x + 7, Math.max(15, labelY + 15));
    });
  };

  useEffect(() => {
    mountedRef.current = true;
    const viewport = videoRef.current?.parentElement;
    if (viewport && typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => drawBoundingBoxes(latestFacesRef.current as FaceTrack[]));
      observer.observe(viewport);
      overlayResizeObserverRef.current = observer;
    }
    return () => {
      mountedRef.current = false;
      overlayResizeObserverRef.current?.disconnect();
      overlayResizeObserverRef.current = null;
      stopCamera();
    };
  }, []);

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <Navbar />
        <main className="mx-auto w-full max-w-[1600px] flex-1 space-y-6 p-4 sm:p-6 lg:p-8">
          <header className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-6 sm:flex-row sm:items-center">
            <div>
              <div className="flex items-center gap-2">
                <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${cameraStatus === 'Active' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : cameraStatus === 'Initializing' ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-slate-200 bg-slate-100 text-slate-600'}`}>
                  <Radio size={12} className={isStreaming ? 'animate-pulse text-emerald-600' : 'text-slate-400'} />
                  {cameraStatus === 'Active' ? 'Camera Active' : cameraStatus === 'Initializing' ? 'Initializing Camera' : 'Camera Stopped'}
                </span>
                <span className="text-xs text-slate-500">
                  Socket: {socketConnected ? 'Connected' : 'Offline'}
                </span>
              </div>
              <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">
                Live Investigation Workspace
              </h1>
              <p className="mt-1 text-sm text-slate-600">
                Observe face detections with YuNet, review session evidence, and keep observations separate from identity decisions.
              </p>
            </div>

            <div className="flex items-center gap-3">
              {!isCameraActive ? (
                <button
                  type="button"
                  onClick={startCamera}
                  disabled={cameraStatus === 'Initializing'}
                  className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#1d5147] px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-[#163f37] transition-colors disabled:cursor-wait disabled:opacity-70"
                >
                  {cameraStatus === 'Initializing' ? <RefreshCw size={16} className="animate-spin" /> : <Camera size={16} />}
                  {cameraStatus === 'Initializing' ? 'Initializing…' : 'Start Camera Stream'}
                </button>
              ) : <>
                <button type="button" onClick={togglePause} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                  {isPaused ? <Play size={15} /> : <Pause size={15} />}{isPaused ? 'Resume' : 'Pause'}
                </button>
                <button type="button" onClick={stopCamera} className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-red-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-red-700 transition-colors">
                  <CameraOff size={16} /> Stop Session
                </button>
              </>}
            </div>
          </header>

          <BrandDisclaimer variant="compact" />

          {permissionError && (
            <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-900 flex items-start gap-3">
              <AlertCircle size={18} className="mt-0.5 shrink-0 text-red-600" />
              <div>
                <p className="font-semibold">Camera Access Error</p>
                <p className="mt-1 text-xs leading-5 text-red-800">{permissionError}</p>
              </div>
            </div>
          )}

          {detectionError && (
            <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950 flex items-start gap-3">
              <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-700" />
              <div>
                <p className="font-semibold">Detection service unavailable</p>
                <p className="mt-1 text-xs leading-5 text-amber-900">{detectionError}</p>
              </div>
            </div>
          )}

          {/* Configuration Controls Bar */}
          <div className="grid gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm md:grid-cols-4">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Camera Device
              </label>
              <select
                disabled={cameraStatus !== 'Stopped'}
                value={selectedDeviceId}
                onChange={(e) => setSelectedDeviceId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-800 focus:border-[#1d5147] focus:bg-white focus:outline-none"
              >
                {devices.length === 0 ? (
                  <option value="">Default System Webcam</option>
                ) : (
                  devices.map((d, i) => (
                    <option key={d.deviceId || i} value={d.deviceId}>
                      {d.label || `Camera ${i + 1}`}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Associate Camera ID
              </label>
              <select
                value={selectedCameraId}
                onChange={(e) => {
                  setSelectedCameraId(e.target.value);
                  const found = registeredCameras.find(c => c.cameraId === e.target.value);
                  if (found) setCustomLocation(found.location);
                }}
                className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-800 focus:border-[#1d5147] focus:bg-white focus:outline-none"
              >
                {registeredCameras.map(c => (
                  <option key={c.cameraId} value={c.cameraId}>
                    {c.cameraId} — {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Station Location
              </label>
              <div className="relative">
                <MapPin size={14} className="absolute left-3 top-3 text-slate-400" />
                <input
                  type="text"
                  value={customLocation}
                  onChange={(e) => setCustomLocation(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-slate-50 pl-8 pr-3 py-2 text-xs font-medium text-slate-800 focus:border-[#1d5147] focus:bg-white focus:outline-none"
                  placeholder="e.g. Platform 4 Entrance"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Link to Case
                </label>
                <span className="text-[10px] text-slate-400">Optional</span>
              </div>
              <select value={selectedCaseRef} onChange={event => setSelectedCaseRef(event.target.value)} disabled={isCameraActive} className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-800 focus:border-[#1d5147] focus:bg-white focus:outline-none">
                <option value="">No case association</option>
                {caseOptions.map(item => <option key={item.caseId} value={item.caseId}>{item.caseId} — {item.name}</option>)}
              </select>
            </div>
          </div>

          {sessionMessage && <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">{sessionMessage}</div>}

          <section className="grid gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm lg:grid-cols-[1.3fr_1fr_1fr_auto] lg:items-end" aria-label="Camera session controls">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Investigation session</p>
              <p className="mt-1 flex items-center gap-2 text-sm font-semibold text-slate-900"><CircleDot size={15} className={cameraSession?.status === 'active' ? 'text-emerald-600' : 'text-slate-400'} />{cameraSession ? `${cameraSession.sessionId} · ${cameraSession.caseRef || 'Unlinked'}` : 'Start a camera to create a session'}</p>
              <p className="mt-1 text-xs text-slate-500">Elapsed {Math.floor(sessionSeconds / 60).toString().padStart(2, '0')}:{(sessionSeconds % 60).toString().padStart(2, '0')} · {fpsCount} analyzed frames/s · {socketConnected ? 'Detector connected' : 'Detector reconnecting'}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={!isCameraActive || captureBusy || isPaused} onClick={() => void captureEvidence(false)} className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-[#1d5147]/30 bg-[#1d5147]/5 px-3 py-2 text-xs font-semibold text-[#1d5147] disabled:opacity-50"><ImagePlus size={14} />{captureBusy ? 'Saving…' : 'Capture evidence'}</button>
              <label className="flex min-h-9 items-center gap-2 text-xs font-medium text-slate-700"><input type="checkbox" checked={autoCapture} onChange={event => setAutoCapture(event.target.checked)} disabled={!isCameraActive || isPaused} className="accent-[#1d5147]" />Auto-capture new tracks</label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => setIsEditingRoi(true)} disabled={!isCameraActive || isPaused} className={`inline-flex min-h-9 items-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold ${isEditingRoi ? 'border-emerald-500 bg-emerald-50 text-emerald-800' : 'border-slate-300 text-slate-700'} disabled:opacity-50`}><Target size={14} />{isEditingRoi ? 'Drag region on video' : roi ? 'Edit detection zone' : 'Set detection zone'}</button>
              {roi && <button type="button" onClick={() => { roiRef.current = null; setRoi(null); }} className="text-xs font-medium text-slate-500 underline">Clear</button>}
            </div>
            <button type="button" onClick={downloadSessionReport} disabled={!viewSessionId && !cameraSession} className="inline-flex min-h-9 items-center justify-center gap-2 rounded-lg bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 disabled:opacity-50"><Download size={14} />Export CSV report</button>
          </section>

          {/* Main Streaming Display & Live Detections Feed */}
          <div className="grid gap-6 lg:grid-cols-3">
            {/* Camera Viewport (2 cols) */}
            <div className="lg:col-span-2 space-y-4">
              <div ref={viewportRef} className="relative aspect-video w-full overflow-hidden rounded-2xl bg-slate-950 border border-slate-800 shadow-lg">
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className="h-full w-full object-cover"
                />

                {/* Overlay canvas for bounding boxes */}
                <canvas
                  ref={overlayCanvasRef}
                  onPointerDown={beginRoiDrag}
                  onPointerMove={moveRoiDrag}
                  onPointerUp={endRoiDrag}
                  onPointerCancel={endRoiDrag}
                  aria-label={isEditingRoi ? 'Drag to select a face detection region' : 'Face detection overlay'}
                  className={`absolute inset-0 h-full w-full ${isEditingRoi ? 'cursor-crosshair touch-none' : 'pointer-events-none'}`}
                />

                {/* Hidden canvas for grabbing snapshot frames */}
                <canvas ref={canvasRef} className="hidden" />

                {!isCameraActive && (
                  <div className="absolute inset-0 grid place-items-center bg-slate-950/90 text-slate-400">
                    <div className="text-center p-6 max-w-sm">
                      <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-full bg-slate-900 border border-slate-800 text-slate-300">
                        <Video size={24} />
                      </div>
                      <h3 className="text-base font-semibold text-slate-200">{cameraStatus === 'Initializing' ? 'Initializing camera…' : 'Camera Stream Stopped'}</h3>
                      <p className="mt-1 text-xs text-slate-400">
                        {cameraStatus === 'Initializing' ? 'Waiting for camera permission and video preview.' : 'Start the camera to scan live frames for faces.'}
                      </p>
                      {cameraStatus !== 'Initializing' && (
                        <button
                          type="button"
                          onClick={startCamera}
                          className="mt-4 inline-flex items-center gap-2 rounded-lg bg-[#1d5147] px-4 py-2 text-xs font-semibold text-white hover:bg-[#163f37]"
                        >
                          <Camera size={14} /> Initialize Camera
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* HUD Overlay Stats */}
                {isCameraActive && (
                  <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between pointer-events-none text-white text-xs">
                    <div className="flex items-center gap-2 rounded-lg bg-black/60 backdrop-blur-sm px-3 py-1.5 border border-white/10">
                      <span className={`inline-block h-2 w-2 rounded-full ${isPaused ? 'bg-amber-400' : 'bg-emerald-400'}`} />
                      <span>{isPaused ? 'PAUSED' : 'LIVE'}</span>
                      <span className="text-slate-400">|</span>
                      <span>Faces: {facesDetectedCount}</span>
                      <span className="text-slate-400">|</span>
                      <span>Rate: {fpsCount ? `~${fpsCount} frame/s` : 'scanning'}</span>
                    </div>

                    <div className="flex items-center gap-2 rounded-lg bg-black/60 backdrop-blur-sm px-3 py-1.5 border border-white/10">
                      <span>Status:</span>
                      <span className={processingStatus === 'matched' ? 'text-amber-400 font-bold' : 'text-slate-300'}>
                        {isPaused ? 'Paused' : processingStatus === 'analyzing' ? 'Analyzing…' : 'YuNet detection only'}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {isStreaming && hasFrameResult && facesDetectedCount === 0 && processingStatus !== 'analyzing' && !detectionError && (
                <p role="status" className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600">
                  No faces detected in the latest analyzed frame.
                </p>
              )}

              {/* Status Note */}
              <div className="rounded-xl border border-slate-200 bg-white p-4 text-xs text-slate-600 flex items-start gap-3">
                <Shield size={16} className="mt-0.5 shrink-0 text-[#1d5147]" />
                <div>
                  <span className="font-semibold text-slate-800">Detection is not identification:</span> YuNet reports face observations only. Temporary track IDs last for this camera session and do not identify a person. Low image quality may reduce detection reliability. Evidence captures are stored in the protected evidence service with a SHA-256 hash.
                </div>
              </div>
            </div>

            {/* Temporary tracking panel (1 col) */}
            <div className="space-y-4">
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">Temporary face tracks</h2>
                    <p className="text-[11px] text-slate-500">Session-only tracking; no identity is inferred</p>
                  </div>
                  <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-bold text-emerald-800 border border-emerald-200">
                    {faceTracks.length} in frame
                  </span>
                </div>

                <div className="mt-4 space-y-3 max-h-[500px] overflow-y-auto custom-scrollbar">
                  {faceTracks.length === 0 ? (
                    <div className="py-12 text-center text-slate-400 text-xs">
                      <Eye size={28} className="mx-auto mb-2 opacity-40" />
                      <p>{isCameraActive ? 'No face tracks are currently in view.' : 'Start a camera session to begin detection.'}</p>
                      <p className="mt-1 text-[11px]">Tracks are temporary and end after a face leaves the frame.</p>
                    </div>
                  ) : (
                    faceTracks.map(track => {
                      const labels = getFaceQualityLabels(track, lastFrameSizeRef.current);
                      return <article key={track.trackingId} className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-xs font-bold text-slate-900">{track.trackingId}</span>
                          <span className="rounded bg-slate-100 px-2 py-1 text-[10px] text-slate-700">{Math.round(track.confidence * 100)}% detector confidence</span>
                        </div>
                        <div className="mt-2 flex items-center gap-2 text-[11px] text-slate-500"><Clock3 size={12} />Visible {Math.floor(track.durationMs / 1000)}s · Quality {track.faceQuality?.overall_quality !== undefined ? `${Math.round(track.faceQuality.overall_quality * 100)}%` : 'not reported'}</div>
                        <div className="mt-2 flex flex-wrap gap-1.5">{labels.length ? labels.map(label => <span key={label} className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-900">{label}</span>) : <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-900">Image quality acceptable</span>}</div>
                      </article>;
                    })
                  )}
                </div>
              </div>
            </div>
          </div>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm" aria-labelledby="session-history-heading">
            <div className="flex flex-col gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-end sm:justify-between">
              <div><h2 id="session-history-heading" className="text-sm font-semibold text-slate-900">Session detection history</h2><p className="mt-1 text-xs text-slate-500">Persisted face observations and protected evidence captures.</p></div>
              <div className="flex flex-wrap gap-2">
                <label className="text-[11px] text-slate-500">Session <select aria-label="Review camera session" value={viewSessionId} onChange={event => setViewSessionId(event.target.value)} className="ml-1 max-w-56 rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"><option value="">Choose session</option>{sessionOptions.map(item => <option key={item.sessionId} value={item.sessionId}>{item.sessionId} · {item.caseRef || item.cameraName}</option>)}</select></label>
                <label className="text-[11px] text-slate-500">Time <select value={timeFilter} onChange={event => setTimeFilter(event.target.value)} className="ml-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"><option value="all">All</option><option value="hour">Last hour</option><option value="day">Last 24 hours</option></select></label>
                <label className="text-[11px] text-slate-500">Quality <select value={qualityFilter} onChange={event => setQualityFilter(event.target.value)} className="ml-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"><option value="all">All</option><option value="review">Needs review</option><option value="clear">No warning</option></select></label>
              </div>
            </div>
            {(() => {
              const cutoff = timeFilter === 'hour' ? Date.now() - 3600000 : timeFilter === 'day' ? Date.now() - 86400000 : 0;
              const tracks = recentDetectionTimeline.filter(item => new Date(item.timestamp).getTime() >= cutoff && (qualityFilter === 'all' || (qualityFilter === 'review') === (item.labels.length > 0)));
              const captures = sessionDetections.filter(item => new Date(item.processingTimestamp).getTime() >= cutoff);
              return historyLoading ? <div className="py-10 text-center text-sm text-slate-500">Loading session history…</div> : tracks.length + captures.length === 0 ? <div className="py-10 text-center text-sm text-slate-500">No session observations yet. Start detection or capture a frame to build this timeline.</div> : <ol className="mt-3 divide-y divide-slate-100">
                {tracks.map(item => <li key={item.id} className="flex flex-col gap-1 py-3 text-xs sm:flex-row sm:items-center sm:justify-between"><span className="font-medium text-slate-800">{item.trackingId} · {item.faceCount} face{item.faceCount === 1 ? '' : 's'} observed</span><span className="text-slate-500">{new Date(item.timestamp).toLocaleString()} · {item.labels.join(', ') || 'No quality warning'}</span></li>)}
                {captures.map(item => <li key={item.detectionId} className="flex flex-col gap-1 py-3 text-xs sm:flex-row sm:items-center sm:justify-between"><span className="font-medium text-slate-800">{item.manualCapture ? 'Evidence snapshot' : 'Detection evidence'} · {item.detectionId}{item.detectedFaceCount ? ` · ${item.detectedFaceCount} face(s)` : ''}</span><span className="flex flex-wrap items-center gap-2 text-slate-500"><span>{new Date(item.processingTimestamp).toLocaleString()}</span>{item.evidenceRemovedAt ? <span className="font-medium text-red-700">Removed from active review · retained in audit</span> : <><a className="font-semibold text-[#1d5147] underline" href={item.evidenceImageUrl || `/api/evidence/${encodeURIComponent(item.detectionId)}/image`} target="_blank" rel="noreferrer">Open protected evidence</a><button type="button" onClick={() => void apiService.removeCameraEvidence(viewSessionId, item.detectionId, 'Incorrectly captured camera evidence; removed from active review.').then(() => setSessionDetections(prev => prev.map(row => row.detectionId === item.detectionId ? { ...row, reviewStatus: 'Rejected', evidenceRemovedAt: new Date().toISOString() } : row))).catch(error => setSessionMessage(error.message || 'Evidence removal failed.'))} className="text-red-700 underline">Remove from active review</button></>}</span></li>)}
              </ol>;
            })()}
          </section>
        </main>
        <Footer />
      </div>
    </div>
  );
};

export default LiveCameraPage;
