/**
 * RICH OPERATIONS CENTER & STOREFRONT - SERVER ENTRYPOINT
 * Unified Node.js + Express Server for Render Cloud & Local Development
 * 
 * Routing Hierarchy:
 * 1. Equipment & CCTV Gateway: /equipment, /EQUIPMENT -> public/equipment.html
 * 2. Reverse Proxy & Relay:    /api/relay/:id, /proxy/feed, /api/cameras, /api/traffic-lights
 * 3. Health & Keep-Alive:      /health -> 200 OK (Render Sleep Prevention)
 * 4. Storefront & Shop APIs:   / -> public/index.html (Snack by Maew Storefront)
 * 5. Admin Control Portal:     /admin -> private/admin.html
 */

require('dotenv').config();
const path = require('path');
const os = require('os');

const PORT = process.env.PORT || process.env.CUSTOMER_PORT || 3000;
const RENDER_EXTERNAL_URL = process.env.RENDER_EXTERNAL_URL || 'https://rich-2syu.onrender.com';

// 1. Load Express App from customer-server (which has equipmentRouter mounted at the top)
const app = require('./customer-server');

// 2. Start Unified Server Listener (No duplicate app.listen)
const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`====================================================`);
  console.log(`🛰️  [RICH OPERATIONS CENTER] เซิร์ฟเวอร์เริ่มต้นสำเร็จ!`);
  console.log(`====================================================`);
  console.log(`📹 แผนที่ & กล้องวงจรปิด:     http://localhost:${PORT}/equipment`);
  console.log(`☁️  URL บน Render Cloud:        ${RENDER_EXTERNAL_URL}/equipment`);
  console.log(`🏪 หน้าหลักร้านค้า (Storefront): http://localhost:${PORT}/`);
  console.log(`🔐 ระบบจัดการ (Admin Portal):   http://localhost:${PORT}/admin`);
  console.log(`🩺 Health Check Endpoint:      http://localhost:${PORT}/health`);

  const networkInterfaces = os.networkInterfaces();
  Object.keys(networkInterfaces).forEach((netName) => {
    networkInterfaces[netName].forEach((net) => {
      if (net.family === 'IPv4' && !net.internal) {
        console.log(`📱 ใช้งานผ่านมือถือ/เครือข่าย:   http://${net.address}:${PORT}/equipment`);
      }
    });
  });
  console.log(`====================================================`);
  console.log(`⚡ ลำดับการประมวลผล (Routing Priority):`);
  console.log(`   1. /equipment & /EQUIPMENT -> แสดงหน้าแผนที่กล้องวงจรปิด public/equipment.html`);
  console.log(`   2. /api/relay/:id & /proxy/feed -> Stateless Proxy (CORS 100% + Cache 3.5s)`);
  console.log(`   3. /health -> 200 OK Uptime Monitor`);
  console.log(`   4. / -> หน้าร้านค้าออนไลน์เดิม (public/index.html)`);
  console.log(`   5. /admin -> ระบบจัดการร้านค้าหลังบ้าน (private/admin.html)`);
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
