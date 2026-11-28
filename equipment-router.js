const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const axios = require('axios');
const { Readable } = require('stream');

const router = express.Router();
const IS_VERCEL = Boolean(process.env.VERCEL);

// ==========================================
// CONFIGURATION & PATHS
// ==========================================
const SEED_CAMERAS_FILE = path.join(__dirname, 'cameras_db.json');
const SEED_CAMERAS_FALLBACK = path.join(__dirname, 'data', 'cameras_db.json');
const CAMERAS_FILE = IS_VERCEL
  ? path.join(os.tmpdir(), 'snack-by-maew-cameras_db.json')
  : SEED_CAMERAS_FILE;
const CACHE_TTL_MS = 3500; // 3.5 seconds memory cache to protect upstream server IPs

// In-Memory Cache for Snapshot Feeds & Reverse Proxy (Stateless & Zero Storage)
const memoryCache = new Map();

// Clean up expired cache items every 60 seconds
const equipmentCacheCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, value] of memoryCache.entries()) {
    if (now > value.expiresAt) {
      memoryCache.delete(key);
    }
  }
}, 60000);
if (equipmentCacheCleanupTimer.unref) equipmentCacheCleanupTimer.unref();

// ==========================================
// PROTOCOL DETECTION & YOUTUBE HELPERS
// ==========================================
function detectProtocol(url, contentType = '') {
  if (!url) return 'unknown';
  const lowerUrl = url.toLowerCase().trim();
  const lowerType = (contentType || '').toLowerCase().trim();

  // 1. YouTube Live / Video
  if (/youtube\.com\/(watch\?|live\/|embed\/)|youtu\.be\//i.test(lowerUrl)) {
    return 'youtube';
  }

  // 2. HLS Live Stream (.m3u8)
  if (
    lowerUrl.includes('.m3u8') ||
    lowerType.includes('application/x-mpegurl') ||
    lowerType.includes('application/vnd.apple.mpegurl') ||
    lowerType.includes('vnd.apple.mpegurl')
  ) {
    return 'hls';
  }

  // 3. MP4 Direct Video
  if (lowerUrl.includes('.mp4') || lowerType.includes('video/mp4')) {
    return 'mp4';
  }

  // 4. MJPEG Live Stream
  if (
    lowerUrl.includes('.mjpg') ||
    lowerUrl.includes('/mjpeg') ||
    lowerUrl.includes('mjpg/video.cgi') ||
    lowerType.includes('multipart/x-mixed-replace')
  ) {
    return 'mjpeg';
  }

  // 5. Snapshot Image (BMA Traffic, DOH, EXAT, etc.)
  if (
    lowerUrl.includes('.jpg') ||
    lowerUrl.includes('.jpeg') ||
    lowerUrl.includes('.png') ||
    lowerUrl.includes('show_image.aspx') ||
    lowerUrl.includes('snapshot') ||
    lowerUrl.includes('snap.cgi') ||
    lowerType.startsWith('image/')
  ) {
    return 'snapshot';
  }

  return 'snapshot';
}

function getYouTubeEmbedUrl(url) {
  try {
    const regExp = /(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?|live)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/;
    const match = url.match(regExp);
    if (match && match[1]) {
      return `https://www.youtube.com/embed/${match[1]}?autoplay=1&mute=1&playsinline=1&rel=0`;
    }
  } catch (e) {}
  return url;
}

// Generate offline fallback SVG image if camera feed is unreachable
function generateFallbackSvg(cameraName = 'Camera Offline') {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
    <rect width="640" height="360" fill="#0f172a"/>
    <rect x="20" y="20" width="600" height="320" rx="8" fill="none" stroke="#334155" stroke-width="2" stroke-dasharray="6,6"/>
    <circle cx="320" cy="150" r="36" fill="#1e293b" stroke="#ef4444" stroke-width="3"/>
    <path d="M308 138 L332 162 M332 138 L308 162" stroke="#ef4444" stroke-width="3" stroke-linecap="round"/>
    <text x="320" y="215" fill="#f87171" font-family="sans-serif" font-size="16" font-weight="bold" text-anchor="middle">กำลังรอสัญญาณภาพ (SIGNAL RECONNECTING)</text>
    <text x="320" y="240" fill="#94a3b8" font-family="sans-serif" font-size="13" text-anchor="middle">${cameraName.replace(/</g, '&lt;')}</text>
    <text x="320" y="270" fill="#64748b" font-family="sans-serif" font-size="11" text-anchor="middle">ระบบจะพยายามดึงภาพใหม่อัตโนมัติทุก 4 วินาที</text>
  </svg>`;
}

// ==========================================
// CAMERA DATABASE MANAGEMENT
// ==========================================
function loadCameras() {
  try {
    if (fs.existsSync(CAMERAS_FILE)) {
      const data = fs.readFileSync(CAMERAS_FILE, 'utf8');
      return JSON.parse(data || '[]');
    }
    if (IS_VERCEL && fs.existsSync(SEED_CAMERAS_FILE)) {
      const data = fs.readFileSync(SEED_CAMERAS_FILE, 'utf8');
      return JSON.parse(data || '[]');
    }
    if (fs.existsSync(SEED_CAMERAS_FALLBACK)) {
      const data = fs.readFileSync(SEED_CAMERAS_FALLBACK, 'utf8');
      return JSON.parse(data || '[]');
    }
  } catch (err) {
    console.error('[Equipment] Error reading cameras database:', err);
  }
  return [];
}

function saveCameras(cameras) {
  try {
    const jsonStr = JSON.stringify(cameras, null, 2);
    fs.writeFileSync(CAMERAS_FILE, jsonStr, 'utf8');
    if (!IS_VERCEL) {
      try {
        fs.writeFileSync(SEED_CAMERAS_FALLBACK, jsonStr, 'utf8');
      } catch (_) {}
    }
    return true;
  } catch (err) {
    console.error('[Equipment] Error saving cameras database:', err);
    return false;
  }
}

// ==========================================
// AUTHENTICATION MIDDLEWARE (ADMIN_PASS Optional)
// ==========================================
function equipmentAuthMiddleware(req, res, next) {
  const adminPass = process.env.ADMIN_PASS || '';

  // If ADMIN_PASS is not set in environment, allow open access
  if (!adminPass || adminPass.trim() === '') {
    return next();
  }

  // Parse provided password from query, headers, or cookies
  const queryPass = req.query.pass || req.query.key || req.query.token;
  const headerAuth = req.headers['authorization'];
  const bearerPass = headerAuth && headerAuth.startsWith('Bearer ') ? headerAuth.slice(7).trim() : null;
  const customHeaderPass = req.headers['x-admin-pass'];

  // Check cookie (Zero-dependency cookie parser)
  let cookiePass = null;
  if (req.headers.cookie) {
    const match = req.headers.cookie.match(/(?:^|;\s*)equipment_pass=([^;]*)/);
    if (match) cookiePass = decodeURIComponent(match[1]);
  }

  const userPass = queryPass || bearerPass || customHeaderPass || cookiePass;

  if (userPass && userPass.trim() === adminPass.trim()) {
    // Set cookie if validated via query param
    if (queryPass && !cookiePass) {
      res.setHeader('Set-Cookie', `equipment_pass=${encodeURIComponent(adminPass)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`);
    }
    return next();
  }

  // Unauthorized: If API request, return JSON
  if (req.path.startsWith('/api/')) {
    return res.status(401).json({
      success: false,
      error: 'Unauthorized: รหัสผ่านความปลอดภัยไม่ถูกต้องหรือหมดอายุ (โปรดระบุ ADMIN_PASS)'
    });
  }

  // Unauthorized: If Web page, render dark-mode tactical authentication gate
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.status(401).send(`<!DOCTYPE html>
<html lang="th" class="dark">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>ระบบตรวจสอบกล้องวงจรปิด | เข้าสู่ระบบ</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <style>
    body { background-color: #0b0f19; color: #e2e8f0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; }
  </style>
</head>
<body class="min-h-screen flex items-center justify-center p-4">
  <div class="max-w-md w-full bg-slate-900/90 border border-slate-700/80 rounded-2xl p-8 shadow-2xl backdrop-blur-md">
    <div class="text-center mb-6">
      <div class="inline-flex items-center justify-center w-16 h-16 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 mb-3 shadow-[0_0_15px_rgba(16,185,129,0.2)]">
        <svg class="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/>
        </svg>
      </div>
      <h1 class="text-xl font-bold tracking-wider text-slate-100 uppercase">RICH OPERATIONS CENTER</h1>
      <p class="text-xs text-slate-400 mt-1">ระบบแผนที่และกล้องวงจรปิด (EQUIPMENT MONITOR)</p>
    </div>

    <form id="authForm" method="GET" action="/equipment" class="space-y-4">
      <div>
        <label class="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-2">รหัสผ่านความปลอดภัย (ADMIN_PASS)</label>
        <input type="password" id="passInput" name="pass" required autofocus
               placeholder="ป้อนรหัสผ่านเพื่อเข้าใช้งาน..."
               class="w-full px-4 py-3 bg-slate-950/80 border border-slate-700 rounded-xl text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-transparent transition-all">
      </div>
      <button type="submit"
              class="w-full py-3 px-4 bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white font-medium rounded-xl shadow-lg shadow-emerald-900/30 transition-all flex items-center justify-center space-x-2">
        <span>เข้าสู่ระบบระบบกล้องวงจรปิด</span>
        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M14 5l7 7m0 0l-7 7m7-7H3"/>
        </svg>
      </button>
    </form>
    <div class="mt-6 text-center text-xs text-slate-500">
      ตั้งค่ารหัสผ่านได้ผ่าน Environment Variable <code class="text-slate-400 font-mono">ADMIN_PASS</code> บน Render
    </div>
  </div>
</body>
</html>`);
}

// ==========================================
// CORE STATELESS REVERSE PROXY & RELAY ENGINE (AXIOS + FETCH)
// ==========================================
async function handleRelayFeed(req, res, targetUrl, cameraName = 'Live Camera') {
  // 1. Solve CORS 100%
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Range');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Content-Type, X-Cache');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  // 2. Prevent SSRF & dangerous internal address attacks
  try {
    const parsed = new URL(targetUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return res.status(400).json({ error: 'Invalid URL protocol' });
    }
    const hostname = parsed.hostname.toLowerCase();
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname.startsWith('10.') ||
      hostname.startsWith('192.168.') ||
      hostname.startsWith('169.254.')
    ) {
      return res.status(403).json({ error: 'Access to internal network is prohibited' });
    }
  } catch (err) {
    return res.status(400).json({ error: 'Malformed URL' });
  }

  // 3. Playback Pass-through: Forward timestamp/historical query parameters without storing files
  try {
    const targetObj = new URL(targetUrl);
    for (const [key, val] of Object.entries(req.query)) {
      if (key !== 'url' && key !== 'pass' && key !== 'key') {
        targetObj.searchParams.set(key, val);
      }
    }
    targetUrl = targetObj.toString();
  } catch (_) {}

  // 4. Memory Cache Check (3.5s TTL for snapshots/small responses)
  const cacheKey = targetUrl;
  const now = Date.now();
  if (memoryCache.has(cacheKey)) {
    const cached = memoryCache.get(cacheKey);
    if (now < cached.expiresAt) {
      res.setHeader('X-Cache', 'HIT');
      res.setHeader('Cache-Control', 'public, max-age=3');
      res.setHeader('Content-Type', cached.contentType || 'image/jpeg');
      return res.status(cached.status || 200).send(cached.buffer);
    } else {
      memoryCache.delete(cacheKey);
    }
  }

  // 5. Fetch Upstream Feed via Axios
  try {
    const forwardHeaders = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      'Accept': '*/*',
      'Accept-Language': 'th,en-US;q=0.9,en;q=0.8'
    };

    if (req.headers.range) {
      forwardHeaders['Range'] = req.headers.range;
    }

    const isLikelyImage = targetUrl.includes('show_image.aspx') || /\.(jpg|jpeg|png|webp)/i.test(targetUrl);

    if (isLikelyImage) {
      // Fetch as ArrayBuffer for clean in-memory snapshot caching
      const response = await axios.get(targetUrl, {
        headers: forwardHeaders,
        responseType: 'arraybuffer',
        timeout: 9000,
        validateStatus: () => true
      });

      const contentType = response.headers['content-type'] || 'image/jpeg';
      const buffer = Buffer.from(response.data);

      memoryCache.set(cacheKey, {
        buffer,
        contentType,
        status: response.status,
        expiresAt: Date.now() + CACHE_TTL_MS
      });

      res.status(response.status);
      res.setHeader('Content-Type', contentType);
      res.setHeader('X-Cache', 'MISS');
      res.setHeader('Cache-Control', 'public, max-age=3');
      return res.send(buffer);
    }

    // Streaming responses (MP4, HLS .ts chunks, MJPEG streams) -> Stream through Axios with Zero Storage
    const streamResponse = await axios({
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      url: targetUrl,
      headers: forwardHeaders,
      responseType: 'stream',
      timeout: 10000,
      validateStatus: () => true
    });

    res.status(streamResponse.status);
    const contentType = streamResponse.headers['content-type'] || 'application/octet-stream';
    res.setHeader('Content-Type', contentType);
    if (streamResponse.headers['content-length']) {
      res.setHeader('Content-Length', streamResponse.headers['content-length']);
    }
    if (streamResponse.headers['content-range']) {
      res.setHeader('Content-Range', streamResponse.headers['content-range']);
    }
    res.setHeader('X-Cache', 'BYPASS');

    streamResponse.data.pipe(res);
    streamResponse.data.on('error', (err) => {
      console.warn('[Equipment Relay] Stream error:', err.message);
      if (!res.headersSent) res.status(502).end();
    });
  } catch (err) {
    console.warn(`[Equipment Relay] Failed to fetch ${targetUrl}:`, err.message);

    // Fallback: If camera is unreachable, return custom SVG offline card for snapshots
    if (!res.headersSent) {
      res.setHeader('Content-Type', 'image/svg+xml');
      res.setHeader('Cache-Control', 'no-cache');
      res.status(200).send(generateFallbackSvg(cameraName));
    }
  }
}

// ==========================================
// ROUTES & API ENDPOINTS
// ==========================================

// 0. Health Check Endpoint
router.get('/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    service: 'RICH Operations Center (CCTV & Store Hub)',
    uptime: Math.floor(process.uptime()),
    timestamp: new Date().toISOString()
  });
});

// 1. Web Page Route: /equipment and /EQUIPMENT
router.get(['/equipment', '/EQUIPMENT'], equipmentAuthMiddleware, (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'equipment.html'));
});

// 2. Authentication Verification Endpoint
router.post('/api/equipment/auth', (req, res) => {
  const { password } = req.body || {};
  const adminPass = process.env.ADMIN_PASS || '';

  if (!adminPass || adminPass.trim() === '') {
    return res.json({ success: true, message: 'Authentication disabled (open access)' });
  }

  if (password && password.trim() === adminPass.trim()) {
    res.setHeader('Set-Cookie', `equipment_pass=${encodeURIComponent(adminPass)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`);
    return res.json({ success: true });
  }

  return res.status(401).json({ success: false, error: 'รหัสผ่านไม่ถูกต้อง' });
});

// 3. API: List all cameras
router.get('/api/cameras', equipmentAuthMiddleware, (req, res) => {
  const cameras = loadCameras();
  const enriched = cameras.map((cam) => {
    const proto = cam.type || detectProtocol(cam.url);
    return {
      ...cam,
      type: proto,
      youtubeEmbedUrl: proto === 'youtube' ? getYouTubeEmbedUrl(cam.url) : null,
      proxyUrl: proto === 'youtube' ? cam.url : `/api/relay/${cam.id}`
    };
  });
  res.json({ success: true, count: enriched.length, cameras: enriched });
});

// 4. API: Add a new camera to map & database
router.post('/api/cameras/add', equipmentAuthMiddleware, (req, res) => {
  const { name, lat, lng, url, type, zone, zoneName, description } = req.body || {};

  if (!name || !lat || !lng || !url) {
    return res.status(400).json({
      success: false,
      error: 'กรุณากรอกข้อมูลให้ครบถ้วน: ชื่อกล้อง (name), พิกัด (lat, lng), และลิงก์กล้อง (url)'
    });
  }

  const parsedLat = parseFloat(lat);
  const parsedLng = parseFloat(lng);

  if (isNaN(parsedLat) || isNaN(parsedLng)) {
    return res.status(400).json({ success: false, error: 'พิกัดละติจูดหรือลองจิจูดไม่ถูกต้อง' });
  }

  const detectedType = type && type !== 'auto' ? type : detectProtocol(url);
  const newCam = {
    id: `cctv_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
    name: name.trim(),
    lat: parsedLat,
    lng: parsedLng,
    type: detectedType,
    zone: zone || 'custom',
    zoneName: zoneName || 'กำหนดเอง (Custom)',
    url: url.trim(),
    description: (description || '').trim() || 'กล้องที่ผู้ใช้งานเพิ่มผ่านระบบ',
    refreshInterval: detectedType === 'snapshot' ? 4000 : undefined,
    status: 'online',
    createdAt: new Date().toISOString()
  };

  const cameras = loadCameras();
  cameras.push(newCam);
  saveCameras(cameras);

  res.json({
    success: true,
    message: 'เพิ่มกล้องใหม่และปักหมุดลงแผนที่สำเร็จ',
    camera: {
      ...newCam,
      proxyUrl: newCam.type === 'youtube' ? newCam.url : `/api/relay/${newCam.id}`
    }
  });
});

// 5. API: Relay by Camera ID (/api/relay/:id)
router.all('/api/relay/:id', (req, res) => {
  const { id } = req.params;
  const cameras = loadCameras();
  const cam = cameras.find((c) => c.id === id);

  if (!cam || !cam.url) {
    return res.status(404).json({ error: 'ไม่พบกล้องรหัสนี้ในฐานข้อมูล' });
  }

  return handleRelayFeed(req, res, cam.url, cam.name);
});

// 6. API: Stateless Generic Reverse Proxy Feed (/proxy/feed?url=...)
router.all('/proxy/feed', (req, res) => {
  const targetUrl = req.query.url;
  if (!targetUrl) {
    return res.status(400).json({ error: 'Query parameter "url" is required' });
  }
  return handleRelayFeed(req, res, targetUrl, 'Live Feed');
});

// 7. API: Traffic Light Status Simulation (/api/traffic-lights)
router.get('/api/traffic-lights', (req, res) => {
  const now = Math.floor(Date.now() / 1000);
  const intersections = [
    { id: 'tl_01', name: 'แยกสรงประภา-ประชาอุทิศ', lat: 13.9287, lng: 100.5872, zone: 'donmueang' },
    { id: 'tl_02', name: 'ปากซอยสรงประภา 14 / บุญอนันต์', lat: 13.9265, lng: 100.591, zone: 'donmueang' },
    { id: 'tl_03', name: 'แยกวัดดอนเมือง / ถนนเชิดวุฒากาศ', lat: 13.9208, lng: 100.5997, zone: 'donmueang' },
    { id: 'tl_04', name: 'แยกหลักสี่ (วิภาวดี-แจ้งวัฒนะ)', lat: 13.886, lng: 100.5825, zone: 'donmueang' },
    { id: 'tl_05', name: 'แยกสวนสมเด็จ (ศรีสมาน-ติวานนท์)', lat: 13.9405, lng: 100.548, zone: 'donmueang' },
    { id: 'tl_06', name: 'อนุสาวรีย์ชัยสมรภูมิ', lat: 13.765, lng: 100.5383, zone: 'bangkok' },
    { id: 'tl_07', name: 'แยกอโศก-สุขุมวิท', lat: 13.7372, lng: 100.5604, zone: 'bangkok' },
    { id: 'tl_08', name: 'แยกปทุมวัน (พระราม 1-พญาไท)', lat: 13.7462, lng: 100.5316, zone: 'bangkok' },
    { id: 'tl_09', name: 'แยกราชประสงค์', lat: 13.7443, lng: 100.5406, zone: 'bangkok' },
    { id: 'tl_10', name: 'แยกสาทร-นราธิวาส', lat: 13.7219, lng: 100.5304, zone: 'bangkok' }
  ];

  const cycleTotal = 50;
  const lights = intersections.map((item, index) => {
    const phaseOffset = index * 13;
    const currentSecond = (now + phaseOffset) % cycleTotal;
    let status = 'red';
    let remaining = 0;

    if (currentSecond < 20) {
      status = 'green';
      remaining = 20 - currentSecond;
    } else if (currentSecond < 24) {
      status = 'yellow';
      remaining = 24 - currentSecond;
    } else {
      status = 'red';
      remaining = cycleTotal - currentSecond;
    }

    return {
      ...item,
      status,
      remainingSeconds: remaining,
      updatedAt: new Date().toISOString()
    };
  });

  res.json({ success: true, count: lights.length, trafficLights: lights });
});

module.exports = {
  router,
  detectProtocol,
  getYouTubeEmbedUrl,
  equipmentAuthMiddleware,
  handleRelayFeed
};
