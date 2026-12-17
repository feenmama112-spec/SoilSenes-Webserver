/*
  mailer.js
  ---------------------------------------------------------------------------
  ส่งอีเมลผ่าน SMTP โดยใช้เฉพาะโมดูลมาตรฐานของ Node.js (net/tls/crypto)
  รองรับ Gmail (smtp.gmail.com:465) และ SMTP ทั่วไปที่ใช้ STARTTLS (พอร์ต 587)

  ต้องตั้งค่าใน .env:
    SMTP_HOST=smtp.gmail.com
    SMTP_PORT=465
    SMTP_SECURE=1
    SMTP_USER=feenmama112@gmail.com
    SMTP_PASS=<Google App Password 16 ตัว>
    SMTP_FROM=feenmama112@gmail.com

  หมายเหตุ: Gmail ต้องเปิด 2-Step Verification แล้วสร้าง App Password
  ไม่สามารถใช้รหัสผ่านปกติของบัญชี Google ได้
*/
'use strict';

const net = require('net');
const tls = require('tls');
const os = require('os');
const crypto = require('crypto');

const SMTP_HOST = String(process.env.SMTP_HOST || 'smtp.gmail.com').trim();
const SMTP_PORT = Math.max(1, Number(process.env.SMTP_PORT) || 465);
const SMTP_SECURE = process.env.SMTP_SECURE !== '0';
const SMTP_STARTTLS = process.env.SMTP_STARTTLS !== '0';
const SMTP_USER = String(process.env.SMTP_USER || process.env.PRIMARY_ADMIN_EMAIL || '').trim();
const SMTP_PASS = String(process.env.SMTP_PASS || '');
const SMTP_FROM = String(process.env.SMTP_FROM || SMTP_USER).trim();
const SMTP_FROM_NAME = String(process.env.SMTP_FROM_NAME || 'SOIL MONITOR').trim();
const SMTP_TIMEOUT_MS = Math.max(5000, Number(process.env.SMTP_TIMEOUT_MS) || 20000);

function isConfigured() {
  return Boolean(SMTP_HOST && SMTP_PORT && SMTP_USER && SMTP_PASS && SMTP_FROM);
}

function describe() {
  if (!isConfigured()) return 'not configured';
  return `${SMTP_HOST}:${SMTP_PORT} (${SMTP_SECURE ? 'TLS' : 'plain/STARTTLS'}) from ${SMTP_FROM}`;
}

function sanitizeHeader(value) {
  return String(value == null ? '' : value).replace(/[\r\n]+/g, ' ').trim();
}

function sanitizeAddress(value) {
  const address = sanitizeHeader(value).replace(/^<|>$/g, '').trim();
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(address)) {
    throw new Error('Invalid email address');
  }
  return address;
}

function encodeHeader(value) {
  const text = sanitizeHeader(value);
  if (/^[\x20-\x7E]*$/.test(text)) return text;
  return `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`;
}

function foldBase64(value) {
  return String(value).match(/.{1,76}/g).join('\r\n');
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildMessage({ to, subject, text, html }) {
  const fromAddress = sanitizeAddress(SMTP_FROM);
  const toAddress = sanitizeAddress(to);
  const fromName = sanitizeHeader(SMTP_FROM_NAME);
  const boundary = `soil-${crypto.randomBytes(10).toString('hex')}`;
  const domain = fromAddress.split('@')[1] || 'soil-monitor.local';

  return [
    `From: ${encodeHeader(fromName)} <${fromAddress}>`,
    `To: <${toAddress}>`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@${domain}>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    foldBase64(Buffer.from(text, 'utf8').toString('base64')),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    foldBase64(Buffer.from(html, 'utf8').toString('base64')),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

class SmtpConnection {
  constructor(socket) {
    this.socket = socket;
    this.buffer = '';
    this.lines = [];
    this.waiters = [];
    this.error = null;
    this._attach(socket);
  }

  _attach(socket) {
    this.socket = socket;
    this._onData = (chunk) => {
      this.buffer += chunk.toString('utf8');
      let index;
      while ((index = this.buffer.indexOf('\n')) >= 0) {
        let line = this.buffer.slice(0, index);
        this.buffer = this.buffer.slice(index + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        const waiter = this.waiters.shift();
        if (waiter) waiter.resolve(line);
        else this.lines.push(line);
      }
    };
    this._onError = (err) => {
      this.error = err || new Error('SMTP connection error');
      this._rejectWaiters(this.error);
    };
    this._onClose = () => {
      if (!this.error) this.error = new Error('SMTP connection closed');
      this._rejectWaiters(this.error);
    };
    socket.on('data', this._onData);
    socket.on('error', this._onError);
    socket.on('close', this._onClose);
    socket.setTimeout(SMTP_TIMEOUT_MS, () => {
      this._onError(new Error('SMTP timeout'));
      socket.destroy();
    });
  }

  _detach() {
    const socket = this.socket;
    socket.removeListener('data', this._onData);
    socket.removeListener('error', this._onError);
    socket.removeListener('close', this._onClose);
  }

  _rejectWaiters(err) {
    while (this.waiters.length) {
      this.waiters.shift().reject(err);
    }
  }

  readLine() {
    if (this.lines.length) return Promise.resolve(this.lines.shift());
    if (this.error) return Promise.reject(this.error);
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }

  async readResponse() {
    const lines = [];
    while (true) {
      const line = await this.readLine();
      lines.push(line);
      if (line.length < 4 || line[3] === ' ') break;
    }
    return {
      code: Number(lines[0].slice(0, 3)),
      lines,
    };
  }

  async command(command, expected) {
    this.socket.write(`${command}\r\n`);
    const response = await this.readResponse();
    if (expected && !expected.includes(response.code)) {
      throw new Error(`SMTP ${response.code}: ${response.lines.join(' | ')}`);
    }
    return response;
  }

  async upgradeToTls() {
    this._detach();
    const secureSocket = tls.connect({
      socket: this.socket,
      servername: SMTP_HOST,
      rejectUnauthorized: true,
    });
    await new Promise((resolve, reject) => {
      secureSocket.once('secureConnect', resolve);
      secureSocket.once('error', reject);
    });
    this.error = null;
    this._attach(secureSocket);
  }

  close() {
    this._detach();
    this.socket.destroy();
  }
}

function connectSocket() {
  return new Promise((resolve, reject) => {
    const socket = SMTP_SECURE
      ? tls.connect({ host: SMTP_HOST, port: SMTP_PORT, servername: SMTP_HOST, rejectUnauthorized: true })
      : net.connect({ host: SMTP_HOST, port: SMTP_PORT });
    const event = SMTP_SECURE ? 'secureConnect' : 'connect';
    const onError = (err) => {
      socket.removeListener(event, onReady);
      reject(err);
    };
    const onReady = () => {
      socket.removeListener('error', onError);
      resolve(socket);
    };
    socket.once(event, onReady);
    socket.once('error', onError);
    socket.setTimeout(SMTP_TIMEOUT_MS, () => {
      socket.destroy(new Error('SMTP connection timeout'));
    });
  });
}

async function sendMail({ to, subject, text, html }) {
  if (!isConfigured()) throw new Error('SMTP is not configured');
  const socket = await connectSocket();
  const connection = new SmtpConnection(socket);
  const helo = os.hostname() || 'soil-monitor';

  try {
    const greeting = await connection.readResponse();
    if (greeting.code !== 220) {
      throw new Error(`SMTP greeting failed: ${greeting.lines.join(' | ')}`);
    }

    await connection.command(`EHLO ${helo}`, [250]);
    if (!SMTP_SECURE && SMTP_STARTTLS) {
      await connection.command('STARTTLS', [220]);
      await connection.upgradeToTls();
      await connection.command(`EHLO ${helo}`, [250]);
    }

    await connection.command('AUTH LOGIN', [334]);
    await connection.command(Buffer.from(SMTP_USER, 'utf8').toString('base64'), [334]);
    await connection.command(Buffer.from(SMTP_PASS, 'utf8').toString('base64'), [235]);

    await connection.command(`MAIL FROM:<${sanitizeAddress(SMTP_FROM)}>`, [250]);
    await connection.command(`RCPT TO:<${sanitizeAddress(to)}>`, [250, 251]);
    await connection.command('DATA', [354]);

    const message = buildMessage({ to, subject, text, html });
    const dotStuffed = message.replace(/^\./gm, '..');
    connection.socket.write(`${dotStuffed}\r\n.\r\n`);
    const result = await connection.readResponse();
    if (result.code !== 250) {
      throw new Error(`SMTP DATA failed: ${result.lines.join(' | ')}`);
    }
    try {
      await connection.command('QUIT', [221]);
    } catch (err) {
      // ไม่เป็นไรหากเซิร์ฟเวอร์ปิดการเชื่อมต่อหลังรับข้อความแล้ว
    }
    return { ok: true };
  } finally {
    connection.close();
  }
}

function verificationEmail({ name, code, expiresMinutes }) {
  const safeName = escapeHtml(name || 'ผู้ใช้');
  const minutes = Math.max(1, Number(expiresMinutes) || 15);
  const subject = 'รหัสยืนยันอีเมล — SOIL MONITOR';
  const text = [
    `สวัสดี ${name || 'ผู้ใช้'}`,
    '',
    `รหัสยืนยันอีเมล SOIL MONITOR ของคุณคือ: ${code}`,
    `รหัสนี้จะหมดอายุใน ${minutes} นาที`,
    '',
    'หากคุณไม่ได้เป็นผู้สมัครบัญชีนี้ กรุณาเพิกเฉยต่ออีเมลฉบับนี้',
    '',
    'SOIL MONITOR',
  ].join('\n');
  const html = `<!doctype html>
<html lang="th">
<body style="margin:0;padding:0;background:#f4f7f5;font-family:Arial,'Noto Sans Thai',sans-serif;color:#20332a;">
  <div style="max-width:520px;margin:0 auto;padding:28px 18px;">
    <div style="background:#ffffff;border:1px solid #dfe8e3;border-radius:16px;overflow:hidden;">
      <div style="background:#2f9e6b;padding:20px 24px;color:#ffffff;">
        <div style="font-size:18px;font-weight:700;letter-spacing:.04em;">SOIL MONITOR</div>
        <div style="font-size:12px;opacity:.85;margin-top:4px;">ระบบติดตามคุณภาพดิน</div>
      </div>
      <div style="padding:26px 24px;">
        <p style="margin:0 0 8px;font-size:15px;">สวัสดี ${safeName}</p>
        <p style="margin:0 0 20px;font-size:14px;line-height:1.7;color:#52645b;">
          ใช้รหัสด้านล่างเพื่อยืนยันอีเมลและสร้างบัญชีของคุณ
        </p>
        <div style="margin:0 0 20px;padding:16px;border-radius:12px;background:#f0f8f4;border:1px solid #cfe9dc;text-align:center;">
          <div style="font-size:32px;font-weight:700;letter-spacing:.28em;color:#1d7a51;">${escapeHtml(code)}</div>
        </div>
        <p style="margin:0 0 8px;font-size:13px;line-height:1.7;color:#52645b;">
          รหัสนี้จะหมดอายุใน <strong>${minutes} นาที</strong>
        </p>
        <p style="margin:0;font-size:12px;line-height:1.7;color:#7a8b82;">
          หากคุณไม่ได้เป็นผู้สมัครบัญชีนี้ กรุณาเพิกเฉยต่ออีเมลฉบับนี้
        </p>
      </div>
    </div>
  </div>
</body>
</html>`;
  return { subject, text, html };
}

async function sendVerificationEmail({ to, name, code, expiresMinutes }) {
  const content = verificationEmail({ name, code, expiresMinutes });
  return sendMail({ to, ...content });
}

module.exports = {
  isConfigured,
  describe,
  sendMail,
  sendVerificationEmail,
};
