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

// 2. Health Check
masterApp.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok', service: 'Snack by Maew Storefront' });
});

// 3. ส่งต่อ Request ทั้งหมด (เช่น /, /admin, สินค้า) ให้ระบบร้านค้า customer-server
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
    console.log(`🐾 [SNACK BY MAEW] พร้อมใช้งาน!`);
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
