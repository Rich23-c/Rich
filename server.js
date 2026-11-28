require('dotenv').config();
const path = require('path');
const os = require('os');
const express = require('express');
const cors = require('cors');

const PORT = process.env.PORT || process.env.CUSTOMER_PORT || 3000;
const RENDER_EXTERNAL_URL = process.env.RENDER_EXTERNAL_URL || 'https://rich-2syu.onrender.com';

// 1. สร้าง Master App ตัวนอกสุด (ดักทุก Request ก่อนเข้าเว็บขายของ)
const masterApp = express();
masterApp.disable('x-powered-by');
masterApp.use(cors());
masterApp.use(express.json({ limit: '10mb' }));
masterApp.use(express.urlencoded({ extended: true, limit: '10mb' }));

// 2. บังคับ Route /equipment และ /EQUIPMENT ให้ส่งไฟล์ public/equipment.html ทันที!
masterApp.get(['/equipment', '/equipment/', '/EQUIPMENT', '/EQUIPMENT/'], (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'equipment.html'));
});

// 3. โหลด API ของระบบกล้อง (Proxy, Cameras, Traffic Lights) มาทำงานก่อนร้านค้า
try {
  const { router: equipmentRouter } = require('./equipment-router');
  masterApp.use(equipmentRouter);
  console.log('✅ โหลด equipment-router สำเร็จ');
} catch (err) {
  console.error('❌ โหลด equipment-router ไม่สำเร็จ:', err.message);
}

// 4. Health Check สำหรับ Render
masterApp.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok', service: 'Rich Operations Center' });
});

// 5. ส่งต่อ Request อื่นๆ ที่เหลือทั้งหมด (เช่น /, /admin, สินค้า) ให้เว็บขายของเดิม
try {
  const customerMod = require('./customer-server');
  const customerApp = (typeof customerMod === 'function')
    ? customerMod
    : (customerMod && typeof customerMod.default === 'function' ? customerMod.default : customerMod);
  masterApp.use(customerApp);
  console.log('✅ เชื่อมต่อระบบร้านค้า customer-server สำเร็จ');
} catch (err) {
  console.warn('⚠️ โหลด customer-server ไม่ได้:', err.stack || err.message);
  masterApp.use(express.static(path.join(__dirname, 'public')));
}

// 6. เปิดพอร์ตเซิร์ฟเวอร์เฉพาะเมื่อรันแบบ Standalone (ไม่รัน listen บน Vercel Serverless)
if (!process.env.VERCEL) {
  masterApp.listen(PORT, '0.0.0.0', () => {
    const baseUrl = process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`;
    console.log(`====================================================`);
    console.log(`🛰️  [RICH OPERATIONS CENTER] พร้อมใช้งาน!`);
    console.log(`📹 กล้องวงจรปิด: ${baseUrl}/equipment`);
    console.log(`🏪 ร้านค้าหลัก:   ${baseUrl}/`);
    console.log(`====================================================`);

    if (process.env.PORT && process.env.RENDER_EXTERNAL_URL) {
      const keepAliveTimer = setInterval(async () => {
        try {
          await fetch(`${RENDER_EXTERNAL_URL}/health`);
        } catch (e) {}
      }, 10 * 60 * 1000);
      if (keepAliveTimer.unref) keepAliveTimer.unref();
    }
  });
}

module.exports = masterApp;
