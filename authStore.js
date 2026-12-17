/*
  authStore.js
  ---------------------------------------------------------------------------
  ที่เก็บบัญชีผู้ใช้แบบถาวรบนดิสก์ + การแฮชรหัสผ่านด้วย scrypt ของ Node.js
  ใช้ร่วมกันระหว่าง server.js และ scripts/manage-users.js

  ไฟล์ข้อมูลจริง: <DATA_DIR>/users.json
  รูปแบบรหัสผ่าน: scrypt$N$r$p$salt$hash (salt/hash เป็น base64url)
  ไม่มีการเก็บรหัสผ่านแบบข้อความธรรมดา
*/
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 128 * 1024 * 1024;
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;
const PASSWORD_SPECIAL = /[^\p{L}\p{N}\s]/u;
const EMAIL_MAX = 254;
const NAME_MAX = 80;

function normalizeEmail(value) {
  return String(value == null ? '' : value).trim().toLowerCase();
}

function isValidEmail(value) {
  const email = normalizeEmail(value);
  if (!email || email.length > EMAIL_MAX) return false;
  if (/\s/.test(email)) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

function passwordError(password) {
  if (typeof password !== 'string' || password.length === 0) return 'password_required';
  if (password.length < PASSWORD_MIN) return 'weak_password';
  if (password.length > PASSWORD_MAX) return 'password_too_long';
  if (!PASSWORD_SPECIAL.test(password)) return 'password_needs_special';
  return null;
}

function nameError(name) {
  const value = String(name == null ? '' : name).trim();
  if (value.length < 1 || value.length > NAME_MAX) return 'invalid_name';
  return null;
}

function cleanName(name, fallback) {
  const value = String(name == null ? '' : name).replace(/\s+/g, ' ').trim();
  if (value) return value.slice(0, NAME_MAX);
  return String(fallback || 'User').slice(0, NAME_MAX);
}

function scryptAsync(password, salt, keylen, options) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derivedKey = await scryptAsync(String(password), salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return [
    'scrypt',
    SCRYPT_N,
    SCRYPT_R,
    SCRYPT_P,
    salt.toString('base64url'),
    derivedKey.toString('base64url'),
  ].join('$');
}

async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;

  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
  if (N < 1024 || N > 1048576 || r < 1 || r > 32 || p < 1 || p > 16) return false;

  let salt;
  let expected;
  try {
    salt = Buffer.from(parts[4], 'base64url');
    expected = Buffer.from(parts[5], 'base64url');
  } catch (err) {
    return false;
  }
  if (salt.length < 8 || expected.length < 16 || expected.length > 128) return false;

  const maxmem = Math.max(SCRYPT_MAXMEM, 128 * N * r * 2);
  try {
    const actual = await scryptAsync(password, salt, expected.length, { N, r, p, maxmem });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch (err) {
    return false;
  }
}

function usersFile(dataDir) {
  return path.join(dataDir, 'users.json');
}

function loadUsers(dataDir) {
  const file = usersFile(dataDir);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    if (err && err.code === 'ENOENT') return [];
    // ไฟล์เสียหาย: ไม่เขียนทับอัตโนมัติ เพื่อเปิดโอกาสให้กู้คืนด้วยมือ
    console.error(`อ่านไฟล์ ${file} ไม่สำเร็จ:`, err.message);
    return [];
  }
}

function saveUsers(dataDir, users) {
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  const file = usersFile(dataDir);
  const tempFile = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tempFile, JSON.stringify(users), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tempFile, file);
  } catch (err) {
    try { fs.unlinkSync(tempFile); } catch (cleanupErr) { /* ignore */ }
    throw err;
  }
}

function findUserByEmail(users, email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  return users.find((user) => user.email && normalizeEmail(user.email) === normalized) || null;
}

function findUserById(users, id) {
  return users.find((user) => user.id === id) || null;
}

function generateTemporaryPassword() {
  // รหัสชั่วคราวต้องผ่านนโยบายเดียวกับรหัสจริง: ยาว ≥ 8 และมีอักขระพิเศษ
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const specials = '!@#$%^&*';
  const bytes = crypto.randomBytes(20);
  let password = '';
  for (let i = 0; i < 18; i += 1) {
    password += alphabet[bytes[i] % alphabet.length];
  }
  const position = bytes[18] % (password.length + 1);
  const special = specials[bytes[19] % specials.length];
  return password.slice(0, position) + special + password.slice(position);
}

module.exports = {
  PASSWORD_MIN,
  PASSWORD_MAX,
  PASSWORD_SPECIAL,
  NAME_MAX,
  normalizeEmail,
  isValidEmail,
  passwordError,
  nameError,
  cleanName,
  hashPassword,
  verifyPassword,
  loadUsers,
  saveUsers,
  findUserByEmail,
  findUserById,
  generateTemporaryPassword,
};
