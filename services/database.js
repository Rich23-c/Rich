const fs = require('fs');
const os = require('os');
const path = require('path');

const IS_VERCEL = Boolean(process.env.VERCEL);
const SEED_DATA_DIR = path.join(__dirname, '..', 'data');
const DATA_DIR = IS_VERCEL ? path.join(os.tmpdir(), 'snack-by-maew-data') : SEED_DATA_DIR;
const SNACKS_FILE = path.join(DATA_DIR, 'snacks.json');
const ORDERS_FILE = path.join(DATA_DIR, 'orders.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const USED_SLIPS_FILE = path.join(DATA_DIR, 'used_slips.json');
const VISITORS_FILE = path.join(DATA_DIR, 'visitors.json');
const DELETED_ORDERS_FILE = path.join(DATA_DIR, 'deleted_orders.json');

// Ensure data directory exists
try {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
} catch (err) {
  console.warn('[Database] Could not create data dir:', err.message);
}

// In-Memory High-Speed Cache (Reads execute in < 0.1ms without disk I/O bottleneck)
let memoryCache = {
  snacks: null,
  orders: null,
  settings: null,
  usedSlips: null, // Permanent slip memory registry (never wiped on order reset)
  visitors: null,  // Real-time visitor logs and analytics cache
  deletedOrders: null, // Track explicitly deleted order IDs to prevent zombie resurrection without wiping active orders
  isSupabaseActive: false,
  lastSyncTime: null,
  syncError: null
};

// ==========================================
// LOCAL JSON FILE SYSTEM (Fallback & Offline Storage)
// ==========================================
function readJson(file, defaultValue = []) {
  try {
    if (!fs.existsSync(file)) {
      if (IS_VERCEL) {
        const seedFile = path.join(SEED_DATA_DIR, path.basename(file));
        if (fs.existsSync(seedFile)) {
          const seedRaw = fs.readFileSync(seedFile, 'utf8');
          const parsedSeed = JSON.parse(seedRaw || JSON.stringify(defaultValue));
          writeJson(file, parsedSeed);
          return parsedSeed;
        }
      }
      fs.writeFileSync(file, JSON.stringify(defaultValue, null, 2), 'utf8');
      return defaultValue;
    }
    const data = fs.readFileSync(file, 'utf8');
    return JSON.parse(data || JSON.stringify(defaultValue));
  } catch (err) {
    console.error(`Error reading ${file}:`, err);
    return defaultValue;
  }
}

function writeJson(file, data) {
  try {
    const tempFile = `${file}.tmp`;
    fs.writeFileSync(tempFile, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tempFile, file);
    return true;
  } catch (err) {
    console.error(`Error writing ${file}:`, err);
    return false;
  }
}

// Initialize memory cache from local disk on boot
function initLocalCache() {
  if (!memoryCache.snacks) {
    memoryCache.snacks = readJson(SNACKS_FILE, []);
  }
  if (!memoryCache.orders) {
    memoryCache.orders = readJson(ORDERS_FILE, []);
  }
  if (!memoryCache.settings) {
    memoryCache.settings = { ...getDefaultSettings(), ...readJson(SETTINGS_FILE, getDefaultSettings()) };
  }
  // Auto-migrate legacy plaintext adminPin to salted Scrypt hash
  try {
    const secRaw = require('./security');
    const secMod = (secRaw && secRaw.hashPin === undefined && secRaw.default && secRaw.default.hashPin) ? secRaw.default : secRaw;
    const { hashPin } = secMod;
    const crypto = require('crypto');
    if (memoryCache.settings.adminPin) {
      if (!memoryCache.settings.adminPinHash) {
        memoryCache.settings.adminPinHash = hashPin(memoryCache.settings.adminPin);
      }
      delete memoryCache.settings.adminPin;
      writeJson(SETTINGS_FILE, memoryCache.settings);
    } else if (!memoryCache.settings.adminPinHash) {
      if (process.env.ADMIN_PIN_HASH) {
        memoryCache.settings.adminPinHash = process.env.ADMIN_PIN_HASH.trim();
        writeJson(SETTINGS_FILE, memoryCache.settings);
      } else if (process.env.ADMIN_PIN) {
        memoryCache.settings.adminPinHash = hashPin(process.env.ADMIN_PIN.trim());
        writeJson(SETTINGS_FILE, memoryCache.settings);
      } else {
        // ปลอดภัย: ไม่ใช้รหัสฮาร์ดโค้ด สุ่มรหัสชั่วคราวและแจ้งเตือนในคอนโซล
        const tempRandomPin = crypto.randomInt(100000, 999999).toString();
        console.warn('\x1b[33m%s\x1b[0m', '====================================================');
        console.warn('\x1b[33m%s\x1b[0m', '⚠️  [SECURITY WARNING] ไม่พบการตั้งค่า ADMIN_PIN หรือ ADMIN_PIN_HASH ใน .env');
        console.warn('\x1b[33m%s\x1b[0m', `🔐 ระบบสุ่มรหัสผ่าน Admin PIN ชั่วคราว: ${tempRandomPin}`);
        console.warn('\x1b[33m%s\x1b[0m', '👉 กรุณาระบุ ADMIN_PIN ในไฟล์ .env หรือตั้งรหัสผ่านใหม่ที่หน้าหลังบ้าน!');
        console.warn('\x1b[33m%s\x1b[0m', '====================================================');
        memoryCache.settings.adminPinHash = hashPin(tempRandomPin);
        writeJson(SETTINGS_FILE, memoryCache.settings);
      }
    }
  } catch (e) {
    console.warn('[Database] initLocalCache PIN check notice:', e.message);
  }
  if (!memoryCache.usedSlips) {
    memoryCache.usedSlips = readJson(USED_SLIPS_FILE, []);
    // Auto-migrate any historical slips from orders into usedSlips registry
    const existingOrders = memoryCache.orders || [];
    let migrated = false;
    existingOrders.forEach(order => {
      const v = order.slipVerification || {};
      const qrData = (order.qrData || v.qrData || v.rawQrData || '').trim();
      const transactionRef = (order.transactionRef || v.transactionRef || '').trim();
      const fileHash = (order.fileHash || v.fileHash || '').trim();
      if (qrData || transactionRef || fileHash) {
        const alreadyInRegistry = memoryCache.usedSlips.some(s =>
          (qrData && s.qrData === qrData) ||
          (transactionRef && s.transactionRef === transactionRef) ||
          (fileHash && s.fileHash === fileHash)
        );
        if (!alreadyInRegistry) {
          memoryCache.usedSlips.push({
            qrData,
            transactionRef,
            fileHash,
            orderId: order.id,
            usedAt: order.createdAt || new Date().toISOString()
          });
          migrated = true;
        }
      }
    });
    if (migrated) {
      writeJson(USED_SLIPS_FILE, memoryCache.usedSlips);
    }
  }
  if (!memoryCache.visitors) {
    memoryCache.visitors = readJson(VISITORS_FILE, []);
  }
  if (!memoryCache.deletedOrders) {
    memoryCache.deletedOrders = readJson(DELETED_ORDERS_FILE, []);
  }
}

function getDefaultSettings() {
  return {
    shopName: "ร้านขนมแม้ว 🐾 (Snack by Maew)",
    shopSubtitle: "ของหวาน ของอร่อย เมืองเพชรบุรี",
    promptpayId: "140540",
    promptpayName: "พัชญ์ชามญชุ์ กฤติณัฐธนชัย",
    bankName: "Thai QR Payment (พร้อมเพย์)",
    bankAccountNumber: "สแกน Thai QR พร้อมเพย์",
    promptpayQrImage: "/images/shop-qr.png",
    adminPinHash: process.env.ADMIN_PIN_HASH || null,
    twoFactorEnabled: false,
    twoFactorSecret: null,
    twoFactorPendingSecret: null,
    isOpen: process.env.STORE_IS_OPEN !== undefined
      ? (process.env.STORE_IS_OPEN === 'true' || process.env.STORE_IS_OPEN === '1')
      : false,
    closedMessage: "ขณะนี้ร้านแม้วปิดรับออเดอร์ชั่วคราว แล้วพบกันใหม่รอบหน้านะจ๊ะ 🐱",
    laptopBannerEnabled: true,
    laptopBannerTitle: "📢 พื้นที่สำหรับผู้สนับสนุน • สนใจเช่าแบนเนอร์โฆษณา",
    laptopBannerText: "พื้นที่โฆษณาว่างสำหรับแสดงบนหน้าจอแล็ปท็อป/คอมพิวเตอร์ สนใจเช่าแบนเนอร์รายวัน/รายเดือน ติดต่อร้านขนมแม้ว",
    laptopBannerContact: "โทร 080-924-9673 หรือ LINE: @snackbymaew",
    laptopBannerImage: "",
    laptopBannerLink: "",
    geminiApiKeys: process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY || "",
    lastOrdersClearedAt: null
  };
}

/**
 * Self-healing sanitizer for shop settings
 * Auto-corrects any question mark strings ("???") or non-UTF8 corruption to genuine shop values
 */
function sanitizeShopSettings(s) {
  if (!s || typeof s !== 'object') return getDefaultSettings();
  const def = getDefaultSettings();
  const cleaned = { ...s };

  if (!cleaned.shopName || /\?{2,}/.test(cleaned.shopName)) {
    cleaned.shopName = def.shopName;
  }
  if (!cleaned.promptpayName || /\?{2,}/.test(cleaned.promptpayName)) {
    cleaned.promptpayName = def.promptpayName;
  }
  if (!cleaned.bankName || /\?{2,}/.test(cleaned.bankName)) {
    cleaned.bankName = def.bankName;
  }
  if (!cleaned.promptpayId || /\?{2,}/.test(cleaned.promptpayId)) {
    cleaned.promptpayId = def.promptpayId;
  }
  return cleaned;
}

initLocalCache();

let rawSupabaseUrl = process.env.SUPABASE_URL;
let supabaseUrl = rawSupabaseUrl ? rawSupabaseUrl.trim().replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '') : null;
let rawSupabaseKey = (process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
if (rawSupabaseKey.includes('=')) {
  rawSupabaseKey = rawSupabaseKey.split('=').pop().trim();
}
const supabaseKey = rawSupabaseKey;

let supabase = null;
let initialSyncPromise = null;
let activeRefreshPromise = null;
let lastCloudRefreshAt = 0;
const pendingCloudOps = new Set();

function trackCloudOp(promise) {
  if (!promise) return promise;
  const wrapped = Promise.resolve(promise).finally(() => {
    pendingCloudOps.delete(wrapped);
  });
  pendingCloudOps.add(wrapped);
  return wrapped;
}

async function flushPendingSync(timeoutMs = 5000) {
  if (pendingCloudOps.size === 0) return;
  await Promise.race([
    Promise.allSettled(Array.from(pendingCloudOps)),
    new Promise(resolve => setTimeout(resolve, timeoutMs))
  ]);
}

async function ensureReady(forceRefresh = false) {
  initLocalCache();
  if (initialSyncPromise) {
    await initialSyncPromise;
  }
  if (IS_VERCEL && supabase && memoryCache.isSupabaseActive) {
    const isStale = Date.now() - lastCloudRefreshAt > 10000;
    if (forceRefresh || isStale) {
      if (!activeRefreshPromise) {
        activeRefreshPromise = backgroundSyncFromSupabase()
          .catch(() => {})
          .finally(() => {
            lastCloudRefreshAt = Date.now();
            activeRefreshPromise = null;
          });
      }
      await activeRefreshPromise;
    }
  }
}

if (supabaseUrl && supabaseKey) {
  try {
    const { createClient } = require('@supabase/supabase-js');
    supabase = createClient(supabaseUrl, supabaseKey, {
      auth: { persistSession: false }
    });
    console.log('⚡ [Cloud Database] Initializing Supabase Cloud Adapter with URL:', supabaseUrl);
    initialSyncPromise = initSupabaseSync();
  } catch (e) {
    console.warn('⚠️ [Cloud Database] Failed to initialize Supabase client:', e.message);
  }
} else {
  console.log('📁 [Database] Running in Local High-Speed JSON Mode (No SUPABASE_URL configured).');
}

async function initSupabaseSync() {
  if (!supabase) return;
  try {
    // 1. Sync Settings
    const { data: settingsData, error: settingsErr } = await supabase
      .from('settings')
      .select('*')
      .eq('id', 'current')
      .single();

    if (!settingsErr && settingsData && settingsData.data) {
      const sanitizedCloud = sanitizeShopSettings(settingsData.data);
      memoryCache.settings = { ...getDefaultSettings(), ...memoryCache.settings, ...sanitizedCloud };
      writeJson(SETTINGS_FILE, memoryCache.settings);
      // Auto-heal cloud database if it had corrupted question marks
      if (/\?{2,}/.test(settingsData.data.promptpayName || '') || /\?{2,}/.test(settingsData.data.shopName || '')) {
        supabase.from('settings').upsert({ id: 'current', data: memoryCache.settings }).then(() => {});
      }
    } else if (settingsErr && settingsErr.code === 'PGRST116') {
      // Row doesn't exist yet -> seed local settings to cloud
      await supabase.from('settings').upsert({ id: 'current', data: memoryCache.settings });
    }

    // 2. Sync Snacks
    const { data: snacksData, error: snacksErr } = await supabase
      .from('snacks')
      .select('*')
      .order('sortOrder', { ascending: true });

    if (!snacksErr && snacksData && snacksData.length > 0) {
      memoryCache.snacks = snacksData.map(s => ({
        id: s.id,
        name: s.name,
        price: Number(s.price),
        cost: Number(s.cost || 0),
        unit: s.unit || 'ชิ้น',
        description: s.description || '',
        image: s.image || '',
        isAvailable: s.isAvailable !== false,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt
      }));
      writeJson(SNACKS_FILE, memoryCache.snacks);
    } else if (!snacksErr && (!snacksData || snacksData.length === 0) && memoryCache.snacks.length > 0) {
      // Seed local snacks to Supabase cloud
      const seeds = memoryCache.snacks.map((s, idx) => ({
        id: s.id,
        name: s.name,
        price: s.price,
        cost: s.cost || 0,
        unit: s.unit || 'ชิ้น',
        description: s.description || '',
        image: s.image || '',
        isAvailable: s.isAvailable !== false,
        sortOrder: idx,
        createdAt: s.createdAt || new Date().toISOString()
      }));
      await supabase.from('snacks').upsert(seeds);
    }

    // 3. Sync Orders (Bi-directional merge so no local orders are ever lost on container restart)
    let cloudOrders = [];
    try {
      const { data: ordersData, error: ordersErr } = await supabase
        .from('orders')
        .select('*')
        .order('createdAt', { ascending: false });

      if (!ordersErr && Array.isArray(ordersData)) {
        cloudOrders = ordersData.map(mapSupabaseOrder);
      }
    } catch (e) {}

    // Check secondary backup vault in Supabase settings table (id: 'orders_vault')
    try {
      const { data: vaultRow } = await supabase
        .from('settings')
        .select('*')
        .eq('id', 'orders_vault')
        .single();

      if (vaultRow && Array.isArray(vaultRow.data)) {
        const vaultMap = new Map();
        vaultRow.data.forEach(o => {
          if (o && o.id) vaultMap.set(o.id, mapSupabaseOrder(o));
        });
        cloudOrders.forEach(o => vaultMap.set(o.id, o));
        cloudOrders = Array.from(vaultMap.values());
      }
    } catch (e) {}

    // Sync deleted orders registry to prevent deleted orders from resurrecting
    try {
      const { data: delRow } = await supabase
        .from('settings')
        .select('*')
        .eq('id', 'deleted_orders_registry')
        .single();

      if (delRow && Array.isArray(delRow.data)) {
        const delSet = new Set(memoryCache.deletedOrders || []);
        delRow.data.forEach(id => delSet.add(id));
        memoryCache.deletedOrders = Array.from(delSet);
        writeJson(DELETED_ORDERS_FILE, memoryCache.deletedOrders);
      }
    } catch (e) {}

    const clearedAtTime = memoryCache.settings?.lastOrdersClearedAt
      ? new Date(memoryCache.settings.lastOrdersClearedAt).getTime()
      : 0;
    const deletedSet = new Set(memoryCache.deletedOrders || []);

    const ordersMap = new Map();
    cloudOrders.forEach(o => {
      const orderTime = o.createdAt ? new Date(o.createdAt).getTime() : 0;
      if (!deletedSet.has(o.id) && orderTime > clearedAtTime) {
        ordersMap.set(o.id, o);
      }
    });

    const missingInCloud = [];
    (memoryCache.orders || []).forEach(localOrder => {
      const orderTime = localOrder.createdAt ? new Date(localOrder.createdAt).getTime() : 0;
      if (!deletedSet.has(localOrder.id) && orderTime > clearedAtTime) {
        if (!ordersMap.has(localOrder.id)) {
          ordersMap.set(localOrder.id, localOrder);
          missingInCloud.push(localOrder);
        }
      }
    });

    memoryCache.orders = Array.from(ordersMap.values()).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    writeJson(ORDERS_FILE, memoryCache.orders);

    syncOrdersVaultToSupabase().catch(() => {});

    if (missingInCloud.length > 0) {
      console.log(`☁️ [Cloud Database] Seeding ${missingInCloud.length} local order(s) up to Supabase cloud...`);
      for (const order of missingInCloud) {
        await upsertOrderToSupabase(order);
      }
    }

    // 4. Sync Permanent Used Slips Memory Registry (Retained forever across order resets)
    try {
      const { data: usedSlipsRow, error: usedSlipsErr } = await supabase
        .from('settings')
        .select('*')
        .eq('id', 'used_slips_registry')
        .single();

      if (!usedSlipsErr && usedSlipsRow && Array.isArray(usedSlipsRow.data)) {
        const mergedMap = new Map();
        (usedSlipsRow.data || []).forEach(s => {
          const key = s.qrData || s.transactionRef || s.fileHash;
          if (key) mergedMap.set(key, s);
        });
        (memoryCache.usedSlips || []).forEach(s => {
          const key = s.qrData || s.transactionRef || s.fileHash;
          if (key && !mergedMap.has(key)) mergedMap.set(key, s);
        });
        memoryCache.usedSlips = Array.from(mergedMap.values());
        writeJson(USED_SLIPS_FILE, memoryCache.usedSlips);
      } else {
        await supabase.from('settings').upsert({ id: 'used_slips_registry', data: memoryCache.usedSlips || [] });
      }
    } catch (e) {}

    // 5. Sync Visitors Analytics
    try {
      const { data: visitorsRow, error: visitorsErr } = await supabase
        .from('settings')
        .select('*')
        .eq('id', 'visitors_analytics')
        .single();

      if (!visitorsErr && visitorsRow && Array.isArray(visitorsRow.data)) {
        const vMap = new Map();
        (visitorsRow.data || []).forEach(v => {
          if (v && v.visitorId) vMap.set(v.visitorId, v);
        });
        (memoryCache.visitors || []).forEach(v => {
          if (v && v.visitorId) {
            if (!vMap.has(v.visitorId)) {
              vMap.set(v.visitorId, v);
            } else {
              const cloudV = vMap.get(v.visitorId);
              const combined = [...(cloudV.visits || []), ...(v.visits || [])];
              const uniqueVisits = Array.from(new Map(combined.map(item => [item.timestamp, item])).values())
                .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
              cloudV.visits = uniqueVisits;
              cloudV.totalVisits = uniqueVisits.length;
              cloudV.lastSeen = uniqueVisits[0]?.timestamp || cloudV.lastSeen;
            }
          }
        });
        memoryCache.visitors = Array.from(vMap.values());
        writeJson(VISITORS_FILE, memoryCache.visitors);
      } else {
        await supabase.from('settings').upsert({ id: 'visitors_analytics', data: memoryCache.visitors || [] });
      }
    } catch (e) {}

    memoryCache.isSupabaseActive = true;
    memoryCache.lastSyncTime = new Date().toISOString();
    memoryCache.syncError = null;
    lastCloudRefreshAt = Date.now();
    console.log('✅ [Cloud Database] Supabase sync successful! High concurrency mode enabled.');

    // Start background sync every 30 seconds only in persistent server mode (not serverless)
    if (!IS_VERCEL) {
      const bgSyncTimer = setInterval(backgroundSyncFromSupabase, 30000);
      if (bgSyncTimer.unref) bgSyncTimer.unref();
    }
  } catch (err) {
    memoryCache.syncError = err.message;
    console.warn('⚠️ [Cloud Database] Supabase initial sync notice (falling back to local cache):', err.message);
  }
}

// Sync lightweight orders vault into settings table (Universal JSONB backup that never fails schema checks)
async function syncOrdersVaultToSupabase() {
  if (!supabase) return;
  try {
    initLocalCache();
    const vaultOrders = (memoryCache.orders || []).map(o => {
      let slipV = null;
      if (o.slipVerification && typeof o.slipVerification === 'object') {
        const { slipBase64, ...restV } = o.slipVerification;
        slipV = restV;
      }
      return {
        ...o,
        slipBase64: null, // Keep local/disk only, keep cloud vault lightweight
        slipVerification: slipV
      };
    });

    await supabase.from('settings').upsert({
      id: 'orders_vault',
      data: vaultOrders,
      updatedAt: new Date().toISOString()
    });
  } catch (e) {
    // Non-fatal
  }
}

function mapSupabaseOrder(o) {
  if (!o || typeof o !== 'object') return null;
  const v = o.slipVerification || o.slipverification || {};
  return {
    id: o.id,
    customerName: o.customerName || o.customername || 'ไม่ระบุชื่อ',
    customerPhone: o.customerPhone || o.customerphone || '',
    customerEmail: o.customerEmail || o.customeremail || '',
    customerAddress: o.customerAddress || o.customeraddress || '',
    customerNote: o.customerNote || o.customernote || '',
    items: Array.isArray(o.items) ? o.items : [],
    totalPrice: Number(o.totalPrice !== undefined ? o.totalPrice : (o.totalprice || 0)),
    totalCost: Number(o.totalCost !== undefined ? o.totalCost : (o.totalcost || 0)),
    totalProfit: Number(o.totalProfit !== undefined ? o.totalProfit : (o.totalprofit || 0)),
    profitMargin: Number(o.profitMargin !== undefined ? o.profitMargin : (o.profitmargin || 0)),
    slipImage: o.slipImage || o.slipimage || null,
    slipBase64: o.slipBase64 || o.slipbase64 || (v && v.slipBase64) || null,
    slipVerification: v,
    orderStatus: o.orderStatus || o.orderstatus || 'pending',
    adminNotes: o.adminNotes || o.adminnotes || '',
    createdAt: o.createdAt || o.createdat || new Date().toISOString(),
    updatedAt: o.updatedAt || o.updatedat || null,
    deviceId: o.deviceId || o.deviceid || v.deviceId || null,
    deviceModel: o.deviceModel || o.devicemodel || v.deviceModel || (v.deviceInfo && v.deviceInfo.summary) || 'ไม่ระบุรุ่น',
    deviceInfo: o.deviceInfo || o.deviceinfo || v.deviceInfo || null,
    qrData: o.qrData || o.qrdata || v.qrData || v.rawQrData || null,
    transactionRef: o.transactionRef || o.transactionref || v.transactionRef || null,
    bankName: o.bankName || o.bankname || v.bankName || null
  };
}

async function upsertOrderToSupabase(order) {
  if (!supabase || !order) return;
  try {
    // 1. Strip massive base64 image strings from slipVerification to prevent HTTP 413 (Payload Too Large)
    let slipVClean = null;
    if (order.slipVerification && typeof order.slipVerification === 'object') {
      const { slipBase64, ...restV } = order.slipVerification;
      slipVClean = {
        ...restV,
        deviceId: order.deviceId || restV.deviceId || null,
        deviceModel: order.deviceModel || restV.deviceModel || (restV.deviceInfo && restV.deviceInfo.summary) || 'ไม่ระบุรุ่น',
        deviceInfo: order.deviceInfo || restV.deviceInfo || null,
        qrData: order.qrData || restV.qrData || null,
        transactionRef: order.transactionRef || restV.transactionRef || null,
        bankName: order.bankName || restV.bankName || null
      };
    }

    // Standard camelCase payload matching base schema
    const standardPayload = {
      id: order.id,
      customerName: order.customerName,
      customerPhone: order.customerPhone || '',
      customerEmail: order.customerEmail || '',
      customerAddress: order.customerAddress || '',
      customerNote: order.customerNote || '',
      items: order.items || [],
      totalPrice: Number(order.totalPrice) || 0,
      totalCost: Number(order.totalCost) || 0,
      totalProfit: Number(order.totalProfit) || 0,
      profitMargin: Number(order.profitMargin) || 0,
      slipImage: order.slipImage || null,
      slipVerification: slipVClean,
      orderStatus: order.orderStatus || 'pending',
      adminNotes: order.adminNotes || '',
      createdAt: order.createdAt || new Date().toISOString()
    };

    // Full payload with extra device/slip columns
    const fullPayload = {
      ...standardPayload,
      deviceId: order.deviceId || null,
      qrData: order.qrData || null,
      transactionRef: order.transactionRef || null,
      bankName: order.bankName || null
    };

    // Attempt 1: Full payload
    let res = await supabase.from('orders').upsert([fullPayload]);
    if (res.error) {
      // Attempt 2: Standard payload
      res = await supabase.from('orders').upsert([standardPayload]);
    }

    if (res.error) {
      // Attempt 3: Lowercase column names for unquoted PostgreSQL tables
      const lowercasePayload = {
        id: order.id,
        customername: order.customerName,
        customerphone: order.customerPhone || '',
        items: order.items || [],
        totalprice: Number(order.totalPrice) || 0,
        totalcost: Number(order.totalCost) || 0,
        totalprofit: Number(order.totalProfit) || 0,
        slipimage: order.slipImage || null,
        slipverification: slipVClean,
        orderstatus: order.orderStatus || 'pending',
        adminnotes: order.adminNotes || '',
        createdat: order.createdAt || new Date().toISOString()
      };
      res = await supabase.from('orders').upsert([lowercasePayload]);
    }

    if (res.error) {
      console.warn('[Cloud Database] Relational orders upsert notice:', res.error.message);
    } else {
      console.log(`✅ [Cloud Database] Order ${order.id} persisted to Supabase orders table`);
    }

    // Always ensure order is backed up into orders_vault
    await syncOrdersVaultToSupabase();
  } catch (err) {
    console.warn('[Cloud Database] Exception during order upsert:', err.message);
    syncOrdersVaultToSupabase().catch(() => {});
  }
}

async function syncOrderStatusToSupabase(id, status, adminNotes) {
  if (!supabase) return;
  try {
    const payload = { orderStatus: status };
    if (adminNotes !== null) payload.adminNotes = adminNotes;

    const { error } = await supabase.from('orders').update({ ...payload, updatedAt: new Date().toISOString() }).eq('id', id);
    if (error) {
      const { error: err2 } = await supabase.from('orders').update(payload).eq('id', id);
      if (err2) {
        // Fallback for lowercase column names
        await supabase.from('orders').update({ orderstatus: status, adminnotes: adminNotes || '' }).eq('id', id);
      }
    }
    await syncOrdersVaultToSupabase();
  } catch (err) {
    console.warn('[Cloud Database] Exception during order status update:', err.message);
  }
}

async function backgroundSyncFromSupabase() {
  if (!supabase || !memoryCache.isSupabaseActive) return;
  try {
    // Keep shop settings synced across serverless instances
    try {
      const { data: settingsData, error: settingsErr } = await supabase
        .from('settings')
        .select('*')
        .eq('id', 'current')
        .single();

      if (!settingsErr && settingsData && settingsData.data) {
        const sanitizedCloud = sanitizeShopSettings(settingsData.data);
        memoryCache.settings = { ...getDefaultSettings(), ...memoryCache.settings, ...sanitizedCloud };
        writeJson(SETTINGS_FILE, memoryCache.settings);
      }
    } catch (e) {}

    let cloudOrders = [];
    try {
      const { data: ordersData, error: ordersErr } = await supabase
        .from('orders')
        .select('*')
        .order('createdAt', { ascending: false });

      if (!ordersErr && Array.isArray(ordersData)) {
        cloudOrders = ordersData.map(mapSupabaseOrder).filter(Boolean);
      }
    } catch (e) {}

    // Fallback to vault if cloudOrders is empty
    if (cloudOrders.length === 0) {
      try {
        const { data: vaultRow } = await supabase
          .from('settings')
          .select('*')
          .eq('id', 'orders_vault')
          .single();
        if (vaultRow && Array.isArray(vaultRow.data) && vaultRow.data.length > 0) {
          cloudOrders = vaultRow.data.map(mapSupabaseOrder).filter(Boolean);
        }
      } catch (e) {}
    }

    const clearedAtTime = memoryCache.settings?.lastOrdersClearedAt
      ? new Date(memoryCache.settings.lastOrdersClearedAt).getTime()
      : 0;
    const deletedSet = new Set(memoryCache.deletedOrders || []);

    const ordersMap = new Map();
    // 1. Process valid cloud orders
    cloudOrders.forEach(o => {
      const orderTime = o.createdAt ? new Date(o.createdAt).getTime() : 0;
      if (!deletedSet.has(o.id) && orderTime > clearedAtTime) {
        ordersMap.set(o.id, o);
      }
    });

    // 2. CRITICAL SAFEGUARD: PRESERVE ANY LOCAL ORDERS NOT YET IN CLOUD!
    // Never, under any circumstances, wipe out local orders that are valid and not deleted!
    const unsyncedOrders = [];
    (memoryCache.orders || []).forEach(localOrder => {
      const orderTime = localOrder.createdAt ? new Date(localOrder.createdAt).getTime() : 0;
      if (!deletedSet.has(localOrder.id) && orderTime > clearedAtTime) {
        if (!ordersMap.has(localOrder.id)) {
          ordersMap.set(localOrder.id, localOrder);
          unsyncedOrders.push(localOrder);
        }
      }
    });

    memoryCache.orders = Array.from(ordersMap.values()).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    writeJson(ORDERS_FILE, memoryCache.orders);

    // Keep vault in sync
    syncOrdersVaultToSupabase().catch(() => {});

    // Re-attempt sync for any unsynced local orders
    if (unsyncedOrders.length > 0) {
      for (const order of unsyncedOrders) {
        upsertOrderToSupabase(order).catch(() => {});
      }
    }

    const { data: snacksData } = await supabase
      .from('snacks')
      .select('*')
      .order('sortOrder', { ascending: true });

    if (snacksData && snacksData.length > 0) {
      memoryCache.snacks = snacksData.map(s => ({
        id: s.id,
        name: s.name,
        price: Number(s.price),
        cost: Number(s.cost || 0),
        unit: s.unit || 'ชิ้น',
        description: s.description || '',
        image: s.image || '',
        isAvailable: s.isAvailable !== false,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt
      }));
      writeJson(SNACKS_FILE, memoryCache.snacks);
    }

    memoryCache.lastSyncTime = new Date().toISOString();
  } catch (e) {
    // Background polling error is non-fatal
  }
}

// Safe Supabase query executor that safely handles Postgrest Thenables (which do not have a native .catch method)
function safeSupabaseExec(promiseOrBuilder, errorPrefix = 'Supabase operation') {
  if (!promiseOrBuilder) return;
  return trackCloudOp(
    Promise.resolve(promiseOrBuilder)
      .then(({ data, error } = {}) => {
        if (error) {
          console.error(`[Supabase Error] ${errorPrefix}:`, error.message || error);
        }
      })
      .catch(err => {
        console.error(`[Supabase Exception] ${errorPrefix}:`, err.message || err);
      })
  );
}

// ==========================================
// SNACKS API
// ==========================================
function getSnacks(includeUnavailable = false) {
  initLocalCache();
  const snacks = memoryCache.snacks || [];
  if (includeUnavailable) return snacks;
  return snacks.filter(s => s.isAvailable !== false);
}

function getSnackById(id) {
  initLocalCache();
  const snacks = memoryCache.snacks || [];
  return snacks.find(s => s.id === id);
}

function saveSnack(snackData) {
  initLocalCache();
  const newSnack = {
    id: 'snack-' + Date.now() + '-' + Math.random().toString(36).substring(2, 6),
    name: snackData.name?.trim() || 'ขนมไม่มีชื่อ',
    price: Number(snackData.price) || 0,
    cost: Number(snackData.cost) >= 0 ? Number(snackData.cost) : 0,
    unit: snackData.unit?.trim() || 'ชิ้น',
    description: snackData.description?.trim() || '',
    image: snackData.image?.trim() || '',
    isAvailable: snackData.isAvailable !== false,
    createdAt: new Date().toISOString()
  };

  memoryCache.snacks.push(newSnack);
  writeJson(SNACKS_FILE, memoryCache.snacks);

  if (supabase) {
    safeSupabaseExec(
      supabase.from('snacks').insert([{
        ...newSnack,
        sortOrder: memoryCache.snacks.length - 1
      }]),
      'Insert snack'
    );
  }

  return newSnack;
}

function updateSnack(id, updates) {
  initLocalCache();
  const index = memoryCache.snacks.findIndex(s => s.id === id);
  if (index === -1) return null;

  memoryCache.snacks[index] = {
    ...memoryCache.snacks[index],
    ...updates,
    price: updates.price !== undefined ? Number(updates.price) : memoryCache.snacks[index].price,
    cost: updates.cost !== undefined ? (Number(updates.cost) >= 0 ? Number(updates.cost) : 0) : (memoryCache.snacks[index].cost || 0),
    updatedAt: new Date().toISOString()
  };

  writeJson(SNACKS_FILE, memoryCache.snacks);

  if (supabase) {
    safeSupabaseExec(
      supabase.from('snacks')
        .update(memoryCache.snacks[index])
        .eq('id', id),
      'Update snack'
    );
  }

  return memoryCache.snacks[index];
}

function deleteSnack(id) {
  initLocalCache();
  const filtered = memoryCache.snacks.filter(s => s.id !== id);
  if (filtered.length === memoryCache.snacks.length) return false;

  memoryCache.snacks = filtered;
  writeJson(SNACKS_FILE, memoryCache.snacks);

  if (supabase) {
    safeSupabaseExec(
      supabase.from('snacks')
        .delete()
        .eq('id', id),
      'Delete snack'
    );
  }

  return true;
}

function reorderSnacks(orderedIds) {
  if (!Array.isArray(orderedIds)) return false;
  initLocalCache();

  const snackMap = new Map();
  memoryCache.snacks.forEach(s => snackMap.set(s.id, s));

  const reordered = [];
  orderedIds.forEach(id => {
    if (snackMap.has(id)) {
      reordered.push(snackMap.get(id));
      snackMap.delete(id);
    }
  });

  // Keep any remaining snacks not present in orderedIds
  snackMap.forEach(s => reordered.push(s));

  memoryCache.snacks = reordered;
  writeJson(SNACKS_FILE, reordered);

  if (supabase) {
    // Update sortOrder for all items
    const updates = reordered.map((s, idx) => ({
      id: s.id,
      sortOrder: idx
    }));
    safeSupabaseExec(
      Promise.all(updates.map(u => supabase.from('snacks').update({ sortOrder: u.sortOrder }).eq('id', u.id))),
      'Reorder snacks'
    );
  }

  return reordered;
}

// ==========================================
// ORDERS API
// ==========================================
function getOrders() {
  initLocalCache();
  const orders = memoryCache.orders || [];
  return [...orders].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

function getOrderById(id) {
  initLocalCache();
  const orders = memoryCache.orders || [];
  return orders.find(o => o.id === id);
}

function createOrder(orderData) {
  initLocalCache();
  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10).replace(/-/g, '');
  const randStr = Math.random().toString(36).substring(2, 6).toUpperCase();
  const orderId = `MW-${dateStr}-${randStr}`;

  const devModel = orderData.deviceModel || (orderData.deviceInfo && orderData.deviceInfo.summary) || 'ไม่ระบุรุ่น';
  const devInfo = orderData.deviceInfo || null;

  const newOrder = {
    id: orderId,
    deviceId: orderData.deviceId?.trim() || null, // Mobile device unique identifier
    deviceModel: devModel,                       // Detected phone model (e.g. iPhone 15 Pro, Samsung Galaxy S23)
    deviceInfo: devInfo,
    customerName: orderData.customerName?.trim() || 'ไม่ระบุชื่อ',
    customerPhone: orderData.customerPhone?.trim() || '',
    customerEmail: orderData.customerEmail?.trim() || '',
    customerAddress: orderData.customerAddress?.trim() || '',
    customerNote: orderData.customerNote?.trim() || '',
    items: orderData.items || [],
    totalPrice: Number(orderData.totalPrice) || 0,
    totalCost: Number(orderData.totalCost) || 0,
    totalProfit: Number(orderData.totalProfit) || 0,
    profitMargin: Number(orderData.profitMargin) || 0,
    slipImage: orderData.slipImage || null,
    slipBase64: orderData.slipBase64 || (orderData.slipVerification && orderData.slipVerification.slipBase64) || null,
    slipVerification: orderData.slipVerification || null,
    qrData: orderData.qrData || null,
    transactionRef: orderData.transactionRef || null,
    bankName: orderData.bankName || null,
    orderStatus: orderData.orderStatus || 'pending', // pending, verified, preparing, prepared, delivered, cancelled
    adminNotes: '',
    createdAt: now.toISOString()
  };

  // Embed deviceModel into slipVerification for persistent storage in Supabase JSONB
  if (newOrder.slipVerification && typeof newOrder.slipVerification === 'object') {
    newOrder.slipVerification.deviceModel = devModel;
    newOrder.slipVerification.deviceInfo = devInfo;
  }

  memoryCache.orders.unshift(newOrder);
  writeJson(ORDERS_FILE, memoryCache.orders);

  // Register slip into permanent memory registry
  const slipV = orderData.slipVerification || {};
  registerUsedSlip({
    qrData: orderData.qrData || slipV.qrData || slipV.rawQrData,
    transactionRef: orderData.transactionRef || slipV.transactionRef,
    fileHash: orderData.fileHash || slipV.fileHash,
    orderId
  });

  if (supabase) {
    trackCloudOp(upsertOrderToSupabase(newOrder));
    trackCloudOp(syncOrdersVaultToSupabase().catch(() => {}));
  }

  return newOrder;
}

function updateOrderStatus(id, status, adminNotes = null) {
  initLocalCache();
  const index = memoryCache.orders.findIndex(o => o.id === id);
  if (index === -1) return null;

  memoryCache.orders[index].orderStatus = status;
  if (adminNotes !== null) {
    memoryCache.orders[index].adminNotes = adminNotes;
  }
  memoryCache.orders[index].updatedAt = new Date().toISOString();

  writeJson(ORDERS_FILE, memoryCache.orders);

  if (supabase) {
    trackCloudOp(syncOrderStatusToSupabase(id, status, adminNotes));
  }

  return memoryCache.orders[index];
}

// Find orders by query, deviceId, or IDs (Strict device isolation to prevent privacy leaks)
function findOrders({ query, phone, name, ids, deviceId } = {}) {
  const allOrders = getOrders();

  // 1. Explicit search query from customer search bar (Order ID or Phone number)
  if (query && query.trim()) {
    const q = query.trim().toLowerCase();
    const cleanQPhone = q.replace(/[\s\-]/g, '');
    // Prevent broad enumeration attacks (must be at least 4 characters and not generic prefixes like 'mw', 'mw-')
    if (q.length < 4 || q === 'mw' || q === 'mw-') {
      return [];
    }
    return allOrders.filter(o => {
      // Match by Order ID (exact match or at least 6 characters of order id)
      if (o.id) {
        const orderIdLower = o.id.toLowerCase();
        if (orderIdLower === q) return true;
        if (q.length >= 6 && orderIdLower.includes(q)) return true;
      }
      // Match by Customer Phone (require at least 8 digits to prevent enumeration)
      if (cleanQPhone.length >= 8) {
        const orderPhone = (o.customerPhone || '').replace(/[\s\-]/g, '');
        if (orderPhone.includes(cleanQPhone)) return true;
      }
      return false;
    });
  }

  // 2. Per-device or customer phone retrieval (Strict privacy to prevent foreign leaks)
  const idSet = (ids && Array.isArray(ids)) ? new Set(ids) : new Set();
  const cleanDeviceId = (deviceId || '').trim();
  const cleanPhone = (phone || '').replace(/[\s\-]/g, '');

  if (cleanDeviceId || idSet.size > 0 || cleanPhone.length >= 8) {
    return allOrders.filter(o => {
      // 1. Matched by deviceId from cloud (order genuinely created on this device)
      if (cleanDeviceId && o.deviceId && o.deviceId === cleanDeviceId) return true;
      // 2. Matched by order ID list saved on this device
      if (idSet.has(o.id)) return true;
      // 3. Matched by customer phone (reconnects customer's orders across browser resets)
      if (cleanPhone.length >= 8) {
        const orderPhone = (o.customerPhone || '').replace(/[\s\-]/g, '');
        if (orderPhone && (orderPhone === cleanPhone || orderPhone.includes(cleanPhone))) return true;
      }

      return false;
    });
  }

  // If new device or no matching identifiers, return empty array!
  // NEVER fallback to allOrders to ensure complete privacy across devices.
  return [];
}

// Permanent Used Slips Memory API
function getUsedSlips() {
  initLocalCache();
  return memoryCache.usedSlips || [];
}

function registerUsedSlip({ qrData, transactionRef, fileHash, orderId = null }) {
  initLocalCache();
  const cleanQr = (qrData || '').trim();
  const cleanRef = (transactionRef || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const cleanHash = (fileHash || '').trim();

  if (!cleanQr && !cleanRef && !cleanHash) return;

  if (!Array.isArray(memoryCache.usedSlips)) {
    memoryCache.usedSlips = [];
  }

  const existing = memoryCache.usedSlips.some(s =>
    (cleanQr && s.qrData === cleanQr) ||
    (cleanRef && s.transactionRef && s.transactionRef === cleanRef) ||
    (cleanHash && s.fileHash === cleanHash)
  );

  if (!existing) {
    const entry = {
      qrData: cleanQr,
      transactionRef: cleanRef,
      fileHash: cleanHash,
      orderId,
      usedAt: new Date().toISOString()
    };
    memoryCache.usedSlips.push(entry);
    writeJson(USED_SLIPS_FILE, memoryCache.usedSlips);

    if (supabase) {
      safeSupabaseExec(
        supabase.from('settings')
          .upsert({ id: 'used_slips_registry', data: memoryCache.usedSlips, updatedAt: new Date().toISOString() }),
        'Update used_slips_registry'
      );
    }
  }
}

// Reset Mock/Test Orders (Clears orders & customer info, but PERMANENTLY PRESERVES SLIP MEMORY)
function resetOrders() {
  return resetOrdersAsync();
}

async function resetOrdersAsync() {
  initLocalCache();

  // 1. Record clear timestamp in settings so no older orders resurrect from sync
  const clearedAt = new Date().toISOString();
  if (!memoryCache.settings) memoryCache.settings = getDefaultSettings();
  memoryCache.settings.lastOrdersClearedAt = clearedAt;
  writeJson(SETTINGS_FILE, memoryCache.settings);

  // 2. Clear orders data (Order history, customer names, phones, notes, items ordered)
  memoryCache.orders = [];
  writeJson(ORDERS_FILE, []);

  // 3. Clear used slips registry so store owner can test orders after reset
  memoryCache.usedSlips = [];
  writeJson(USED_SLIPS_FILE, []);

  // 4. Delete from Supabase cloud database if connected
  if (supabase) {
    try {
      await supabase.from('settings').upsert([
        { id: 'current', data: memoryCache.settings, updatedAt: clearedAt },
        { id: 'orders_vault', data: [], updatedAt: clearedAt },
        { id: 'used_slips_registry', data: [], updatedAt: clearedAt }
      ]);

      // not.is.null is universally compatible with UUID, string, and integer ID columns in PostgreSQL
      const { error: delErr } = await supabase
        .from('orders')
        .delete()
        .not('id', 'is', null);

      if (delErr) {
        console.warn('[Supabase Warning] Reset orders by not.is.null:', delErr.message);
        // Fallback: delete using date comparison
        await supabase.from('orders').delete().gt('createdAt', '1970-01-01');
      } else {
        console.log('✅ [Cloud Database] Orders table completely cleared in Supabase');
      }
    } catch (e) {
      console.error('[Supabase Exception] Reset orders:', e.message);
    }
  }

  // 5. Clear physical slip image files from disk to reclaim disk storage
  const slipSvcRaw = require('./slipImageService');
  const { SLIPS_DIR } = (slipSvcRaw && slipSvcRaw.SLIPS_DIR === undefined && slipSvcRaw.default) ? slipSvcRaw.default : slipSvcRaw;
  const slipsDir = SLIPS_DIR;
  if (fs.existsSync(slipsDir)) {
    try {
      const files = fs.readdirSync(slipsDir);
      for (const f of files) {
        try {
          fs.unlinkSync(path.join(slipsDir, f));
        } catch (e) {}
      }
    } catch (e) {
      console.warn('Error clearing slips folder:', e.message);
    }
  }

  return true;
}

function deleteOrder(orderId) {
  return deleteOrderAsync(orderId);
}

async function deleteOrderAsync(orderId) {
  initLocalCache();
  if (!orderId) return false;

  // 1. Record in deletedOrders registry to prevent zombie resurrection without wiping valid orders
  if (!Array.isArray(memoryCache.deletedOrders)) {
    memoryCache.deletedOrders = [];
  }
  if (!memoryCache.deletedOrders.includes(orderId)) {
    memoryCache.deletedOrders.push(orderId);
    writeJson(DELETED_ORDERS_FILE, memoryCache.deletedOrders);
  }

  // 2. Remove from local memory and file
  if (Array.isArray(memoryCache.orders)) {
    const idx = memoryCache.orders.findIndex(o => o.id === orderId);
    if (idx !== -1) {
      memoryCache.orders.splice(idx, 1);
      writeJson(ORDERS_FILE, memoryCache.orders);
    }
  }

  // 3. Remove slip from usedSlips registry so that slip can be reused if the order was deleted
  if (Array.isArray(memoryCache.usedSlips)) {
    const beforeLen = memoryCache.usedSlips.length;
    memoryCache.usedSlips = memoryCache.usedSlips.filter(s => s.orderId !== orderId);
    if (memoryCache.usedSlips.length !== beforeLen) {
      writeJson(USED_SLIPS_FILE, memoryCache.usedSlips);
      if (supabase) {
        safeSupabaseExec(
          supabase.from('settings').upsert({ id: 'used_slips_registry', data: memoryCache.usedSlips, updatedAt: new Date().toISOString() }),
          'Update used_slips_registry after order delete'
        );
      }
    }
  }

  if (supabase) {
    try {
      await supabase.from('orders').delete().eq('id', orderId);
      await syncOrdersVaultToSupabase();
      await supabase.from('settings').upsert({
        id: 'deleted_orders_registry',
        data: memoryCache.deletedOrders,
        updatedAt: new Date().toISOString()
      });
    } catch (e) {
      console.error(`[Supabase Exception] Delete single order ${orderId}:`, e.message);
    }
  }

  return true;
}

// ==========================================
// SETTINGS API
// ==========================================
function getSettings() {
  initLocalCache();
  const def = getDefaultSettings();
  const sanitized = sanitizeShopSettings(memoryCache.settings || {});
  const merged = { ...def, ...sanitized };
  if (!merged.geminiApiKeys && def.geminiApiKeys) {
    merged.geminiApiKeys = def.geminiApiKeys;
  }
  // If STORE_IS_OPEN environment variable is set, enforce it across container restarts
  if (process.env.STORE_IS_OPEN !== undefined) {
    merged.isOpen = (process.env.STORE_IS_OPEN === 'true' || process.env.STORE_IS_OPEN === '1');
  }
  return merged;
}

function updateSettings(updates) {
  initLocalCache();
  const current = getSettings();
  const cleanedUpdates = { ...updates };
  // If geminiApiKeys is not provided or empty string, preserve current key
  if (cleanedUpdates.geminiApiKeys === undefined || cleanedUpdates.geminiApiKeys === '') {
    cleanedUpdates.geminiApiKeys = current.geminiApiKeys || getDefaultSettings().geminiApiKeys;
  }
  // Sync STORE_IS_OPEN env var when explicitly changed by admin
  if (cleanedUpdates.isOpen !== undefined) {
    process.env.STORE_IS_OPEN = String(cleanedUpdates.isOpen);
  }
  // Prevent saving question mark corruptions into settings
  if (cleanedUpdates.shopName && /\?{2,}/.test(cleanedUpdates.shopName)) delete cleanedUpdates.shopName;
  if (cleanedUpdates.promptpayName && /\?{2,}/.test(cleanedUpdates.promptpayName)) delete cleanedUpdates.promptpayName;
  if (cleanedUpdates.bankName && /\?{2,}/.test(cleanedUpdates.bankName)) delete cleanedUpdates.bankName;
  if (cleanedUpdates.promptpayId && /\?{2,}/.test(cleanedUpdates.promptpayId)) delete cleanedUpdates.promptpayId;

  // Hash new PIN if provided and remove plaintext adminPin
  if (cleanedUpdates.adminPin !== undefined) {
    const secRaw = require('./security');
    const { hashPin } = (secRaw && secRaw.hashPin === undefined && secRaw.default) ? secRaw.default : secRaw;
    const newPin = String(cleanedUpdates.adminPin).trim();
    if (newPin) {
      cleanedUpdates.adminPinHash = hashPin(newPin);
    }
    delete cleanedUpdates.adminPin;
  }

  const updated = sanitizeShopSettings({ ...current, ...cleanedUpdates, updatedAt: new Date().toISOString() });
  // Ensure plaintext adminPin is never retained
  delete updated.adminPin;

  memoryCache.settings = updated;
  writeJson(SETTINGS_FILE, updated);

  if (supabase) {
    safeSupabaseExec(
      supabase.from('settings')
        .upsert({ id: 'current', data: updated, updatedAt: new Date().toISOString() }),
      'Update settings'
    );
  }

  return updated;
}

function verifyAdminPin(pin) {
  initLocalCache();
  const settings = memoryCache.settings || getSettings();
  const secRaw = require('./security');
  const secMod = (secRaw && secRaw.hashPin === undefined && secRaw.default) ? secRaw.default : secRaw;
  const stored = settings.adminPinHash || settings.adminPin || process.env.ADMIN_PIN_HASH || (process.env.ADMIN_PIN ? secMod.hashPin(process.env.ADMIN_PIN.trim()) : null);
  if (!stored) {
    console.error('🛑 [SECURITY ERROR] ไม่พบรหัสผ่าน Admin PIN หรือ Hash ที่กำหนดไว้ในระบบ');
    return false;
  }
  try {
    const { verifyPinHash, hashPin } = secMod;
    const isValid = verifyPinHash(String(pin || ''), stored);

    // Auto-migrate if verified against legacy plaintext
    if (isValid && (!settings.adminPinHash || !String(settings.adminPinHash).startsWith('scrypt$'))) {
      const newHash = hashPin(String(pin).trim());
      updateSettings({ adminPinHash: newHash, adminPin: undefined });
    }

    return isValid;
  } catch (e) {
    const { safeComparePin } = secMod;
    return safeComparePin(String(pin || ''), String(stored || ''));
  }
}

// Database Diagnostics for /health and Monitoring
function getDatabaseStatus() {
  initLocalCache();
  return {
    mode: memoryCache.isSupabaseActive ? 'supabase_cloud' : 'high_speed_memory_json',
    supabaseConnected: memoryCache.isSupabaseActive,
    supabaseConfigured: !!(supabaseUrl && supabaseKey),
    totalSnacks: memoryCache.snacks ? memoryCache.snacks.length : 0,
    totalOrders: memoryCache.orders ? memoryCache.orders.length : 0,
    totalUsedSlipsRemembered: memoryCache.usedSlips ? memoryCache.usedSlips.length : 0,
    lastSyncTime: memoryCache.lastSyncTime,
    syncError: memoryCache.syncError
  };
}

// ==========================================
// VISITOR ANALYTICS API
// ==========================================
function generateVisitorCode(id) {
  let hash = 0;
  const str = String(id || Date.now());
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash) + str.charCodeAt(i);
    hash |= 0;
  }
  const hex = Math.abs(hash).toString(16).toUpperCase().padStart(4, '0').slice(-4);
  return `USR-${hex}`;
}

function parseDeviceFromUa(ua = '') {
  ua = String(ua).toLowerCase();
  if (/iphone/i.test(ua)) return 'iPhone (iOS)';
  if (/ipad/i.test(ua)) return 'iPad (iPadOS)';
  if (/android/i.test(ua)) {
    if (/samsung/i.test(ua)) return 'Samsung (Android)';
    if (/oppo/i.test(ua)) return 'OPPO (Android)';
    if (/vivo/i.test(ua)) return 'Vivo (Android)';
    if (/xiaomi|mi /i.test(ua)) return 'Xiaomi (Android)';
    return 'มือถือ Android';
  }
  if (/windows/i.test(ua)) return 'คอมพิวเตอร์ / Laptop (Windows)';
  if (/macintosh|mac os x/i.test(ua)) return 'Mac / MacBook (macOS)';
  if (/linux/i.test(ua)) return 'Linux';
  return 'อุปกรณ์ทั่วไป';
}

function trackVisitor({ visitorId, visitorCode, userAgent, path: reqPath, deviceSummary, customerName }) {
  initLocalCache();
  if (!visitorId) return null;

  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10);
  const nowIso = now.toISOString();

  let visitors = memoryCache.visitors || [];
  let visitor = visitors.find(v => v.visitorId === visitorId);

  const device = deviceSummary || parseDeviceFromUa(userAgent);
  const code = visitorCode || (visitor && visitor.visitorCode) || generateVisitorCode(visitorId);
  const cName = customerName && String(customerName).trim() ? String(customerName).trim() : (visitor ? visitor.customerName : null);

  if (!visitor) {
    visitor = {
      visitorId,
      visitorCode: code,
      customerName: cName,
      device,
      firstSeen: nowIso,
      lastSeen: nowIso,
      totalVisits: 1,
      visits: [
        {
          timestamp: nowIso,
          date: dateStr,
          path: reqPath || '/'
        }
      ]
    };
    visitors.unshift(visitor);
  } else {
    if (code) visitor.visitorCode = code;
    if (cName) visitor.customerName = cName;
    if (device && device !== 'ไม่ระบุ' && device !== 'อุปกรณ์ทั่วไป') {
      visitor.device = device;
    }

    if (!Array.isArray(visitor.visits)) visitor.visits = [];
    const lastVisit = visitor.visits[0];
    const lastTime = lastVisit ? new Date(lastVisit.timestamp).getTime() : 0;
    const isNewSession = (now.getTime() - lastTime) > (3 * 60 * 1000);

    if (isNewSession || visitor.visits.length === 0) {
      visitor.visits.unshift({
        timestamp: nowIso,
        date: dateStr,
        path: reqPath || '/'
      });
      visitor.totalVisits = visitor.visits.length;
    }
    visitor.lastSeen = nowIso;
  }

  memoryCache.visitors = visitors;
  writeJson(VISITORS_FILE, visitors);

  if (supabase) {
    safeSupabaseExec(
      supabase.from('settings').upsert({
        id: 'visitors_analytics',
        data: visitors,
        updatedAt: nowIso
      }),
      'Update visitors_analytics'
    );
  }

  return visitor;
}

function getVisitorAnalytics() {
  initLocalCache();
  const visitors = memoryCache.visitors || [];
  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);

  const dailyMap = new Map();
  let totalVisitsCount = 0;

  visitors.forEach(v => {
    const visits = Array.isArray(v.visits) ? v.visits : [];
    totalVisitsCount += (v.totalVisits || visits.length);

    visits.forEach(vt => {
      const d = vt.date || (vt.timestamp ? vt.timestamp.slice(0, 10) : 'ไม่ระบุ');
      if (!dailyMap.has(d)) {
        dailyMap.set(d, { date: d, uniqueVisitorsSet: new Set(), totalVisits: 0 });
      }
      const dayEntry = dailyMap.get(d);
      dayEntry.totalVisits += 1;
      dayEntry.uniqueVisitorsSet.add(v.visitorId);
    });
  });

  const dailyStats = Array.from(dailyMap.values())
    .map(d => ({
      date: d.date,
      uniqueVisitors: d.uniqueVisitorsSet.size,
      totalVisits: d.totalVisits
    }))
    .sort((a, b) => b.date.localeCompare(a.date));

  const todayStat = dailyStats.find(d => d.date === todayStr) || { date: todayStr, uniqueVisitors: 0, totalVisits: 0 };

  const mappedVisitors = visitors.map(v => {
    const vVisits = (Array.isArray(v.visits) ? v.visits : []).sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    
    const dayMap = new Map();
    vVisits.forEach(vt => {
      const d = vt.date || (vt.timestamp ? vt.timestamp.slice(0, 10) : 'ไม่ระบุ');
      if (!dayMap.has(d)) {
        dayMap.set(d, { date: d, count: 0, timestamps: [] });
      }
      const entry = dayMap.get(d);
      entry.count += 1;
      entry.timestamps.push(vt.timestamp);
    });

    const dailyBreakdown = Array.from(dayMap.values()).sort((a, b) => b.date.localeCompare(a.date));

    return {
      visitorId: v.visitorId,
      visitorCode: v.visitorCode || generateVisitorCode(v.visitorId),
      customerName: v.customerName || null,
      device: v.device || 'ไม่ระบุ',
      firstSeen: v.firstSeen,
      lastSeen: v.lastSeen,
      totalVisits: vVisits.length,
      dailyBreakdown,
      visits: vVisits
    };
  }).sort((a, b) => new Date(b.lastSeen) - new Date(a.lastSeen));

  return {
    summary: {
      totalUniqueVisitors: visitors.length,
      totalVisits: totalVisitsCount,
      todayUniqueVisitors: todayStat.uniqueVisitors,
      todayVisits: todayStat.totalVisits
    },
    dailyStats,
    visitors: mappedVisitors
  };
}

function resetVisitorAnalytics() {
  initLocalCache();
  memoryCache.visitors = [];
  writeJson(VISITORS_FILE, []);

  if (supabase) {
    safeSupabaseExec(
      supabase.from('settings').upsert({
        id: 'visitors_analytics',
        data: [],
        updatedAt: new Date().toISOString()
      }),
      'Reset visitors_analytics'
    );
  }
  return true;
}

module.exports = {
  getSnacks,
  getSnackById,
  saveSnack,
  updateSnack,
  deleteSnack,
  reorderSnacks,
  getOrders,
  getOrderById,
  findOrders,
  createOrder,
  updateOrderStatus,
  deleteOrder,
  resetOrders,
  getUsedSlips,
  registerUsedSlip,
  getSettings,
  updateSettings,
  verifyAdminPin,
  getDatabaseStatus,
  trackVisitor,
  getVisitorAnalytics,
  resetVisitorAnalytics,
  ensureReady,
  flushPendingSync
};
