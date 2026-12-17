/*
  server.js
  ---------------------------------------------------------------------------
  ระบบตรวจสอบคุณภาพดิน - เซิร์ฟเวอร์ + เว็บแดชบอร์ดหลายหน้า

  ความสามารถหลัก
  1) รับข้อมูลดิบจากอุปกรณ์ (pH / อุณหภูมิ / ความชื้น) ด้วย API Key
  2) ข้อมูลตำแหน่ง GPS, serial, แบตเตอรี่, สัญญาณ, สถานะออนไลน์ และคำสั่งควบคุม
  3) สมัคร/ล็อกอินด้วยอีเมลและรหัสผ่าน (scrypt) + session cookie ที่ลงนามด้วย HMAC
     พร้อม Google OAuth เป็นตัวเลือก และแยกสิทธิ์ admin/user
  4) หน้าเว็บแยกตามหมวด: Dashboard / Devices / Analytics / Control / Admin / OTA / Settings
  5) รองรับ 2 ภาษา (ไทย/อังกฤษ) ฝั่งหน้าเว็บ

  เก็บข้อมูลแบบไฟล์ JSON ในโฟลเดอร์ data/ เพื่อให้รันได้ทันทีโดยไม่ต้องติดตั้ง
  ฐานข้อมูลเพิ่มเติม เหมาะสำหรับเริ่มต้น/ทดสอบระบบ หรืออุปกรณ์จำนวนไม่มาก
  ---------------------------------------------------------------------------
*/
const express = require('express');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { analyzeSoil, ANALYSIS_VERSION } = require('./soilAnalysis');
const authStore = require('./authStore');
const mailer = require('./mailer');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = String(process.env.HOST || '0.0.0.0').trim() || '0.0.0.0';
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

const DEFAULT_API_KEY = 'demo-soil-key';
const API_KEY = (process.env.API_KEY || DEFAULT_API_KEY).trim();

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, 'data');
const PUBLIC_BASE_URL = String(process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');

// อีเมลผู้ดูแลหลักของระบบ (กำหนดได้ผ่าน PRIMARY_ADMIN_EMAIL)
const PRIMARY_ADMIN_EMAIL = authStore.normalizeEmail(
  process.env.PRIMARY_ADMIN_EMAIL || 'feenmama112@gmail.com',
);
const ADMIN_EMAILS = Array.from(new Set([
  PRIMARY_ADMIN_EMAIL,
  ...String(process.env.ADMIN_EMAILS || process.env.OTA_ADMIN_EMAILS || '')
    .split(',')
    .map((email) => authStore.normalizeEmail(email))
    .filter(Boolean),
])).filter(Boolean);

const REGISTRATION_ENABLED = process.env.ALLOW_REGISTRATION !== '0';
const EMAIL_VERIFICATION_ENABLED = process.env.EMAIL_VERIFICATION !== '0';
const EMAIL_CODE_TTL_MS = Math.max(60, Number(process.env.EMAIL_CODE_TTL_MINUTES) || 15) * 60 * 1000;
const EMAIL_CODE_MAX_ATTEMPTS = Math.max(1, Number(process.env.EMAIL_CODE_MAX_ATTEMPTS) || 5);
const EMAIL_RESEND_SECONDS = Math.max(10, Number(process.env.EMAIL_RESEND_SECONDS) || 60);
const EMAIL_DEV_MODE = !IS_PRODUCTION && process.env.EMAIL_VERIFICATION_DEV_MODE === '1';
const DATA_FILE = path.join(DATA_DIR, 'readings.json');
const COMMANDS_FILE = path.join(DATA_DIR, 'commands.json');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SESSION_SECRET_FILE = path.join(DATA_DIR, 'session-secret.txt');
const DEVICE_KEYS_FILE = path.join(DATA_DIR, 'device-keys.json');

const FIRMWARE_DIR = path.join(DATA_DIR, 'firmware');
const FIRMWARE_FILE = path.join(DATA_DIR, 'firmware.json');
const OTA_EVENTS_FILE = path.join(DATA_DIR, 'ota-events.json');
const OTA_STATE_FILE = path.join(DATA_DIR, 'ota-device-state.json');
const OTA_MAX_FILE_BYTES = Number(process.env.OTA_MAX_FILE_BYTES) || 8 * 1024 * 1024;
const OTA_CHANNELS = ['stable', 'beta'];
const OTA_EVENT_LIMIT = 5000;

const PUBLIC_DIR = path.join(__dirname, 'public');
const PAGES_DIR = path.join(PUBLIC_DIR, 'pages');
const ASSETS_DIR = path.join(PUBLIC_DIR, 'assets');

const MAX_READINGS_STORED = 20000;
const MAX_COMMANDS_STORED = 1000;
const MAX_HISTORY = 50;
const OFFLINE_AFTER_MS = Number(process.env.OFFLINE_AFTER_MS) || 30 * 60 * 1000;

/* ---------------------------------------------------------------------------
   Google OAuth / Session
--------------------------------------------------------------------------- */
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const GOOGLE_ENABLED = Boolean(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET);

function validateProductionConfig() {
  if (!IS_PRODUCTION) return;

  const errors = [];
  if (!process.env.API_KEY || API_KEY === DEFAULT_API_KEY || API_KEY.length < 32) {
    errors.push('API_KEY must be explicitly set to a random value of at least 32 characters');
  }
  if (!process.env.SESSION_SECRET || Buffer.byteLength(process.env.SESSION_SECRET, 'utf8') < 32) {
    errors.push('SESSION_SECRET must be explicitly set to a stable value of at least 32 bytes');
  }
  if (!authStore.isValidEmail(PRIMARY_ADMIN_EMAIL)) {
    errors.push('PRIMARY_ADMIN_EMAIL must be a valid email address');
  }

  if (process.env.PUBLIC_BASE_URL) {
    try {
      const publicUrl = new URL(process.env.PUBLIC_BASE_URL);
      if (publicUrl.protocol !== 'https:' || publicUrl.pathname !== '/'
        || publicUrl.search || publicUrl.hash || publicUrl.username || publicUrl.password) {
        errors.push('PUBLIC_BASE_URL must be an HTTPS origin, for example https://soil.example.com');
      }
    } catch (err) {
      errors.push('PUBLIC_BASE_URL must be an HTTPS origin, for example https://soil.example.com');
    }
  }

  if (process.env.OAUTH_REDIRECT_URI) {
    try {
      const redirectUrl = new URL(process.env.OAUTH_REDIRECT_URI);
      if (redirectUrl.protocol !== 'https:' || redirectUrl.pathname !== '/api/auth/google/callback'
        || redirectUrl.search || redirectUrl.hash || redirectUrl.username || redirectUrl.password) {
        errors.push('OAUTH_REDIRECT_URI must be an HTTPS Google callback URL');
      }
    } catch (err) {
      errors.push('OAUTH_REDIRECT_URI must be an HTTPS Google callback URL');
    }
  } else if (GOOGLE_ENABLED && !PUBLIC_BASE_URL) {
    errors.push('PUBLIC_BASE_URL or OAUTH_REDIRECT_URI is required when Google login is enabled');
  }

  if (errors.length > 0) {
    throw new Error(`Invalid production configuration:\n- ${errors.join('\n- ')}`);
  }
}

validateProductionConfig();

const SESSION_COOKIE = 'soil_session';
const STATE_COOKIE = 'soil_oauth_state';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const COOKIE_SECURE = process.env.COOKIE_SECURE === '1'
  || (process.env.COOKIE_SECURE !== '0' && PUBLIC_BASE_URL.startsWith('https://'));

app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : false);
app.use(express.json({ limit: '256kb' }));
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');
  if (COOKIE_SECURE) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

/* ---------------------------------------------------------------------------
   ผู้ช่วยอ่าน/เขียนไฟล์
--------------------------------------------------------------------------- */
function ensureDataFile(file, initialContent) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, initialContent, 'utf8');
}

function loadJsonArray(file) {
  ensureDataFile(file, '[]');
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error(`อ่านไฟล์ ${path.basename(file)} ไม่สำเร็จ จะเริ่มด้วยรายการว่าง:`, err.message);
    return [];
  }
}

function saveJsonArray(file, items, maxItems) {
  const trimmed = items.length > maxItems ? items.slice(items.length - maxItems) : items;
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  // Write to a temporary file and rename so a crash cannot leave truncated JSON.
  const tempFile = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tempFile, JSON.stringify(trimmed), 'utf8');
    fs.renameSync(tempFile, file);
  } catch (err) {
    try { fs.unlinkSync(tempFile); } catch (cleanupErr) { /* ignore */ }
    throw err;
  }
}

function loadReadings() {
  return loadJsonArray(DATA_FILE);
}

function saveReadings(readings) {
  saveJsonArray(DATA_FILE, readings, MAX_READINGS_STORED);
}

function loadCommands() {
  return loadJsonArray(COMMANDS_FILE);
}

function saveCommands(commands) {
  saveJsonArray(COMMANDS_FILE, commands, MAX_COMMANDS_STORED);
}

function loadUsers() {
  return authStore.loadUsers(DATA_DIR);
}

function saveUsers(users) {
  authStore.saveUsers(DATA_DIR, users.slice(-10000));
}

/* ---------------------------------------------------------------------------
   Device API keys (per-device authentication for ESP32 / hardware)
--------------------------------------------------------------------------- */
function loadDeviceKeys() {
  return loadJsonArray(DEVICE_KEYS_FILE);
}

function saveDeviceKeys(keys) {
  saveJsonArray(DEVICE_KEYS_FILE, keys, 1000);
}

function findDeviceKey(keys, deviceId) {
  return keys.find((k) => k.device_id === deviceId) || null;
}

function maskKey(key) {
  if (!key || key.length < 8) return '••••••••';
  return key.slice(0, 4) + '••••••••' + key.slice(-4);
}

function generateDeviceKey() {
  return crypto.randomBytes(32).toString('base64url');
}

function loadSessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  try {
    const saved = fs.readFileSync(SESSION_SECRET_FILE, 'utf8').trim();
    if (saved) return saved;
  } catch (err) {
    // ยังไม่มีไฟล์ secret — สร้างใหม่ด้านล่าง
  }
  const secret = crypto.randomBytes(32).toString('hex');
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(SESSION_SECRET_FILE, secret, { mode: 0o600 });
  return secret;
}

const SESSION_SECRET = loadSessionSecret();

/* ---------------------------------------------------------------------------
   ตัวช่วยทั่วไป
--------------------------------------------------------------------------- */
function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function round(value, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function toNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function pickNumber(body, keys) {
  for (const key of keys) {
    const value = toNumber(body[key]);
    if (value !== null) return value;
  }
  return null;
}

function pickString(body, keys, maxLength = 80) {
  for (const key of keys) {
    const value = body[key];
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, maxLength);
  }
  return null;
}

function toBoolean(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    return ['1', 'true', 'yes', 'on', 'fixed'].includes(value.trim().toLowerCase());
  }
  return false;
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/* ---------------------------------------------------------------------------
   Cookie / Session helpers
--------------------------------------------------------------------------- */
function parseCookies(req) {
  const header = req.get('cookie');
  const cookies = {};
  if (!header) return cookies;
  header.split(';').forEach((part) => {
    const index = part.indexOf('=');
    if (index < 0) return;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) cookies[name] = decodeURIComponent(value);
  });
  return cookies;
}

function serializeCookie(name, value, options = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${options.path || '/'}`];
  if (options.maxAge != null) parts.push(`Max-Age=${Math.floor(options.maxAge / 1000)}`);
  if (options.httpOnly !== false) parts.push('HttpOnly');
  parts.push(`SameSite=${options.sameSite || 'Lax'}`);
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

function appendCookie(res, cookie) {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookie);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookie]);
  } else {
    res.setHeader('Set-Cookie', [existing, cookie]);
  }
}

function base64url(value) {
  return Buffer.from(value).toString('base64url');
}

function signSession(user) {
  const payload = base64url(JSON.stringify({
    sub: user.id,
    sv: Number(user.session_version) || 0,
    exp: Date.now() + SESSION_TTL_MS,
  }));
  const signature = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  if (!safeEqual(signature, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.sub || !data.exp || Date.now() > data.exp) return null;
    return data;
  } catch (err) {
    return null;
  }
}

function isPrimaryAdminEmail(email) {
  return Boolean(email && authStore.normalizeEmail(email) === PRIMARY_ADMIN_EMAIL);
}

function isAdminUser(user) {
  if (!user || user.disabled || user.provider === 'demo') return false;
  if (isPrimaryAdminEmail(user.email)) return true;
  if (user.role === 'admin') return true;
  return Boolean(user.email && ADMIN_EMAILS.includes(authStore.normalizeEmail(user.email)));
}

function hasActiveAdminUser(users) {
  return users.some((user) => isAdminUser(user));
}

function userProvider(user) {
  if (!user) return null;
  if (user.password_hash) return 'password';
  if (user.google_id || user.provider === 'google') return 'google';
  return user.provider || 'password';
}

function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    picture: user.picture,
    provider: userProvider(user),
    role: isAdminUser(user) ? 'admin' : 'user',
    is_admin: isAdminUser(user),
    can_manage_ota: isAdminUser(user),
    has_password: Boolean(user.password_hash),
    google_linked: Boolean(user.google_id),
    is_primary_admin: isPrimaryAdminEmail(user.email),
    created_at: user.created_at,
    last_login: user.last_login,
  };
}

function adminUserView(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    provider: userProvider(user),
    role: isAdminUser(user) ? 'admin' : 'user',
    is_admin: isAdminUser(user),
    disabled: Boolean(user.disabled),
    has_password: Boolean(user.password_hash),
    google_linked: Boolean(user.google_id),
    is_primary_admin: isPrimaryAdminEmail(user.email),
    created_at: user.created_at,
    last_login: user.last_login,
  };
}

function upsertUser(profile) {
  const users = loadUsers();
  const email = profile.email ? authStore.normalizeEmail(profile.email) : '';
  let user = users.find((item) => profile.google_id && item.google_id === profile.google_id)
    || (email ? authStore.findUserByEmail(users, email) : null);

  const now = new Date().toISOString();
  if (!user) {
    user = {
      id: crypto.randomUUID(),
      google_id: profile.google_id || null,
      email: email || null,
      name: authStore.cleanName(profile.name, email || 'User'),
      picture: profile.picture || null,
      provider: profile.provider || 'google',
      role: email && ADMIN_EMAILS.includes(email) ? 'admin' : 'user',
      disabled: false,
      session_version: 0,
      created_at: now,
      last_login: now,
    };
    users.push(user);
  } else {
    user.google_id = profile.google_id || user.google_id;
    user.email = email || user.email;
    user.name = authStore.cleanName(profile.name, user.name || email || 'User');
    user.picture = profile.picture || user.picture;
    // บัญชีที่ตั้งรหัสผ่านไว้แล้วยังคงเข้าสู่ระบบด้วยรหัสผ่านได้
    if (!user.password_hash) user.provider = profile.provider || user.provider || 'google';
    if (user.email && ADMIN_EMAILS.includes(authStore.normalizeEmail(user.email))) {
      user.role = 'admin';
    }
    user.last_login = now;
  }

  saveUsers(users);
  return user;
}

function findUserById(id) {
  return loadUsers().find((user) => user.id === id) || null;
}

app.use((req, res, next) => {
  req.cookies = parseCookies(req);
  const token = req.cookies[SESSION_COOKIE];
  const session = verifySessionToken(token);
  if (session) {
    const user = findUserById(session.sub);
    const tokenVersion = Number.isInteger(session.sv) ? session.sv : 0;
    const userVersion = Number(user && user.session_version) || 0;
    if (user && !user.disabled && user.provider !== 'demo' && tokenVersion === userVersion) {
      req.user = user;
      req.session = session;
    }
  }
  next();
});

function requireSession(req, res, next) {
  if (req.user) return next();
  return res.status(401).json({ ok: false, error: 'unauthorized', message: 'กรุณาเข้าสู่ระบบ' });
}

function requireAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ ok: false, error: 'unauthorized', message: 'กรุณาเข้าสู่ระบบ' });
  }
  if (!isAdminUser(req.user)) {
    return res.status(403).json({
      ok: false,
      error: 'forbidden',
      message: 'ต้องเป็นผู้ดูแลระบบจึงจะใช้งานส่วนนี้ได้',
    });
  }
  return next();
}

function requirePage(req, res, next) {
  if (req.user) return next();
  const target = encodeURIComponent(req.originalUrl || '/');
  return res.redirect(`/login?next=${target}`);
}

function requireAdminPage(req, res, next) {
  if (!req.user) {
    const target = encodeURIComponent(req.originalUrl || '/');
    return res.redirect(`/login?next=${target}`);
  }
  if (!isAdminUser(req.user)) {
    return res.redirect('/?denied=admin');
  }
  return next();
}

function clearSessionCookie(res) {
  appendCookie(res, serializeCookie(SESSION_COOKIE, '', {
    maxAge: 0,
    secure: COOKIE_SECURE,
  }));
}

function baseUrl(req) {
  if (PUBLIC_BASE_URL) return PUBLIC_BASE_URL;
  return `${req.protocol}://${req.get('host')}`;
}

// อนุญาตเฉพาะ path ภายในเว็บเดียวกัน เพื่อป้องกัน open redirect
function safeNext(value) {
  if (typeof value !== 'string' || !value) return '/';
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return '/';
  return value.slice(0, 300);
}

function nextFromState(state) {
  const parts = String(state || '').split('.');
  if (parts.length < 2) return '/';
  try {
    return safeNext(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch (err) {
    return '/';
  }
}

/* ---------------------------------------------------------------------------
   Authentication routes
--------------------------------------------------------------------------- */
function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function setSessionCookie(res, user, remember = true) {
  const options = { secure: COOKIE_SECURE };
  if (remember) options.maxAge = SESSION_TTL_MS;
  appendCookie(res, serializeCookie(SESSION_COOKIE, signSession(user), options));
}

function wantsRemember(body) {
  if (!body) return true;
  return !(body.remember === false || body.remember === 0 || body.remember === '0');
}

function verificationCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

function verificationCodeHash(email, code) {
  return crypto.createHmac('sha256', SESSION_SECRET)
    .update(`${authStore.normalizeEmail(email)}:${code}`)
    .digest('hex');
}

function pendingRegistration(email) {
  const key = authStore.normalizeEmail(email);
  const entry = PENDING_REGISTRATIONS.get(key);
  if (!entry) return null;
  if (entry.expires_at <= Date.now()) {
    PENDING_REGISTRATIONS.delete(key);
    return null;
  }
  return entry;
}

function prunePendingRegistrations() {
  const now = Date.now();
  for (const [key, entry] of PENDING_REGISTRATIONS) {
    if (!entry || entry.expires_at <= now) PENDING_REGISTRATIONS.delete(key);
  }
}

function passwordProblemMessage(problem) {
  if (problem === 'password_required') return 'กรุณากรอกรหัสผ่าน';
  if (problem === 'password_too_long') {
    return `รหัสผ่านต้องมีไม่เกิน ${authStore.PASSWORD_MAX} ตัวอักษร`;
  }
  if (problem === 'password_needs_special') {
    return 'รหัสผ่านต้องมีอักขระพิเศษอย่างน้อย 1 ตัว เช่น ! @ # $ %';
  }
  return `รหัสผ่านต้องมีอย่างน้อย ${authStore.PASSWORD_MIN} ตัวอักษร`;
}

function verificationCodeMatches(entry, code) {
  if (!entry || !/^\d{6}$/.test(code)) return false;
  const expected = Buffer.from(entry.code_hash, 'hex');
  const actual = Buffer.from(verificationCodeHash(entry.email, code), 'hex');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

const PENDING_REGISTRATIONS = new Map();
let primedPending = null;
const LOGIN_FAILURES = new Map();
const REGISTER_ATTEMPTS = new Map();
const VERIFY_ATTEMPTS = new Map();
const VERIFY_MAX_ATTEMPTS = Number(process.env.AUTH_VERIFY_MAX_ATTEMPTS) || 30;
const VERIFY_WINDOW_MS = (Number(process.env.AUTH_VERIFY_WINDOW_MINUTES) || 15) * 60 * 1000;
const VERIFY_BLOCK_MS = VERIFY_WINDOW_MS;
const LOGIN_MAX_FAILURES = Number(process.env.AUTH_LOGIN_MAX_FAILURES) || 8;
const LOGIN_WINDOW_MS = (Number(process.env.AUTH_LOGIN_WINDOW_MINUTES) || 15) * 60 * 1000;
const LOGIN_BLOCK_MS = (Number(process.env.AUTH_LOGIN_BLOCK_MINUTES) || 15) * 60 * 1000;
const REGISTER_MAX_ATTEMPTS = Number(process.env.AUTH_REGISTER_MAX_ATTEMPTS) || 10;
const REGISTER_WINDOW_MS = (Number(process.env.AUTH_REGISTER_WINDOW_MINUTES) || 60) * 60 * 1000;
const REGISTER_BLOCK_MS = REGISTER_WINDOW_MS;

function rateKey(req, scope) {
  return `${scope}:${req.ip || (req.socket && req.socket.remoteAddress) || 'unknown'}`;
}

function rateRetryAfter(map, key, windowMs) {
  const now = Date.now();
  const entry = map.get(key);
  if (!entry) return 0;
  if (entry.blockedUntil && entry.blockedUntil > now) {
    return Math.ceil((entry.blockedUntil - now) / 1000);
  }
  if (entry.firstAt + windowMs <= now) {
    map.delete(key);
    return 0;
  }
  return 0;
}

function recordRateAttempt(map, key, max, windowMs, blockMs) {
  const now = Date.now();
  let entry = map.get(key);
  if (!entry || entry.firstAt + windowMs <= now) {
    entry = { count: 0, firstAt: now, blockedUntil: 0 };
  }
  entry.count += 1;
  if (entry.count >= max) entry.blockedUntil = now + blockMs;
  map.set(key, entry);

  // กันหน่วยความจำโตเมื่อมี IP แปลก ๆ จำนวนมาก
  if (map.size > 5000) {
    for (const [itemKey, item] of map) {
      if ((!item.blockedUntil || item.blockedUntil <= now) && item.firstAt + windowMs <= now) {
        map.delete(itemKey);
      }
    }
  }
  return entry;
}

function clearRateAttempt(map, key) {
  map.delete(key);
}

function sendRateLimited(res, retryAfter) {
  res.setHeader('Retry-After', String(Math.max(1, retryAfter || 1)));
  return res.status(429).json({
    ok: false,
    error: 'rate_limited',
    message: 'พยายามมากเกินไป กรุณารอสักครู่แล้วลองใหม่',
  });
}

let dummyPasswordHashPromise = null;
function getDummyPasswordHash() {
  if (!dummyPasswordHashPromise) {
    dummyPasswordHashPromise = authStore.hashPassword(crypto.randomBytes(24).toString('base64url'));
  }
  return dummyPasswordHashPromise;
}

app.get('/api/auth/config', (req, res) => {
  res.json({
    ok: true,
    google_enabled: GOOGLE_ENABLED,
    password_enabled: true,
    registration_enabled: REGISTRATION_ENABLED,
    email_verification_enabled: EMAIL_VERIFICATION_ENABLED,
    email_configured: mailer.isConfigured(),
    user: publicUser(req.user),
  });
});

function createPasswordUser({ email, name, passwordHash, wantsAdmin }) {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    google_id: null,
    email,
    name: authStore.cleanName(name, email),
    picture: null,
    provider: 'password',
    role: wantsAdmin ? 'admin' : 'user',
    disabled: false,
    password_hash: passwordHash,
    password_updated_at: now,
    session_version: 0,
    created_at: now,
    last_login: now,
  };
}

function registrationConflict(users, email) {
  if (authStore.findUserByEmail(users, email)) {
    return {
      status: 409,
      body: { ok: false, error: 'email_taken', message: 'อีเมลนี้ถูกใช้งานแล้ว' },
    };
  }
  if (ADMIN_EMAILS.includes(email) && hasActiveAdminUser(users)) {
    return {
      status: 403,
      body: {
        ok: false,
        error: 'admin_email_reserved',
        message: 'อีเมลผู้ดูแลระบบนี้มีบัญชีอยู่แล้ว กรุณาเข้าสู่ระบบหรือติดต่อผู้ดูแล',
      },
    };
  }
  return null;
}

app.post('/api/auth/register', asyncRoute(async (req, res) => {
  if (!REGISTRATION_ENABLED) {
    return res.status(403).json({
      ok: false,
      error: 'registration_disabled',
      message: 'ระบบปิดการสมัครสมาชิกใหม่ชั่วคราว',
    });
  }

  const key = rateKey(req, 'register');
  const retryAfter = rateRetryAfter(REGISTER_ATTEMPTS, key, REGISTER_WINDOW_MS);
  if (retryAfter > 0) return sendRateLimited(res, retryAfter);
  recordRateAttempt(REGISTER_ATTEMPTS, key, REGISTER_MAX_ATTEMPTS, REGISTER_WINDOW_MS, REGISTER_BLOCK_MS);

  const body = req.body || {};
  const email = authStore.normalizeEmail(body.email);
  const name = String(body.name == null ? '' : body.name).trim();
  const password = typeof body.password === 'string' ? body.password : '';

  if (!authStore.isValidEmail(email)) {
    return res.status(400).json({ ok: false, error: 'invalid_email', message: 'อีเมลไม่ถูกต้อง' });
  }
  if (authStore.nameError(name)) {
    return res.status(400).json({ ok: false, error: 'invalid_name', message: 'กรุณากรอกชื่อ 1-80 ตัวอักษร' });
  }
  const passwordProblem = authStore.passwordError(password);
  if (passwordProblem) {
    return res.status(400).json({
      ok: false,
      error: passwordProblem,
      message: passwordProblemMessage(passwordProblem),
    });
  }

  const users = loadUsers();
  const conflict = registrationConflict(users, email);
  if (conflict) return res.status(conflict.status).json(conflict.body);

  if (EMAIL_VERIFICATION_ENABLED && !mailer.isConfigured() && !EMAIL_DEV_MODE) {
    return res.status(503).json({
      ok: false,
      error: 'email_not_configured',
      message: 'ระบบยังไม่ได้ตั้งค่าอีเมลสำหรับส่งรหัสยืนยัน กรุณาติดต่อผู้ดูแลระบบ',
    });
  }

  const passwordHash = await authStore.hashPassword(password);

  // ตรวจซ้ำหลังแฮชรหัสผ่าน เพื่อกันการสมัครพร้อมกันด้วยอีเมลเดียวกัน
  const latestUsers = loadUsers();
  const latestConflict = registrationConflict(latestUsers, email);
  if (latestConflict) return res.status(latestConflict.status).json(latestConflict.body);

  const wantsAdmin = ADMIN_EMAILS.includes(email);
  if (!EMAIL_VERIFICATION_ENABLED) {
    const user = createPasswordUser({ email, name, passwordHash, wantsAdmin });
    latestUsers.push(user);
    saveUsers(latestUsers);
    setSessionCookie(res, user, wantsRemember(body));
    return res.status(201).json({ ok: true, user: publicUser(user) });
  }

  prunePendingRegistrations();
  const code = verificationCode();
  const now = Date.now();
  const pending = {
    email,
    name: authStore.cleanName(name, email),
    password_hash: passwordHash,
    code_hash: verificationCodeHash(email, code),
    created_at: now,
    expires_at: now + EMAIL_CODE_TTL_MS,
    last_sent_at: now,
    attempts: 0,
  };

  if (!EMAIL_DEV_MODE) {
    try {
      await mailer.sendVerificationEmail({
        to: email,
        name: pending.name,
        code,
        expiresMinutes: Math.round(EMAIL_CODE_TTL_MS / 60000),
      });
    } catch (err) {
      console.error('ส่งอีเมลยืนยันไม่สำเร็จ:', err.message);
      return res.status(502).json({
        ok: false,
        error: 'email_send_failed',
        message: 'ส่งอีเมลยืนยันไม่สำเร็จ กรุณาลองใหม่หรือติดต่อผู้ดูแลระบบ',
      });
    }
  } else {
    console.log(`[DEV] รหัสยืนยันอีเมลสำหรับ ${email}: ${code}`);
  }

  PENDING_REGISTRATIONS.set(email, pending);
  return res.status(202).json({
    ok: true,
    verification_required: true,
    email,
    expires_in_seconds: Math.round(EMAIL_CODE_TTL_MS / 1000),
    resend_after_seconds: EMAIL_RESEND_SECONDS,
    dev_code: EMAIL_DEV_MODE ? code : undefined,
  });
}));

app.post('/api/auth/register/verify', asyncRoute(async (req, res) => {
  if (!REGISTRATION_ENABLED) {
    return res.status(403).json({
      ok: false,
      error: 'registration_disabled',
      message: 'ระบบปิดการสมัครสมาชิกใหม่ชั่วคราว',
    });
  }
  if (!EMAIL_VERIFICATION_ENABLED) {
    return res.status(400).json({
      ok: false,
      error: 'verification_disabled',
      message: 'ระบบไม่ได้เปิดใช้การยืนยันอีเมล',
    });
  }

  const key = rateKey(req, 'verify');
  const retryAfter = rateRetryAfter(VERIFY_ATTEMPTS, key, VERIFY_WINDOW_MS);
  if (retryAfter > 0) return sendRateLimited(res, retryAfter);
  recordRateAttempt(VERIFY_ATTEMPTS, key, VERIFY_MAX_ATTEMPTS, VERIFY_WINDOW_MS, VERIFY_BLOCK_MS);

  const body = req.body || {};
  const email = authStore.normalizeEmail(body.email);
  const code = String(body.code == null ? '' : body.code).replace(/\s+/g, '');
  if (!authStore.isValidEmail(email) || !/^\d{6}$/.test(code)) {
    return res.status(400).json({
      ok: false,
      error: 'invalid_code',
      message: 'รหัสยืนยันไม่ถูกต้อง กรุณากรอกรหัส 6 หลัก',
    });
  }

  const pending = pendingRegistration(email);
  if (!pending) {
    return res.status(400).json({
      ok: false,
      error: 'verification_expired',
      message: 'รหัสยืนยันหมดอายุหรือไม่พบข้อมูลการสมัคร กรุณาสมัครใหม่',
    });
  }

  pending.attempts += 1;
  if (pending.attempts > EMAIL_CODE_MAX_ATTEMPTS) {
    PENDING_REGISTRATIONS.delete(email);
    return res.status(429).json({
      ok: false,
      error: 'too_many_attempts',
      message: 'กรอกรหัสผิดหลายครั้งเกินไป กรุณาสมัครใหม่หรือขอรหัสใหม่',
    });
  }

  if (!verificationCodeMatches(pending, code)) {
    return res.status(400).json({
      ok: false,
      error: 'invalid_code',
      message: 'รหัสยืนยันไม่ถูกต้อง กรุณาตรวจสอบและลองใหม่',
    });
  }

  const users = loadUsers();
  const conflict = registrationConflict(users, email);
  if (conflict) {
    PENDING_REGISTRATIONS.delete(email);
    return res.status(conflict.status).json(conflict.body);
  }

  const wantsAdmin = ADMIN_EMAILS.includes(email);
  const user = createPasswordUser({
    email,
    name: pending.name,
    passwordHash: pending.password_hash,
    wantsAdmin,
  });
  users.push(user);
  saveUsers(users);
  PENDING_REGISTRATIONS.delete(email);
  clearRateAttempt(VERIFY_ATTEMPTS, key);

  setSessionCookie(res, user, wantsRemember(body));
  return res.status(201).json({ ok: true, user: publicUser(user) });
}));

app.post('/api/auth/register/resend', asyncRoute(async (req, res) => {
  if (!REGISTRATION_ENABLED || !EMAIL_VERIFICATION_ENABLED) {
    return res.status(403).json({
      ok: false,
      error: 'verification_disabled',
      message: 'ระบบไม่ได้เปิดใช้การยืนยันอีเมล',
    });
  }

  const key = rateKey(req, 'register');
  const retryAfter = rateRetryAfter(REGISTER_ATTEMPTS, key, REGISTER_WINDOW_MS);
  if (retryAfter > 0) return sendRateLimited(res, retryAfter);
  recordRateAttempt(REGISTER_ATTEMPTS, key, REGISTER_MAX_ATTEMPTS, REGISTER_WINDOW_MS, REGISTER_BLOCK_MS);

  const body = req.body || {};
  const email = authStore.normalizeEmail(body.email);
  if (!authStore.isValidEmail(email)) {
    return res.status(400).json({ ok: false, error: 'invalid_email', message: 'อีเมลไม่ถูกต้อง' });
  }

  const pending = pendingRegistration(email);
  if (!pending) {
    return res.status(400).json({
      ok: false,
      error: 'verification_expired',
      message: 'รหัสยืนยันหมดอายุหรือไม่พบข้อมูลการสมัคร กรุณาสมัครใหม่',
    });
  }

  const waitSeconds = Math.ceil((pending.last_sent_at + EMAIL_RESEND_SECONDS * 1000 - Date.now()) / 1000);
  if (waitSeconds > 0) {
    res.setHeader('Retry-After', String(waitSeconds));
    return res.status(429).json({
      ok: false,
      error: 'resend_too_soon',
      message: `กรุณารออีก ${waitSeconds} วินาทีก่อนขอรหัสใหม่`,
      retry_after: waitSeconds,
    });
  }

  if (!mailer.isConfigured() && !EMAIL_DEV_MODE) {
    return res.status(503).json({
      ok: false,
      error: 'email_not_configured',
      message: 'ระบบยังไม่ได้ตั้งค่าอีเมลสำหรับส่งรหัสยืนยัน กรุณาติดต่อผู้ดูแลระบบ',
    });
  }

  const code = verificationCode();
  if (!EMAIL_DEV_MODE) {
    try {
      await mailer.sendVerificationEmail({
        to: email,
        name: pending.name,
        code,
        expiresMinutes: Math.round(EMAIL_CODE_TTL_MS / 60000),
      });
    } catch (err) {
      console.error('ส่งอีเมลยืนยันซ้ำไม่สำเร็จ:', err.message);
      return res.status(502).json({
        ok: false,
        error: 'email_send_failed',
        message: 'ส่งอีเมลยืนยันไม่สำเร็จ กรุณาลองใหม่หรือติดต่อผู้ดูแลระบบ',
      });
    }
  } else {
    console.log(`[DEV] รหัสยืนยันอีเมลใหม่สำหรับ ${email}: ${code}`);
  }

  const now = Date.now();
  pending.code_hash = verificationCodeHash(email, code);
  pending.expires_at = now + EMAIL_CODE_TTL_MS;
  pending.last_sent_at = now;
  pending.attempts = 0;
  PENDING_REGISTRATIONS.set(email, pending);

  return res.json({
    ok: true,
    email,
    expires_in_seconds: Math.round(EMAIL_CODE_TTL_MS / 1000),
    resend_after_seconds: EMAIL_RESEND_SECONDS,
    dev_code: EMAIL_DEV_MODE ? code : undefined,
  });
}));

app.post('/api/auth/login', asyncRoute(async (req, res) => {
  const key = rateKey(req, 'login');
  const retryAfter = rateRetryAfter(LOGIN_FAILURES, key, LOGIN_WINDOW_MS);
  if (retryAfter > 0) return sendRateLimited(res, retryAfter);

  const body = req.body || {};
  const email = authStore.normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  const invalid = () => {
    recordRateAttempt(LOGIN_FAILURES, key, LOGIN_MAX_FAILURES, LOGIN_WINDOW_MS, LOGIN_BLOCK_MS);
    return res.status(401).json({
      ok: false,
      error: 'invalid_credentials',
      message: 'อีเมลหรือรหัสผ่านไม่ถูกต้อง',
    });
  };

  if (!email || !password) return invalid();

  const user = authStore.findUserByEmail(loadUsers(), email);
  const expectedHash = user && user.password_hash ? user.password_hash : await getDummyPasswordHash();
  const passwordMatches = await authStore.verifyPassword(password, expectedHash);
  if (!user || !user.password_hash || !passwordMatches) return invalid();

  if (user.disabled || user.provider === 'demo') {
    return res.status(403).json({
      ok: false,
      error: 'account_disabled',
      message: 'บัญชีนี้ถูกระงับการใช้งาน กรุณาติดต่อผู้ดูแลระบบ',
    });
  }

  clearRateAttempt(LOGIN_FAILURES, key);

  const users = loadUsers();
  const stored = authStore.findUserById(users, user.id);
  if (!stored) return invalid();
  stored.last_login = new Date().toISOString();
  saveUsers(users);

  setSessionCookie(res, stored, wantsRemember(body));
  return res.json({ ok: true, user: publicUser(stored) });
}));

app.post('/api/auth/change-password', requireSession, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const currentPassword = typeof body.current_password === 'string' ? body.current_password : '';
  const newPassword = typeof body.new_password === 'string' ? body.new_password : '';

  const passwordProblem = authStore.passwordError(newPassword);
  if (passwordProblem) {
    return res.status(400).json({
      ok: false,
      error: passwordProblem,
      message: passwordProblemMessage(passwordProblem).replace('รหัสผ่าน', 'รหัสผ่านใหม่'),
    });
  }

  const users = loadUsers();
  const stored = authStore.findUserById(users, req.user.id);
  if (!stored) {
    return res.status(401).json({ ok: false, error: 'unauthorized', message: 'กรุณาเข้าสู่ระบบ' });
  }

  if (stored.password_hash) {
    if (!currentPassword) {
      return res.status(400).json({
        ok: false,
        error: 'current_password_required',
        message: 'กรุณากรอกรหัสผ่านปัจจุบัน',
      });
    }
    if (!(await authStore.verifyPassword(currentPassword, stored.password_hash))) {
      return res.status(400).json({
        ok: false,
        error: 'password_incorrect',
        message: 'รหัสผ่านปัจจุบันไม่ถูกต้อง',
      });
    }
    if (await authStore.verifyPassword(newPassword, stored.password_hash)) {
      return res.status(400).json({
        ok: false,
        error: 'password_same',
        message: 'รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสผ่านเดิม',
      });
    }
  }

  stored.password_hash = await authStore.hashPassword(newPassword);
  stored.password_updated_at = new Date().toISOString();
  stored.provider = 'password';
  stored.session_version = (Number(stored.session_version) || 0) + 1;
  delete stored.must_change_password;
  saveUsers(users);

  setSessionCookie(res, stored);
  return res.json({ ok: true, user: publicUser(stored) });
}));

app.get('/api/auth/google', (req, res) => {
  if (!GOOGLE_ENABLED) {
    return res.status(503).json({
      ok: false,
      error: 'google_not_configured',
      message: 'ยังไม่ได้ตั้งค่า GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET',
    });
  }

  // เก็บปลายทางที่ต้องการกลับไปหลังล็อกอินไว้ใน state (ตรวจสอบรูปแบบแล้ว)
  const next = safeNext(req.query.next);
  const nonce = crypto.randomBytes(24).toString('hex');
  const state = `${nonce}.${base64url(next)}`;
  appendCookie(res, serializeCookie(STATE_COOKIE, state, {
    maxAge: 10 * 60 * 1000,
    path: '/api/auth',
    secure: COOKIE_SECURE,
  }));

  const redirectUri = process.env.OAUTH_REDIRECT_URI
    || `${baseUrl(req)}/api/auth/google/callback`;

  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    access_type: 'offline',
    prompt: 'select_account',
  });

  return res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
});

app.get('/api/auth/google/callback', async (req, res) => {
  const fail = (reason) => {
    appendCookie(res, serializeCookie(STATE_COOKIE, '', {
      maxAge: 0,
      path: '/api/auth',
      secure: COOKIE_SECURE,
    }));
    return res.redirect(`/login?error=${encodeURIComponent(reason)}`);
  };

  const { code, state, error } = req.query;
  const cookieState = req.cookies[STATE_COOKIE];

  if (error) return fail('google_denied');
  if (!GOOGLE_ENABLED) return fail('google_not_configured');
  if (!code || !state || !cookieState || !safeEqual(String(state), cookieState)) {
    return fail('invalid_state');
  }

  const redirectUri = process.env.OAUTH_REDIRECT_URI
    || `${baseUrl(req)}/api/auth/google/callback`;

  try {
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: String(code),
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    });
    const tokens = await tokenRes.json();
    if (!tokenRes.ok || !tokens.access_token) {
      console.error('Google token exchange failed:', tokens);
      return fail('google_token');
    }

    const profileRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    const profile = await profileRes.json();
    if (!profileRes.ok || !profile.email) {
      console.error('Google profile request failed:', profile);
      return fail('google_profile');
    }

    const user = upsertUser({
      google_id: profile.id,
      email: profile.email,
      name: profile.name,
      picture: profile.picture,
      provider: 'google',
    });

    if (user.disabled) return fail('account_disabled');

    setSessionCookie(res, user);
    appendCookie(res, serializeCookie(STATE_COOKIE, '', {
      maxAge: 0,
      path: '/api/auth',
      secure: COOKIE_SECURE,
    }));

    return res.redirect(nextFromState(state));
  } catch (err) {
    console.error('Google OAuth error:', err);
    return fail('google_error');
  }
});

app.get('/api/me', requireSession, (req, res) => {
  res.json({ ok: true, user: publicUser(req.user) });
});

app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get('/logout', (req, res) => {
  clearSessionCookie(res);
  res.redirect('/login');
});

app.post('/api/verify-key', requireSession, (req, res) => {
  const key = typeof (req.body || {}).api_key === 'string' ? req.body.api_key.trim() : '';
  res.json({ ok: true, valid: safeEqual(key, API_KEY) });
});

/* ---------------------------------------------------------------------------
   Admin: จัดการ API key ต่ออุปกรณ์ (per-device API keys)
--------------------------------------------------------------------------- */
app.get('/api/admin/device-keys', requireSession, requireAdmin, (req, res) => {
  const keys = loadDeviceKeys().map((k) => ({
    device_id: k.device_id,
    name: k.name || null,
    created_at: k.created_at || null,
    key_masked: maskKey(k.api_key),
  }));
  return res.json({ ok: true, keys });
});

app.post('/api/admin/device-keys', requireSession, requireAdmin, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const deviceId = String(body.device_id || '').trim();
  const name = String(body.name || '').trim();
  if (!deviceId) {
    return res.status(400).json({ ok: false, error: 'missing_device_id', message: 'กรุณาระบุ device_id' });
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(deviceId)) {
    return res.status(400).json({ ok: false, error: 'invalid_device_id', message: 'device_id ใช้ได้เฉพาะตัวอักษร ตัวเลข ขีดล่าง และขีดกลาง สูงสุด 64 ตัวอักษร' });
  }
  const keys = loadDeviceKeys();
  if (findDeviceKey(keys, deviceId)) {
    return res.status(409).json({ ok: false, error: 'device_exists', message: 'อุปกรณ์นี้มี API key แล้ว' });
  }
  const apiKey = generateDeviceKey();
  keys.push({
    device_id: deviceId,
    name: name || null,
    api_key: apiKey,
    created_at: new Date().toISOString(),
  });
  saveDeviceKeys(keys);
  return res.status(201).json({
    ok: true,
    device_id: deviceId,
    api_key,
    name: name || null,
    message: 'สร้าง API key แล้ว กรุณาคัดลอกไปเก็บไว้ที่อุปกรณ์ (แสดงครั้งเดียวเท่านั้น)',
  });
}));

app.delete('/api/admin/device-keys/:deviceId', requireSession, requireAdmin, (req, res) => {
  const deviceId = String(req.params.deviceId || '').trim();
  const keys = loadDeviceKeys();
  const idx = keys.findIndex((k) => k.device_id === deviceId);
  if (idx < 0) {
    return res.status(404).json({ ok: false, error: 'not_found', message: 'ไม่พบอุปกรณ์นี้' });
  }
  keys.splice(idx, 1);
  saveDeviceKeys(keys);
  return res.json({ ok: true, message: 'ลบ API key ของอุปกรณ์แล้ว' });
});

app.get('/api/admin/device-keys/:deviceId', requireSession, requireAdmin, (req, res) => {
  const deviceId = String(req.params.deviceId || '').trim();
  const keys = loadDeviceKeys();
  const entry = findDeviceKey(keys, deviceId);
  if (!entry) {
    return res.status(404).json({ ok: false, error: 'not_found', message: 'ไม่พบอุปกรณ์นี้' });
  }
  return res.json({
    ok: true,
    device_id: entry.device_id,
    name: entry.name || null,
    created_at: entry.created_at || null,
    key_masked: maskKey(entry.api_key),
  });
});

app.post('/api/verify-device-key', requireSession, (req, res) => {
  const body = req.body || {};
  const deviceId = String(body.device_id || '').trim();
  const key = String(body.api_key || '').trim();
  if (!deviceId || !key) {
    return res.status(400).json({ ok: false, error: 'missing_fields', message: 'กรุณาระบุ device_id และ api_key' });
  }
  const keys = loadDeviceKeys();
  const entry = findDeviceKey(keys, deviceId);
  const valid = Boolean(entry && safeEqual(key, entry.api_key));
  return res.json({ ok: true, valid, device_id: deviceId });
});

/* ---------------------------------------------------------------------------
   Admin: จัดการผู้ใช้และสิทธิ์
--------------------------------------------------------------------------- */
function adminStats(users) {
  const realUsers = users.filter((user) => user.provider !== 'demo');
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  return {
    total_users: realUsers.length,
    admins: realUsers.filter((user) => isAdminUser(user)).length,
    disabled: realUsers.filter((user) => Boolean(user.disabled)).length,
    new_7d: realUsers.filter((user) => {
      const created = Date.parse(user.created_at || '');
      return Number.isFinite(created) && created >= weekAgo;
    }).length,
    password_users: realUsers.filter((user) => Boolean(user.password_hash)).length,
    google_users: realUsers.filter((user) => Boolean(user.google_id)).length,
  };
}

app.get('/api/admin/users', requireAdmin, (req, res) => {
  const users = loadUsers().filter((user) => user.provider !== 'demo');
  users.sort((a, b) => {
    if (isPrimaryAdminEmail(a.email) !== isPrimaryAdminEmail(b.email)) {
      return isPrimaryAdminEmail(a.email) ? -1 : 1;
    }
    if (isAdminUser(a) !== isAdminUser(b)) return isAdminUser(a) ? -1 : 1;
    return String(b.created_at || '').localeCompare(String(a.created_at || ''));
  });

  res.json({
    ok: true,
    primary_admin_email: PRIMARY_ADMIN_EMAIL,
    self_id: req.user.id,
    stats: adminStats(users),
    users: users.map(adminUserView),
  });
});

app.patch('/api/admin/users/:id', requireAdmin, (req, res) => {
  const body = req.body || {};
  const users = loadUsers();
  const target = authStore.findUserById(users, req.params.id);
  if (!target || target.provider === 'demo') {
    return res.status(404).json({ ok: false, error: 'user_not_found', message: 'ไม่พบผู้ใช้นี้' });
  }

  const updates = {};
  if (Object.prototype.hasOwnProperty.call(body, 'role')) {
    if (!['admin', 'user'].includes(body.role)) {
      return res.status(400).json({ ok: false, error: 'invalid_role', message: 'บทบาทไม่ถูกต้อง' });
    }
    updates.role = body.role;
  }
  if (Object.prototype.hasOwnProperty.call(body, 'disabled')) {
    if (typeof body.disabled !== 'boolean') {
      return res.status(400).json({ ok: false, error: 'invalid_request', message: 'ข้อมูลไม่ถูกต้อง' });
    }
    updates.disabled = body.disabled;
  }
  if (Object.prototype.hasOwnProperty.call(body, 'name')) {
    const name = String(body.name == null ? '' : body.name).trim();
    if (authStore.nameError(name)) {
      return res.status(400).json({ ok: false, error: 'invalid_name', message: 'ชื่อต้องมี 1-80 ตัวอักษร' });
    }
    updates.name = name;
  }
  if (Object.keys(updates).length === 0) {
    return res.status(400).json({ ok: false, error: 'invalid_request', message: 'ไม่มีข้อมูลให้แก้ไข' });
  }

  if (target.id === req.user.id
    && (updates.role === 'user' || updates.disabled === true)) {
    return res.status(400).json({
      ok: false,
      error: 'cannot_modify_self',
      message: 'ไม่สามารถลดสิทธิ์หรือระงับบัญชีของตนเองได้',
    });
  }
  if (isPrimaryAdminEmail(target.email)
    && (updates.role === 'user' || updates.disabled === true)) {
    return res.status(400).json({
      ok: false,
      error: 'protected_admin',
      message: 'บัญชีผู้ดูแลหลักของระบบต้องคงสิทธิ์ผู้ดูแลและเปิดใช้งานอยู่เสมอ',
    });
  }

  const prospective = { ...target, ...updates };
  if (isAdminUser(target) && !isAdminUser(prospective)) {
    const remainingAdmins = users.filter((user) => user.id !== target.id && isAdminUser(user));
    if (remainingAdmins.length === 0) {
      return res.status(400).json({
        ok: false,
        error: 'last_admin',
        message: 'ต้องมีผู้ดูแลระบบที่ใช้งานอยู่อย่างน้อยหนึ่งบัญชี',
      });
    }
  }

  Object.assign(target, updates);
  if (updates.disabled === true) {
    target.session_version = (Number(target.session_version) || 0) + 1;
  }
  saveUsers(users);
  return res.json({ ok: true, user: adminUserView(target) });
});

app.post('/api/admin/users/:id/reset-password', requireAdmin, asyncRoute(async (req, res) => {
  const users = loadUsers();
  const target = authStore.findUserById(users, req.params.id);
  if (!target || target.provider === 'demo') {
    return res.status(404).json({ ok: false, error: 'user_not_found', message: 'ไม่พบผู้ใช้นี้' });
  }
  if (target.id === req.user.id) {
    return res.status(400).json({
      ok: false,
      error: 'cannot_reset_self',
      message: 'กรุณาเปลี่ยนรหัสผ่านของตนเองที่หน้าตั้งค่า',
    });
  }
  if (isPrimaryAdminEmail(target.email) && !isPrimaryAdminEmail(req.user.email)) {
    return res.status(403).json({
      ok: false,
      error: 'protected_admin',
      message: 'เฉพาะผู้ดูแลหลักเท่านั้นที่รีเซ็ตรหัสผ่านของบัญชีผู้ดูแลหลักได้',
    });
  }

  const temporaryPassword = authStore.generateTemporaryPassword();
  const now = new Date().toISOString();
  target.password_hash = await authStore.hashPassword(temporaryPassword);
  target.password_updated_at = now;
  target.password_reset_at = now;
  target.password_reset_by = req.user.email || req.user.id;
  target.provider = 'password';
  target.session_version = (Number(target.session_version) || 0) + 1;
  saveUsers(users);

  return res.json({
    ok: true,
    temporary_password: temporaryPassword,
    user: adminUserView(target),
  });
}));

/* ---------------------------------------------------------------------------
   API Key สำหรับอุปกรณ์
--------------------------------------------------------------------------- */
function extractApiKey(req) {
  const header = req.get('x-api-key');
  if (header && header.trim()) return header.trim();
  const auth = req.get('authorization') || '';
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  if (typeof req.query.api_key === 'string') return req.query.api_key.trim();
  return '';
}

function otaDownloadToken(releaseId, deviceId = '') {
  return crypto
    .createHmac('sha256', SESSION_SECRET || API_KEY)
    .update(`ota:${releaseId}:${deviceId}`)
    .digest('base64url');
}

function verifyOtaDownloadToken(token, releaseId, deviceId = '') {
  if (typeof token !== 'string' || !token) return false;
  const expected = otaDownloadToken(releaseId, deviceId);
  try { return crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected)); } catch { return false; }
}

// Allows either x-api-key auth OR a signed OTA download token.
// The signed token path supports firmware OTA clients (e.g. esp_https_ota) that cannot attach custom headers.
function requireApiKeyOrOtaToken(req, res, next) {
  const key = extractApiKey(req);
  const deviceId = (req.get('x-device-id') || queryValue(req, 'device_id') || '').trim();
  const token = queryValue(req, 'token');
  const releaseId = req.params && req.params.id ? String(req.params.id) : '';

  let ok = false;
  if (safeEqual(key, API_KEY)) ok = true;
  else if (key && deviceId) {
    const keys = loadDeviceKeys();
    const entry = findDeviceKey(keys, deviceId);
    if (entry && safeEqual(key, entry.api_key)) ok = true;
  } else if (!key && token && releaseId && verifyOtaDownloadToken(token, releaseId, deviceId)) {
    ok = true;
  }

  if (!ok) {
    return res.status(401).json({
      ok: false,
      error: 'invalid_api_key',
      message: 'API key invalid or missing (use x-api-key header, or a valid OTA download token).',
    });
  }
  req.apiKeyDeviceId = deviceId || null;
  return next();
}

function requireApiKey(req, res, next) {
  const key = extractApiKey(req);
  const deviceId = (req.get('x-device-id') || '').trim();

  let ok = false;
  if (safeEqual(key, API_KEY)) ok = true;
  else if (key && deviceId) {
    const keys = loadDeviceKeys();
    const entry = findDeviceKey(keys, deviceId);
    if (entry && safeEqual(key, entry.api_key)) ok = true;
  }

  if (!ok) {
    return res.status(401).json({
      ok: false,
      error: 'invalid_api_key',
      message: 'API key invalid or missing (use x-api-key header).',
    });
  }
  req.apiKeyDeviceId = deviceId || null;
  return next();
}

/* ---------------------------------------------------------------------------
   ?,,?1%?,-?,??,1?,??,?,?,?,-?,??1^?,??,? (?,??,3?,??,??,?,s?1??,>?,'?,"?1??,"?,S?,s?,-?,??1O?,"?,,?,??,?1%?,?1??,??,?)
--------------------------------------------------------------------------- */
function seedSampleDataIfEmpty() {
  const readings = loadReadings();
  if (readings.length > 0) return;

  const now = Date.now();
  const seeded = [];
  const devices = [
    {
      id: 'soil-node-01', serial: 'SN-SOIL-0001',
      ph: 6.2, temp: 27, moisture: 58, battery: 86, signal: 78,
      lat: 13.7563, lon: 100.5018,
    },
    {
      id: 'soil-node-02', serial: 'SN-SOIL-0002',
      ph: 5.4, temp: 29, moisture: 27, battery: 64, signal: 55,
      lat: 13.7605, lon: 100.5062,
    },
  ];

  for (const device of devices) {
    const history = [];
    for (let i = 47; i >= 0; i -= 1) {
      const reading = {
        id: crypto.randomUUID(),
        device_id: device.id,
        serial_number: device.serial,
        received_at: new Date(now - i * 15 * 60 * 1000).toISOString(),
        ph: round(device.ph + (Math.random() - 0.5) * 0.4),
        temperature_c: round(device.temp + (Math.random() - 0.5) * 3),
        soil_moisture_pc: round(clamp(device.moisture + (Math.random() - 0.5) * 10, 5, 95)),
        battery_pc: clamp(Math.round(device.battery + (Math.random() - 0.5) * 4), 0, 100),
        signal_pc: clamp(Math.round(device.signal + (Math.random() - 0.5) * 10), 0, 100),
        network_type: '4G',
        rssi_dbm: Math.round(-65 - Math.random() * 25),
        battery_voltage: round(3.7 + Math.random() * 0.4, 2),
        firmware_version: '1.2.0',
        gps_fixed: true,
        latitude: round(device.lat + (Math.random() - 0.5) * 0.001, 6),
        longitude: round(device.lon + (Math.random() - 0.5) * 0.001, 6),
        gps_accuracy_m: round(3 + Math.random() * 5),
        uptime_s: (47 - i) * 900,
      };
      reading.analysis = analyzeSoil(reading, history.slice(-MAX_HISTORY));
      seeded.push(reading);
      history.push(reading);
    }
  }

  saveReadings(seeded);
}

// อัปเดตผลวิเคราะห์ของข้อมูลเก่าที่บันทึกไว้ก่อนมีฟิลด์ใหม่
function migrateStoredAnalysis() {
  const readings = loadReadings();
  if (readings.length === 0) return;

  const historyByDevice = new Map();
  let changed = false;

  for (const reading of readings) {
    const history = historyByDevice.get(reading.device_id) || [];
    if (!reading.analysis || reading.analysis.analysis_version !== ANALYSIS_VERSION) {
      reading.analysis = analyzeSoil(reading, history.slice(-MAX_HISTORY));
      changed = true;
    }
    history.push(reading);
    if (history.length > MAX_HISTORY) history.shift();
    historyByDevice.set(reading.device_id, history);
  }

  if (changed) saveReadings(readings);
}

/* ---------------------------------------------------------------------------
   รับข้อมูลดิบจากอุปกรณ์
--------------------------------------------------------------------------- */
function normalizeReading(body) {
  const ph = pickNumber(body, ['ph', 'ph_value', 'pH']);
  const temperature = pickNumber(body, ['temperature_c', 'temperature', 'temp_c', 'temp']);
  const moisture = pickNumber(body, ['soil_moisture_pc', 'soil_moisture', 'moisture', 'moisture_pc', 'soil_moisture_percent', 'moisture_percent']);

  const hasAny = ph !== null || temperature !== null || moisture !== null;
  if (!hasAny) {
    return { error: 'At least one sensor value is required (ph, temperature_c, or soil_moisture_pc).' };
  }

  if (ph !== null && (ph < 0 || ph > 14)) return { error: 'ph must be between 0 and 14.' };
  if (temperature !== null && (temperature < -30 || temperature > 80)) return { error: 'temperature_c must be between -30 and 80.' };
  if (moisture !== null && (moisture < 0 || moisture > 100)) return { error: 'soil_moisture_pc must be between 0 and 100.' };

  const latitude = pickNumber(body, ['latitude', 'lat']);
  const longitude = pickNumber(body, ['longitude', 'lon', 'lng']);
  if (latitude !== null && (latitude < -90 || latitude > 90)) {
    return { error: 'ค่า latitude ต้องอยู่ระหว่าง -90 ถึง 90' };
  }
  if (longitude !== null && (longitude < -180 || longitude > 180)) {
    return { error: 'ค่า longitude ต้องอยู่ระหว่าง -180 ถึง 180' };
  }

  const serialNumber = pickString(body, ['serial_number', 'serial']);
  const deviceId = pickString(body, ['device_id', 'deviceId']) || serialNumber || 'unknown-device';

  const battery = pickNumber(body, ['battery_pc', 'battery']);
  const signal = pickNumber(body, ['signal_pc', 'signal']);
  const batteryVoltage = pickNumber(body, ['battery_voltage', 'voltage']);
  const rssi = pickNumber(body, ['rssi_dbm', 'rssi']);
  const gpsAccuracy = pickNumber(body, ['gps_accuracy_m', 'gps_accuracy']);
  const uptime = pickNumber(body, ['uptime_s', 'uptime']);

  return {
    reading: {
      id: crypto.randomUUID(),
      device_id: deviceId,
      serial_number: serialNumber,
      received_at: new Date().toISOString(),
      ph,
      temperature_c: temperature,
      soil_moisture_pc: moisture,
      battery_pc: battery === null ? null : clamp(Math.round(battery), 0, 100),
      signal_pc: signal === null ? null : clamp(Math.round(signal), 0, 100),
      battery_voltage: batteryVoltage === null ? null : round(batteryVoltage, 2),
      rssi_dbm: rssi === null ? null : Math.round(rssi),
      network_type: pickString(body, ['network_type', 'network']) || null,
      device_model: pickString(body, ['device_model', 'model', 'hardware_model'], 64) || null,
      firmware_version: pickString(body, ['firmware_version', 'firmware']) || null,
      gps_fixed: toBoolean(body.gps_fixed),
      latitude,
      longitude,
      gps_accuracy_m: gpsAccuracy === null ? null : round(gpsAccuracy, 1),
      uptime_s: uptime === null ? null : Math.round(uptime),
    },
  };
}

app.post('/api/readings', requireApiKey, (req, res) => {
  const body = req.body || {};
  const normalized = normalizeReading(body);
  if (normalized.error) {
    return res.status(400).json({ ok: false, error: 'validation_error', message: normalized.error });
  }

  const reading = normalized.reading;
  const readings = loadReadings();
  const deviceHistory = readings
    .filter((r) => r.device_id === reading.device_id)
    .slice(-MAX_HISTORY);

  reading.analysis = analyzeSoil(reading, deviceHistory);

  readings.push(reading);
  saveReadings(readings);

  return res.status(201).json({
    ok: true,
    reading_id: reading.id,
    received_at: reading.received_at,
    analysis: reading.analysis,
  });
});

/* ---------------------------------------------------------------------------
   อ่านข้อมูลสำหรับแดชบอร์ด (ต้องล็อกอิน)
--------------------------------------------------------------------------- */
app.get('/api/readings', requireSession, (req, res) => {
  const deviceId = req.query.device_id;
  const limit = Math.min(parseInt(req.query.limit, 10) || 200, 2000);

  let readings = loadReadings();
  if (deviceId) readings = readings.filter((r) => r.device_id === deviceId);

  return res.json({ ok: true, readings: readings.slice(-limit) });
});

app.get('/api/latest', requireSession, (req, res) => {
  const deviceId = req.query.device_id;
  let readings = loadReadings();
  if (deviceId) readings = readings.filter((r) => r.device_id === deviceId);

  if (readings.length === 0) {
    return res.json({ ok: true, reading: null });
  }
  return res.json({ ok: true, reading: readings[readings.length - 1] });
});

function buildDeviceSummaries(readings) {
  const byId = new Map();
  for (const reading of readings) {
    const current = byId.get(reading.device_id);
    if (current) {
      current.readings += 1;
      current.latest = reading;
    } else {
      byId.set(reading.device_id, { device_id: reading.device_id, readings: 1, latest: reading });
    }
  }

  const now = Date.now();
  return Array.from(byId.values())
    .map(({ device_id, readings: count, latest }) => {
      const lastSeenMs = latest.received_at ? Date.parse(latest.received_at) : NaN;
      const ageMs = Number.isFinite(lastSeenMs) ? now - lastSeenMs : Infinity;

      return {
        device_id,
        serial_number: latest.serial_number || null,
        online: Number.isFinite(ageMs) && ageMs <= OFFLINE_AFTER_MS,
        last_seen: latest.received_at || null,
        seconds_since_seen: Number.isFinite(ageMs) ? Math.max(0, Math.round(ageMs / 1000)) : null,
        readings: count,
        firmware_version: latest.firmware_version || null,
        device_model: latest.device_model || null,
        network_type: latest.network_type || null,
        battery_pc: latest.battery_pc ?? null,
        battery_voltage: latest.battery_voltage ?? null,
        signal_pc: latest.signal_pc ?? null,
        rssi_dbm: latest.rssi_dbm ?? null,
        gps_fixed: !!latest.gps_fixed,
        latitude: latest.latitude ?? null,
        longitude: latest.longitude ?? null,
        gps_accuracy_m: latest.gps_accuracy_m ?? null,
        uptime_s: latest.uptime_s ?? null,
        ph: latest.ph ?? null,
        temperature_c: latest.temperature_c ?? null,
        soil_moisture_pc: latest.soil_moisture_pc ?? null,
        analysis: latest.analysis || null,
      };
    })
    .sort((a, b) => String(b.last_seen || '').localeCompare(String(a.last_seen || '')));
}

app.get('/api/devices', requireSession, (req, res) => {
  const devices = buildDeviceSummaries(loadReadings());
  return res.json({ ok: true, devices });
});

app.get('/api/devices/:deviceId', requireSession, (req, res) => {
  const device = buildDeviceSummaries(loadReadings())
    .find((d) => d.device_id === req.params.deviceId);
  if (!device) return res.status(404).json({ ok: false, error: 'not_found', message: 'ไม่พบอุปกรณ์นี้' });
  return res.json({ ok: true, device });
});

/* ---------------------------------------------------------------------------
   ควบคุมอุปกรณ์ (command queue)
   - แดชบอร์ด (ล็อกอินแล้ว) ส่งคำสั่ง -> เข้าคิวสถานะ pending
   - อุปกรณ์ดึงคำสั่ง (API key) -> เปลี่ยนเป็น sent
   - อุปกรณ์ ack กลับ (API key) -> done / failed
--------------------------------------------------------------------------- */
const COMMAND_DEFS = {
  read_now: { label: 'อ่านค่าทันที', params: {} },
  reboot: { label: 'รีสตาร์ทอุปกรณ์', params: {} },
  set_interval: {
    label: 'ตั้งรอบการส่งข้อมูล',
    params: {
      seconds: { label: 'รอบส่งข้อมูล (วินาที)', type: 'number', min: 60, max: 86400, step: 60, default: 900 },
    },
  },
  calibrate_ph: {
    label: 'คาลิเบรต pH',
    params: {
      reference: { label: 'ค่า pH อ้างอิง', type: 'number', min: 0, max: 14, step: 0.1, default: 7 },
    },
  },
  calibrate_moisture: {
    label: 'คาลิเบรตความชื้น',
    params: {
      dry_value: { label: 'ค่า ADC ตอนดินแห้ง', type: 'number', min: 0, max: 4095, step: 1, default: 3200 },
      wet_value: { label: 'ค่า ADC ตอนดินเปียก', type: 'number', min: 0, max: 4095, step: 1, default: 1200 },
    },
  },
  set_power_mode: {
    label: 'โหมดประหยัดพลังงาน',
    params: {
      mode: { label: 'โหมด', type: 'select', options: ['normal', 'low', 'sleep'], default: 'normal' },
    },
  },
};

function validateCommandParams(type, params) {
  const def = COMMAND_DEFS[type];
  if (!def) return { error: `ไม่รู้จักคำสั่ง "${type}"` };

  const clean = {};
  for (const [key, spec] of Object.entries(def.params)) {
    const raw = params ? params[key] : undefined;

    if (spec.type === 'number') {
      const value = toNumber(raw);
      if (value === null) {
        if (spec.default === undefined) return { error: `ต้องระบุพารามิเตอร์ ${key}` };
        clean[key] = spec.default;
        continue;
      }
      if (value < spec.min || value > spec.max) {
        return { error: `${key} ต้องอยู่ระหว่าง ${spec.min}-${spec.max}` };
      }
      clean[key] = value;
    } else if (spec.type === 'select') {
      const value = typeof raw === 'string' && raw ? raw : spec.default;
      if (!spec.options.includes(value)) {
        return { error: `${key} ต้องเป็นหนึ่งใน ${spec.options.join(', ')}` };
      }
      clean[key] = value;
    }
  }

  if (type === 'calibrate_moisture' && clean.dry_value <= clean.wet_value) {
    return { error: 'dry_value ต้องมากกว่า wet_value' };
  }

  return { params: clean };
}

app.get('/api/command-types', requireSession, (req, res) => {
  const types = Object.entries(COMMAND_DEFS).map(([type, def]) => ({
    type,
    label: def.label,
    params: def.params,
  }));
  return res.json({ ok: true, types });
});

app.post('/api/devices/:deviceId/commands', requireSession, (req, res) => {
  const deviceId = req.params.deviceId;
  const exists = loadReadings().some((r) => r.device_id === deviceId);
  if (!exists) return res.status(404).json({ ok: false, error: 'not_found', message: 'ไม่พบอุปกรณ์นี้' });

  const body = req.body || {};
  const type = typeof body.type === 'string' ? body.type : body.command;
  const validated = validateCommandParams(type, body.params || {});
  if (validated.error) {
    return res.status(400).json({ ok: false, error: 'validation_error', message: validated.error });
  }

  const command = {
    id: crypto.randomUUID(),
    device_id: deviceId,
    type,
    params: validated.params,
    status: 'pending',
    created_at: new Date().toISOString(),
    created_by: req.user.email || req.user.name || null,
    sent_at: null,
    acked_at: null,
    result: null,
  };

  const commands = loadCommands();
  commands.push(command);
  saveCommands(commands);

  return res.status(201).json({ ok: true, command });
});

app.get('/api/devices/:deviceId/commands', requireSession, (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 10, 50);
  const commands = loadCommands()
    .filter((c) => c.device_id === req.params.deviceId)
    .slice(-limit)
    .reverse();
  return res.json({ ok: true, commands });
});

// อุปกรณ์เรียก endpoint นี้เพื่อรับคำสั่งที่ยังไม่ถูกส่ง (ต้องใช้ API Key)
app.get('/api/devices/:deviceId/commands/pending', requireApiKey, (req, res) => {
  const commands = loadCommands();
  const pending = commands.filter(
    (c) => c.device_id === req.params.deviceId && c.status === 'pending',
  );
  const sentAt = new Date().toISOString();
  pending.forEach((command) => {
    command.status = 'sent';
    command.sent_at = sentAt;
  });
  if (pending.length > 0) saveCommands(commands);
  return res.json({ ok: true, commands: pending });
});

app.post('/api/devices/:deviceId/commands/:commandId/ack', requireApiKey, (req, res) => {
  const commands = loadCommands();
  const command = commands.find(
    (c) => c.id === req.params.commandId && c.device_id === req.params.deviceId,
  );
  if (!command) return res.status(404).json({ ok: false, error: 'not_found', message: 'ไม่พบคำสั่งนี้' });

  const body = req.body || {};
  command.status = body.ok === false ? 'failed' : 'done';
  command.acked_at = new Date().toISOString();
  command.result = typeof body.result === 'string'
    ? body.result.slice(0, 500)
    : (body.result ?? null);

  saveCommands(commands);
  return res.json({ ok: true, command });
});

/* ---------------------------------------------------------------------------
   OTA firmware update
   - แดชบอร์ด (ADMIN_EMAILS): อัปโหลด/เปิดใช้งาน/ลบเฟิร์มแวร์ และดูประวัติ
   - อุปกรณ์ (API Key): ตรวจเวอร์ชัน ดาวน์โหลด และรายงานผล
   - Bluetooth: หน้าเว็บส่งไฟล์ผ่าน Web Bluetooth ไปยัง service ที่กำหนด
   --------------------------------------------------------------------------- */
const OTA_CHECK_INTERVAL_S = Math.max(60, Number(process.env.OTA_CHECK_INTERVAL_S) || 3600);

function queryValue(req, key) {
  const value = req.query[key];
  if (Array.isArray(value)) return String(value[0] || '').trim();
  return typeof value === 'string' ? value.trim() : '';
}

function loadFirmwareReleases() {
  return loadJsonArray(FIRMWARE_FILE);
}

function saveFirmwareReleases(releases) {
  saveJsonArray(FIRMWARE_FILE, releases, 1000);
}

function loadOtaEvents() {
  return loadJsonArray(OTA_EVENTS_FILE);
}

function saveOtaEvents(events) {
  saveJsonArray(OTA_EVENTS_FILE, events, OTA_EVENT_LIMIT);
}

function loadOtaStates() {
  return loadJsonArray(OTA_STATE_FILE);
}

function saveOtaStates(states) {
  saveJsonArray(OTA_STATE_FILE, states, 5000);
}

function parseVersion(value) {
  const match = String(value || '').trim().replace(/^v/i, '')
    .match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || '',
  };
}

function comparePrerelease(a, b) {
  if (a === b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  const left = a.split('.');
  const right = b.split('.');
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    if (index >= left.length) return -1;
    if (index >= right.length) return 1;
    const leftNumeric = /^\d+$/.test(left[index]);
    const rightNumeric = /^\d+$/.test(right[index]);
    if (leftNumeric && rightNumeric) {
      const diff = Number(left[index]) - Number(right[index]);
      if (diff !== 0) return diff;
    } else if (leftNumeric) {
      return -1;
    } else if (rightNumeric) {
      return 1;
    } else {
      const diff = left[index].localeCompare(right[index]);
      if (diff !== 0) return diff;
    }
  }
  return 0;
}

function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left && !right) return 0;
  if (!left) return -1;
  if (!right) return 1;
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] - right[key];
  }
  return comparePrerelease(left.prerelease, right.prerelease);
}

function modelMatches(releaseModel, deviceModel) {
  const target = releaseModel || '*';
  if (target === '*') return true;
  if (!deviceModel) return false;
  return target.toLowerCase() === String(deviceModel).toLowerCase();
}

function findTargetRelease(releases, { model, channel, currentVersion }) {
  const current = currentVersion || '0.0.0';
  return releases
    .filter((release) => release.active
      && (release.channel || 'stable') === channel
      && modelMatches(release.model, model)
      && compareVersions(release.version, current) > 0)
    .sort((a, b) => compareVersions(b.version, a.version))[0] || null;
}

function inRollout(release, deviceId) {
  const percent = Number(release.rollout_pc);
  if (!Number.isFinite(percent) || percent >= 100) return true;
  if (percent <= 0) return false;
  const digest = crypto.createHash('sha256').update(`${deviceId}:${release.id}`).digest();
  return digest.readUInt32BE(0) % 100 < percent;
}

function publicRelease(release) {
  return {
    id: release.id,
    version: release.version,
    channel: release.channel || 'stable',
    model: release.model || '*',
    notes: release.notes || '',
    filename: release.filename || `${release.version || 'firmware'}.bin`,
    size: release.size || 0,
    sha256: release.sha256,
    active: Boolean(release.active),
    mandatory: Boolean(release.mandatory),
    min_battery_pc: release.min_battery_pc ?? 0,
    rollout_pc: release.rollout_pc ?? 100,
    download_count: release.download_count || 0,
    last_downloaded_at: release.last_downloaded_at || null,
    created_at: release.created_at,
    created_by: release.created_by || null,
  };
}

function recordOtaEvent(event) {
  const events = loadOtaEvents();
  const entry = {
    id: crypto.randomUUID(),
    created_at: new Date().toISOString(),
    ...event,
  };
  events.push(entry);
  saveOtaEvents(events);
  return entry;
}

function upsertOtaState(deviceId, patch) {
  const states = loadOtaStates();
  let state = states.find((item) => item.device_id === deviceId);
  if (!state) {
    state = { device_id: deviceId, created_at: new Date().toISOString() };
    states.push(state);
  }
  Object.assign(state, patch, { updated_at: new Date().toISOString() });
  saveOtaStates(states);
  return state;
}

function streamFirmwareFile(req, res, release) {
  const filePath = path.join(FIRMWARE_DIR, release.file || `${release.id}.bin`);
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (err) {
    return res.status(404).json({ ok: false, error: 'file_missing', message: 'ไม่พบไฟล์เฟิร์มแวร์บนเซิร์ฟเวอร์' });
  }

  const total = stat.size;
  let start = 0;
  let end = total > 0 ? total - 1 : 0;
  let status = 200;
  const range = req.get('range');

  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (!match) {
      res.setHeader('Content-Range', `bytes */${total}`);
      return res.status(416).end();
    }
    if (!match[1] && match[2]) {
      const suffix = Math.min(Number(match[2]), total);
      start = Math.max(0, total - suffix);
      end = total - 1;
    } else {
      start = match[1] ? Number(match[1]) : 0;
      end = match[2] ? Number(match[2]) : total - 1;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end)
      || start < 0 || end < start || start >= total || end >= total) {
      res.setHeader('Content-Range', `bytes */${total}`);
      return res.status(416).end();
    }
    status = 206;
  }

  res.status(status);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Length', String(total === 0 ? 0 : end - start + 1));
  res.setHeader('Content-Disposition', `attachment; filename="${release.filename || 'firmware.bin'}"`);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('ETag', `"${release.sha256}"`);
  res.setHeader('X-Checksum-SHA256', release.sha256);
  res.setHeader('Cache-Control', 'private, max-age=300');
  if (status === 206) res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
  if (req.method === 'HEAD' || total === 0) return res.end();

  const stream = fs.createReadStream(filePath, { start, end });
  stream.on('error', (err) => {
    console.error('OTA file stream failed:', err);
    if (!res.headersSent) res.status(500).end();
    else res.destroy(err);
  });
  return stream.pipe(res);
}

// อัปโหลดไฟล์ .bin โดยตรง (Content-Type: application/octet-stream)
app.post('/api/ota/firmware', requireSession, requireAdmin,
  express.raw({ type: 'application/octet-stream', limit: OTA_MAX_FILE_BYTES }),
  (req, res) => {
    const buffer = Buffer.isBuffer(req.body) ? req.body : null;
    if (!buffer || buffer.length === 0) {
      return res.status(400).json({
        ok: false,
        error: 'empty_firmware',
        message: 'ไม่พบไฟล์เฟิร์มแวร์ (ส่งเป็น body แบบ application/octet-stream)',
      });
    }
    if (buffer.length > OTA_MAX_FILE_BYTES) {
      return res.status(413).json({ ok: false, error: 'firmware_too_large', message: 'ไฟล์เฟิร์มแวร์ใหญ่เกินกำหนด' });
    }

    const version = queryValue(req, 'version').replace(/^v/i, '');
    if (!parseVersion(version)) {
      return res.status(400).json({
        ok: false,
        error: 'invalid_version',
        message: 'version ต้องอยู่ในรูปแบบ SemVer เช่น 1.2.3 หรือ 1.3.0-beta.1',
      });
    }

    const channelRaw = queryValue(req, 'channel') || 'stable';
    const channel = OTA_CHANNELS.includes(channelRaw) ? channelRaw : 'stable';
    const model = (queryValue(req, 'model') || '*').slice(0, 64);
    if (!/^[A-Za-z0-9*._-]+$/.test(model)) {
      return res.status(400).json({ ok: false, error: 'invalid_model', message: 'model ใช้ได้เฉพาะตัวอักษร ตัวเลข . _ - และ *' });
    }

    const notes = String(queryValue(req, 'notes') || '').slice(0, 2000);
    const filenameRaw = String(req.get('x-firmware-filename') || queryValue(req, 'filename') || `firmware-${version}.bin`);
    const filename = filenameRaw.replace(/[^\w.\-]+/g, '_').slice(0, 120) || 'firmware.bin';
    const mandatory = toBoolean(queryValue(req, 'mandatory') || req.get('x-firmware-mandatory'));
    const activate = toBoolean(queryValue(req, 'activate') || req.get('x-firmware-activate'));
    const minBatteryRaw = toNumber(queryValue(req, 'min_battery_pc'));
    const minBatteryPc = minBatteryRaw === null ? 20 : clamp(Math.round(minBatteryRaw), 0, 100);
    const rolloutRaw = toNumber(queryValue(req, 'rollout_pc'));
    const rolloutPc = rolloutRaw === null ? 100 : clamp(Math.round(rolloutRaw), 0, 100);

    const releases = loadFirmwareReleases();
    const duplicate = releases.find((release) => release.version === version
      && (release.channel || 'stable') === channel
      && (release.model || '*') === model);
    if (duplicate) {
      return res.status(409).json({
        ok: false,
        error: 'duplicate_version',
        message: `มีเฟิร์มแวร์เวอร์ชัน ${version} ในช่อง ${channel} ของรุ่น ${model} อยู่แล้ว`,
      });
    }

    const id = crypto.randomUUID();
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const storedFile = `${id}.bin`;
    if (!fs.existsSync(FIRMWARE_DIR)) fs.mkdirSync(FIRMWARE_DIR, { recursive: true });
    const filePath = path.join(FIRMWARE_DIR, storedFile);
    fs.writeFileSync(filePath, buffer, { mode: 0o600 });

    const release = {
      id,
      version,
      channel,
      model,
      notes,
      filename,
      file: storedFile,
      size: buffer.length,
      sha256,
      active: activate,
      mandatory,
      min_battery_pc: minBatteryPc,
      rollout_pc: rolloutPc,
      download_count: 0,
      last_downloaded_at: null,
      created_at: new Date().toISOString(),
      created_by: req.user.email || req.user.name || null,
    };

    if (activate) {
      releases.forEach((item) => {
        if ((item.channel || 'stable') === channel && (item.model || '*') === model) item.active = false;
      });
    }
    releases.push(release);
    try {
      saveFirmwareReleases(releases);
    } catch (err) {
      try { fs.unlinkSync(filePath); } catch (cleanupErr) { /* ignore */ }
      throw err;
    }

    recordOtaEvent({
      type: 'firmware_uploaded',
      actor: req.user.email || req.user.name || null,
      ip: req.ip,
      release_id: release.id,
      version: release.version,
      channel: release.channel,
      model: release.model,
      size: release.size,
      active: release.active,
    });

    return res.status(201).json({ ok: true, release: publicRelease(release) });
  });

app.get('/api/ota/firmware', requireSession, requireAdmin, (req, res) => {
  const releases = loadFirmwareReleases()
    .slice()
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  return res.json({
    ok: true,
    admin: isAdminUser(req.user),
    max_file_bytes: OTA_MAX_FILE_BYTES,
    releases: releases.map(publicRelease),
  });
});

app.get('/api/ota/firmware/:id/file', requireSession, requireAdmin, (req, res) => {
  const release = loadFirmwareReleases().find((item) => item.id === req.params.id);
  if (!release) return res.status(404).json({ ok: false, error: 'not_found', message: 'ไม่พบเฟิร์มแวร์นี้' });
  return streamFirmwareFile(req, res, release);
});

app.post('/api/ota/firmware/:id/activate', requireSession, requireAdmin, (req, res) => {
  const releases = loadFirmwareReleases();
  const release = releases.find((item) => item.id === req.params.id);
  if (!release) return res.status(404).json({ ok: false, error: 'not_found', message: 'ไม่พบเฟิร์มแวร์นี้' });

  releases.forEach((item) => {
    if ((item.channel || 'stable') === (release.channel || 'stable')
      && (item.model || '*') === (release.model || '*')) {
      item.active = item.id === release.id;
    }
  });
  saveFirmwareReleases(releases);

  recordOtaEvent({
    type: 'firmware_activated',
    actor: req.user.email || req.user.name || null,
    ip: req.ip,
    release_id: release.id,
    version: release.version,
    channel: release.channel,
    model: release.model,
  });

  return res.json({ ok: true, release: publicRelease(release) });
});

app.post('/api/ota/firmware/:id/deactivate', requireSession, requireAdmin, (req, res) => {
  const releases = loadFirmwareReleases();
  const release = releases.find((item) => item.id === req.params.id);
  if (!release) return res.status(404).json({ ok: false, error: 'not_found', message: 'ไม่พบเฟิร์มแวร์นี้' });
  release.active = false;
  saveFirmwareReleases(releases);
  recordOtaEvent({
    type: 'firmware_deactivated',
    actor: req.user.email || req.user.name || null,
    ip: req.ip,
    release_id: release.id,
    version: release.version,
  });
  return res.json({ ok: true, release: publicRelease(release) });
});

app.delete('/api/ota/firmware/:id', requireSession, requireAdmin, (req, res) => {
  const releases = loadFirmwareReleases();
  const index = releases.findIndex((item) => item.id === req.params.id);
  if (index < 0) return res.status(404).json({ ok: false, error: 'not_found', message: 'ไม่พบเฟิร์มแวร์นี้' });
  const [release] = releases.splice(index, 1);
  try {
    fs.rmSync(path.join(FIRMWARE_DIR, release.file || `${release.id}.bin`), { force: true });
  } catch (err) {
    console.error('Could not delete firmware file:', err.message);
  }
  saveFirmwareReleases(releases);
  recordOtaEvent({
    type: 'firmware_deleted',
    actor: req.user.email || req.user.name || null,
    ip: req.ip,
    release_id: release.id,
    version: release.version,
  });
  return res.json({ ok: true });
});

// อุปกรณ์ตรวจหาอัปเดต (API Key)
app.get('/api/ota/check', requireApiKey, (req, res) => {
  const deviceId = queryValue(req, 'device_id') || queryValue(req, 'deviceId');
  if (!deviceId) {
    return res.status(400).json({ ok: false, error: 'missing_device_id', message: 'ต้องระบุ device_id' });
  }

  const currentVersion = queryValue(req, 'current_version')
    || queryValue(req, 'firmware_version')
    || '0.0.0';
  const model = queryValue(req, 'model') || queryValue(req, 'device_model');
  const channelRaw = queryValue(req, 'channel');
  const channel = OTA_CHANNELS.includes(channelRaw) ? channelRaw : 'stable';
  const releases = loadFirmwareReleases();
  const target = findTargetRelease(releases, { model, channel, currentVersion });
  const latest = loadReadings().filter((row) => row.device_id === deviceId).slice(-1)[0];
  const batteryPc = latest && latest.battery_pc != null ? Number(latest.battery_pc) : null;
  const now = new Date().toISOString();

  let reason = 'up_to_date';
  let updateAvailable = Boolean(target);
  let firmware = null;

  if (target) {
    if (!inRollout(target, deviceId)) {
      updateAvailable = false;
      reason = 'rollout_hold';
    } else if (target.min_battery_pc != null && batteryPc != null && batteryPc < target.min_battery_pc) {
      updateAvailable = false;
      reason = 'battery_low';
    } else {
      reason = 'update_available';
            const token = otaDownloadToken(target.id, deviceId);
      firmware = {
        ...publicRelease(target),
        url: `${baseUrl(req)}/api/ota/download/${encodeURIComponent(target.id)}?device_id=${encodeURIComponent(deviceId)}&token=${encodeURIComponent(token)}`,
      };
    }
  }

  upsertOtaState(deviceId, {
    last_check_at: now,
    current_version: currentVersion,
    channel,
    device_model: model || null,
    target_release_id: target ? target.id : null,
    target_version: target ? target.version : null,
    battery_pc: Number.isFinite(batteryPc) ? batteryPc : null,
  });

  return res.json({
    ok: true,
    update_available: updateAvailable,
    reason,
    device_id: deviceId,
    current_version: currentVersion,
    channel,
    battery_pc: Number.isFinite(batteryPc) ? batteryPc : null,
    check_interval_s: OTA_CHECK_INTERVAL_S,
    server_time: now,
    firmware,
  });
});

// อุปกรณ์ดาวน์โหลดไฟล์เฟิร์มแวร์ (API Key, รองรับ Range)
app.get('/api/ota/download/:id', requireApiKeyOrOtaToken, (req, res) => {
  const releases = loadFirmwareReleases();
  const release = releases.find((item) => item.id === req.params.id);
  if (!release) return res.status(404).json({ ok: false, error: 'not_found', message: 'ไม่พบเฟิร์มแวร์นี้' });
  if (!release.active) {
    return res.status(403).json({
      ok: false,
      error: 'firmware_inactive',
      message: 'เฟิร์มแวร์นี้ถูกปิดใช้งานแล้ว',
    });
  }

  const deviceId = queryValue(req, 'device_id') || null;
  release.download_count = (release.download_count || 0) + 1;
  release.last_downloaded_at = new Date().toISOString();
  saveFirmwareReleases(releases);
  recordOtaEvent({
    type: 'firmware_download',
    device_id: deviceId,
    release_id: release.id,
    version: release.version,
    ip: req.ip,
    status: 'started',
  });

  return streamFirmwareFile(req, res, release);
});

// อุปกรณ์รายงานผลการอัปเดต (API Key)
app.post('/api/ota/report', requireApiKey, (req, res) => {
  const body = req.body || {};
  const deviceId = pickString(body, ['device_id', 'deviceId']);
  if (!deviceId) {
    return res.status(400).json({ ok: false, error: 'missing_device_id', message: 'ต้องระบุ device_id' });
  }

  const statusRaw = pickString(body, ['status', 'state']) || 'unknown';
  const allowed = ['started', 'downloading', 'success', 'failed', 'rolled_back', 'no_update'];
  const status = allowed.includes(statusRaw) ? statusRaw : 'unknown';
  const releaseId = pickString(body, ['release_id', 'firmware_id'], 64);
  const release = releaseId
    ? loadFirmwareReleases().find((item) => item.id === releaseId)
    : null;
  const progress = clamp(Math.round(toNumber(body.progress_pc) ?? 0), 0, 100);
  const error = typeof body.error === 'string' ? body.error.slice(0, 500) : '';
  const fromVersion = pickString(body, ['from_version', 'current_version'], 40);
  const toVersion = pickString(body, ['to_version', 'version'], 40) || (release && release.version) || null;

  const patch = {
    status,
    progress_pc: progress,
    error: error || null,
    release_id: releaseId || null,
    target_version: toVersion,
    from_version: fromVersion || null,
    reported_at: new Date().toISOString(),
  };
  if (status === 'success' && toVersion) patch.current_version = toVersion;
  const state = upsertOtaState(deviceId, patch);

  recordOtaEvent({
    type: 'firmware_report',
    device_id: deviceId,
    release_id: releaseId || null,
    version: toVersion,
    from_version: fromVersion || null,
    status,
    progress_pc: progress,
    error: error || null,
    ip: req.ip,
  });

  return res.json({ ok: true, state });
});

// ภาพรวม OTA สำหรับแดชบอร์ด
app.get('/api/ota/overview', requireSession, requireAdmin, (req, res) => {
  const devices = buildDeviceSummaries(loadReadings());
  const releases = loadFirmwareReleases();
  const states = loadOtaStates();
  const events = loadOtaEvents();
  const stateByDevice = new Map(states.map((state) => [state.device_id, state]));
  const now = Date.now();

  const enrichedDevices = devices.map((device) => {
    const state = stateByDevice.get(device.device_id) || {};
    const channel = OTA_CHANNELS.includes(state.channel) ? state.channel : 'stable';
    const reportedVersion = state.status === 'success'
      ? (state.current_version || state.target_version || null)
      : null;
    const currentVersion = reportedVersion || device.firmware_version || state.current_version || null;
    const target = findTargetRelease(releases, {
      model: device.device_model,
      channel,
      currentVersion: currentVersion || '0.0.0',
    });
    let status = state.status || '';
    if (target && (!status || ['success', 'up_to_date', 'no_update'].includes(status))) {
      status = 'update_available';
    } else if (!status) {
      status = currentVersion ? 'up_to_date' : 'unknown';
    }
    return {
      ...device,
      firmware_version: currentVersion,
      ota: {
        status,
        current_version: currentVersion,
        progress_pc: state.progress_pc ?? null,
        error: state.error || null,
        channel,
        target_version: target ? target.version : (state.target_version || null),
        target_release_id: target ? target.id : (state.release_id || null),
        update_available: Boolean(target),
        rollout_ok: target ? inRollout(target, device.device_id) : true,
        last_check_at: state.last_check_at || null,
        reported_at: state.reported_at || null,
        from_version: state.from_version || null,
      },
    };
  }).sort((a, b) => {
    const left = a.ota.update_available ? 1 : 0;
    const right = b.ota.update_available ? 1 : 0;
    if (left !== right) return right - left;
    return String(a.device_id).localeCompare(String(b.device_id));
  });

  const versionCounts = new Map();
  devices.forEach((device) => {
    const version = device.firmware_version || 'unknown';
    versionCounts.set(version, (versionCounts.get(version) || 0) + 1);
  });

  const failed24h = events.filter((event) => event.type === 'firmware_report'
    && event.status === 'failed'
    && Number.isFinite(Date.parse(event.created_at))
    && now - Date.parse(event.created_at) <= 24 * 60 * 60 * 1000).length;

  const stats = {
    total_devices: devices.length,
    online: devices.filter((device) => device.online).length,
    up_to_date: enrichedDevices.filter((device) => device.ota.current_version
      && !device.ota.update_available
      && !['failed', 'rolled_back', 'started', 'downloading'].includes(device.ota.status)).length,
    update_available: enrichedDevices.filter((device) => device.ota.update_available).length,
    updating: enrichedDevices.filter((device) => ['started', 'downloading'].includes(device.ota.status)).length,
    failed_24h: failed24h,
    no_firmware: devices.filter((device) => !device.firmware_version).length,
    releases: releases.length,
    active_releases: releases.filter((release) => release.active).length,
  };

  return res.json({
    ok: true,
    admin: isAdminUser(req.user),
    server_time: new Date().toISOString(),
    check_interval_s: OTA_CHECK_INTERVAL_S,
    max_file_bytes: OTA_MAX_FILE_BYTES,
    channels: OTA_CHANNELS,
    stats,
    devices: enrichedDevices,
    releases: releases
      .slice()
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .map(publicRelease),
    events: events.slice(-100).reverse(),
  });
});

app.get('/api/config', requireSession, (req, res) => {
  res.json({
    ok: true,
    api_key_required: true,
    offline_after_ms: OFFLINE_AFTER_MS,
  });
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

app.get('/favicon.ico', (req, res) => {
  res.status(204).end();
});

/* ---------------------------------------------------------------------------
   หน้าเว็บ
--------------------------------------------------------------------------- */
app.use('/assets', express.static(ASSETS_DIR, { maxAge: '1h' }));

app.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  return res.sendFile(path.join(PAGES_DIR, 'login.html'));
});

app.get('/register', (req, res) => {
  if (req.user) return res.redirect('/');
  return res.sendFile(path.join(PAGES_DIR, 'login.html'));
});

const PROTECTED_PAGES = {
  '/': 'dashboard.html',
  '/dashboard': 'dashboard.html',
  '/devices': 'devices.html',
  '/analytics': 'analytics.html',
  '/control': 'control.html',
  '/connect': 'connect.html',
  '/admin': 'admin.html',
  '/ota': 'ota.html',
  '/settings': 'settings.html',
  '/device-keys': 'device-keys.html',
};
const ADMIN_PAGES = new Set(['/admin', '/ota', '/device-keys']);

Object.entries(PROTECTED_PAGES).forEach(([route, file]) => {
  const guards = [requirePage];
  if (ADMIN_PAGES.has(route)) guards.push(requireAdminPage);
  app.get(route, ...guards, (req, res) => {
    res.sendFile(path.join(PAGES_DIR, file));
  });
});

app.get('/index.html', (req, res) => res.redirect('/'));

/* ---------------------------------------------------------------------------
   เริ่มเซิร์ฟเวอร์
--------------------------------------------------------------------------- */
// ข้อมูลตัวอย่างจะถูกสร้างเฉพาะเมื่อสั่งเปิดเอง เพื่อให้การใช้งานจริงเริ่มจากข้อมูลจริง
if (process.env.SEED_SAMPLE_DATA === '1') seedSampleDataIfEmpty();
migrateStoredAnalysis();
ensureDataFile(COMMANDS_FILE, '[]');
ensureDataFile(USERS_FILE, '[]');
ensureDataFile(FIRMWARE_FILE, '[]');
ensureDataFile(OTA_EVENTS_FILE, '[]');
ensureDataFile(OTA_STATE_FILE, '[]');
if (!fs.existsSync(FIRMWARE_DIR)) fs.mkdirSync(FIRMWARE_DIR, { recursive: true });

app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ ok: false, error: 'invalid_json', message: 'รูปแบบ JSON ไม่ถูกต้อง' });
  }
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({
      ok: false,
      error: 'payload_too_large',
      message: 'ไฟล์หรือข้อมูลที่ส่งมีขนาดใหญ่เกินกำหนด',
    });
  }
  console.error('เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์:', err);
  return res.status(500).json({ ok: false, error: 'server_error', message: 'เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์' });
});

function lanUrls() {
  const urls = [];
  const interfaces = os.networkInterfaces();
  Object.values(interfaces).forEach((addresses) => {
    (addresses || []).forEach((address) => {
      if (address && address.family === 'IPv4' && !address.internal) {
        urls.push(`http://${address.address}:${PORT}`);
      }
    });
  });
  return Array.from(new Set(urls));
}

const server = app.listen(PORT, HOST, () => {
  const mode = IS_PRODUCTION ? 'production' : 'development';
  console.log(`Soil quality dashboard running in ${mode} mode`);
  console.log(`Local:   http://localhost:${PORT}`);
  lanUrls().forEach((url) => console.log(`LAN:     ${url}`));
  console.log(`Data:    ${DATA_DIR}`);
  console.log(`Google login: ${GOOGLE_ENABLED ? 'enabled' : 'disabled (email/password only)'}`);
  console.log(`Registration: ${REGISTRATION_ENABLED ? 'enabled' : 'disabled'}`);
  if (!EMAIL_VERIFICATION_ENABLED) {
    console.log('Email verification: disabled');
  } else if (mailer.isConfigured()) {
    console.log(`Email verification: enabled (${mailer.describe()})`);
  } else {
    console.log('Email verification: enabled but SMTP is NOT configured');
    console.log('  Set SMTP_USER / SMTP_PASS (Google App Password) in .env before registering.');
  }
  console.log(`Admin email(s): ${ADMIN_EMAILS.join(', ')}`);
  const activeAdmins = loadUsers().filter((user) => isAdminUser(user));
  if (activeAdmins.length === 0) {
    console.log(`Admin account: not created yet`);
    console.log(`  Register with ${PRIMARY_ADMIN_EMAIL} to create the first administrator,`);
    console.log(`  or run: npm run admin:create`);
  } else {
    console.log(`Admin account: ${activeAdmins.map((user) => user.email).join(', ')}`);
  }
});

function shutdown(signal) {
  console.log(`Received ${signal}; shutting down gracefully`);
  server.close((err) => {
    if (err) {
      console.error('Graceful shutdown failed:', err);
      process.exit(1);
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}

process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));
