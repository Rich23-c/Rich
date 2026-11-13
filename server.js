/**
 * UNIVERSAL CCTV & TRAFFIC OPERATIONS HUB
 * Standalone Node.js + Express Deployment for Render
 * 
 * Routes & Endpoints:
 * - / , /equipment , /EQUIPMENT -> public/equipment.html (Interactive Map & CCTV Ops Center)
 * - /health                     -> 200 OK (Render Uptime Check & Keep-Alive Self-Ping)
 * - /api/cameras                -> Camera Database Query & Auto-Enrichment
 * - /api/cameras/add            -> Add New Camera via Web Form (POST)
 * - /api/relay/:id              -> Stateless Reverse Proxy & Feed Relay by Camera ID
 * - /proxy/feed                 -> Stateless Reverse Proxy Feed by URL
 * - /api/traffic-lights         -> Real-Time Traffic Signal State Cycle
 * - /api/equipment/auth         -> Optional Authentication (ADMIN_PASS)
 */

require('dotenv').config();
const path = require('path');
const os = require('os');
const express = require('express');
const cors = require('cors');
const compression = require('compression');
const { router: equipmentRouter, equipmentAuthMiddleware } = require('./equipment-router');

const app = express();
const PORT = process.env.PORT || process.env.CUSTOMER_PORT || 3000;
const RENDER_EXTERNAL_URL = process.env.RENDER_EXTERNAL_URL || 'https://rich-2syu.onrender.com';

// 1. Security & Core Performance Middleware
app.disable('x-powered-by');

// Content Security Policy for Google Maps, Hls.js, Tailwind, YouTube embeds
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.tailwindcss.com https://cdn.jsdelivr.net https://maps.googleapis.com https://*.googleapis.com https://*.gstatic.com",
      "style-src 'self' 'unsafe-inline' blob: https://fonts.googleapis.com https://cdn.jsdelivr.net",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src * data: blob: https:",
      "media-src * blob: data: https:",
      "connect-src * blob: https:",
      "worker-src 'self' blob:",
      "frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com https://*.google.com"
    ].join('; ')
  );
  next();
});

// Gzip & Brotli HTTP Compression
app.use(compression({
  threshold: 1024,
  filter: (req, res) => {
    if (req.headers['x-no-compression']) return false;
    return compression.filter(req, res);
  }
}));

// CORS Configuration (100% unrestricted for proxy feeds & API)
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'HEAD'],
  allowedHeaders: ['Origin', 'X-Requested-With', 'Content-Type', 'Accept', 'Authorization', 'Range', 'x-admin-pass']
}));

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Static Assets (/public folder) - index: false prevents static middleware from intercepting root
app.use(express.static(path.join(__dirname, 'public'), {
  index: false,
  maxAge: '1h',
  etag: true
}));

// 2. Health Check Endpoint (Render Uptime Check & Keep-Alive Self-Ping)
app.get('/health', (req, res) => {
  const mem = process.memoryUsage();
  res.status(200).json({
    status: 'ok',
    service: 'Universal CCTV & Traffic Operations Hub',
    uptimeSeconds: Math.floor(process.uptime()),
    uptimeFormatted: `${Math.floor(process.uptime() / 60)} นาที`,
    memoryRAM: {
      usedMB: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
      heapUsedMB: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10
    },
    timestamp: new Date().toISOString()
  });
});

// 3. Operations Dashboard Page Serving (/ , /equipment , /EQUIPMENT)
const serveEquipmentPage = (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'equipment.html'));
};

app.get('/', equipmentAuthMiddleware, serveEquipmentPage);
app.get(['/equipment', '/EQUIPMENT'], equipmentAuthMiddleware, serveEquipmentPage);

// 4. Legacy Shop Route (Separated from CCTV operations)
app.get(['/shop', '/shop.html'], (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'shop.html'));
});

// 5. Mount Equipment API & Relay Router
app.use(equipmentRouter);

// 6. 404 Catch-All Handler (Redirects web visitors cleanly to /equipment)
app.use((req, res) => {
  if (req.path.startsWith('/api/') || (req.headers.accept && req.headers.accept.includes('application/json'))) {
    return res.status(404).json({ success: false, error: 'Endpoint Not Found' });
  }
  return res.redirect('/equipment');
});

// 6. Centralized Error Handler
app.use((err, req, res, next) => {
  console.error('[Universal CCTV Hub Error]:', err ? err.message : err);
  if (res.headersSent) return next(err);
  return res.status(500).json({ success: false, error: 'Internal Server Error' });
});

// 7. Start Standalone Server Listener
const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`====================================================`);
  console.log(`🛰️  [UNIVERSAL CCTV & TRAFFIC HUB] เริ่มต้นทำงานสำเร็จ!`);
  console.log(`====================================================`);
  console.log(`🌐 หน้าหลักแผนที่ & กล้อง (/):       http://localhost:${PORT}/`);
  console.log(`📹 URL แผนที่และกล้อง (/equipment):  http://localhost:${PORT}/equipment`);
  console.log(`☁️  URL บน Render Cloud:            ${RENDER_EXTERNAL_URL}/equipment`);
  console.log(`🩺 Health Check Endpoint:          http://localhost:${PORT}/health`);

  const networkInterfaces = os.networkInterfaces();
  Object.keys(networkInterfaces).forEach((netName) => {
    networkInterfaces[netName].forEach((net) => {
      if (net.family === 'IPv4' && !net.internal) {
        console.log(`📱 ใช้งานผ่านมือถือ/เครือข่าย:     http://${net.address}:${PORT}/equipment`);
      }
    });
  });
  console.log(`====================================================`);
  console.log(`⚡ คุณสมบัติระบบ:`);
  console.log(`   - รันเซิร์ฟเวอร์อิสระ (Standalone Express Gateway)`);
  console.log(`   - หน้าแรก (/) & /equipment เปิดแผนที่กล้องทันที`);
  console.log(`   - Stateless Proxy Relay: /api/relay/:id & /proxy/feed`);
  console.log(`   - Memory Cache (3.5s):   เปิดใช้งาน (Zero Server Storage)`);
  console.log(`   - Protocol Detection:    HLS (.m3u8), YouTube, MJPEG, Snapshots`);
  console.log(`   - Traffic Layer & Lights: สภาพจราจรสด Google Maps + สัญญาณไฟแยก`);
  if (process.env.ADMIN_PASS) {
    console.log(`   - ความปลอดภัย (ADMIN_PASS): เปิดใช้งาน (ต้องใส่รหัสผ่าน)`);
  } else {
    console.log(`   - ความปลอดภัย (ADMIN_PASS): เปิดอิสระ (Open Access - ไม่ได้ตั้งรหัส)`);
  }
  console.log(`====================================================\n`);

  // Keep-Alive Self-Ping on Render Cloud (prevents 15-minute inactivity spin-down)
  if (process.env.PORT) {
    console.log(`[Keep-Alive] กำลังเริ่มระบบ Self-Ping ไปยัง ${RENDER_EXTERNAL_URL}/health ทุก 10 นาที...`);
    setInterval(async () => {
      try {
        const pingRes = await fetch(`${RENDER_EXTERNAL_URL}/health`);
        console.log(`[Keep-Alive] Ping ${RENDER_EXTERNAL_URL}/health - Status: ${pingRes.status}`);
      } catch (err) {
        console.warn(`[Keep-Alive] Ping notice:`, err.message);
      }
    }, 10 * 60 * 1000);
  }
});

// Graceful Termination Handling
const shutdown = (sig) => {
  console.log(`\n[Server] ได้รับสัญญาณ ${sig} กำลังปิดการเชื่อมต่ออย่างปลอดภัย...`);
  server.close(() => {
    console.log('[Server] ปิดการทำงานเรียบร้อย');
    process.exit(0);
  });
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

module.exports = app;
