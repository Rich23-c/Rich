// Bulletproof SweetAlert2 Fallback (Prevents silent crash if CDN fails on mobile networks)
if (typeof window.Swal === 'undefined') {
  window.Swal = {
    fire: function(opts) {
      const text = (typeof opts === 'string') ? opts : ((opts.title ? opts.title + '\n' : '') + (opts.text || opts.html || ''));
      if (opts && opts.showCancelButton) {
        const ok = window.confirm(text.replace(/<[^>]+>/g, ''));
        return Promise.resolve({ isConfirmed: ok, isDismissed: !ok });
      } else {
        if (text) window.alert(text.replace(/<[^>]+>/g, ''));
        return Promise.resolve({ isConfirmed: true });
      }
    },
    close: function() {},
    showLoading: function() {}
  };
}

// State
let allSnacks = [];
let selectedItems = {}; // { snackId: { id, name, price, unit, quantity, image } }
let shopSettings = {};
let currentSlipFile = null;
let currentSlipVerification = null;
let uploadedSlipUrl = null;
let qrDebounceTimeout = null;

// Storage keys
const LOCAL_STORAGE_ORDERS_KEY = 'snack_maew_my_orders';
const LOCAL_STORAGE_SUBMITTED_KEY = 'snack_maew_submitted_on_this_device';
const LOCAL_STORAGE_CART_KEY = 'snack_maew_cart';
const LOCAL_STORAGE_CACHE_KEY = 'snack_maew_orders_cache';

// Security: Robust XSS Sanitizer for rendering dynamic customer content
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Comprehensive Tablet / iPad Detector (handles iPadOS desktop mode, touch screen, and screen resolution)
function isIPadOrTablet() {
  const ua = navigator.userAgent || '';
  const platform = navigator.platform || '';
  const maxTouch = navigator.maxTouchPoints || 0;
  if (/iPad/i.test(ua)) return true;
  if ((/Macintosh/i.test(ua) || platform === 'MacIntel') && maxTouch > 1) return true;
  if (window.screen && Math.min(window.screen.width, window.screen.height) >= 600 && maxTouch > 0) return true;
  if (/Tablet|Android(?!.*Mobile)/i.test(ua)) return true;
  return false;
}

// Immediate purge for iPad/tablets that never actually submitted an order on this device
(function purgeUnintendedTabletCache() {
  try {
    if (isIPadOrTablet() && !localStorage.getItem(LOCAL_STORAGE_SUBMITTED_KEY)) {
      localStorage.removeItem('snack_maew_customer_name');
      localStorage.removeItem('snack_maew_customer_phone');
      localStorage.removeItem(LOCAL_STORAGE_ORDERS_KEY);
    }
  } catch (e) {}
})();

// Detect mobile phone model and browser environment
function detectDeviceDetails() {
  const ua = navigator.userAgent || '';
  const platform = navigator.platform || '';
  const maxTouch = navigator.maxTouchPoints || 0;
  const w = window.screen ? window.screen.width : 0;
  const h = window.screen ? window.screen.height : 0;
  const ratio = window.devicePixelRatio || 1;
  const screenRes = `${w}×${h}`;

  let deviceType = 'desktop';
  let model = 'ไม่ระบุรุ่น';
  let os = 'Unknown OS';
  let inApp = '';

  if (/Line\//i.test(ua)) inApp = 'LINE 🟢';
  else if (/FBAV|FBAN/i.test(ua)) inApp = 'Facebook 🔵';
  else if (/Instagram/i.test(ua)) inApp = 'Instagram 📷';
  else if (/musical_ly|ByteLocale|TikTok/i.test(ua)) inApp = 'TikTok 🎵';

  const isIPad = /iPad/i.test(ua) || ((/Macintosh/i.test(ua) || platform === 'MacIntel') && maxTouch > 1);
  const isIPhone = /iPhone/i.test(ua);
  const isAndroid = /Android/i.test(ua);
  const isWindows = /Windows/i.test(ua);
  const isMac = !isIPad && /Macintosh/i.test(ua);

  if (isIPhone) {
    deviceType = 'mobile';
    os = 'iOS';
    const osMatch = ua.match(/OS (\d+[_\d]*)/);
    if (osMatch) os = `iOS ${osMatch[1].replace(/_/g, '.')}`;

    const minSide = Math.min(w, h);
    const maxSide = Math.max(w, h);
    const key = `${minSide}×${maxSide}@${ratio}`;

    if (key === '430×932@3') model = 'iPhone 15 Pro Max / 16 Plus';
    else if (key === '393×852@3') model = 'iPhone 14 Pro / 15 / 15 Pro / 16';
    else if (key === '428×926@3') model = 'iPhone 13 Pro Max / 14 Plus';
    else if (key === '390×844@3') model = 'iPhone 12 / 12 Pro / 13 / 13 Pro / 14';
    else if (key === '414×896@3') model = 'iPhone 11 Pro Max / XS Max';
    else if (key === '414×896@2') model = 'iPhone 11 / XR';
    else if (key === '375×812@3') model = 'iPhone X / XS / 11 Pro / 12 mini / 13 mini';
    else if (key === '414×736@3') model = 'iPhone 6+/7+/8+';
    else if (key === '375×667@2') model = 'iPhone 6/7/8/SE';
    else model = 'Apple iPhone';
  } else if (isIPad) {
    deviceType = 'tablet';
    model = 'Apple iPad';
    os = 'iPadOS';
  } else if (isAndroid) {
    deviceType = 'mobile';
    os = 'Android';
    const osMatch = ua.match(/Android\s+([0-9.]+)/i);
    if (osMatch) os = `Android ${osMatch[1]}`;

    const modelMatch = ua.match(/Android[^;]*;\s*([^;]+?)\s*(?:Build|[;)])/i);
    if (modelMatch && modelMatch[1]) {
      const raw = modelMatch[1].trim();
      if (/^SM-S928/i.test(raw)) model = 'Samsung Galaxy S24 Ultra';
      else if (/^SM-S926/i.test(raw)) model = 'Samsung Galaxy S24+';
      else if (/^SM-S921/i.test(raw)) model = 'Samsung Galaxy S24';
      else if (/^SM-S918/i.test(raw)) model = 'Samsung Galaxy S23 Ultra';
      else if (/^SM-S916/i.test(raw)) model = 'Samsung Galaxy S23+';
      else if (/^SM-S911/i.test(raw)) model = 'Samsung Galaxy S23';
      else if (/^SM-S908/i.test(raw)) model = 'Samsung Galaxy S22 Ultra';
      else if (/^SM-S90/i.test(raw)) model = 'Samsung Galaxy S22';
      else if (/^SM-G998/i.test(raw)) model = 'Samsung Galaxy S21 Ultra';
      else if (/^SM-G99/i.test(raw)) model = 'Samsung Galaxy S21';
      else if (/^SM-A54/i.test(raw)) model = 'Samsung Galaxy A54 5G';
      else if (/^SM-A/i.test(raw)) model = `Samsung Galaxy A-Series (${raw})`;
      else if (/^SM-/i.test(raw)) model = `Samsung (${raw})`;
      else if (/^CPH/i.test(raw)) model = `OPPO (${raw})`;
      else if (/^V2|^V1/i.test(raw)) model = `Vivo (${raw})`;
      else if (/^RMX/i.test(raw)) model = `Realme (${raw})`;
      else if (/Redmi|POCO|Xiaomi|2201|2312/i.test(raw)) model = `Xiaomi / Redmi (${raw})`;
      else if (/Pixel/i.test(raw)) model = `Google Pixel (${raw})`;
      else model = raw;
    } else {
      model = 'Android Smartphone';
    }
  } else if (isWindows) {
    deviceType = 'desktop';
    model = 'Windows PC';
    os = 'Windows';
  } else if (isMac) {
    deviceType = 'desktop';
    model = 'Apple Mac';
    os = 'macOS';
  }

  const summary = inApp ? `${model} (เปิดใน ${inApp})` : model;
  return {
    deviceType,
    deviceModel: model,
    os,
    inApp,
    screen: screenRes,
    summary
  };
}

// Visitor Analytics Tracking Helper (Generates anonymous ID & Code for visitor metrics)
function getOrCreateVisitorInfo() {
  let vid = localStorage.getItem('snack_maew_visitor_id');
  let vcode = localStorage.getItem('snack_maew_visitor_code');
  if (!vid) {
    vid = 'v_' + Math.random().toString(36).substring(2, 9) + '_' + Date.now().toString(36);
    localStorage.setItem('snack_maew_visitor_id', vid);
  }
  if (!vcode) {
    let hash = 0;
    for (let i = 0; i < vid.length; i++) {
      hash = ((hash << 5) - hash) + vid.charCodeAt(i);
      hash |= 0;
    }
    const hex = Math.abs(hash).toString(16).toUpperCase().padStart(4, '0').slice(-4);
    vcode = `USR-${hex}`;
    localStorage.setItem('snack_maew_visitor_code', vcode);
  }
  return { visitorId: vid, visitorCode: vcode };
}

async function trackVisitorPresence(forceUpdate = false) {
  try {
    const { visitorId, visitorCode } = getOrCreateVisitorInfo();
    const dev = typeof detectDeviceDetails === 'function' ? detectDeviceDetails() : null;
    const deviceSummary = dev ? (dev.summary || dev.deviceModel || 'ไม่ระบุ') : '';
    const customerName = (localStorage.getItem('snack_maew_customer_name') || '').trim();

    // Check throttle to avoid counting consecutive quick refreshes within 3 minutes
    const LAST_TRACK_KEY = 'snack_maew_last_track_timestamp';
    const lastTrackTime = Number(sessionStorage.getItem(LAST_TRACK_KEY) || 0);
    const now = Date.now();
    if (!forceUpdate && (now - lastTrackTime < 3 * 60 * 1000)) {
      return;
    }
    sessionStorage.setItem(LAST_TRACK_KEY, String(now));

    fetch('/api/track-visit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        visitorId,
        visitorCode,
        customerName: customerName || undefined,
        deviceSummary,
        path: window.location.pathname
      })
    }).catch(() => {});
  } catch (e) {}
}

// Initialize on DOM ready
document.addEventListener('DOMContentLoaded', async () => {
  window._formRenderTime = Date.now();
  if (window.lucide) lucide.createIcons();
  trackVisitorPresence();

  // Handle URL query parameters to purge device order history (e.g. ?clear=1, ?clear_history=1, ?reset=1)
  try {
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.has('clear_history') || urlParams.has('clear') || urlParams.has('reset')) {
      clearDeviceOrderHistory(true);
      const cleanUrl = window.location.pathname + (window.location.hash || '');
      window.history.replaceState({}, document.title, cleanUrl);
      setTimeout(() => {
        if (window.Swal) {
          Swal.fire({
            icon: 'success',
            title: 'ลบประวัติการสั่งซื้อเรียบร้อยแล้ว 🗑️',
            text: 'ล้างข้อมูลและประวัติการสั่งซื้อบนอุปกรณ์นี้ทั้งหมดแล้วครับ',
            timer: 2000,
            showConfirmButton: false
          });
        }
      }, 400);
    }
  } catch (e) {
    console.error('URL parameter reset error:', e);
  }

  // One-time self-healing cleanup for iPad/tablets that never placed an order
  if (isIPadOrTablet() && !localStorage.getItem(LOCAL_STORAGE_SUBMITTED_KEY)) {
    localStorage.removeItem('snack_maew_customer_name');
    localStorage.removeItem('snack_maew_customer_phone');
    localStorage.removeItem(LOCAL_STORAGE_ORDERS_KEY);
    const n = document.getElementById('customerName');
    const p = document.getElementById('customerPhone');
    if (n) n.value = '';
    if (p) p.value = '';
    const b = document.getElementById('deviceActiveOrdersBanner');
    if (b) b.classList.add('hidden');
  }

  // Restore customer contact info from persistent storage ONLY if typed on this device
  const nameInput = document.getElementById('customerName');
  const phoneInput = document.getElementById('customerPhone');
  const emailInput = document.getElementById('customerEmail');
  const addressInput = document.getElementById('customerAddress');
  const noteInput = document.getElementById('customerNote');

  if (nameInput) {
    const savedName = localStorage.getItem('snack_maew_customer_name');
    if (savedName && !nameInput.value) nameInput.value = savedName;
    nameInput.addEventListener('input', e => {
      const v = e.target.value.trim();
      if (v) localStorage.setItem('snack_maew_customer_name', v);
      else localStorage.removeItem('snack_maew_customer_name');
    });
    nameInput.addEventListener('change', e => {
      const v = e.target.value.trim();
      if (v) trackVisitorPresence(true);
    });
  }

  if (phoneInput) {
    const savedPhone = localStorage.getItem('snack_maew_customer_phone');
    if (savedPhone && !phoneInput.value) phoneInput.value = savedPhone;
    phoneInput.addEventListener('input', e => {
      const v = e.target.value.trim();
      if (v) localStorage.setItem('snack_maew_customer_phone', v);
      else localStorage.removeItem('snack_maew_customer_phone');
    });
  }

  if (emailInput) {
    const savedEmail = localStorage.getItem('snack_maew_customer_email');
    if (savedEmail && !emailInput.value) emailInput.value = savedEmail;
    emailInput.addEventListener('input', e => {
      const v = e.target.value.trim();
      if (v) localStorage.setItem('snack_maew_customer_email', v);
      else localStorage.removeItem('snack_maew_customer_email');
    });
  }

  if (addressInput) {
    const savedAddress = localStorage.getItem('snack_maew_customer_address');
    if (savedAddress && !addressInput.value) addressInput.value = savedAddress;
    addressInput.addEventListener('input', e => {
      const v = e.target.value.trim();
      if (v) localStorage.setItem('snack_maew_customer_address', v);
      else localStorage.removeItem('snack_maew_customer_address');
    });
  }

  if (noteInput) {
    const savedNote = localStorage.getItem('snack_maew_customer_note');
    if (savedNote && !noteInput.value) noteInput.value = savedNote;
    noteInput.addEventListener('input', e => {
      const v = e.target.value.trim();
      if (v) localStorage.setItem('snack_maew_customer_note', v);
      else localStorage.removeItem('snack_maew_customer_note');
    });
  }

  // Concurrent initial fetch for instant first paint
  await Promise.all([
    loadShopSettings(),
    loadSnacks()
  ]);

  setupDropZone();
  updateHistoryBadge();
  syncDeviceOrdersFromCloud();
});

// Load public shop settings
async function loadShopSettings() {
  try {
    const res = await fetch('/api/settings');
    const data = await res.json();
    if (data.success && data.data) {
      shopSettings = data.data;

      // Update UI with shop settings
      if (shopSettings.shopName) {
        document.getElementById('shopNameHeader').innerText = shopSettings.shopName;
        document.title = `${shopSettings.shopName} - สั่งขนมออนไลน์`;
      }
      if (shopSettings.shopSubtitle) {
        document.getElementById('shopSubtitleHeader').innerText = shopSettings.shopSubtitle;
      }
      if (shopSettings.shopAnnouncement) {
        document.getElementById('announcementText').innerText = shopSettings.shopAnnouncement;
      }
      if (shopSettings.bankName) {
        const el = document.getElementById('bankNameDisplay');
        if (el) el.innerText = shopSettings.bankName;
      }
      if (shopSettings.bankAccountNumber) {
        const el = document.getElementById('bankAccDisplay');
        if (el) el.innerText = shopSettings.bankAccountNumber;
      }
      if (shopSettings.promptpayName) {
        const el = document.getElementById('bankAccNameDisplay');
        if (el) el.innerText = shopSettings.promptpayName;
      }
      const pIdEl = document.getElementById('promptpayIdDisplay');
      if (shopSettings.promptpayId && pIdEl) {
        pIdEl.innerText = shopSettings.promptpayId;
      }
      if (shopSettings.promptpayQrImage) {
        const qrImg = document.getElementById('promptpayQrImg');
        if (qrImg) qrImg.src = shopSettings.promptpayQrImage;
      }

      // Apply store open/closed status across the entire page
      const isStoreOpen = shopSettings.isOpen !== false;
      applyStoreOpenStatus(isStoreOpen);

      // Render Laptop-exclusive Sponsor Banner (Strictly hidden on mobile & tablets)
      renderLaptopBanner(shopSettings);
    }
  } catch (err) {
    console.error('Failed to load shop settings:', err);
  }
}

// Render Laptop-Exclusive Sponsor Banner (Strictly hidden on mobile & tablets, visible on laptops/desktops >= 1024px)
function renderLaptopBanner(settings) {
  const container = document.getElementById('laptopBannerContainer');
  if (!container) return;

  const isEnabled = settings && settings.laptopBannerEnabled !== false;
  if (!isEnabled) {
    container.innerHTML = '';
    container.className = 'hidden';
    return;
  }

  // Ensure it is ONLY visible on Laptop/Desktop (hidden on mobile and tablet)
  container.className = 'hidden lg:block w-full max-w-5xl mx-auto px-4 sm:px-6 my-4 transition duration-300';

  const bannerImg = (settings && settings.laptopBannerImage ? settings.laptopBannerImage.trim() : '');
  const bannerLink = (settings && settings.laptopBannerLink ? settings.laptopBannerLink.trim() : '');
  const title = (settings && settings.laptopBannerTitle ? settings.laptopBannerTitle.trim() : '') || '📢 พื้นที่สำหรับผู้สนับสนุน • สนใจเช่าแบนเนอร์โฆษณา';
  const text = (settings && settings.laptopBannerText ? settings.laptopBannerText.trim() : '') || 'โปรโมตร้านค้า หรือธุรกิจของคุณตรงนี้ เพื่อให้ลูกค้าที่เปิดคอมพิวเตอร์และแล็ปท็อปเห็นแบรนด์คุณทันที!';
  const contact = (settings && settings.laptopBannerContact ? settings.laptopBannerContact.trim() : '') || 'โทร 080-924-9673 หรือ LINE: @snackbymaew';

  // Construct contact URL (LINE / Tel)
  let contactUrl = 'javascript:void(0)';
  if (contact.includes('@')) {
    const lineIdMatch = contact.match(/@[a-zA-Z0-9_.-]+/);
    if (lineIdMatch) contactUrl = `https://line.me/R/ti/p/${encodeURIComponent(lineIdMatch[0])}`;
  } else {
    const cleanDigits = contact.replace(/[^0-9]/g, '');
    if (cleanDigits.length >= 9) {
      contactUrl = `tel:${cleanDigits}`;
    }
  }

  if (bannerImg) {
    // 1. ACTIVE SPONSOR BANNER (เมื่อมีคนเช่าแล้ว และมีรูปภาพ)
    const targetLink = bannerLink || contactUrl;
    container.innerHTML = `
      <div class="bg-white rounded-3xl border border-stone-200/90 shadow-xs p-4 space-y-2.5 hover:border-amber-400 transition group">
        <div class="flex items-center justify-between text-xs px-1 text-stone-500">
          <div class="flex items-center gap-1.5 font-bold text-amber-900 bg-amber-50 px-2.5 py-0.5 rounded-full border border-amber-200">
            <span class="w-2 h-2 rounded-full bg-amber-500 animate-pulse"></span>
            <span>💎 ผู้สนับสนุนร้าน • Sponsored</span>
          </div>
          <div class="flex items-center gap-3">
            <span class="text-[11px] text-stone-400">🖥️ แสดงเฉพาะบน Laptop & จอคอมพิวเตอร์</span>
            <a href="${contactUrl}" target="_blank" class="text-[11px] font-semibold text-orange-600 hover:text-orange-700 underline">
              สนใจเช่าพื้นที่แบนเนอร์ ติดต่อเรา
            </a>
          </div>
        </div>
        <a href="${targetLink}" target="_blank" rel="noopener noreferrer" class="block overflow-hidden rounded-2xl relative" title="คลิกเพื่อเยี่ยมชมผู้สนับสนุน">
          <img
            src="${bannerImg}"
            alt="Sponsor Banner"
            class="w-full h-auto max-h-56 object-cover rounded-2xl border border-stone-100 group-hover:scale-[1.006] transition duration-300"
            onerror="this.parentElement.parentElement.style.display='none'"
          />
        </a>
      </div>
    `;
  } else {
    // 2. RENTAL INVITATION BANNER (พื้นที่ว่าง เชิญชวนผู้ที่สนใจมาเช่าแบนเนอร์)
    container.innerHTML = `
      <div class="relative overflow-hidden bg-gradient-to-r from-amber-50/90 via-orange-50/70 to-stone-50 rounded-3xl border-2 border-dashed border-amber-300/90 p-5 shadow-xs transition hover:border-orange-400 hover:shadow-sm">
        <div class="flex items-center justify-between gap-6">
          <div class="flex items-start gap-4 min-w-0">
            <div class="w-12 h-12 rounded-2xl bg-gradient-to-br from-amber-400 to-orange-500 text-white flex items-center justify-center text-2xl shadow-xs shrink-0">
              📢
            </div>
            <div class="space-y-1 min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="text-[10px] font-extrabold uppercase tracking-wide bg-amber-200/80 text-amber-900 px-2 py-0.5 rounded-md border border-amber-300/60">
                  🖥️ Laptop Only Banner
                </span>
                <span class="text-xs text-stone-500 font-medium">พื้นที่ว่างสำหรับผู้สนับสนุน</span>
              </div>
              <h4 class="text-base font-extrabold text-stone-900 truncate">
                ${title}
              </h4>
              <p class="text-xs text-stone-600 max-w-2xl leading-relaxed">
                ${text}
              </p>
            </div>
          </div>

          <div class="shrink-0 flex flex-col items-end gap-1.5 text-right">
            <a
              href="${contactUrl}"
              target="_blank"
              class="inline-flex items-center gap-1.5 bg-gradient-to-r from-orange-600 to-amber-600 hover:from-orange-700 hover:to-amber-700 text-white font-bold text-xs px-4 py-2.5 rounded-xl shadow-xs transition active:scale-95 cursor-pointer"
            >
              <i data-lucide="message-circle" class="w-4 h-4"></i>
              <span>สนใจเช่าแบนเนอร์ แตะติดต่อ</span>
            </a>
            <span class="text-[11px] text-stone-500 font-medium">
              ${contact}
            </span>
          </div>
        </div>
      </div>
    `;
  }

  if (window.lucide) lucide.createIcons();
}

// Function to control Store Open / Closed mode across the entire customer interface
function applyStoreOpenStatus(isOpen) {
  const noticeEl = document.getElementById('storeClosedNotice');
  const noticeText = document.getElementById('storeClosedNoticeText');
  const announcementBar = document.getElementById('announcementBar');
  const announcementText = document.getElementById('announcementText');
  const step1Section = document.getElementById('step1Section');
  const summarySection = document.getElementById('summarySection');
  const paymentSection = document.getElementById('paymentSection');
  const headerTotalBadge = document.getElementById('headerTotalBadge');

  if (!isOpen) {
    // 1. Show Big Closed Notice Banner
    if (noticeEl) {
      noticeEl.classList.remove('hidden');
      if (noticeText) {
        noticeText.innerText = (shopSettings && shopSettings.closedMessage) || 'ขณะนี้ร้านปิดรับออเดอร์ชั่วคราว แล้วพบกันใหม่รอบหน้านะจ๊ะ 🐱';
      }
    }

    // 2. Set Announcement bar to red
    if (announcementBar) {
      announcementBar.className = 'bg-gradient-to-r from-red-600 via-rose-600 to-red-700 text-white text-xs sm:text-sm py-2 px-4 text-center font-bold shadow-sm flex items-center justify-center gap-2';
      if (announcementText) {
        announcementText.innerText = `🔴 ขณะนี้ร้านปิดรับออเดอร์ชั่วคราว: ${(shopSettings && shopSettings.closedMessage) || 'แล้วพบกันใหม่รอบหน้านะจ๊ะ 🐱'}`;
      }
    }

    // 3. Disable ordering sections
    if (step1Section) step1Section.classList.add('opacity-50', 'pointer-events-none');
    if (summarySection) summarySection.classList.add('opacity-50', 'pointer-events-none');
    if (paymentSection) paymentSection.classList.add('hidden');

    // 4. Reset Cart
    selectedItems = {};
    if (headerTotalBadge) {
      headerTotalBadge.innerText = 'ร้านปิด';
      headerTotalBadge.className = 'bg-slate-400 text-white text-[11px] sm:text-xs px-2 py-0.5 rounded-full font-bold';
    }

    // 5. Re-render snacks with locked controls if loaded
    if (allSnacks && allSnacks.length > 0) {
      renderSnacksGrid();
    }
  } else {
    // Store is OPEN!
    if (noticeEl) noticeEl.classList.add('hidden');

    if (announcementBar) {
      announcementBar.className = 'bg-gradient-to-r from-amber-500 via-orange-500 to-amber-600 text-white text-sm py-2 px-4 text-center font-medium shadow-sm flex items-center justify-center gap-2';
      if (announcementText) {
        announcementText.innerText = (shopSettings && shopSettings.shopAnnouncement) || '🎉 ยินดีต้อนรับสู่ร้านขนมแม้ว!';
      }
    }

    if (step1Section) step1Section.classList.remove('opacity-50', 'pointer-events-none');
    if (summarySection) summarySection.classList.remove('opacity-50', 'pointer-events-none');
    if (paymentSection) paymentSection.classList.remove('hidden');

    if (headerTotalBadge) {
      headerTotalBadge.className = 'bg-orange-600 text-white text-[11px] sm:text-xs px-2 py-0.5 rounded-full font-bold';
      updateTotal();
    }

    if (allSnacks && allSnacks.length > 0) {
      renderSnacksGrid();
    }
  }

  if (window.lucide) lucide.createIcons();
}

// Local Cart Persistence (Zero external setup, 100% on customer device)
function loadCartFromLocalStorage() {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_CART_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      selectedItems = {};
      for (const [id, item] of Object.entries(parsed)) {
        const found = (allSnacks || []).find(s => s.id === id);
        if (found && found.isAvailable !== false) {
          selectedItems[id] = {
            snackId: found.id,
            name: found.name,
            price: found.price,
            unit: found.unit || 'ชิ้น',
            quantity: Math.max(1, parseInt(item.quantity) || 1),
            image: found.image
          };
        }
      }
    }
  } catch (e) {
    console.warn('Failed to load cart from localStorage:', e);
  }
}

function saveCartToLocalStorage() {
  try {
    if (selectedItems && Object.keys(selectedItems).length > 0) {
      localStorage.setItem(LOCAL_STORAGE_CART_KEY, JSON.stringify(selectedItems));
    } else {
      localStorage.removeItem(LOCAL_STORAGE_CART_KEY);
    }
  } catch (e) {}
}

function clearCartLocalStorage() {
  try {
    localStorage.removeItem(LOCAL_STORAGE_CART_KEY);
  } catch (e) {}
}

// Load snacks catalog
async function loadSnacks() {
  const container = document.getElementById('snacksGrid');
  try {
    const res = await fetch('/api/snacks');
    const data = await res.json();

    if (!data.success || !data.data || data.data.length === 0) {
      container.innerHTML = `
        <div class="col-span-full py-12 text-center text-slate-400">
          <p>ขณะนี้ยังไม่มีรายการขนมที่พร้อมจำหน่าย</p>
        </div>
      `;
      return;
    }

    allSnacks = data.data;
    loadCartFromLocalStorage();
    renderSnacksGrid();
    updateOrderSummary();
  } catch (err) {
    console.error('Failed to load snacks:', err);
    container.innerHTML = `
      <div class="col-span-full py-8 text-center text-red-500">
        <p>เกิดข้อผิดพลาดในการโหลดเมนูขนม กรุณารีเฟรชหน้านี้ใหม่</p>
      </div>
    `;
  }
}

// Render snacks cards with checkbox and quantity controls
function renderSnacksGrid() {
  const container = document.getElementById('snacksGrid');
  container.innerHTML = '';

  const isStoreOpen = !shopSettings || shopSettings.isOpen !== false;

  allSnacks.forEach(snack => {
    const isSnackAvailable = isStoreOpen && (snack.isAvailable !== false);
    const isSelected = isStoreOpen && !!selectedItems[snack.id];
    const qty = isSelected ? selectedItems[snack.id].quantity : 1;
    const subtotal = snack.price * qty;

    const card = document.createElement('div');
    card.id = `snack-card-${snack.id}`;
    card.className = `snack-card bg-white rounded-2xl p-4 sm:p-5 border ${
      !isStoreOpen
        ? 'border-stone-200 bg-stone-50/70 shadow-2xs opacity-75'
        : (!isSnackAvailable
          ? 'border-stone-200 bg-stone-50/70 shadow-2xs opacity-75'
          : (isSelected ? 'border-stone-900 bg-stone-50/20 shadow-sm ring-1 ring-stone-900' : 'border-stone-200/90 shadow-[0_1px_3px_rgba(0,0,0,0.02)]')
        )
    } flex flex-col justify-between transition-all`;

    // Fallback delicious image if empty
    const imgSrc = snack.image || 'https://images.unsplash.com/photo-1558961363-fa8fdf82db35?w=500&auto=format&fit=crop&q=80';

    let overlayBadge = '';
    if (!isStoreOpen) {
      overlayBadge = `
        <div class="absolute inset-0 bg-black/40 backdrop-blur-[1px] flex items-center justify-center rounded-xl">
          <span class="bg-stone-900 text-white text-xs font-medium px-3 py-1 rounded-full shadow-sm flex items-center gap-1">
            <i data-lucide="lock" class="w-3 h-3"></i> ปิดรับการสั่งซื้อ
          </span>
        </div>
      `;
    } else if (snack.isAvailable === false) {
      overlayBadge = `
        <div class="absolute inset-0 bg-black/40 backdrop-blur-[1px] flex items-center justify-center rounded-xl">
          <span class="bg-stone-800 text-white text-xs font-medium px-3 py-1 rounded-full shadow-sm flex items-center gap-1">
            <i data-lucide="pause-circle" class="w-3 h-3"></i> สินค้าหมดชั่วคราว
          </span>
        </div>
      `;
    }

    let actionAreaHtml = '';
    if (!isStoreOpen) {
      actionAreaHtml = `
        <div class="pt-3 border-t border-stone-100">
          <div class="flex items-center justify-center gap-2 text-stone-500 bg-stone-50 py-2 px-3 rounded-xl text-xs font-normal select-none border border-stone-200">
            <span class="w-1.5 h-1.5 rounded-full bg-stone-400"></span>
            <span>ขณะนี้ร้านปิดรับการสั่งซื้อ</span>
          </div>
        </div>
      `;
    } else if (snack.isAvailable === false) {
      actionAreaHtml = `
        <div class="pt-3 border-t border-stone-100">
          <div class="flex items-center justify-center gap-2 text-stone-600 bg-stone-50 py-2 px-3 rounded-xl text-xs font-normal select-none border border-stone-200">
            <span class="w-1.5 h-1.5 rounded-full bg-stone-400"></span>
            <span>เมนูนี้หมดชั่วคราว</span>
          </div>
        </div>
      `;
    } else {
      actionAreaHtml = `
        <div class="pt-3 border-t border-stone-100 space-y-2.5">
          <!-- Checkbox Selection -->
          <label class="flex items-center gap-2.5 cursor-pointer select-none">
            <input
              type="checkbox"
              id="checkbox-${snack.id}"
              class="w-4 h-4 text-stone-900 rounded border-stone-300 focus:ring-stone-900 cursor-pointer accent-stone-900"
              ${isSelected ? 'checked' : ''}
              onchange="toggleSnackSelection('${snack.id}', this.checked)"
            />
            <span class="text-xs font-medium ${isSelected ? 'text-stone-900' : 'text-stone-600'}">
              ${isSelected ? '✓ เลือกเมนูนี้แล้ว' : 'ติ๊กเลือกเมนูนี้'}
            </span>
          </label>

          <!-- Quantity Controls -->
          <div id="qty-container-${snack.id}" class="${isSelected ? 'flex' : 'hidden'} items-center justify-between bg-stone-50 p-2 rounded-xl border border-stone-200">
            <span class="text-xs font-normal text-stone-600 pl-1">จำนวน (${snack.unit || 'ชิ้น'}):</span>
            <div class="flex items-center gap-1.5">
              <button
                type="button"
                onclick="updateSnackQty('${snack.id}', -1)"
                class="qty-btn w-7 h-7 rounded-lg bg-white hover:bg-stone-200 active:bg-stone-300 text-stone-800 font-semibold text-sm flex items-center justify-center transition border border-stone-200 active:scale-95 touch-manipulation cursor-pointer"
                aria-label="ลดจำนวน"
              >-</button>
              <input
                type="number"
                min="1"
                max="999"
                value="${qty}"
                id="qty-input-${snack.id}"
                onchange="setSnackQty('${snack.id}', this.value)"
                class="w-12 text-center text-sm font-semibold text-stone-900 focus:outline-none bg-transparent py-0.5"
              />
              <button
                type="button"
                onclick="updateSnackQty('${snack.id}', 1)"
                class="qty-btn w-7 h-7 rounded-lg bg-white hover:bg-stone-200 active:bg-stone-300 text-stone-800 font-semibold text-sm flex items-center justify-center transition border border-stone-200 active:scale-95 touch-manipulation cursor-pointer"
                aria-label="เพิ่มจำนวน"
              >+</button>
            </div>
          </div>

          <!-- Card Subtotal -->
          <div id="subtotal-${snack.id}" class="${isSelected ? 'flex' : 'hidden'} justify-between items-center text-xs text-stone-600 px-1">
            <span>ราคารวมเมนูนี้:</span>
            <span class="font-semibold text-stone-900">${subtotal.toLocaleString()} บาท</span>
          </div>
        </div>
      `;
    }

    card.innerHTML = `
      <div>
        <!-- Snack Image -->
        <div class="relative w-full h-44 rounded-xl overflow-hidden mb-3 bg-stone-100 group">
          <img
            src="${imgSrc}"
            alt="${escapeHtml(snack.name)}"
            class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-102"
            onerror="this.src='https://images.unsplash.com/photo-1558961363-fa8fdf82db35?w=500&auto=format&fit=crop&q=80'"
          />
          <div class="absolute top-2.5 right-2.5 bg-stone-900/85 text-white backdrop-blur-md px-2.5 py-0.5 rounded-full text-xs font-medium">
            ${Number(snack.price) || 0} ฿ / ${escapeHtml(snack.unit || 'ชิ้น')}
          </div>
          ${overlayBadge}
        </div>

        <!-- Title & Description -->
        <h4 class="font-medium text-stone-900 text-base leading-snug font-heading mb-1">
          ${escapeHtml(snack.name)}
        </h4>
        <p class="text-xs text-stone-500 line-clamp-2 mb-3 font-normal">
          ${escapeHtml(snack.description || 'ขนมโฮมเมดแสนอร่อย ปรุงสดใหม่จากเตา')}
        </p>
      </div>

      <!-- Action Area -->
      ${actionAreaHtml}
    `;

    container.appendChild(card);
  });

  if (window.lucide) lucide.createIcons();
}

// Toggle selection checkbox
function toggleSnackSelection(snackId, isChecked) {
  if (shopSettings && shopSettings.isOpen === false) {
    Swal.fire({
      icon: 'info',
      title: 'ขณะนี้ร้านปิดรับการสั่งซื้อ',
      text: shopSettings.closedMessage || 'แล้วพบกันใหม่รอบหน้านะจ๊ะ 🐱',
      confirmButtonColor: '#f97316'
    });
    return;
  }
  const snack = allSnacks.find(s => s.id === snackId);
  if (!snack) return;

  if (isChecked) {
    selectedItems[snackId] = {
      snackId: snack.id,
      name: snack.name,
      price: snack.price,
      unit: snack.unit || 'ชิ้น',
      quantity: 1,
      image: snack.image
    };
  } else {
    delete selectedItems[snackId];
  }

  updateCardUI(snackId);
  updateOrderSummary();
}

// Update quantity by delta (+1 or -1)
function updateSnackQty(snackId, delta) {
  if (!selectedItems[snackId]) return;
  const current = selectedItems[snackId].quantity || 1;
  const newQty = Math.max(1, current + delta);
  selectedItems[snackId].quantity = newQty;

  const input = document.getElementById(`qty-input-${snackId}`);
  if (input) input.value = newQty;

  updateCardUI(snackId);
  updateOrderSummary();
}

// Direct quantity input change
function setSnackQty(snackId, val) {
  if (!selectedItems[snackId]) return;
  let newQty = parseInt(val) || 1;
  if (newQty < 1) newQty = 1;
  selectedItems[snackId].quantity = newQty;

  const input = document.getElementById(`qty-input-${snackId}`);
  if (input) input.value = newQty;

  updateCardUI(snackId);
  updateOrderSummary();
}

// Update individual card styling and subtotal
function updateCardUI(snackId) {
  const isSelected = !!selectedItems[snackId];
  const card = document.getElementById(`snack-card-${snackId}`);
  const qtyContainer = document.getElementById(`qty-container-${snackId}`);
  const subtotalEl = document.getElementById(`subtotal-${snackId}`);
  const checkbox = document.getElementById(`checkbox-${snackId}`);

  if (checkbox) checkbox.checked = isSelected;

  if (isSelected) {
    const item = selectedItems[snackId];
    const subtotal = item.price * item.quantity;
    if (card) {
      card.className = card.className.replace(/border-stone-200\/90|shadow-\[0_1px_3px_rgba\(0,0,0,0\.02\)\]|border-slate-200|shadow-xs/g, '').trim();
      card.classList.add('border-stone-900', 'bg-stone-50/20', 'shadow-sm', 'ring-1', 'ring-stone-900');
    }
    if (qtyContainer) qtyContainer.classList.remove('hidden');
    if (subtotalEl) {
      subtotalEl.classList.remove('hidden');
      subtotalEl.innerHTML = `<span>ราคารวมเมนูนี้:</span> <span class="font-semibold text-stone-900">${subtotal.toLocaleString()} บาท</span>`;
    }
  } else {
    if (card) {
      card.classList.remove('border-stone-900', 'bg-stone-50/20', 'shadow-sm', 'ring-1', 'ring-stone-900', 'border-orange-500', 'bg-amber-50/50', 'ring-2', 'ring-orange-500/20');
      card.classList.add('border-stone-200/90', 'shadow-[0_1px_3px_rgba(0,0,0,0.02)]');
    }
    if (qtyContainer) qtyContainer.classList.add('hidden');
    if (subtotalEl) subtotalEl.classList.add('hidden');
  }
}

// Calculate grand total and update summary table
function updateOrderSummary() {
  saveCartToLocalStorage();
  const items = Object.values(selectedItems);
  const countBadge = document.getElementById('selectedCountBadge');
  const summaryContainer = document.getElementById('summaryItemsContainer');
  const grandTotalDisplay = document.getElementById('grandTotalDisplay');
  const headerTotalBadge = document.getElementById('headerTotalBadge');
  const qrAmountDisplay = document.getElementById('qrAmountDisplay');

  let total = 0;
  items.forEach(item => {
    total += item.price * item.quantity;
  });

  if (countBadge) countBadge.innerText = items.length;
  if (grandTotalDisplay) grandTotalDisplay.innerText = total.toLocaleString();
  if (headerTotalBadge) headerTotalBadge.innerText = `${total.toLocaleString()} ฿`;
  if (qrAmountDisplay) qrAmountDisplay.innerText = total.toFixed(2);

  // Sync mobile floating cart bar
  const mobileFloatingBar = document.getElementById('mobileFloatingBar');
  const floatingCartCount = document.getElementById('floatingCartCount');
  const floatingCartTotal = document.getElementById('floatingCartTotal');
  if (floatingCartCount) floatingCartCount.innerText = items.length;
  if (floatingCartTotal) floatingCartTotal.innerText = total.toLocaleString();

  if (mobileFloatingBar) {
    if (items.length > 0) {
      mobileFloatingBar.classList.add('show');
    } else {
      mobileFloatingBar.classList.remove('show');
    }
  }
  syncMobileFloatingBtnState();

  // Render summary items breakdown
  if (items.length === 0) {
    summaryContainer.innerHTML = `
      <div class="p-8 text-center bg-stone-50/50 rounded-2xl border border-dashed border-stone-200 text-stone-400 space-y-2">
        <i data-lucide="shopping-cart" class="w-7 h-7 mx-auto text-stone-300"></i>
        <p class="text-xs sm:text-sm">ยังไม่ได้เลือกขนม กรุณาติ๊กเลือกขนมที่ต้องการด้านบน</p>
      </div>
    `;
  } else {
    let rowsHtml = items.map(item => `
      <div class="flex items-center justify-between p-3 bg-stone-50/80 rounded-xl border border-stone-200/80 hover:bg-stone-50 transition">
        <div class="flex items-center gap-3">
          <img src="${item.image || 'https://images.unsplash.com/photo-1558961363-fa8fdf82db35?w=200'}" class="w-10 h-10 rounded-lg object-cover border border-stone-200" />
          <div>
            <h5 class="font-medium text-stone-900 text-xs sm:text-sm">${escapeHtml(item.name)}</h5>
            <span class="text-[11px] text-stone-500">${Number(item.price) || 0} บาท × ${Number(item.quantity) || 1} ${escapeHtml(item.unit)}</span>
          </div>
        </div>
        <div class="text-right">
          <span class="font-semibold text-stone-900 text-xs sm:text-sm">${(item.price * item.quantity).toLocaleString()} บาท</span>
        </div>
      </div>
    `).join('');

    summaryContainer.innerHTML = rowsHtml;
  }

  if (window.lucide) lucide.createIcons();

  // Debounce PromptPay QR regeneration
  clearTimeout(qrDebounceTimeout);
  qrDebounceTimeout = setTimeout(() => {
    generatePromptPayQr(total);
  }, 400);

  // If a slip was already uploaded and total changed, prompt or re-verify
  if (currentSlipFile) {
    triggerSlipVerification();
  }
}

// Generate dynamic PromptPay QR code
async function generatePromptPayQr(amount) {
  const qrImg = document.getElementById('promptpayQrImg');
  const loadingOverlay = document.getElementById('qrLoadingOverlay');

  // If using custom uploaded QR image (e.g. TrueMoney QR), keep displaying it!
  if (shopSettings && shopSettings.promptpayQrImage) {
    qrImg.src = shopSettings.promptpayQrImage;
    if (loadingOverlay) loadingOverlay.classList.add('hidden');
    return;
  }

  if (loadingOverlay) loadingOverlay.classList.remove('hidden');

  try {
    const res = await fetch(`/api/promptpay-qr?amount=${amount}`);
    const data = await res.json();
    if (data.success && data.qrDataUrl) {
      qrImg.src = data.qrDataUrl;
    }
  } catch (err) {
    console.error('Failed to generate PromptPay QR:', err);
  } finally {
    if (loadingOverlay) loadingOverlay.classList.add('hidden');
  }
}

// Setup drag & drop for slip upload
function setupDropZone() {
  const dropZone = document.getElementById('slipDropZone');
  if (!dropZone) return;

  ['dragenter', 'dragover'].forEach(eventName => {
    dropZone.addEventListener(eventName, e => {
      e.preventDefault();
      e.stopPropagation();
      dropZone.classList.add('dropzone-active');
    }, false);
  });

  ['dragleave', 'drop'].forEach(eventName => {
    dropZone.addEventListener(eventName, e => {
      e.preventDefault();
      e.stopPropagation();
      dropZone.classList.remove('dropzone-active');
    }, false);
  });

  dropZone.addEventListener('drop', e => {
    const dt = e.dataTransfer;
    const file = dt.files[0];
    if (file) {
      handleSlipSelected(file);
    }
  });
}

// Handle slip file selection -> Automatically verifies and saves order immediately!
function handleSlipSelected(file) {
  if (!file) return;

  if (shopSettings && shopSettings.isOpen === false) {
    Swal.fire({
      icon: 'warning',
      title: 'ขณะนี้ร้านปิดรับการสั่งซื้อ',
      text: shopSettings.closedMessage || 'ระบบปิดรับการสั่งซื้อและการชำระเงินชั่วคราว',
      confirmButtonColor: '#f97316'
    });
    return;
  }

  if (!file.type.startsWith('image/')) {
    Swal.fire({
      icon: 'warning',
      title: 'ไฟล์ไม่ถูกต้อง',
      text: 'กรุณาอัปโหลดไฟล์รูปภาพสลิปเท่านั้น (JPG, PNG, HEIC)',
      confirmButtonColor: '#f97316'
    });
    return;
  }

  // Pre-check: Snacks Selection
  const items = Object.values(selectedItems);
  if (items.length === 0) {
    Swal.fire({
      icon: 'warning',
      title: 'ยังไม่ได้เลือกขนม',
      text: 'กรุณาติ๊กถูกเลือกขนมที่ต้องการอย่างน้อย 1 รายการก่อนแนบสลิปจ้า 🍪',
      confirmButtonColor: '#f97316'
    });
    removeSlip();
    return;
  }

  currentSlipFile = file;

  // Show preview thumbnail
  const reader = new FileReader();
  reader.onload = e => {
    document.getElementById('slipPreviewImg').src = e.target.result;
    document.getElementById('slipFileName').innerText = file.name;
    document.getElementById('slipFileSize').innerText = `${(file.size / (1024 * 1024)).toFixed(2)} MB`;

    document.getElementById('slipDropZone').classList.add('hidden');
    document.getElementById('slipVerificationBox').classList.remove('hidden');

    // Reveal order confirmation button immediately!
    const confirmSection = document.getElementById('customerConfirmSection');
    if (confirmSection) confirmSection.classList.remove('hidden');
    const hintBanner = document.getElementById('slipHintBanner');
    if (hintBanner) hintBanner.classList.add('hidden');

    // Sync mobile floating cart button to confirm state
    syncMobileFloatingBtnState();

    if (window.lucide) lucide.createIcons();

    // Trigger AI Slip Pre-Verification automatically!
    autoVerifySlip(file);
  };
  reader.readAsDataURL(file);
}

// Hardware-accelerated client-side QR detector & image optimizer
let clientDecodedQrData = null;
let optimizedSlipFile = null;

async function prepareAndScanSlipClient(file) {
  if (!file) return { file, qrData: null };
  try {
    let imgBitmap;
    if ('createImageBitmap' in window) {
      imgBitmap = await createImageBitmap(file);
    } else {
      imgBitmap = await new Promise((res, rej) => {
        const img = new Image();
        img.onload = () => res(img);
        img.onerror = rej;
        img.src = URL.createObjectURL(file);
      });
    }

    let { width, height } = imgBitmap;
    const maxDim = 1000; // Optimal 1000px: fast upload, instant OCR, readable Thai text

    if (width > maxDim || height > maxDim) {
      if (width > height) {
        height = Math.round((height * maxDim) / width);
        width = maxDim;
      } else {
        width = Math.round((width * maxDim) / height);
        height = maxDim;
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(imgBitmap, 0, 0, width, height);

    let decodedQr = null;

    // 1. First try hardware BarcodeDetector if available in browser (< 10ms)
    if ('BarcodeDetector' in window) {
      try {
        const detector = new BarcodeDetector({ formats: ['qr_code'] });
        const codes = await detector.detect(canvas);
        if (codes && codes.length > 0 && codes[0].rawValue) {
          decodedQr = codes[0].rawValue.trim();
          console.log('⚡ [Client BarcodeDetector] Hardware QR detected:', decodedQr);
        }
      } catch (e) {}
    }

    // 2. If not found, use client-side jsQR on canvas ImageData (runs in ~20ms on all mobile & desktop browsers)
    if (!decodedQr && typeof window.jsQR === 'function') {
      try {
        const imgData = ctx.getImageData(0, 0, width, height);
        const qrResult = window.jsQR(imgData.data, width, height);
        if (qrResult && qrResult.data && qrResult.data.trim()) {
          decodedQr = qrResult.data.trim();
          console.log('⚡ [Client jsQR] Client QR decoded in ~20ms:', decodedQr);
        }
      } catch (e) {}
    }

    // 3. Compress to Web-friendly JPEG blob (drops 8MB photos down to ~70-90KB)
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    const optimizedFile = (blob && blob.size < file.size)
      ? new File([blob], (file.name || 'slip.jpg').replace(/\.[^.]+$/, '.jpg'), { type: 'image/jpeg' })
      : file;

    console.log(`⚡ [Client Optimizer] Image ready: ${(file.size / 1024).toFixed(0)}KB -> ${(optimizedFile.size / 1024).toFixed(0)}KB (${width}x${height}) | QR: ${decodedQr ? 'Found' : 'Server fallback'}`);

    return { file: optimizedFile, qrData: decodedQr };
  } catch (err) {
    console.warn('[Client Optimizer] Fast image prep bypassed:', err);
    return { file, qrData: null };
  }
}

// Automatically pre-verify slip with AI and QR Code recognition
async function autoVerifySlip(file) {
  if (!file) return;

  const items = Object.values(selectedItems);
  const total = items.reduce((sum, item) => sum + (item.price * item.quantity), 0);

  const loadingCard = document.getElementById('verifyingLoadingCard');
  const resultCard = document.getElementById('verificationResultCard');
  const reverifyBtn = document.getElementById('reverifyBtn');

  if (loadingCard) loadingCard.classList.remove('hidden');
  if (resultCard) resultCard.classList.add('hidden');
  if (reverifyBtn) reverifyBtn.disabled = true;

  try {
    // 1. One-step Client Optimization & Instant on-device QR scanning
    const clientPrep = await prepareAndScanSlipClient(file);
    optimizedSlipFile = clientPrep.file || file;
    clientDecodedQrData = clientPrep.qrData || null;

    const uploadFile = optimizedSlipFile || file;

    const formData = new FormData();
    formData.append('slip', uploadFile);
    formData.append('expectedAmount', total);
    if (clientDecodedQrData) {
      formData.append('clientQrData', clientDecodedQrData);
    }

    const res = await fetch('/api/verify-slip', {
      method: 'POST',
      body: formData
    });
    const data = await res.json();

    if (data.success && data.verification) {
      currentSlipVerification = data.verification;
      uploadedSlipUrl = data.slipUrl;
      displayVerificationResult(data.verification, total);
    } else {
      currentSlipVerification = null;
      if (resultCard) {
        resultCard.classList.remove('hidden');
        const title = document.getElementById('verificationTitle');
        const summary = document.getElementById('verificationSummary');
        const iconContainer = document.getElementById('statusIconContainer');
        if (title) title.innerText = '⚠️ การตรวจสอบเบื้องต้นไม่สำเร็จ';
        if (summary) summary.innerText = data.error || 'ระบบตรวจสลิปจาก Mini QR Code ของธนาคาร กรุณาแนบรูปสลิปที่มี QR Code ชัดเจนครับ';
        if (iconContainer) {
          iconContainer.className = 'w-8 h-8 rounded-full bg-amber-500 text-white flex items-center justify-center shrink-0 shadow-sm';
          iconContainer.innerHTML = '<i data-lucide="alert-circle" class="w-5 h-5"></i>';
        }
      }
    }
  } catch (err) {
    console.warn('Slip verification error:', err);
    if (resultCard) {
      resultCard.classList.remove('hidden');
      const title = document.getElementById('verificationTitle');
      const summary = document.getElementById('verificationSummary');
      if (title) title.innerText = '⚠️ ระบบตรวจสลิปขัดข้องชั่วคราว';
      if (summary) summary.innerText = 'ระบบตรวจสลิปขัดข้องชั่วคราว กรุณากดปุ่ม "ตรวจสลิปอีกครั้ง" หรือตรวจสอบความชัดของรูปสลิปครับ';
    }
  } finally {
    if (loadingCard) loadingCard.classList.add('hidden');
    if (reverifyBtn) reverifyBtn.disabled = false;
    syncMobileFloatingBtnState();
    if (window.lucide) lucide.createIcons();
  }
}

// Manual re-verify button handler
function triggerSlipVerification() {
  if (currentSlipFile) {
    autoVerifySlip(currentSlipFile);
  }
}

// Customer confirms the order -> Save to database
async function confirmAndSaveOrder(forced = false) {
  if (shopSettings && shopSettings.isOpen === false) {
    Swal.fire({
      icon: 'warning',
      title: 'ขณะนี้ร้านปิดรับการสั่งซื้อ',
      text: shopSettings.closedMessage || 'ระบบไม่เปิดรับออเดอร์ในขณะนี้ครับ',
      confirmButtonColor: '#f97316'
    });
    return;
  }

  const customerNameInput = document.getElementById('customerName');
  const customerName = customerNameInput ? customerNameInput.value.trim() : '';
  const customerPhone = document.getElementById('customerPhone')?.value.trim() || '';
  const customerEmail = document.getElementById('customerEmail')?.value.trim() || '';
  const customerAddress = document.getElementById('customerAddress')?.value.trim() || '';
  const customerNote = document.getElementById('customerNote')?.value.trim() || '';
  const items = Object.values(selectedItems);
  const total = items.reduce((sum, item) => sum + (item.price * item.quantity), 0);

  if (!customerName || customerName.length > 80 || !/[a-zA-Z0-9\u0E00-\u0E7F]/.test(customerName)) {
    Swal.fire({
      icon: 'warning',
      title: 'กรุณาระบุชื่อลูกค้าให้ถูกต้อง',
      text: 'กรุณากรอกชื่อของคุณ (ความยาวไม่เกิน 80 ตัวอักษร) ในข้อ 1 ด้านบนก่อนกดยืนยันการสั่งซื้อครับ 📝',
      confirmButtonColor: '#f97316'
    }).then(() => {
      const step1 = document.getElementById('step1Section') || document.getElementById('customerInfoSection');
      if (step1) step1.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (customerNameInput) customerNameInput.focus();
    });
    return;
  }

  if (customerPhone) {
    const cleanDigits = customerPhone.replace(/[\s\-\(\)\.]/g, '');
    if (!/^\+?[0-9]{8,15}$/.test(cleanDigits)) {
      Swal.fire({
        icon: 'warning',
        title: 'เบอร์โทรศัพท์ไม่ถูกต้อง',
        text: 'กรุณาระบุเบอร์โทรศัพท์เป็นตัวเลข 8-12 หลัก (เช่น 0812345678) 📱',
        confirmButtonColor: '#f97316'
      });
      return;
    }
  }

  if (items.length === 0) {
    Swal.fire({
      icon: 'warning',
      title: 'ยังไม่ได้เลือกขนม',
      text: 'กรุณาเลือกขนมที่ต้องการสั่งซื้ออย่างน้อย 1 รายการก่อนนะครับ 🍪',
      confirmButtonColor: '#f97316'
    }).then(() => {
      const snacksSection = document.getElementById('step2Section') || document.getElementById('snacksGrid') || document.getElementById('snacksContainer');
      if (snacksSection) snacksSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    return;
  }

  // Check if slip is attached
  if (!currentSlipFile && !uploadedSlipUrl) {
    Swal.fire({
      icon: 'info',
      title: 'กรุณาแนบรูปสลิปการโอนเงิน',
      text: 'กรุณาสแกน QR Code โอนเงิน และแนบรูปภาพสลิปเพื่อยืนยันคำสั่งซื้อครับ 📸',
      showCancelButton: true,
      confirmButtonText: '📸 แตะเพื่อแนบสลิปทันที',
      cancelButtonText: 'ดู QR Code โอนเงิน',
      confirmButtonColor: '#10b981',
      cancelButtonColor: '#78716c'
    }).then((res) => {
      const slipDropZone = document.getElementById('slipDropZone') || document.getElementById('paymentSection');
      if (slipDropZone) slipDropZone.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (res && res.isConfirmed) {
        const slipInput = document.getElementById('slipInput');
        if (slipInput) slipInput.click();
      }
    });
    return;
  }

  // Check if slip is currently verifying
  const loadingCard = document.getElementById('verifyingLoadingCard');
  if (loadingCard && !loadingCard.classList.contains('hidden')) {
    Swal.fire({
      icon: 'info',
      title: 'ระบบกำลังตรวจสอบสลิป...',
      text: 'กรุณารอสักครู่ ระบบกำลังอ่าน Mini QR Code ในสลิปของคุณครับ ⏳',
      timer: 2000,
      showConfirmButton: false
    });
    return;
  }

  // Pre-submission review for edge cases (underpaid, duplicate, missing QR)
  let needForceSubmit = forced;
  if (!forced && currentSlipVerification) {
    if (currentSlipVerification.isFakeOrAltered || currentSlipVerification.status === 'FAKE_OR_ALTERED_SLIP') {
      Swal.fire({
        icon: 'error',
        title: 'สลิปไม่ถูกต้อง',
        text: 'ระบบตรวจพบความผิดปกติหรือการดัดแปลงภาพสลิป กรุณาใช้สลิปโอนเงินจริงจากแอปธนาคารเท่านั้นครับ',
        confirmButtonColor: '#ef4444'
      });
      return;
    }
    if (currentSlipVerification.status === 'FAILED_TRANSFER' || currentSlipVerification.transferStatus === 'FAILED') {
      Swal.fire({
        icon: 'error',
        title: 'การโอนเงินไม่สำเร็จ',
        text: 'สลิปนี้ระบุว่าการโอนเงินไม่สำเร็จ (Failed Transaction) กรุณาแนบสลิปที่โอนเงินสำเร็จแล้วครับ',
        confirmButtonColor: '#ef4444'
      });
      return;
    }
    if (currentSlipVerification.status === 'SCHEDULED_TRANSFER' || currentSlipVerification.transferStatus === 'SCHEDULED') {
      Swal.fire({
        icon: 'warning',
        title: 'สลิปตั้งโอนล่วงหน้า',
        text: 'สลิปนี้เป็นการตั้งโอนล่วงหน้า เงินยังไม่เข้าบัญชีร้าน กรุณาแนบสลิปที่โอนเงินสำเร็จแล้วครับ',
        confirmButtonColor: '#f97316'
      });
      return;
    }
    if (!currentSlipVerification.hasQrCode || currentSlipVerification.status === 'NO_QR_CODE') {
      const ask = await Swal.fire({
        icon: 'warning',
        title: 'ตรวจไม่พบ QR Code ในสลิป',
        text: 'ระบบสแกนไม่พบ Mini QR Code บนสลิป คุณต้องการส่งรูปสลิปนี้ให้ทางร้านตรวจสอบด้วยตนเองหรือไม่ครับ?',
        showCancelButton: true,
        confirmButtonText: 'ยืนยันส่งให้ร้านตรวจสอบ 🐾',
        cancelButtonText: 'เปลี่ยนรูปสลิปใหม่',
        confirmButtonColor: '#10b981',
        cancelButtonColor: '#64748b'
      });
      if (!ask.isConfirmed) return;
      needForceSubmit = true;
    } else if (currentSlipVerification.isDuplicateSlip || currentSlipVerification.status === 'DUPLICATE_SLIP') {
      const ask = await Swal.fire({
        icon: 'warning',
        title: 'ตรวจพบสลิปซ้ำในระบบ',
        text: 'สลิปนี้เคยถูกส่งมาแล้วในระบบ หากท่านต้องการส่งให้ทางร้านตรวจสอบ สามารถกดยืนยันส่งได้ครับ',
        showCancelButton: true,
        confirmButtonText: 'ยืนยันส่งให้ร้านตรวจสอบ 🐾',
        cancelButtonText: 'เปลี่ยนรูปสลิปใหม่',
        confirmButtonColor: '#10b981',
        cancelButtonColor: '#64748b'
      });
      if (!ask.isConfirmed) return;
      needForceSubmit = true;
    } else if (currentSlipVerification.detectedAmount !== null && currentSlipVerification.detectedAmount < total - 0.05) {
      const diff = Math.abs(currentSlipVerification.detectedAmount - total);
      const ask = await Swal.fire({
        icon: 'warning',
        title: 'ยอดเงินในสลิปน้อยกว่ายอดสั่งซื้อ',
        html: `ยอดในสลิป: <b>${currentSlipVerification.detectedAmount.toFixed(2)} บาท</b><br>ยอดสั่งซื้อ: <b>${total.toFixed(2)} บาท</b> (ขาดอีก <b class="text-red-500">${diff.toFixed(2)} บาท</b>)<br><br>ต้องการยืนยันส่งออเดอร์ให้ทางร้านตรวจสอบหรือไม่ครับ?`,
        showCancelButton: true,
        confirmButtonText: 'ยืนยันส่งให้ร้านตรวจสอบ 🐾',
        cancelButtonText: 'เปลี่ยนรูปสลิปใหม่',
        confirmButtonColor: '#10b981',
        cancelButtonColor: '#64748b'
      });
      if (!ask.isConfirmed) return;
      needForceSubmit = true;
    }
  }

  // Show saving progress
  Swal.fire({
    title: 'กำลังส่งคำสั่งซื้อ...',
    text: 'กรุณารอสักครู่ ระบบกำลังบันทึกข้อมูลออเดอร์...',
    allowOutsideClick: false,
    didOpen: () => Swal.showLoading()
  });

  const formData = new FormData();
  const slipToSend = optimizedSlipFile || currentSlipFile;
  if (slipToSend && !uploadedSlipUrl) {
    formData.append('slip', slipToSend);
  }
  if (uploadedSlipUrl) {
    formData.append('existingSlipUrl', uploadedSlipUrl);
  } else if (slipToSend) {
    formData.append('slip', slipToSend);
  }
  if (currentSlipVerification) {
    formData.append('existingVerification', JSON.stringify(currentSlipVerification));
    if (currentSlipVerification.slipBase64) {
      formData.append('slipBase64', currentSlipVerification.slipBase64);
    }
  }
  if (clientDecodedQrData) {
    formData.append('clientQrData', clientDecodedQrData);
  }
  if (needForceSubmit) {
    formData.append('forceSubmit', 'true');
  }

  const devDetails = detectDeviceDetails();
  formData.append('deviceId', getDeviceId());
  formData.append('deviceInfo', JSON.stringify(devDetails));
  formData.append('deviceModel', devDetails.summary || devDetails.deviceModel);
  formData.append('customerName', customerName);
  formData.append('customerPhone', customerPhone);
  formData.append('customerEmail', customerEmail);
  formData.append('shippingAddress', customerAddress);
  formData.append('customerAddress', customerAddress);
  formData.append('customerNote', customerNote);
  formData.append('items', JSON.stringify(items));
  const hpEl = document.getElementById('customer_website_hp');
  formData.append('customer_website_hp', hpEl ? hpEl.value : '');
  formData.append('formLoadTime', String(window._formRenderTime || Date.now()));

  try {
    const res = await fetch('/api/orders', {
      method: 'POST',
      body: formData
    });
    const data = await res.json();

    if (data.success && data.order) {
      Swal.close();

      // Confetti celebration 🎉
      if (window.confetti) {
        confetti({
          particleCount: 120,
          spread: 80,
          origin: { y: 0.6 }
        });
      }

      // Mark this device as having genuinely submitted an order
      localStorage.setItem(LOCAL_STORAGE_SUBMITTED_KEY, 'true');

      // Save customer contact info to persistent storage
      if (customerName) localStorage.setItem('snack_maew_customer_name', customerName);
      if (customerPhone) localStorage.setItem('snack_maew_customer_phone', customerPhone);
      if (customerEmail) localStorage.setItem('snack_maew_customer_email', customerEmail);
      if (customerAddress) localStorage.setItem('snack_maew_customer_address', customerAddress);
      if (customerNote) localStorage.setItem('snack_maew_customer_note', customerNote);

      // Save to local storage history and device cache
      saveOrderToLocalHistory(data.order);
      clearCartLocalStorage();
      updateHistoryBadge();

      // Refresh cloud sync & active order notice
      syncDeviceOrdersFromCloud();

      // Show success modal receipt & live status tracker
      showReceiptModal(data.order);
      resetOrderForm();
    } else if (data.allowForceSubmit) {
      const ask = await Swal.fire({
        icon: 'warning',
        title: 'ข้อสังเกตจากระบบตรวจสอบสลิป',
        text: (data.error || 'ตรวจพบข้อสังเกตในสลิป') + ' คุณต้องการส่งออเดอร์นี้ให้ทางร้านตรวจสอบด้วยตนเองหรือไม่ครับ?',
        showCancelButton: true,
        confirmButtonText: 'ยืนยันส่งให้ร้านตรวจสอบ 🐾',
        cancelButtonText: 'แก้ไขข้อมูล',
        confirmButtonColor: '#10b981',
        cancelButtonColor: '#64748b'
      });
      if (ask.isConfirmed) {
        confirmAndSaveOrder(true);
      }
    } else {
      Swal.fire({
        icon: 'error',
        title: 'บันทึกคำสั่งซื้อไม่สำเร็จ',
        text: data.error || 'กรุณาลองใหม่อีกครั้ง',
        confirmButtonColor: '#f97316'
      });
    }
  } catch (err) {
    console.error('Order saving error:', err);
    Swal.fire({
      icon: 'error',
      title: 'เกิดข้อผิดพลาด',
      text: err.message || 'ไม่สามารถบันทึกคำสั่งซื้อได้ กรุณาลองใหม่อีกครั้งครับ',
      confirmButtonColor: '#f97316'
    });
  }
}

// Alias for form onsubmit
function submitOrder() {
  confirmAndSaveOrder();
}

// Remove uploaded slip
function removeSlip() {
  currentSlipFile = null;
  optimizedSlipFile = null;
  uploadedSlipUrl = null;
  currentSlipVerification = null;
  clientDecodedQrData = null;
  const slipInput = document.getElementById('slipInput');
  if (slipInput) slipInput.value = '';
  document.getElementById('slipDropZone').classList.remove('hidden');
  document.getElementById('slipVerificationBox').classList.add('hidden');

  const loadingCard = document.getElementById('verifyingLoadingCard');
  if (loadingCard) loadingCard.classList.add('hidden');
  const resultCard = document.getElementById('verificationResultCard');
  if (resultCard) resultCard.classList.add('hidden');

  const confirmSection = document.getElementById('customerConfirmSection');
  if (confirmSection) confirmSection.classList.remove('hidden');

  const confirmBtn = document.getElementById('confirmOrderBtn');
  if (confirmBtn) {
    confirmBtn.disabled = false;
    confirmBtn.classList.remove('opacity-50', 'cursor-not-allowed');
    confirmBtn.className = 'w-full bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-semibold py-3.5 px-6 rounded-xl shadow-xs transition active:scale-[0.99] flex items-center justify-center gap-2 text-sm sm:text-base cursor-pointer';
    confirmBtn.innerHTML = '<i data-lucide="check-circle" class="w-5 h-5"></i><span>ยืนยันการสั่งซื้อขนม (ส่งออเดอร์)</span>';
  }
  const subtext = document.getElementById('confirmOrderSubtext');
  if (subtext) {
    subtext.innerText = '💡 แนบรูปสลิปการโอนเงินด้านบน ระบบจะตรวจสลิปจาก Mini QR Code แล้วส่งออเดอร์ให้ทางร้านทำขนมทันทีครับ';
  }
  syncMobileFloatingBtnState();
  if (window.lucide) lucide.createIcons();
}

// Display verification result card with badges and details
function displayVerificationResult(v, expectedAmount) {
  const card = document.getElementById('verificationResultCard');
  const iconContainer = document.getElementById('statusIconContainer');
  const title = document.getElementById('verificationTitle');
  const summary = document.getElementById('verificationSummary');
  const confirmBtn = document.getElementById('confirmOrderBtn');

  const detectedAmountText = document.getElementById('detectedAmountText');
  const expectedAmountText = document.getElementById('expectedAmountText');
  const detectedBankText = document.getElementById('detectedBankText');
  const detectedTimeText = document.getElementById('detectedTimeText');
  const detectedRefText = document.getElementById('detectedRefText');
  const detectedReceiverText = document.getElementById('detectedReceiverText');
  const detectedSenderText = document.getElementById('detectedSenderText');

  card.classList.remove('hidden', 'bg-emerald-50', 'border-emerald-200', 'bg-amber-50', 'border-amber-200', 'bg-red-50', 'border-red-200', 'bg-blue-50', 'border-blue-200');

  expectedAmountText.innerText = `${expectedAmount.toFixed(2)} บาท`;
  detectedAmountText.innerText = v.detectedAmount !== null ? `${v.detectedAmount.toFixed(2)} บาท` : 'ตรวจไม่พบ';
  detectedBankText.innerText = v.bankName || '-';
  detectedTimeText.innerText = `${v.transferDate || ''} ${v.transferTime || ''}`.trim() || '-';
  detectedRefText.innerText = v.transactionRef || '-';

  if (detectedSenderText) {
    detectedSenderText.innerText = v.senderName || '-';
  }

  // Handle QR indicator and duplicate warning
  const detectedQrBox = document.getElementById('detectedQrBox');
  const detectedQrText = document.getElementById('detectedQrText');
  const duplicateWarningBox = document.getElementById('duplicateSlipWarningBox');
  const duplicateWarningText = document.getElementById('duplicateSlipWarningText');

  if (detectedQrBox && detectedQrText) {
    if (v.hasQrCode) {
      detectedQrBox.className = 'col-span-2 flex items-center justify-between bg-emerald-50/90 px-3 py-2 rounded-xl border border-emerald-300';
      const bankLabel = v.bankName ? ` (${v.bankName})` : '';
      detectedQrText.innerHTML = `<span class="inline-flex items-center gap-1.5 font-bold text-emerald-800 text-xs"><i data-lucide="check-circle-2" class="w-4 h-4 text-emerald-600"></i> ${v.qrStatusText || 'ตรวจพบ Mini QR Code ธนาคาร'}${bankLabel}</span>`;
    } else {
      detectedQrBox.className = 'col-span-2 flex items-center justify-between bg-red-50 px-3 py-1.5 rounded-xl border border-red-200';
      detectedQrText.innerText = '❌ ไม่พบ QR Code ในสลิป (ระบบกำหนดให้ต้องมี QR Code)';
      detectedQrText.className = 'font-bold text-red-600 text-xs';
    }
  }

  if (duplicateWarningBox && duplicateWarningText) {
    if (v.isDuplicateSlip) {
      duplicateWarningBox.classList.remove('hidden');
      duplicateWarningText.innerText = v.message || 'สลิปนี้เคยถูกส่งมาแล้วในออเดอร์ก่อนหน้า ไม่สามารถใช้สลิปซ้ำได้';
    } else {
      duplicateWarningBox.classList.add('hidden');
    }
  }

  if (detectedReceiverText) {
    if (v.isReceiverMatched) {
      detectedReceiverText.innerText = `${v.receiverName || 'พัชญ์ชามญชุ์'} ✅ (เข้าบัญชีร้าน)`;
      detectedReceiverText.className = 'font-bold text-emerald-800 text-xs';
    } else {
      detectedReceiverText.innerText = `${v.receiverName || 'ไม่พบบัญชีร้าน'} ❌ (ไม่ใช่บัญชีร้าน)`;
      detectedReceiverText.className = 'font-bold text-red-600 text-xs';
    }
  }

  if (v.isFakeOrAltered || v.status === 'FAKE_OR_ALTERED_SLIP') {
    // Fake / Altered slip detected
    card.classList.add('bg-red-50', 'border-red-300');
    iconContainer.className = 'w-8 h-8 rounded-full bg-red-600 text-white flex items-center justify-center shrink-0 shadow-sm';
    iconContainer.innerHTML = '<i data-lucide="shield-alert" class="w-5 h-5"></i>';
    title.className = 'text-sm font-bold text-red-900';
    title.innerText = '🚨 ตรวจพบความผิดปกติหรือการตัดต่อภาพสลิป';
    summary.className = 'text-xs text-red-700 font-bold';
    summary.innerText = v.message || 'ระบบตรวจพบความผิดปกติหรือการดัดแปลงภาพสลิป กรุณาใช้สลิปโอนเงินจริงจากแอปธนาคารเท่านั้น';

    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.classList.remove('opacity-50', 'cursor-not-allowed');
      confirmBtn.className = 'w-full bg-red-600 hover:bg-red-700 text-white font-semibold py-3.5 px-6 rounded-xl shadow-xs transition active:scale-[0.99] flex items-center justify-center gap-2 text-sm sm:text-base cursor-pointer';
      confirmBtn.innerHTML = '<i data-lucide="alert-triangle" class="w-5 h-5"></i><span>⚠️ สลิปไม่ถูกต้อง (คลิกเพื่อดูรายละเอียด)</span>';
    }
  } else if (v.status === 'FAILED_TRANSFER' || v.transferStatus === 'FAILED') {
    // Failed transfer
    card.classList.add('bg-red-50', 'border-red-300');
    iconContainer.className = 'w-8 h-8 rounded-full bg-red-600 text-white flex items-center justify-center shrink-0 shadow-sm';
    iconContainer.innerHTML = '<i data-lucide="x-circle" class="w-5 h-5"></i>';
    title.className = 'text-sm font-bold text-red-900';
    title.innerText = '❌ รายการโอนเงินในสลิปไม่สำเร็จ';
    summary.className = 'text-xs text-red-700 font-bold';
    summary.innerText = v.message || 'สลิปนี้ระบุว่าการโอนเงินไม่สำเร็จ (Failed Transaction) กรุณาตรวจสอบและแนบสลิปที่โอนเงินสำเร็จแล้วครับ';

    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.classList.remove('opacity-50', 'cursor-not-allowed');
      confirmBtn.className = 'w-full bg-red-600 hover:bg-red-700 text-white font-semibold py-3.5 px-6 rounded-xl shadow-xs transition active:scale-[0.99] flex items-center justify-center gap-2 text-sm sm:text-base cursor-pointer';
      confirmBtn.innerHTML = '<i data-lucide="alert-triangle" class="w-5 h-5"></i><span>⚠️ การโอนเงินไม่สำเร็จ (คลิกเพื่อดูรายละเอียด)</span>';
    }
  } else if (v.status === 'SCHEDULED_TRANSFER' || v.transferStatus === 'SCHEDULED') {
    // Scheduled transfer
    card.classList.add('bg-amber-50', 'border-amber-300');
    iconContainer.className = 'w-8 h-8 rounded-full bg-amber-600 text-white flex items-center justify-center shrink-0 shadow-sm';
    iconContainer.innerHTML = '<i data-lucide="clock" class="w-5 h-5"></i>';
    title.className = 'text-sm font-bold text-amber-900';
    title.innerText = '⚠️ สลิปเป็นการตั้งโอนล่วงหน้า';
    summary.className = 'text-xs text-amber-800 font-bold';
    summary.innerText = v.message || 'สลิปนี้เป็นการตั้งโอนล่วงหน้า (ยังไม่โอนเงินจริง)';

    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.classList.remove('opacity-50', 'cursor-not-allowed');
      confirmBtn.className = 'w-full bg-amber-600 hover:bg-amber-700 text-white font-semibold py-3.5 px-6 rounded-xl shadow-xs transition active:scale-[0.99] flex items-center justify-center gap-2 text-sm sm:text-base cursor-pointer';
      confirmBtn.innerHTML = '<i data-lucide="clock" class="w-5 h-5"></i><span>⚠️ สลิปตั้งโอนล่วงหน้า (คลิกเพื่อดูรายละเอียด)</span>';
    }
  } else if (!v.hasQrCode || v.status === 'NO_QR_CODE') {
    // Missing QR Code
    card.classList.add('bg-amber-50', 'border-amber-300');
    iconContainer.className = 'w-8 h-8 rounded-full bg-amber-600 text-white flex items-center justify-center shrink-0 shadow-sm';
    iconContainer.innerHTML = '<i data-lucide="qr-code" class="w-5 h-5"></i>';
    title.className = 'text-sm font-bold text-amber-900';
    title.innerText = '⚠️ ตรวจไม่พบ Mini QR Code ในรูปภาพสลิป';
    summary.className = 'text-xs text-amber-800 font-medium';
    summary.innerText = v.message || 'ระบบสแกนไม่พบ Mini QR Code บนสลิป คุณสามารถคลิกกดยืนยันเพื่อส่งรูปให้ทางร้านตรวจสอบด้วยตนเองได้ครับ';

    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.classList.remove('opacity-50', 'cursor-not-allowed');
      confirmBtn.className = 'w-full bg-amber-600 hover:bg-amber-700 text-white font-semibold py-3.5 px-6 rounded-xl shadow-xs transition active:scale-[0.99] flex items-center justify-center gap-2 text-sm sm:text-base cursor-pointer';
      confirmBtn.innerHTML = '<i data-lucide="alert-circle" class="w-5 h-5"></i><span>⚠️ สลิปไม่มี QR (คลิกเพื่อกดยืนยันส่งร้าน)</span>';
    }
  } else if (v.isDuplicateSlip || v.status === 'DUPLICATE_SLIP') {
    // Duplicate slip detected
    card.classList.add('bg-amber-50', 'border-amber-300');
    iconContainer.className = 'w-8 h-8 rounded-full bg-amber-600 text-white flex items-center justify-center shrink-0 shadow-sm';
    iconContainer.innerHTML = '<i data-lucide="shield-alert" class="w-5 h-5"></i>';
    title.className = 'text-sm font-bold text-amber-900';
    title.innerText = '⚠️ ตรวจพบสลิปซ้ำในระบบ';
    summary.className = 'text-xs text-amber-800 font-medium';
    summary.innerText = v.message || 'ตรวจพบว่าสลิปนี้เคยถูกส่งมาแล้ว หากท่านเพิ่งสั่งซื้อหรือล้างข้อมูล สามารถคลิกกดยืนยันส่งให้ร้านตรวจสอบได้ครับ';

    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.classList.remove('opacity-50', 'cursor-not-allowed');
      confirmBtn.className = 'w-full bg-amber-600 hover:bg-amber-700 text-white font-semibold py-3.5 px-6 rounded-xl shadow-xs transition active:scale-[0.99] flex items-center justify-center gap-2 text-sm sm:text-base cursor-pointer';
      confirmBtn.innerHTML = '<i data-lucide="alert-triangle" class="w-5 h-5"></i><span>⚠️ ตรวจพบสลิปซ้ำ (คลิกเพื่อกดยืนยันส่งร้าน)</span>';
    }
  } else if (v.status === 'VALID_AND_MATCHED' || v.isReadyToSave) {
    // Exact Match, Valid Date & Valid Shop Receiver!
    card.classList.add('bg-emerald-50', 'border-emerald-200');
    iconContainer.className = 'w-8 h-8 rounded-full bg-emerald-500 text-white flex items-center justify-center shrink-0 shadow-sm';
    iconContainer.innerHTML = '<i data-lucide="check-circle" class="w-5 h-5"></i>';
    title.className = 'text-sm font-bold text-emerald-900';
    title.innerText = '✅ ตรวจสอบ QR Code ในสลิปถูกต้อง!';
    summary.className = 'text-xs text-emerald-700 font-medium';
    summary.innerText = `ตรวจพบ Mini QR ธนาคาร (${v.bankName || 'ธนาคารไทย'}) | เลขอ้างอิง: ${v.transactionRef || '-'} | ยอดเงินตรง ${expectedAmount.toFixed(2)} บาท`;

    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.classList.remove('opacity-50', 'cursor-not-allowed');
      confirmBtn.className = 'w-full bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-3.5 px-6 rounded-xl shadow-xs transition active:scale-[0.99] flex items-center justify-center gap-2 text-sm sm:text-base cursor-pointer';
      confirmBtn.innerHTML = '<i data-lucide="check-circle" class="w-5 h-5"></i><span>✅ กดยืนยันการสั่งซื้อขนม (ส่งออเดอร์) 🐾</span>';
    }
  } else if (v.status === 'RECEIVER_MISMATCHED' || !v.isReceiverMatched) {
    // Receiver Mismatch
    card.classList.add('bg-amber-50', 'border-amber-200');
    iconContainer.className = 'w-8 h-8 rounded-full bg-amber-500 text-white flex items-center justify-center shrink-0 shadow-sm';
    iconContainer.innerHTML = '<i data-lucide="shield-alert" class="w-5 h-5"></i>';
    title.className = 'text-sm font-bold text-amber-900';
    title.innerText = '⚠️ บัญชีผู้รับในสลิปอาจไม่ตรงกับทางร้าน';
    summary.className = 'text-xs text-amber-700';
    summary.innerText = v.message || `ชื่อผู้รับในสลิป (${v.receiverName || 'ไม่ระบุ'}) ตรวจพบ Mini QR ถูกต้อง คุณสามารถคลิกกดยืนยันส่งให้ร้านตรวจสอบได้ครับ`;

    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.classList.remove('opacity-50', 'cursor-not-allowed');
      confirmBtn.className = 'w-full bg-amber-600 hover:bg-amber-700 text-white font-semibold py-3.5 px-6 rounded-xl shadow-xs transition active:scale-[0.99] flex items-center justify-center gap-2 text-sm sm:text-base cursor-pointer';
      confirmBtn.innerHTML = '<i data-lucide="alert-triangle" class="w-5 h-5"></i><span>⚠️ บัญชีผู้รับไม่ตรง (คลิกเพื่อกดยืนยันส่งร้าน)</span>';
    }
  } else if (v.status === 'AMOUNT_MISMATCHED' || (!v.isAmountMatched && v.detectedAmount !== null)) {
    const diff = v.amountDifference || (v.detectedAmount - expectedAmount);
    if (diff >= -0.05) {
      // Overpaid / exact match
      card.classList.add('bg-emerald-50', 'border-emerald-200');
      iconContainer.className = 'w-8 h-8 rounded-full bg-emerald-500 text-white flex items-center justify-center shrink-0 shadow-sm';
      iconContainer.innerHTML = '<i data-lucide="check-circle" class="w-5 h-5"></i>';
      title.className = 'text-sm font-bold text-emerald-900';
      title.innerText = '✅ ยอดเงินในสลิปครบถ้วน!';
      summary.className = 'text-xs text-emerald-700 font-medium';
      summary.innerText = `ยอดในสลิปโอนมา ${v.detectedAmount?.toFixed(2) || 0} บาท (ยอดสั่งซื้อ ${expectedAmount.toFixed(2)} บาท)`;

      if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.classList.remove('opacity-50', 'cursor-not-allowed');
        confirmBtn.className = 'w-full bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-3.5 px-6 rounded-xl shadow-xs transition active:scale-[0.99] flex items-center justify-center gap-2 text-sm sm:text-base cursor-pointer';
        confirmBtn.innerHTML = '<i data-lucide="check-circle" class="w-5 h-5"></i><span>✅ กดยืนยันการสั่งซื้อขนม (ยอดเงินครบถ้วน) 🐾</span>';
      }
    } else {
      // Underpaid
      card.classList.add('bg-amber-50', 'border-amber-300');
      iconContainer.className = 'w-8 h-8 rounded-full bg-amber-600 text-white flex items-center justify-center shrink-0 shadow-sm';
      iconContainer.innerHTML = '<i data-lucide="alert-circle" class="w-5 h-5"></i>';
      title.className = 'text-sm font-bold text-amber-900';
      title.innerText = '⚠️ ยอดเงินในสลิปน้อยกว่ายอดที่สั่งซื้อ!';
      summary.className = 'text-xs text-amber-800 font-bold';
      summary.innerText = `ยอดในสลิปโอนมา ${v.detectedAmount?.toFixed(2) || 0} บาท แต่มียอดสั่งซื้อ ${expectedAmount.toFixed(2)} บาท (ขาดอีก ${Math.abs(diff).toFixed(2)} บาท) ท่านสามารถกดยืนยันเพื่อให้ร้านตรวจสอบได้ครับ`;

      if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.classList.remove('opacity-50', 'cursor-not-allowed');
        confirmBtn.className = 'w-full bg-amber-600 hover:bg-amber-700 text-white font-semibold py-3.5 px-6 rounded-xl shadow-xs transition active:scale-[0.99] flex items-center justify-center gap-2 text-sm sm:text-base cursor-pointer';
        confirmBtn.innerHTML = `<i data-lucide="alert-circle" class="w-5 h-5"></i><span>⚠️ ยอดเงินไม่ตรง (คลิกเพื่อกดยืนยัน)</span>`;
      }
    }
  } else if (v.status === 'DATE_MISMATCHED' || !v.isDateToday) {
    // Date Mismatch (Old slip)
    card.classList.add('bg-emerald-50', 'border-emerald-200');
    iconContainer.className = 'w-8 h-8 rounded-full bg-emerald-500 text-white flex items-center justify-center shrink-0 shadow-sm';
    iconContainer.innerHTML = '<i data-lucide="calendar" class="w-5 h-5"></i>';
    title.className = 'text-sm font-bold text-emerald-900';
    title.innerText = 'ℹ️ ตรวจพบ Mini QR Code ถูกต้อง';
    summary.className = 'text-xs text-emerald-700 font-medium';
    summary.innerText = `ในสลิปตรวจพบวันที่ ${v.transferDate || 'วันอื่น'} ตรวจพบ QR ถูกต้อง (ระบบจะส่งให้ร้านตรวจสอบก่อนทำขนม)`;

    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.classList.remove('opacity-50', 'cursor-not-allowed');
      confirmBtn.className = 'w-full bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-3.5 px-6 rounded-xl shadow-xs transition active:scale-[0.99] flex items-center justify-center gap-2 text-sm sm:text-base cursor-pointer';
      confirmBtn.innerHTML = '<i data-lucide="check-circle" class="w-5 h-5"></i><span>✅ กดยืนยันการสั่งซื้อขนม (ส่งออเดอร์) 🐾</span>';
    }
  } else if (v.status === 'NOT_A_SLIP') {
    // Not a valid slip
    card.classList.add('bg-red-50', 'border-red-200');
    iconContainer.className = 'w-8 h-8 rounded-full bg-red-500 text-white flex items-center justify-center shrink-0 shadow-sm';
    iconContainer.innerHTML = '<i data-lucide="x-circle" class="w-5 h-5"></i>';
    title.className = 'text-sm font-bold text-red-900';
    title.innerText = '❌ ภาพที่แนบไม่ใช่สลิปการโอนเงิน';
    summary.className = 'text-xs text-red-700';
    summary.innerText = 'กรุณาตรวจสอบและอัปโหลดรูปภาพสลิปการโอนเงินธนาคารที่ชัดเจน';

    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.classList.remove('opacity-50', 'cursor-not-allowed');
      confirmBtn.className = 'w-full bg-red-600 hover:bg-red-700 text-white font-semibold py-3.5 px-6 rounded-xl shadow-xs transition active:scale-[0.99] flex items-center justify-center gap-2 text-sm sm:text-base cursor-pointer';
      confirmBtn.innerHTML = '<i data-lucide="alert-triangle" class="w-5 h-5"></i><span>⚠️ ภาพไม่ใช่สลิป (คลิกเพื่อดูรายละเอียด)</span>';
    }
  } else {
    // Manual review
    card.classList.add('bg-emerald-50', 'border-emerald-200');
    iconContainer.className = 'w-8 h-8 rounded-full bg-emerald-500 text-white flex items-center justify-center shrink-0 shadow-sm';
    iconContainer.innerHTML = '<i data-lucide="check-circle" class="w-5 h-5"></i>';
    title.className = 'text-sm font-bold text-emerald-900';
    title.innerText = 'ℹ️ ตรวจพบ Mini QR Code ถูกต้อง';
    summary.className = 'text-xs text-emerald-700 font-medium';
    summary.innerText = v.message || 'ตรวจพบ Mini QR ธนาคารเรียบร้อยแล้ว กดยืนยันเพื่อส่งออเดอร์ให้ทางร้านทำขนมได้เลยครับ';

    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.classList.remove('opacity-50', 'cursor-not-allowed');
      confirmBtn.className = 'w-full bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-3.5 px-6 rounded-xl shadow-xs transition active:scale-[0.99] flex items-center justify-center gap-2 text-sm sm:text-base cursor-pointer';
      confirmBtn.innerHTML = '<i data-lucide="check-circle" class="w-5 h-5"></i><span>✅ กดยืนยันการสั่งซื้อขนม (ส่งออเดอร์) 🐾</span>';
    }
  }

  syncMobileFloatingBtnState();
  if (window.lucide) lucide.createIcons();
}

// State for order history & tracking
let currentActiveReceiptOrderId = null;

// Helpers for localStorage
function getLocalOrderIds() {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_ORDERS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveOrderToLocalHistory(orderOrId) {
  if (!orderOrId) return;
  const orderId = typeof orderOrId === 'string' ? orderOrId : orderOrId.id;
  if (!orderId) return;

  try {
    const ids = getLocalOrderIds();
    if (!ids.includes(orderId)) {
      ids.unshift(orderId);
      localStorage.setItem(LOCAL_STORAGE_ORDERS_KEY, JSON.stringify(ids.slice(0, 50)));
    }
    if (typeof orderOrId === 'object' && orderOrId.id) {
      saveOrderToCache(orderOrId);
    }
  } catch (e) {
    console.warn('Failed to save order to localStorage:', e);
  }
  updateHistoryBadge();
}

function saveOrderToCache(order) {
  if (!order || !order.id) return;
  try {
    let cache = [];
    const raw = localStorage.getItem(LOCAL_STORAGE_CACHE_KEY);
    if (raw) cache = JSON.parse(raw) || [];
    const idx = cache.findIndex(o => o.id === order.id);
    if (idx >= 0) {
      cache[idx] = { ...cache[idx], ...order };
    } else {
      cache.unshift(order);
    }
    localStorage.setItem(LOCAL_STORAGE_CACHE_KEY, JSON.stringify(cache.slice(0, 50)));
  } catch (e) {}
}

function getCachedOrders() {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_CACHE_KEY);
    return raw ? JSON.parse(raw) || [] : [];
  } catch (e) {
    return [];
  }
}

function updateHistoryBadge() {
  const badge = document.getElementById('headerHistoryCountBadge');
  if (!badge) return;
  const ids = getLocalOrderIds();
  if (ids.length > 0) {
    badge.innerText = ids.length;
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

// Persistent Device ID across reloads, browser closing, iOS Safari / LINE in-app webview
function getDeviceId() {
  const DEVICE_COOKIE_NAME = 'snack_maew_device_id';
  let deviceId = null;

  // 1. Try reading from localStorage
  try {
    deviceId = localStorage.getItem('snack_maew_device_id');
  } catch (e) {}

  // 2. Try reading from cookie if localStorage was empty or cleared
  if (!deviceId) {
    const match = document.cookie.match(new RegExp('(?:^|;\\s*)' + DEVICE_COOKIE_NAME + '=([^;]*)'));
    if (match && match[1]) {
      deviceId = decodeURIComponent(match[1]);
    }
  }

  // 3. If still no deviceId, generate a persistent device ID
  if (!deviceId) {
    deviceId = 'dev_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 10);
  }

  // 4. Save to both localStorage and cookie (10 years)
  try {
    localStorage.setItem('snack_maew_device_id', deviceId);
  } catch (e) {}

  try {
    const expires = new Date(Date.now() + 10 * 365 * 24 * 60 * 60 * 1000).toUTCString();
    document.cookie = `${DEVICE_COOKIE_NAME}=${encodeURIComponent(deviceId)}; expires=${expires}; path=/; SameSite=Lax`;
  } catch (e) {}

  return deviceId;
}

let latestActiveDeviceOrder = null;

// Synchronize device orders from cloud (Mobile memory across browser close)
async function syncDeviceOrdersFromCloud() {
  const banner = document.getElementById('deviceActiveOrdersBanner');
  if (!banner) return;

  try {
    const localIds = getLocalOrderIds();
    const hasSubmitted = localStorage.getItem(LOCAL_STORAGE_SUBMITTED_KEY);

    // If device has no local IDs and never submitted an order on this device, it is a completely clean device
    if (localIds.length === 0 && !hasSubmitted) {
      banner.classList.add('hidden');
      latestActiveDeviceOrder = null;
      return;
    }

    const deviceId = getDeviceId();
    const savedPhone = localStorage.getItem('snack_maew_customer_phone');
    const params = new URLSearchParams();
    if (deviceId) params.append('deviceId', deviceId);
    if (localIds.length > 0) params.append('ids', localIds.join(','));
    if (savedPhone && savedPhone.trim().length >= 8) params.append('phone', savedPhone.trim());
    params.append('_t', Date.now());

    const res = await fetch(`/api/orders-history?${params.toString()}`, { cache: 'no-store' });
    const data = await res.json();
    const banner = document.getElementById('deviceActiveOrdersBanner');

    if (data.success && Array.isArray(data.data) && data.data.length > 0) {
      const orders = data.data;

      // Check for active (in-progress) orders belonging to THIS device
      const activeOrders = orders.filter(o =>
        ['pending', 'verified', 'preparing', 'prepared'].includes(o.orderStatus)
      );

      if (banner) {
        if (activeOrders.length > 0) {
          latestActiveDeviceOrder = activeOrders[0];
          const badgeStatus = document.getElementById('activeOrderBadgeStatus');
          const idText = document.getElementById('activeOrderIdText');
          const countBadge = document.getElementById('deviceActiveOrdersCount');
          const previewText = document.getElementById('deviceActiveOrderPreview');
          const mainText = document.getElementById('deviceActiveOrdersText');
          const statusInfo = getOrderStatusInfo(latestActiveDeviceOrder.orderStatus);

          if (badgeStatus) {
            badgeStatus.className = `text-[10px] sm:text-xs font-medium px-2 py-0.5 rounded-full border ${statusInfo.badgeClass}`;
            badgeStatus.innerText = statusInfo.label;
          }
          if (idText) {
            idText.innerText = `${latestActiveDeviceOrder.id} • ${latestActiveDeviceOrder.customerName} (${latestActiveDeviceOrder.totalPrice.toLocaleString()} ฿)`;
          }
          if (countBadge) countBadge.innerText = `${activeOrders.length} รายการ`;
          if (mainText) mainText.innerText = `คุณมี ${activeOrders.length} ออเดอร์กำลังดำเนินการ: ${statusInfo.label}`;
          if (previewText) {
            const itemsSummary = (latestActiveDeviceOrder.items || []).map(i => `${i.name} × ${i.quantity}`).join(', ');
            previewText.innerText = `รหัส: ${latestActiveDeviceOrder.id} • ${latestActiveDeviceOrder.customerName} (${latestActiveDeviceOrder.totalPrice.toLocaleString()} ฿) - ${itemsSummary}`;
          }

          banner.classList.remove('hidden');
          if (window.lucide) lucide.createIcons();
        } else {
          banner.classList.add('hidden');
          latestActiveDeviceOrder = null;
        }
      }
    } else {
      if (banner) banner.classList.add('hidden');
      latestActiveDeviceOrder = null;
    }
  } catch (err) {
    console.warn('Could not sync device orders from cloud:', err);
  }
}

// Open active order from banner
function openActiveOrderFromBanner() {
  if (latestActiveDeviceOrder) {
    showReceiptModal(latestActiveDeviceOrder);
  } else {
    openOrderHistoryModal();
  }
}

// Order Status definitions & styles
function getOrderStatusInfo(status) {
  switch (status) {
    case 'preparing':
      return {
        label: '👨‍🍳 กำลังเตรียมขนม',
        step: 2,
        progressPercent: '60%',
        badgeClass: 'bg-blue-100 text-blue-800 border-blue-200',
        detail: '👨‍🍳 ร้านแม้วกำลังอบและจัดเตรียมขนมสดใหม่ตามออเดอร์ของคุณอย่างตั้งใจ',
        step1Active: true,
        step2Active: true,
        step3Active: false,
        step4Active: false
      };
    case 'prepared':
      return {
        label: '🍰 เตรียมขนมเสร็จแล้ว',
        step: 3,
        progressPercent: '85%',
        badgeClass: 'bg-amber-100 text-amber-900 border-amber-300',
        detail: '🍰 ร้านแม้วทำขนมเสร็จเรียบร้อยแล้ว พร้อมส่งมอบให้คุณจ้า 🐾',
        step1Active: true,
        step2Active: true,
        step3Active: true,
        step4Active: false
      };
    case 'delivered':
      return {
        label: '🚚 ส่งมอบเรียบร้อย',
        step: 4,
        progressPercent: '100%',
        badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200',
        detail: '🚚 ขนมส่งมอบเรียบร้อยแล้ว หรือพร้อมให้คุณรับประทานแล้ว ทานให้อร่อยนะจ๊ะ! 🐾',
        step1Active: true,
        step2Active: true,
        step3Active: true,
        step4Active: true
      };
    case 'cancelled':
      return {
        label: '❌ ยกเลิกคำสั่งซื้อ',
        step: -1,
        progressPercent: '0%',
        badgeClass: 'bg-red-100 text-red-800 border-red-200',
        detail: '❌ คำสั่งซื้อนี้ถูกยกเลิกแล้ว หากมีข้อสงสัยสามารถติดต่อร้านได้โดยตรงครับ',
        step1Active: false,
        step2Active: false,
        step3Active: false,
        step4Active: false
      };
    case 'pending':
      return {
        label: '⏳ รอร้านตรวจสอบสลิป',
        step: 0,
        progressPercent: '15%',
        badgeClass: 'bg-amber-100 text-amber-800 border-amber-200',
        detail: '⏳ ส่งสลิปเรียบร้อยแล้ว! ร้านแม้วกำลังตรวจสอบสลิปและจะเริ่มทำขนมให้คุณในไม่ช้าจ้า 🐾',
        step1Active: false,
        step2Active: false,
        step3Active: false,
        step4Active: false
      };
    case 'verified':
      return {
        label: '🟢 ยืนยันสลิปแล้ว',
        step: 1,
        progressPercent: '35%',
        badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200',
        detail: '🟢 ร้านแม้วตรวจสอบและยืนยันสลิปเรียบร้อยแล้ว กำลังจัดเตรียมคิวทำขนมสดใหม่ให้คุณครับ 🍰',
        step1Active: true,
        step2Active: false,
        step3Active: false,
        step4Active: false
      };
    default:
      return {
        label: '⏳ รอตรวจสอบสลิป',
        step: 0,
        progressPercent: '15%',
        badgeClass: 'bg-amber-100 text-amber-800 border-amber-200',
        detail: '⏳ ส่งสลิปเรียบร้อยแล้ว! รอทางร้านตรวจสอบสลิป',
        step1Active: false,
        step2Active: false,
        step3Active: false,
        step4Active: false
      };
  }
}

// Render Status Stepper in Receipt Modal (4 Steps)
function renderReceiptStatus(order) {
  const statusInfo = getOrderStatusInfo(order.orderStatus);
  const progressLine = document.getElementById('modalStatusProgressLine');
  const step1Icon = document.getElementById('modalStep1Icon');
  const step2Icon = document.getElementById('modalStep2Icon');
  const step3Icon = document.getElementById('modalStep3Icon');
  const step4Icon = document.getElementById('modalStep4Icon');
  const step1Text = document.getElementById('modalStep1Text');
  const step2Text = document.getElementById('modalStep2Text');
  const step3Text = document.getElementById('modalStep3Text');
  const step4Text = document.getElementById('modalStep4Text');
  const detailBox = document.getElementById('modalStatusDetailBox');

  if (progressLine) progressLine.style.width = statusInfo.progressPercent;

  if (order.orderStatus === 'cancelled') {
    if (step1Icon) step1Icon.className = 'w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-red-500 text-white flex items-center justify-center text-xs font-bold';
    if (step2Icon) step2Icon.className = 'w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-slate-200 text-slate-400 flex items-center justify-center text-xs font-bold';
    if (step3Icon) step3Icon.className = 'w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-slate-200 text-slate-400 flex items-center justify-center text-xs font-bold';
    if (step4Icon) step4Icon.className = 'w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-slate-200 text-slate-400 flex items-center justify-center text-xs font-bold';
    if (detailBox) {
      detailBox.className = 'bg-red-50 p-2.5 rounded-xl border border-red-200 text-xs text-center font-bold text-red-800';
      detailBox.innerText = statusInfo.detail;
    }
    return;
  }

  // Step 1: ยืนยันสลิป
  if (step1Icon) {
    step1Icon.className = statusInfo.step1Active
      ? 'w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-stone-900 text-white flex items-center justify-center text-xs font-medium shadow-2xs transition'
      : 'w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-stone-200 text-stone-600 flex items-center justify-center text-xs font-medium';
    step1Icon.innerHTML = statusInfo.step1Active ? '✓' : '1';
  }
  if (step1Text) {
    step1Text.className = statusInfo.step1Active ? 'text-[9px] sm:text-[10px] font-medium text-stone-900' : 'text-[9px] sm:text-[10px] font-normal text-stone-500';
  }

  // Step 2: กำลังทำ
  if (step2Icon) {
    step2Icon.className = statusInfo.step2Active
      ? 'w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-stone-900 text-white flex items-center justify-center text-xs font-medium shadow-2xs transition'
      : 'w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-stone-200 text-stone-600 flex items-center justify-center text-xs font-medium';
    step2Icon.innerHTML = statusInfo.step2Active ? (statusInfo.step3Active ? '✓' : '👨‍🍳') : '2';
  }
  if (step2Text) {
    step2Text.className = statusInfo.step2Active ? 'text-[9px] sm:text-[10px] font-medium text-stone-900' : 'text-[9px] sm:text-[10px] font-normal text-stone-500';
  }

  // Step 3: ขนมเสร็จแล้ว 🍰
  if (step3Icon) {
    step3Icon.className = statusInfo.step3Active
      ? 'w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-stone-900 text-white flex items-center justify-center text-xs font-medium shadow-2xs transition'
      : 'w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-stone-200 text-stone-600 flex items-center justify-center text-xs font-medium';
    step3Icon.innerHTML = statusInfo.step3Active ? (statusInfo.step4Active ? '✓' : '🍰') : '3';
  }
  if (step3Text) {
    step3Text.className = statusInfo.step3Active ? 'text-[9px] sm:text-[10px] font-medium text-stone-900' : 'text-[9px] sm:text-[10px] font-normal text-stone-500';
  }

  // Step 4: ส่งมอบแล้ว 🚚
  if (step4Icon) {
    step4Icon.className = statusInfo.step4Active
      ? 'w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-stone-900 text-white flex items-center justify-center text-xs font-medium shadow-2xs transition'
      : 'w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-stone-200 text-stone-600 flex items-center justify-center text-xs font-medium';
    step4Icon.innerHTML = statusInfo.step4Active ? '✓' : '4';
  }
  if (step4Text) {
    step4Text.className = statusInfo.step4Active ? 'text-[9px] sm:text-[10px] font-medium text-stone-900' : 'text-[9px] sm:text-[10px] font-normal text-stone-500';
  }

  // Detail box
  if (detailBox) {
    detailBox.className = 'bg-white p-2.5 rounded-xl border border-stone-200 text-xs text-center font-normal text-stone-700 shadow-2xs';
    detailBox.innerText = statusInfo.detail;
  }
}

// Refresh active receipt status in modal
async function refreshActiveReceiptStatus() {
  if (!currentActiveReceiptOrderId) return;
  try {
    const res = await fetch(`/api/orders/${currentActiveReceiptOrderId}`);
    const data = await res.json();
    if (data.success && data.order) {
      renderReceiptStatus(data.order);
      const Toast = Swal.mixin({
        toast: true,
        position: 'top-end',
        showConfirmButton: false,
        timer: 1500,
        timerProgressBar: true
      });
      Toast.fire({
        icon: 'info',
        title: `สถานะล่าสุด: ${getOrderStatusInfo(data.order.orderStatus).label}`
      });
    }
  } catch (e) {
    console.error('Failed to refresh order status:', e);
  }
}

// Show receipt success modal with live status
function showReceiptModal(order) {
  currentActiveReceiptOrderId = order.id;
  saveOrderToLocalHistory(order);

  document.getElementById('modalOrderId').innerText = order.id;
  document.getElementById('modalCustomerName').innerText = order.customerName;
  document.getElementById('modalOrderDate').innerText = new Date(order.createdAt).toLocaleString('th-TH');
  document.getElementById('modalTotalPrice').innerText = `${order.totalPrice.toLocaleString()} บาท`;

  const phoneRow = document.getElementById('modalCustomerPhoneRow');
  const phoneEl = document.getElementById('modalCustomerPhone');
  if (phoneRow && phoneEl) {
    if (order.customerPhone) {
      phoneEl.innerText = order.customerPhone;
      phoneRow.classList.remove('hidden');
    } else {
      phoneRow.classList.add('hidden');
    }
  }

  const emailRow = document.getElementById('modalCustomerEmailRow');
  const emailEl = document.getElementById('modalCustomerEmail');
  if (emailRow && emailEl) {
    if (order.customerEmail) {
      emailEl.innerText = order.customerEmail;
      emailRow.classList.remove('hidden');
    } else {
      emailRow.classList.add('hidden');
    }
  }

  const addrRow = document.getElementById('modalCustomerAddressRow');
  const addrEl = document.getElementById('modalCustomerAddress');
  if (addrRow && addrEl) {
    const addr = order.shippingAddress || order.customerAddress;
    if (addr) {
      addrEl.innerText = addr;
      addrEl.title = addr;
      addrRow.classList.remove('hidden');
    } else {
      addrRow.classList.add('hidden');
    }
  }

  const modalDeviceEl = document.getElementById('modalDeviceModel');
  if (modalDeviceEl) {
    const d = order.deviceInfo || (order.slipVerification && order.slipVerification.deviceInfo) || {};
    const model = order.deviceModel || d.summary || d.deviceModel || 'อุปกรณ์มือถือ';
    modalDeviceEl.innerText = `📱 ${model}`;
  }

  const itemsListEl = document.getElementById('modalItemsList');
  itemsListEl.innerHTML = (order.items || []).map(item => `
    <div class="flex justify-between text-xs text-slate-700">
      <span>${escapeHtml(item.name)} (${Number(item.quantity) || 1} ${escapeHtml(item.unit)})</span>
      <span class="font-bold">${Number(item.subtotal || 0).toLocaleString()} ฿</span>
    </div>
  `).join('');

  const statusEl = document.getElementById('modalSlipStatus');
  if (order.orderStatus === 'verified' || order.orderStatus === 'preparing' || order.orderStatus === 'prepared' || order.orderStatus === 'delivered') {
    statusEl.className = 'font-bold px-2.5 py-0.5 rounded-full text-xs bg-emerald-100 text-emerald-700';
    statusEl.innerText = `✅ ร้านยืนยันสลิปแล้ว (${order.totalPrice.toLocaleString()} บาท)`;
  } else {
    statusEl.className = 'font-bold px-2.5 py-0.5 rounded-full text-xs bg-amber-100 text-amber-800';
    statusEl.innerText = '⏳ แนบสลิปแล้ว (รอร้านตรวจสอบ)';
  }

  // Display attached slip preview in receipt
  const slipSection = document.getElementById('modalSlipSection');
  const slipImg = document.getElementById('modalSlipImg');
  const slipSrc = order.slipBase64 || (order.slipVerification && order.slipVerification.slipBase64) || order.slipImage || uploadedSlipUrl || '';
  if (slipSection && slipImg) {
    if (slipSrc) {
      slipImg.src = slipSrc;
      slipSection.classList.remove('hidden');
    } else {
      slipSection.classList.add('hidden');
    }
  }

  renderReceiptStatus(order);

  document.getElementById('receiptModal').classList.remove('hidden');
  if (window.lucide) lucide.createIcons();

  startReceiptPolling();
}

let receiptPollInterval = null;

function startReceiptPolling() {
  if (receiptPollInterval) clearInterval(receiptPollInterval);
  receiptPollInterval = setInterval(async () => {
    if (!currentActiveReceiptOrderId) {
      stopReceiptPolling();
      return;
    }
    const modal = document.getElementById('receiptModal');
    if (!modal || modal.classList.contains('hidden')) {
      stopReceiptPolling();
      return;
    }
    try {
      const res = await fetch(`/api/orders/${currentActiveReceiptOrderId}`);
      const data = await res.json();
      if (data.success && data.order) {
        renderReceiptStatus(data.order);
      }
    } catch (e) {}
  }, 4000);
}

function stopReceiptPolling() {
  if (receiptPollInterval) {
    clearInterval(receiptPollInterval);
    receiptPollInterval = null;
  }
}

function closeReceiptModal() {
  stopReceiptPolling();
  document.getElementById('receiptModal').classList.add('hidden');
}

// Open Order History Modal
function openOrderHistoryModal() {
  const modal = document.getElementById('orderHistoryModal');
  if (modal) {
    modal.classList.remove('hidden');
    loadOrderHistory();
    if (window.lucide) lucide.createIcons();
  }
}

function closeOrderHistoryModal() {
  const modal = document.getElementById('orderHistoryModal');
  if (modal) modal.classList.add('hidden');
}

// Load customer order history
async function loadOrderHistory(searchQuery = '') {
  const container = document.getElementById('orderHistoryList');
  if (!container) return;
  const countText = document.getElementById('orderHistoryCountText');
  container.innerHTML = `
    <div class="py-12 text-center text-stone-400 space-y-2">
      <div class="spinner mx-auto"></div>
      <p class="text-xs">กำลังโหลดประวัติคำสั่งซื้อ...</p>
    </div>
  `;

  try {
    const localIds = getLocalOrderIds();
    const hasSubmitted = localStorage.getItem(LOCAL_STORAGE_SUBMITTED_KEY);

    // If no search query and no orders recorded on this device, immediately render empty state
    if (!searchQuery && localIds.length === 0 && !hasSubmitted) {
      renderEmptyOrderHistory('ยังไม่มีประวัติการสั่งซื้อบนอุปกรณ์นี้');
      if (countText) countText.innerText = 'มีทั้งหมด 0 รายการ';
      return;
    }

    const deviceId = getDeviceId();
    const savedPhone = localStorage.getItem('snack_maew_customer_phone');

    let url = '/api/orders-history';
    const params = new URLSearchParams();

    if (searchQuery && searchQuery.trim()) {
      params.append('query', searchQuery.trim());
    } else {
      if (deviceId) params.append('deviceId', deviceId);
      if (localIds.length > 0) params.append('ids', localIds.join(','));
      if (savedPhone && savedPhone.trim().length >= 8) params.append('phone', savedPhone.trim());
    }
    params.append('_t', Date.now());
    url += `?${params.toString()}`;

    const res = await fetch(url, { cache: 'no-store' });
    const data = await res.json();

    if (data.success && data.data && data.data.length > 0) {
      // Save matched orders into local device cache
      data.data.forEach(o => {
        saveOrderToLocalHistory(o);
      });
      updateHistoryBadge();

      renderOrderHistoryList(data.data);
      if (countText) countText.innerText = `พบทั้งหมด ${data.data.length} รายการ`;
    } else {
      // Fallback: check device local cache if server restarted or network wiped
      const cached = getCachedOrders();
      let matchedCached = [];
      if (searchQuery && searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        matchedCached = cached.filter(o =>
          (o.id && o.id.toLowerCase().includes(q)) ||
          (o.customerPhone && o.customerPhone.includes(q)) ||
          (o.customerName && o.customerName.toLowerCase().includes(q))
        );
      } else {
        matchedCached = cached;
      }

      if (matchedCached.length > 0) {
        renderOrderHistoryList(matchedCached);
        if (countText) countText.innerText = `พบทั้งหมด ${matchedCached.length} รายการ (บันทึกในเครื่อง)`;
      } else {
        renderEmptyOrderHistory(searchQuery ? `ไม่พบรายการสั่งซื้อที่ตรงกับ "${searchQuery}"` : null);
        if (countText) countText.innerText = 'มีทั้งหมด 0 รายการ';
      }
    }
  } catch (err) {
    console.error('Failed to load history from cloud:', err);
    // Offline / fallback to local device cache
    const cached = getCachedOrders();
    if (cached.length > 0) {
      renderOrderHistoryList(cached);
      if (countText) countText.innerText = `พบทั้งหมด ${cached.length} รายการ (บันทึกในเครื่อง)`;
    } else {
      container.innerHTML = `
        <div class="p-6 text-center text-stone-500 text-xs">
          เกิดข้อผิดพลาดในการโหลดข้อมูล กรุณาลองใหม่อีกครั้ง
        </div>
      `;
    }
  }
}

function renderEmptyOrderHistory(customMsg = null) {
  const container = document.getElementById('orderHistoryList');
  container.innerHTML = `
    <div class="py-10 px-4 text-center text-stone-400 space-y-3 bg-stone-50/70 rounded-2xl border border-dashed border-stone-200">
      <div class="w-12 h-12 rounded-full bg-stone-100 text-stone-700 text-xl flex items-center justify-center mx-auto border border-stone-200">
        🐾
      </div>
      <div class="space-y-1">
        <p class="font-medium text-stone-800 text-sm">${customMsg || 'ยังไม่มีประวัติการสั่งซื้อบนอุปกรณ์นี้'}</p>
        <p class="text-xs text-stone-400 max-w-sm mx-auto">
          หากเคยสั่งซื้อไว้ สามารถพิมพ์เบอร์โทรศัพท์ที่เคยใช้ หรือรหัสออเดอร์ (MW-...) ในช่องค้นหาด้านบน เพื่อดึงข้อมูลมายังเครื่องนี้ได้ครับ
        </p>
      </div>
    </div>
  `;
  if (window.lucide) lucide.createIcons();
}

// Clear order history stored on this device
function clearDeviceOrderHistory(silent = false) {
  localStorage.removeItem(LOCAL_STORAGE_ORDERS_KEY);
  localStorage.removeItem(LOCAL_STORAGE_SUBMITTED_KEY);
  localStorage.removeItem(LOCAL_STORAGE_CART_KEY);
  localStorage.removeItem(LOCAL_STORAGE_CACHE_KEY);
  localStorage.removeItem('snack_maew_customer_name');
  localStorage.removeItem('snack_maew_customer_phone');
  localStorage.removeItem('snack_maew_customer_email');
  localStorage.removeItem('snack_maew_customer_address');
  localStorage.removeItem('snack_maew_customer_note');
  localStorage.removeItem('snack_maew_device_id');
  sessionStorage.clear();
  document.cookie = 'snack_maew_device_id=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/;';
  
  latestActiveDeviceOrder = null;
  updateHistoryBadge();

  const banner = document.getElementById('deviceActiveOrdersBanner');
  if (banner) banner.classList.add('hidden');

  const nameInput = document.getElementById('customerName');
  const phoneInput = document.getElementById('customerPhone');
  const emailInput = document.getElementById('customerEmail');
  const addressInput = document.getElementById('customerAddress');
  const noteInput = document.getElementById('customerNote');
  if (nameInput) nameInput.value = '';
  if (phoneInput) phoneInput.value = '';
  if (emailInput) emailInput.value = '';
  if (addressInput) addressInput.value = '';
  if (noteInput) noteInput.value = '';

  const searchInput = document.getElementById('historySearchInput');
  if (searchInput) searchInput.value = '';

  renderEmptyOrderHistory('ล้างข้อมูลบนอุปกรณ์นี้เรียบร้อยแล้ว');
  const countText = document.getElementById('orderHistoryCountText');
  if (countText) countText.innerText = 'มีทั้งหมด 0 รายการ';

  if (!silent && window.Swal) {
    Swal.fire({
      icon: 'success',
      title: 'ลบประวัติการสั่งซื้อเรียบร้อยแล้ว 🗑️',
      text: 'ล้างข้อมูลและประวัติบนอุปกรณ์นี้ทั้งหมดแล้วครับ',
      timer: 1600,
      showConfirmButton: false
    });
  }
}

// Confirmation modal before clearing device history
async function confirmClearDeviceOrderHistory() {
  const ask = await Swal.fire({
    icon: 'warning',
    title: 'ลบประวัติการสั่งซื้อ?',
    text: 'คุณต้องการล้างประวัติคำสั่งซื้อทั้งหมดที่บันทึกไว้บนอุปกรณ์นี้ใช่หรือไม่?',
    showCancelButton: true,
    confirmButtonText: '🗑️ ยืนยันลบประวัติ',
    cancelButtonText: 'ยกเลิก',
    confirmButtonColor: '#ef4444',
    cancelButtonColor: '#78716c'
  });

  if (ask.isConfirmed) {
    clearDeviceOrderHistory();
  }
}

// Remove single order from device history
function removeSingleOrderFromHistory(orderId) {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_ORDERS_KEY);
    let ids = raw ? JSON.parse(raw) : [];
    ids = ids.filter(id => id !== orderId);
    if (ids.length > 0) {
      localStorage.setItem(LOCAL_STORAGE_ORDERS_KEY, JSON.stringify(ids));
    } else {
      localStorage.removeItem(LOCAL_STORAGE_ORDERS_KEY);
      localStorage.removeItem(LOCAL_STORAGE_SUBMITTED_KEY);
    }

    try {
      let cache = getCachedOrders();
      cache = cache.filter(o => o.id !== orderId);
      if (cache.length > 0) localStorage.setItem(LOCAL_STORAGE_CACHE_KEY, JSON.stringify(cache));
      else localStorage.removeItem(LOCAL_STORAGE_CACHE_KEY);
    } catch (e) {}

    if (latestActiveDeviceOrder && latestActiveDeviceOrder.id === orderId) {
      latestActiveDeviceOrder = null;
      const banner = document.getElementById('deviceActiveOrdersBanner');
      if (banner) banner.classList.add('hidden');
    }

    updateHistoryBadge();
    loadOrderHistory();
    syncDeviceOrdersFromCloud();

    Swal.fire({
      icon: 'success',
      title: 'ลบรายการนี้แล้ว',
      text: `ลบออเดอร์ ${orderId} ออกจากประวัติบนเครื่องนี้เรียบร้อยครับ`,
      timer: 1500,
      showConfirmButton: false
    });
  } catch (e) {
    console.error('Error removing single order:', e);
  }
}

function renderOrderHistoryList(orders) {
  const container = document.getElementById('orderHistoryList');
  container.innerHTML = '';

  orders.forEach(order => {
    const statusInfo = getOrderStatusInfo(order.orderStatus);
    const dateFormatted = new Date(order.createdAt).toLocaleString('th-TH', {
      day: 'numeric',
      month: 'short',
      year: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });

    const itemsSummary = (order.items || []).map(i => `${escapeHtml(i.name)} × ${Number(i.quantity) || 1}`).join(', ');

    const card = document.createElement('div');
    card.className = 'bg-white p-4 rounded-xl border border-stone-200 shadow-2xs hover:border-stone-300 transition space-y-3';
    card.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 pb-2.5">
        <div>
          <div class="font-mono font-semibold text-stone-900 text-xs flex items-center gap-1.5">
            <span>${escapeHtml(order.id)}</span>
          </div>
          <div class="text-[11px] text-stone-400 flex items-center gap-1.5 mt-0.5">
            <span>${escapeHtml(dateFormatted)}</span>
            <span class="text-[10px] text-stone-600 bg-stone-100 px-1.5 py-0.2 rounded font-sans">📱 ${escapeHtml(order.deviceModel || 'อุปกรณ์มือถือ')}</span>
          </div>
        </div>
        <span class="px-2.5 py-0.5 rounded-full text-xs font-medium border ${statusInfo.badgeClass}">
          ${statusInfo.label}
        </span>
      </div>

      <!-- Items & Price -->
      <div class="flex items-center justify-between text-xs text-stone-700">
        <div class="font-normal text-stone-700 line-clamp-1 pr-2" title="${itemsSummary}">
          🍪 ${itemsSummary || 'รายการขนม'}
        </div>
        <div class="font-semibold text-stone-900 text-sm shrink-0">
          ${order.totalPrice.toLocaleString()} ฿
        </div>
      </div>

      <!-- Mini Stepper Indicator -->
      <div class="bg-stone-50 p-2.5 rounded-xl border border-stone-200/80 text-[11px] space-y-1.5">
        <div class="flex justify-between items-center text-stone-500 font-medium text-[10px]">
          <span class="${statusInfo.step1Active ? 'text-stone-900 font-semibold' : ''}">1. ยืนยันสลิป</span>
          <span class="${statusInfo.step2Active ? 'text-stone-900 font-semibold' : ''}">2. กำลังทำ</span>
          <span class="${statusInfo.step3Active ? 'text-stone-900 font-semibold' : ''}">3. เสร็จแล้ว 🍰</span>
          <span class="${statusInfo.step4Active ? 'text-stone-900 font-semibold' : ''}">4. ส่งมอบ 🚚</span>
        </div>
        <div class="w-full bg-stone-200 h-1 rounded-full overflow-hidden">
          <div class="bg-stone-900 h-full rounded-full transition-all" style="width: ${statusInfo.progressPercent}"></div>
        </div>
        <p class="text-stone-600 text-[11px] font-normal pt-0.5">
          ${statusInfo.detail}
        </p>
      </div>

      <!-- Action Buttons -->
      <div class="pt-1 flex items-center justify-end gap-2">
        <button
          type="button"
          onclick="removeSingleOrderFromHistory('${order.id}')"
          class="bg-white hover:bg-red-50 text-stone-500 hover:text-red-600 px-2.5 py-1.5 rounded-lg text-xs font-medium transition border border-stone-200 hover:border-red-200 flex items-center gap-1 cursor-pointer"
          title="ลบรายการนี้ออกจากประวัติบนเครื่องนี้"
        >
          <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
          <span>ลบ</span>
        </button>
        <button
          type="button"
          onclick="viewOrderDetailFromHistory('${order.id}')"
          class="bg-stone-50 hover:bg-stone-100 text-stone-700 px-3 py-1.5 rounded-lg text-xs font-medium transition border border-stone-200 flex items-center gap-1 cursor-pointer"
        >
          <i data-lucide="receipt" class="w-3.5 h-3.5 text-stone-500"></i>
          <span>ดูใบเสร็จ & ติดตาม</span>
        </button>
      </div>
    `;

    container.appendChild(card);
  });

  if (window.lucide) lucide.createIcons();
}

function searchOrderHistory() {
  const input = document.getElementById('historySearchInput');
  const query = input ? input.value.trim() : '';
  loadOrderHistory(query);
}

async function viewOrderDetailFromHistory(orderId) {
  try {
    const res = await fetch(`/api/orders/${orderId}`);
    const data = await res.json();
    if (data.success && data.order) {
      closeOrderHistoryModal();
      showReceiptModal(data.order);
      return;
    }
    
    // Fallback: check device local cache if server is offline or refreshed
    const cached = getCachedOrders().find(o => o.id === orderId);
    if (cached) {
      closeOrderHistoryModal();
      showReceiptModal(cached);
      return;
    }

    Swal.fire({
      icon: 'error',
      title: 'ไม่พบข้อมูลออเดอร์',
      text: 'ไม่สามารถโหลดข้อมูลคำสั่งซื้อนี้ได้'
    });
  } catch (e) {
    console.error('Error viewing order detail:', e);
    const cached = getCachedOrders().find(o => o.id === orderId);
    if (cached) {
      closeOrderHistoryModal();
      showReceiptModal(cached);
      return;
    }
  }
}

// Reset form after successful order
function resetOrderForm() {
  selectedItems = {};
  clearCartLocalStorage();
  removeSlip();
  renderSnacksGrid();
  updateOrderSummary();
}

// =======================================================
// MOBILE UX HELPER FUNCTIONS
// =======================================================

// Download or open PromptPay QR code for mobile bank app upload
function downloadQrCode() {
  const qrImg = document.getElementById('promptpayQrImg');
  if (!qrImg || !qrImg.src) {
    Swal.fire({
      icon: 'info',
      title: 'ไม่พบรูป QR Code',
      text: 'กรุณารอโหลดสักครู่ หรือเลือกรายการขนมก่อนนะจ๊ะ',
      confirmButtonColor: '#f97316'
    });
    return;
  }

  // Create temporary anchor to trigger direct download
  const link = document.createElement('a');
  link.href = qrImg.src;
  link.download = `PromptPay-QR-SnackByMaew-${Date.now()}.png`;
  link.target = '_blank';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  Swal.fire({
    icon: 'success',
    title: 'บันทึกรูป QR แล้ว 📥',
    html: `
      <div class="text-xs text-slate-600 space-y-2 text-left bg-orange-50 p-3.5 rounded-xl border border-orange-200">
        <p class="font-bold text-orange-900 text-sm">ขั้นตอนชำระเงินบนมือถือง่ายๆ:</p>
        <p>1. เปิดแอปธนาคารของคุณ (เช่น K PLUS, SCB EASY, Krungthai NEXT)</p>
        <p>2. กดเมนู <b>"สแกน QR"</b> แล้วเลือก <b>"เลือกรูปจากอัลบั้ม / แกลเลอรี"</b></p>
        <p>3. ตรวจสอบยอดเงิน และกดยืนยันการโอน</p>
        <p>4. สลับกลับมาหน้านี้แล้วแตะ <b>"แนบสลิป"</b> ระบบจะตรวจให้ทันทีจ้า 🐾</p>
      </div>
    `,
    confirmButtonColor: '#f97316',
    confirmButtonText: 'เข้าใจแล้ว'
  });
}

// Copy PromptPay / Bank transfer details to clipboard
function copyBankDetails() {
  const bankAccName = document.getElementById('bankAccNameDisplay') ? document.getElementById('bankAccNameDisplay').innerText : 'พัชญ์ชามญชุ์ กฤติณัฐธนชัย';
  const promptpayId = (shopSettings && shopSettings.promptpayId) ? shopSettings.promptpayId : '140540';
  const qrAmount = document.getElementById('qrAmountDisplay') ? document.getElementById('qrAmountDisplay').innerText : '0.00';

  const textToCopy = `ร้านขนมแม้ว 🐾\nชื่อบัญชี: ${bankAccName}\nพร้อมเพย์: ${promptpayId}\nยอดชำระ: ${qrAmount} บาท`;

  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(promptpayId || textToCopy).then(() => {
      Swal.fire({
        icon: 'success',
        title: 'คัดลอกสำเร็จ! 📋',
        text: `คัดลอกรหัสพร้อมเพย์ (${promptpayId}) แล้ว นำไปวางในแอปธนาคารได้ทันที`,
        timer: 2200,
        showConfirmButton: false
      });
    }).catch(() => {
      fallbackCopyText(textToCopy);
    });
  } else {
    fallbackCopyText(textToCopy);
  }
}

function fallbackCopyText(text) {
  const textArea = document.createElement('textarea');
  textArea.value = text;
  textArea.style.position = 'fixed';
  textArea.style.left = '-9999px';
  document.body.appendChild(textArea);
  textArea.focus();
  textArea.select();
  try {
    document.execCommand('copy');
    Swal.fire({
      icon: 'success',
      title: 'คัดลอกสำเร็จ! 📋',
      timer: 1800,
      showConfirmButton: false
    });
  } catch (err) {
    Swal.fire({
      icon: 'info',
      title: 'ข้อมูลสำหรับโอนเงิน',
      text: text
    });
  }
  document.body.removeChild(textArea);
}

// ==========================================
// MOBILE STICKY FLOATING BAR LOGIC & ACTIONS
// ==========================================

// Synchronize sticky mobile floating bar CTA button state
function syncMobileFloatingBtnState() {
  const btn = document.getElementById('mobileFloatingActionBtn');
  const text = document.getElementById('mobileFloatingActionText');
  const icon = document.getElementById('mobileFloatingActionIcon');
  if (!btn) return;

  const hasSlip = !!(currentSlipFile || uploadedSlipUrl);
  if (hasSlip) {
    btn.className = 'bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-semibold text-xs px-4 py-2.5 rounded-xl shadow-md flex items-center gap-1.5 active:scale-95 transition cursor-pointer select-none';
    if (text) text.innerText = 'ยืนยันสั่งซื้อขนม 🐾';
    if (icon) icon.setAttribute('data-lucide', 'check-circle');
  } else {
    btn.className = 'bg-stone-900 hover:bg-stone-800 active:bg-stone-950 text-white font-medium text-xs px-4 py-2.5 rounded-xl shadow-2xs flex items-center gap-1.5 active:scale-95 transition cursor-pointer select-none';
    if (text) text.innerText = 'ไปชำระเงิน';
    if (icon) icon.setAttribute('data-lucide', 'arrow-down');
  }
  if (window.lucide) lucide.createIcons();
}

// Mobile floating bar action click handler
function handleMobileFloatingAction() {
  const hasSlip = !!(currentSlipFile || uploadedSlipUrl);
  if (hasSlip) {
    confirmAndSaveOrder();
    return;
  }

  const paymentSection = document.getElementById('paymentSection');
  if (paymentSection) {
    const rect = paymentSection.getBoundingClientRect();
    const isVisible = (rect.top < window.innerHeight * 0.75);
    if (isVisible) {
      // User is already looking at payment section -> call confirmAndSaveOrder to prompt slip picker!
      confirmAndSaveOrder();
      return;
    }
  }

  scrollToPaymentSection();
}

// Smooth scroll to payment section on mobile
function scrollToPaymentSection() {
  const paymentSection = document.getElementById('paymentSection') || document.getElementById('slipDropZone');
  if (paymentSection) {
    paymentSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

// ==========================================
// PWA INSTALLATION & WINDOWS APP DOWNLOAD HANDLERS
// ==========================================
let deferredCustomerPwaPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredCustomerPwaPrompt = e;
});

window.addEventListener('appinstalled', () => {
  deferredCustomerPwaPrompt = null;
  Swal.fire({
    icon: 'success',
    title: 'ติดตั้งแอปเรียบร้อย 🎉',
    text: 'ไอคอน "ร้านขนมแม้ว 🐾" พร้อมใช้งานบนเครื่องของคุณแล้วครับ!',
    timer: 2000,
    showConfirmButton: false
  });
});

function downloadWindowsShortcut(targetType = 'customer') {
  const isCustomer = (targetType === 'customer');
  const name = isCustomer ? 'ร้านขนมแม้ว' : 'แอดมินร้านขนมแม้ว';
  const targetUrl = isCustomer ? window.location.origin : `${window.location.origin}/admin`;
  
  // Create an HTML launcher that Windows and Chrome natively open directly into the browser
  const htmlContent = `<!DOCTYPE html>
<html lang="th">
<head>
  <meta charset="UTF-8">
  <title>${isCustomer ? 'ร้านขนมแม้ว 🐾' : 'แอดมินร้านขนมแม้ว 🐾'}</title>
  <meta http-equiv="refresh" content="0; url=${targetUrl}">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; background: #fff7ed; color: #1c1917; text-align: center; }
    .card { background: #ffffff; padding: 2rem; border-radius: 1rem; box-shadow: 0 10px 25px rgba(0,0,0,0.08); border: 1px solid #fed7aa; max-width: 400px; }
    h2 { margin: 0 0 0.5rem 0; color: #ea580c; }
    p { color: #78716c; font-size: 14px; margin-bottom: 1rem; }
    a { color: #ea580c; font-weight: bold; text-decoration: none; }
  </style>
</head>
<body>
  <div class="card">
    <h2>🐾 ${isCustomer ? 'ร้านขนมแม้ว' : 'แอดมินร้านขนมแม้ว'}</h2>
    <p>กำลังเปิดร้านขนมแม้ว กรุณารอสักครู่...</p>
    <a href="${targetUrl}">คลิกที่นี่หากเบราว์เซอร์ไม่เปิดอัตโนมัติ</a>
  </div>
  <script>
    window.location.replace("${targetUrl}");
  </script>
</body>
</html>`;

  const blob = new Blob([htmlContent], { type: 'text/html;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${name}.html`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(a.href);

  Swal.fire({
    icon: 'success',
    title: 'ดาวน์โหลดไฟล์ทางลัดสำเร็จ! 💻',
    html: `
      <div class="text-left text-xs sm:text-sm space-y-2 text-stone-700">
        <p>ดาวน์โหลดไฟล์ <b>${name}.html</b> เรียบร้อยแล้ว</p>
        <div class="bg-emerald-50 border border-emerald-200 rounded-xl p-3 text-emerald-900 font-medium">
          ✨ ดับเบิลคลิกที่ไฟล์นี้เพื่อเปิดร้านได้ทันที และสามารถลากไปวางบน <b>Desktop ของ Windows</b> เป็นทางลัดได้เลยครับ!
        </div>
      </div>
    `,
    confirmButtonColor: '#ea580c',
    confirmButtonText: 'ตกลง'
  });
}

async function triggerPwaInstall(platform = 'windows') {
  if (deferredCustomerPwaPrompt) {
    deferredCustomerPwaPrompt.prompt();
    const { outcome } = await deferredCustomerPwaPrompt.userChoice;
    if (outcome === 'accepted') {
      Swal.fire({
        icon: 'success',
        title: 'กำลังติดตั้ง... 🎉',
        text: 'ระบบกำลังเพิ่มไอคอน "ร้านขนมแม้ว 🐾" ลงในเครื่องของคุณ',
        timer: 1800,
        showConfirmButton: false
      });
    }
    deferredCustomerPwaPrompt = null;
    return;
  }

  // Windows Desktop Install Guide & Download Shortcut
  if (platform === 'windows') {
    Swal.fire({
      title: '💻 ติดตั้งแอปร้านขนมแม้ว บน Windows',
      html: `
        <div class="text-left text-xs sm:text-sm space-y-3.5 text-stone-700">
          <p class="font-bold text-stone-900">
            ใช้งานเป็นแอปเดสก์ท็อปบนคอมพิวเตอร์ Windows สั่งขนมง่าย เต็มจอ ไม่มีแถบเบราว์เซอร์:
          </p>

          <div class="bg-amber-50/80 border border-amber-200 rounded-2xl p-3.5 space-y-2.5 text-amber-950 font-medium">
            <div class="flex items-start gap-2.5">
              <span class="w-5 h-5 rounded-full bg-amber-200 text-amber-900 font-bold flex items-center justify-center text-xs shrink-0 mt-0.5">1</span>
              <span>ใน Google Chrome หรือ Microsoft Edge สังเกตที่ <b>แถบ URL ด้านขวาบน</b> จะมีไอคอน <b>⊕ (Install App / ติดตั้งแอป)</b></span>
            </div>
            <div class="flex items-start gap-2.5">
              <span class="w-5 h-5 rounded-full bg-amber-200 text-amber-900 font-bold flex items-center justify-center text-xs shrink-0 mt-0.5">2</span>
              <span>คลิก <b>"ติดตั้ง" (Install)</b> ระบบจะสร้างไอคอน <b>"ร้านขนมแม้ว 🐾"</b> บน Windows Desktop และ Start Menu ทันที</span>
            </div>
          </div>

          <div class="pt-2 text-center">
            <p class="text-xs text-stone-500 mb-2">หรือดาวน์โหลดไฟล์ทางลัดไปไว้บนหน้าจอ Desktop ได้เลย:</p>
            <button
              type="button"
              onclick="downloadWindowsShortcut('customer')"
              class="inline-flex items-center gap-2 bg-stone-900 hover:bg-stone-800 text-white font-bold py-2.5 px-4 rounded-xl text-xs shadow-md transition cursor-pointer active:scale-95"
            >
              <span>📥 ดาวน์โหลดทางลัดสำหรับ Windows (ดับเบิลคลิกเปิดได้ทันที)</span>
            </button>
          </div>
        </div>
      `,
      icon: 'info',
      confirmButtonText: 'ปิดหน้าต่าง',
      confirmButtonColor: '#ea580c'
    });
    return;
  }

  // Mobile Install Guide (Android & iOS)
  Swal.fire({
    title: '📲 ติดตั้งแอปร้านขนมแม้ว บนมือถือ',
    html: `
      <div class="text-left text-xs sm:text-sm space-y-3 text-stone-700">
        <p class="font-bold text-stone-800">
          ติดตั้งเป็นแอปแท้ลงบนหน้าจอมือถือได้ทันที ไม่ต้องผ่าน App Store / Play Store:
        </p>
        <div class="bg-amber-50/80 border border-amber-200 rounded-2xl p-3.5 space-y-2 text-amber-950 font-medium">
          <p><b>Android:</b> แตะที่จุด 3 จุด (⋮) ด้านบนขวา &gt; เลือก <b>"ติดตั้งแอป"</b> หรือ <b>"เพิ่มลงในหน้าจอหลัก"</b></p>
          <p><b>iPhone / iOS:</b> แตะปุ่มแชร์ (Share ⎋) ด้านล่าง &gt; เลื่อนลงเลือก <b>"เพิ่มไปยังหน้าจอโฮม" (Add to Home Screen)</b></p>
        </div>
      </div>
    `,
    icon: 'info',
    confirmButtonText: 'เข้าใจแล้ว',
    confirmButtonColor: '#ea580c'
  });
}

// Download Order Slip or Receipt image in modal window
function downloadOrderSlipOrReceipt() {
  if (uploadedSlipUrl) {
    const a = document.createElement('a');
    a.href = uploadedSlipUrl;
    a.download = `Slip-${Date.now()}.jpg`;
    a.target = '_blank';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } else {
    // If no direct slip image url, trigger print/save
    window.print();
  }
}


