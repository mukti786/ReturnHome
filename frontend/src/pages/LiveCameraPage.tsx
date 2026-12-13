import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Camera, CameraOff, Video, AlertCircle, CheckCircle2, Shield,
  RefreshCw, MapPin, AlertTriangle, Eye, ArrowUpRight, Radio, Sliders
} from 'lucide-react';
import { io, Socket } from 'socket.io-client';
import Sidebar from '../components/layout/Sidebar';
import Navbar from '../components/layout/Navbar';
import Footer from '../components/layout/Footer';
import BrandDisclaimer from '../components/branding/BrandDisclaimer';
import { apiService } from '../services/api';
import { CameraFeed, CandidateMatch } from '../types';

interface DetectedFace {
  boundingBox: { x: number; y: number; width: number; height: number };
  confidence: number;
}

type CandidateMatchWithBox = CandidateMatch & {
  boundingBox?: { x: number; y: number; width: number; height: number };
};

interface CameraStreamResult {
  requestId?: string;
  success: boolean;
  error?: string;
  facesDetected?: number;
  detectedFaces?: DetectedFace[];
  candidateMatches?: CandidateMatchWithBox[];
}

export const LiveCameraPage: React.FC = () => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [cameraStatus, setCameraStatus] = useState<'Initializing' | 'Active' | 'Stopped'>('Stopped');
  const [permissionError, setPermissionError] = useState('');
  const [detectionError, setDetectionError] = useState('');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');

  // Registered camera association
  const [registeredCameras, setRegisteredCameras] = useState<CameraFeed[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string>('CAM-04');
  const [customLocation, setCustomLocation] = useState<string>('Command Center Inspection Station');
  const [detectionThreshold, setDetectionThreshold] = useState<number>(0.65);

  // Stream state & metrics
  const [socketConnected, setSocketConnected] = useState(false);
  const [processingStatus, setProcessingStatus] = useState<'idle' | 'analyzing' | 'matched'>('idle');
  const [facesDetectedCount, setFacesDetectedCount] = useState<number>(0);
  const [hasFrameResult, setHasFrameResult] = useState(false);
  const [fpsCount, setFpsCount] = useState<number>(0);
  const [recentDetectionsLog, setRecentDetectionsLog] = useState<any[]>([]);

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
  const latestMatchesRef = useRef<CandidateMatchWithBox[]>([]);
  const overlayResizeObserverRef = useRef<ResizeObserver | null>(null);
  const frameCounterRef = useRef<number>(0);
  const isStreaming = cameraStatus === 'Active';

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
        setProcessingStatus('idle');
        setDetectionError(data.error || 'Frame analysis failed. Check the AI service and try again.');
        return;
      }

      setDetectionError('');
      const faces = data.detectedFaces || [];
      const matches = data.candidateMatches || [];
      setHasFrameResult(true);
      setFacesDetectedCount(data.facesDetected || 0);
      setProcessingStatus(matches.length > 0 ? 'matched' : 'idle');
      latestFacesRef.current = faces;
      latestMatchesRef.current = matches;
      drawBoundingBoxes(faces, matches);

      if (matches.length > 0) {
        setRecentDetectionsLog(prev => {
          const combined = [...matches, ...prev];
          const map = new Map<string, CandidateMatchWithBox>();
          for (const item of combined) {
            const key = (item as any).matchId || `${item.caseId}-${item.timestamp}`;
            if (!map.has(key)) map.set(key, item);
          }
          return Array.from(map.values()).slice(0, 10);
        });
      }
    });

    // Global detection alert listener
    socket.on('detection:new', (alertData: any) => {
      setRecentDetectionsLog(prev => {
        if (prev.some(d => d.detectionId === alertData.detectionId)) return prev;
        return [alertData, ...prev].slice(0, 10);
      });
    });

    return () => {
      socket.off('camera:stream_result');
      socket.off('detection:new');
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
  };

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
      threshold: detectionThreshold
    });
    frameTimeoutRef.current = window.setTimeout(() => {
      if (activeRequestIdRef.current !== requestId) return;
      activeRequestIdRef.current = null;
      frameInFlightRef.current = false;
      frameTimeoutRef.current = null;
      setProcessingStatus('idle');
      setDetectionError('Frame analysis timed out. Check the server connection; scanning will retry.');
    }, 15000);
  }, [selectedCameraId, customLocation, detectionThreshold, registeredCameras]);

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

  // Draw all detected faces, with an explicit suggestion label for candidate matches.
  const drawBoundingBoxes = (faces: DetectedFace[], matches: CandidateMatchWithBox[]) => {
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

    faces.forEach((face) => {
      const box = face.boundingBox;
      if (!box) return;
      const x = offsetX + box.x * scale;
      const y = offsetY + box.y * scale;
      const width = box.width * scale;
      const height = box.height * scale;
      const match = matches.find(candidate => {
        const matchedBox = candidate.boundingBox;
        return matchedBox && matchedBox.x === box.x && matchedBox.y === box.y
          && matchedBox.width === box.width && matchedBox.height === box.height;
      });
      const color = match ? '#f59e0b' : '#34d399';
      ctx.strokeStyle = color;
      ctx.strokeRect(x, y, width, height);

      const confidence = Number.isFinite(face.confidence) ? `${Math.round(face.confidence * 100)}%` : '';
      const labelText = match
        ? `Suggestion · ${match.missingPersonName} (${Math.round((match.similarityScore || 0) * 100)}%)`
        : `Face${confidence ? ` · ${confidence}` : ''}`;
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
      const observer = new ResizeObserver(() => drawBoundingBoxes(latestFacesRef.current, latestMatchesRef.current));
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
                Live Camera Detection Engine
              </h1>
              <p className="mt-1 text-sm text-slate-600">
                Stream camera frames into the YuNet face detector and deep neural matching pipeline in real time.
              </p>
            </div>

            <div className="flex items-center gap-3">
              {!isStreaming ? (
                <button
                  type="button"
                  onClick={startCamera}
                  disabled={cameraStatus === 'Initializing'}
                  className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#1d5147] px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-[#163f37] transition-colors disabled:cursor-wait disabled:opacity-70"
                >
                  {cameraStatus === 'Initializing' ? <RefreshCw size={16} className="animate-spin" /> : <Camera size={16} />}
                  {cameraStatus === 'Initializing' ? 'Initializing…' : 'Start Camera Stream'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={stopCamera}
                  className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-red-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-red-700 transition-colors"
                >
                  <CameraOff size={16} /> Stop Camera Stream
                </button>
              )}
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
                  Similarity Threshold
                </label>
                <span className="text-xs font-bold text-[#1d5147]">
                  {Math.round(detectionThreshold * 100)}%
                </span>
              </div>
              <input
                type="range"
                min="0.50"
                max="0.95"
                step="0.05"
                value={detectionThreshold}
                onChange={(e) => setDetectionThreshold(parseFloat(e.target.value))}
                className="w-full accent-[#1d5147]"
              />
            </div>
          </div>

          {/* Main Streaming Display & Live Detections Feed */}
          <div className="grid gap-6 lg:grid-cols-3">
            {/* Camera Viewport (2 cols) */}
            <div className="lg:col-span-2 space-y-4">
              <div className="relative aspect-video w-full overflow-hidden rounded-2xl bg-slate-950 border border-slate-800 shadow-lg">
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
                  className="pointer-events-none absolute inset-0 h-full w-full"
                />

                {/* Hidden canvas for grabbing snapshot frames */}
                <canvas ref={canvasRef} className="hidden" />

                {!isStreaming && (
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
                {isStreaming && (
                  <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between pointer-events-none text-white text-xs">
                    <div className="flex items-center gap-2 rounded-lg bg-black/60 backdrop-blur-sm px-3 py-1.5 border border-white/10">
                      <span className="inline-block h-2 w-2 rounded-full bg-emerald-400 animate-ping" />
                      <span>LIVE</span>
                      <span className="text-slate-400">|</span>
                      <span>Faces: {facesDetectedCount}</span>
                      <span className="text-slate-400">|</span>
                      <span>Rate: {fpsCount ? `~${fpsCount} frame/s` : 'scanning'}</span>
                    </div>

                    <div className="flex items-center gap-2 rounded-lg bg-black/60 backdrop-blur-sm px-3 py-1.5 border border-white/10">
                      <span>Status:</span>
                      <span className={processingStatus === 'matched' ? 'text-amber-400 font-bold' : 'text-slate-300'}>
                        {processingStatus === 'analyzing' ? 'Analyzing…' : processingStatus === 'matched' ? 'Suggestion found' : 'Monitoring'}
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
                  <span className="font-semibold text-slate-800">Operational Integrity:</span> Live person detection extracts 512-dim normalized feature representations evaluated against registered missing person files. Detections exceeding {Math.round(detectionThreshold * 100)}% cosine similarity are stored as candidate sightings requiring human investigator verification before confirmation.
                </div>
              </div>
            </div>

            {/* Live Candidate Alerts Panel (1 col) */}
            <div className="space-y-4">
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">Live Candidate Matches</h2>
                    <p className="text-[11px] text-slate-500">Real-time candidate detections on this feed</p>
                  </div>
                  <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-bold text-amber-800 border border-amber-200">
                    {recentDetectionsLog.length} detected
                  </span>
                </div>

                <div className="mt-4 space-y-3 max-h-[500px] overflow-y-auto custom-scrollbar">
                  {recentDetectionsLog.length === 0 ? (
                    <div className="py-12 text-center text-slate-400 text-xs">
                      <Eye size={28} className="mx-auto mb-2 opacity-40" />
                      <p>No candidate leads detected yet.</p>
                      <p className="mt-1 text-[11px]">Stream active camera frames to begin scanning.</p>
                    </div>
                  ) : (
                    recentDetectionsLog.map((detection: any, idx: number) => {
                      const sim = Math.round((detection.similarityScore || 0) * 100);
                      const isHigh = detection.confidenceTier === 'HIGH';

                      return (
                        <article
                          key={detection.detectionId || detection.matchId || idx}
                          className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 transition-all hover:border-[#1d5147]/40 hover:bg-white shadow-xs"
                        >
                          <div className="flex items-start gap-3">
                            {detection.detectedFrameUrl || detection.evidenceImageUrl ? (
                              <img
                                src={detection.detectedFrameUrl || detection.evidenceImageUrl}
                                alt="Detection snapshot"
                                className="h-14 w-14 rounded-lg object-cover border border-slate-200 shrink-0"
                              />
                            ) : (
                              <div className="grid h-14 w-14 place-items-center rounded-lg bg-slate-200 text-slate-400 shrink-0">
                                <Eye size={18} />
                              </div>
                            )}

                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1">
                                <h3 className="truncate text-xs font-bold text-slate-900">
                                  {detection.missingPersonName}
                                </h3>
                                <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                  isHigh ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                                }`}>
                                  {sim}% Match
                                </span>
                              </div>

                              <p className="mt-0.5 text-[11px] text-slate-500 truncate">
                                Case: {detection.caseId || detection.caseRef}
                              </p>

                              <p className="mt-0.5 text-[10px] text-slate-400 flex items-center gap-1">
                                <MapPin size={10} />
                                <span className="truncate">{detection.cameraLocation || detection.location || customLocation}</span>
                              </p>

                              <div className="mt-2 flex items-center justify-between pt-1 border-t border-slate-100 text-[10px]">
                                <span className="text-slate-400">
                                  {new Date(detection.timestamp || Date.now()).toLocaleTimeString()}
                                </span>
                                <a
                                  href={`/matches`}
                                  className="font-semibold text-[#1d5147] hover:underline flex items-center gap-0.5"
                                >
                                  Review Lead <ArrowUpRight size={10} />
                                </a>
                              </div>
                            </div>
                          </div>
                        </article>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          </div>
        </main>
        <Footer />
      </div>
    </div>
  );
};

export default LiveCameraPage;
