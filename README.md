# SOIL MONITOR — เว็บแดชบอร์ดคุณภาพดิน

ระบบติดตามและวิเคราะห์คุณภาพดินสำหรับงานเกษตร รับข้อมูลจากเซ็นเซอร์ ESP32 ผ่าน API Key
วิเคราะห์ค่า pH ความชื้น และอุณหภูมิดิน พร้อมคำแนะนำและเปอร์เซ็นต์ความเหมาะสมของพืช 15 ชนิด
แสดงผลเป็นเว็บแอปหลายหน้าภาษาไทย/อังกฤษ พร้อมระบบบัญชีผู้ใช้จริง (อีเมล + รหัสผ่าน)
แยกสิทธิ์ผู้ดูแลระบบ/ผู้ใช้ทั่วไป และรองรับ OTA firmware ผ่าน Wi-Fi/อินเทอร์เน็ตหรือ Bluetooth

## ความสามารถ

1. **บัญชีผู้ใช้จริง** — สมัคร/เข้าสู่ระบบด้วยอีเมลและรหัสผ่าน แฮชด้วย `scrypt` ของ Node.js
   เก็บข้อมูลถาวรใน `users.json` บนดิสก์ และใช้ session cookie ที่ลงนามด้วย HMAC
2. **หลายผู้ใช้และแยกสิทธิ์** — `admin` จัดการผู้ใช้และ OTA ได้ ส่วน `user` ใช้แดชบอร์ดทั่วไป
3. **รับข้อมูลจากอุปกรณ์ผ่าน API Key** — ค่า pH, อุณหภูมิดิน, ความชื้นในดิน
4. **ข้อมูลอุปกรณ์** — ตำแหน่ง GPS, serial, แบตเตอรี่/แรงดัน, เครือข่าย/สัญญาณ (4G/WiFi + RSSI),
   สถานะออนไลน์, firmware, uptime และจำนวนข้อมูลที่เก็บ
5. **วิเคราะห์คุณภาพดิน** — หมวด pH, คำแนะนำปูน, ประมาณเนื้อดิน, ความชื้นที่เหมาะสม,
   คะแนนความเหมาะสมโดยรวม และคะแนนของพืชแต่ละชนิด
   (ข้าว ข้าวโพด อ้อย มันสำปะหลัง ยางพารา ผักบุ้ง พริก มะเขือเทศ มะม่วง มะละกอ สับปะรด ชา กาแฟ ถั่วเหลือง กล้วย)
6. **ควบคุมอุปกรณ์ระยะไกล** — คิวคำสั่ง อ่านค่าทันที / รีสตาร์ท / ตั้งรอบส่งข้อมูล / คาลิเบรต pH /
   คาลิเบรตความชื้น / ตั้งโหมดพลังงาน พร้อมสถานะ `pending → sent → done/failed`
7. **สองภาษา** — ไทยและอังกฤษ สลับได้ทันทีจากทุกหน้า และจำภาษาไว้ในเบราว์เซอร์
8. **การแจ้งเตือนในเบราว์เซอร์** — เลือกแจ้งเตือนอุปกรณ์ออฟไลน์ แบตเตอรี่ต่ำ หรือคะแนนดินต่ำได้ในหน้าตั้งค่า
9. **OTA firmware update** — อัปโหลด/เปิดใช้งาน/ลบเฟิร์มแวร์, ตรวจเวอร์ชันและดาวน์โหลดผ่าน Wi-Fi/อินเทอร์เน็ต,
   ส่งผ่าน Bluetooth (Web Bluetooth), กำหนด rollout/แบตเตอรี่ขั้นต่ำ และดูประวัติย้อนหลัง
   (เฉพาะผู้ดูแลระบบ)

## หน้าในระบบ

| Route | หน้า | สิทธิ์ |
|---|---|---|
| `/login` | เข้าสู่ระบบด้วยอีเมลและรหัสผ่าน (หรือ Google ถ้าตั้งค่า) | ทุกคน |
| `/register` | สมัครบัญชีใหม่ | ทุกคน (ปิดได้ด้วย `ALLOW_REGISTRATION=0`) |
| `/` หรือ `/dashboard` | ภาพรวมค่าล่าสุด คะแนนความเหมาะสม พืชแนะนำ แผนที่ และแนวโน้ม | ผู้ใช้ที่เข้าสู่ระบบ |
| `/devices` | รายการอุปกรณ์ สถานะ แบตเตอรี่ สัญญาณ และตำแหน่งทั้งหมด | ผู้ใช้ที่เข้าสู่ระบบ |
| `/analytics` | เลือกช่วงข้อมูล ดูค่าเฉลี่ย กราฟแนวโน้ม และผลวิเคราะห์โดยละเอียด | ผู้ใช้ที่เข้าสู่ระบบ |
| `/control` | ส่งคำสั่งไปยังอุปกรณ์และติดตามประวัติคำสั่ง | ผู้ใช้ที่เข้าสู่ระบบ |
| `/admin` | จัดการบัญชี สิทธิ์ ระงับ/เปิดใช้งาน และรีเซ็ตรหัสผ่าน | เฉพาะ admin |
| `/ota` | จัดการเฟิร์มแวร์ OTA, สถานะอุปกรณ์, Bluetooth OTA และประวัติ | เฉพาะ admin |
| `/settings` | บัญชี เปลี่ยนรหัสผ่าน ภาษา API Key การแจ้งเตือน และข้อมูลระบบ | ผู้ใช้ที่เข้าสู่ระบบ |

หน้าเว็บเป็น HTML ที่เรนเดอร์จากเซิร์ฟเวอร์ (ไม่มีขั้นตอน build) อยู่ใน `public/pages`
และใช้ไฟล์ร่วมใน `public/assets` (`styles.css`, `i18n.js`, `app.js`)

## เริ่มใช้งานเร็ว

ต้องใช้ Node.js 22.9 ขึ้นไป (แนะนำ 26) เนื่องจากสคริปต์ใช้ `--env-file-if-exists`

```bash
npm install
copy .env.example .env
notepad .env
npm start
```

แก้ `.env` อย่างน้อย:

```dotenv
NODE_ENV=production
API_KEY=<สุ่มอย่างน้อย 32 ตัวอักษร>
SESSION_SECRET=<สุ่มอย่างน้อย 32 ไบต์>
DATA_DIR=D:\soil-data
```

สร้างค่าสุ่มได้ด้วย:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

เปิดเบราว์เซอร์ที่ `http://localhost:3000` แล้วสมัครบัญชีแรกด้วยอีเมล
`feenmama112@gmail.com` (ค่าของ `PRIMARY_ADMIN_EMAIL`) บัญชีนี้จะได้สิทธิ์ admin
และเห็นเมนู **จัดการผู้ใช้** กับ **OTA เฟิร์มแวร์**

> ถ้าเคยมีข้อมูลผู้ใช้เดิมหรืออีเมลนี้มีบัญชีอยู่แล้ว ให้ใช้คำสั่ง
> `npm run admin:create` เพื่อสร้าง/ยกสิทธิ์ผู้ดูแลแทน

### การยืนยันอีเมล (ถ้าเปิดใช้)

เมื่อ `EMAIL_VERIFICATION=1` ใน `.env` การสมัครบัญชีใหม่จะมีขั้นตอน:

1. กรอกชื่อ อีเมล รหัสผ่าน ที่ `/register`
2. ระบบส่งรหัส 6 หลักไปยังอีเมลที่ระบุ (ต้องตั้ง `SMTP_*` ให้ครบหรือเปิด `EMAIL_VERIFICATION_DEV_MODE=1` เพื่อดูรหัสใน console)
3. กรอกรหัสยืนยัน → บัญชีถูกสร้างและ **เข้าสู่ระบบอัตโนมัติ**
4. รหัสหมดอายุตาม `EMAIL_CODE_TTL_MINUTES` (เริ่มต้น 15 นาที) ถ้าหมดอายุให้สมัครใหม่หรือขอส่งรหัสใหม่

ระบบจะจำอีเมลที่สมัครไว้ในเบราว์เซอร์ (localStorage) เพื่อกรอกให้อัตโนมัติครั้งต่อไป โดย **ไม่เก็บรหัสผ่าน**

### นโยบายรหัสผ่าน

- ยาว 8–128 ตัวอักษร
- ต้องมีอักขระพิเศษอย่างน้อย 1 ตัว เช่น `! @ # $ %`
- รหัสผ่านชั่วคราวจาก CLI (`admin:create`, `admin:reset`) ก็ผ่านนโยบายเดียวกัน
- การเปลี่ยน/รีเซ็ตรหัสผ่านจะเพิ่ม `session_version` ทำให้เซสชันเดิมถูกยกเลิก

### รันแบบ LAN โดยไม่ตั้ง production

หากต้องการลองในเครือข่ายบ้านก่อน โดยไม่ต้องตั้ง secret:

```bash
npm start
```

ค่าเริ่มต้น `HOST=0.0.0.0` ทำให้เครื่องอื่นใน LAN เข้าได้ที่
`http://<IP ของเครื่อง>:3000` และระบบจะสร้าง `session-secret.txt` เก็บใน `DATA_DIR`
อัตโนมัติ (ไม่ควรใช้วิธีนี้เมื่อเปิดสู่อินเทอร์เน็ต)

### ครั้งแรก: สร้างผู้ดูแลระบบ

มีสองวิธี:

1. **ผ่านเว็บ** — เปิด `/register` แล้วสมัครด้วย `PRIMARY_ADMIN_EMAIL`
   (ค่าเริ่มต้น `feenmama112@gmail.com`) ระบบจะให้สิทธิ์ admin หากยังไม่มีผู้ดูแลที่ใช้งานอยู่
2. **ผ่านเครื่องแม่ข่าย** — เหมาะเมื่อลืมรหัสผ่านหรืออีเมลผู้ดูแลมีบัญชีอยู่แล้ว:

```bash
npm run admin:create
# หรือระบุอีเมล/ชื่อ
npm run admin:create -- feenmama112@gmail.com "Administrator"
```

คำสั่งจะแสดงรหัสผ่านชั่วคราวหนึ่งครั้ง ให้เข้าสู่ระบบแล้วเปลี่ยนที่ **ตั้งค่า → บัญชี**

หลังมีผู้ดูแลแล้ว การสมัครซ้ำด้วยอีเมลผู้ดูแลจะถูกบล็อก และอีเมลใน `ADMIN_EMAILS`
จะถือเป็นผู้ดูแลเสมอ

## รันเป็นเซิร์ฟเวอร์บนคอมพิวเตอร์เครื่องหนึ่ง

1. ติดตั้ง Node.js และคัดลอกโปรเจกต์ลงเครื่องที่จะเป็นเซิร์ฟเวอร์
2. ตั้ง `DATA_DIR` ไปยัง HDD/โฟลเดอร์ที่ต้องการเก็บข้อมูล เช่น `D:\soil-data`
3. ตั้ง `HOST=0.0.0.0` และ `PORT=3000`
4. เปิดพอร์ต 3000 ใน Windows Firewall สำหรับเครือข่ายส่วนตัว
5. ตั้ง `.env` ตามตัวอย่าง แล้วรัน `npm start`
6. ให้เครื่องอื่นเข้า `http://<IP ของเซิร์ฟเวอร์>:3000`
7. หากต้องการให้ทำงานตลอดเวลา ใช้ Windows Task Scheduler, NSSM หรือ PM2
   ตั้งคำสั่งเริ่มต้นเป็น `npm start` ในโฟลเดอร์โปรเจกต์

ข้อมูลทั้งหมดอยู่ใน `DATA_DIR` จึงย้ายหรือสำรองทั้งโฟลเดอร์ได้โดยตรง

> ถ้าเปิดใช้งานผ่านอินเทอร์เน็ต ต้องมี HTTPS (reverse proxy เช่น Caddy/nginx)
> และตั้ง `PUBLIC_BASE_URL=https://โดเมนของคุณ`, `TRUST_PROXY=1`, `COOKIE_SECURE=1`
> รวมถึง `API_KEY`/`SESSION_SECRET` ที่คาดเดาไม่ได้

## บัญชีและสิทธิ์

| ความสามารถ | `user` | `admin` |
|---|---|---|
| ดูแดชบอร์ด/อุปกรณ์/วิเคราะห์/ควบคุม | ✓ | ✓ |
| เปลี่ยนรหัสผ่านของตนเอง | ✓ | ✓ |
| จัดการบัญชีผู้ใช้ (เปลี่ยนสิทธิ์/ระงับ/รีเซ็ตรหัสผ่าน) | — | ✓ |
| เข้าหน้า OTA และจัดการเฟิร์มแวร์ | — | ✓ |

- รหัสผ่านเก็บเป็น `scrypt` hash ไม่เก็บข้อความจริง
- เปลี่ยนหรือรีเซ็ตรหัสผ่านจะเพิ่ม `session_version` ทำให้เซสชันเดิมของผู้ใช้นั้นถูกยกเลิก
- บัญชีผู้ดูแลหลัก (`PRIMARY_ADMIN_EMAIL`) ถูกลดสิทธิ์หรือระงับผ่าน API/หน้าเว็บไม่ได้
- ต้องมีผู้ดูแลที่ใช้งานอยู่อย่างน้อยหนึ่งบัญชีเสมอ
- บัญชีที่ถูกระงับจะเข้าสู่ระบบไม่ได้ทันที

### จัดการผู้ใช้จาก CLI

```bash
npm run users:list
npm run admin:create -- user@example.com "ชื่อผู้ใช้"
npm run admin:reset -- user@example.com
node --env-file-if-exists=.env scripts/manage-users.js promote user@example.com
node --env-file-if-exists=.env scripts/manage-users.js demote user@example.com
node --env-file-if-exists=.env scripts/manage-users.js disable user@example.com
node --env-file-if-exists=.env scripts/manage-users.js enable user@example.com
```

CLI จะอ่าน `DATA_DIR` จาก `.env` เช่นเดียวกับเซิร์ฟเวอร์ ควรหยุดเซิร์ฟเวอร์หรือ
หลีกเลี่ยงการเขียนพร้อมกันขณะรันคำสั่งเหล่านี้

## Google Login (ตัวเลือก)

ระบบไม่บังคับ Google อีกต่อไป หากต้องการเปิดใช้:

1. ไปที่ [Google Cloud Console](https://console.cloud.google.com/) → สร้างโปรเจกต์
2. เปิด **APIs & Services → OAuth consent screen** และกรอกข้อมูลพื้นฐาน
3. ไปที่ **Credentials → Create credentials → OAuth client ID → Web application**
4. เพิ่ม **Authorized redirect URI** เป็น
   `https://โดเมนของคุณ/api/auth/google/callback`
   (หรือ `http://localhost:3000/api/auth/google/callback` สำหรับทดสอบ)
5. ตั้ง `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` และ `PUBLIC_BASE_URL`
6. รีสตาร์ทเซิร์ฟเวอร์

ผู้ใช้ที่สมัครด้วย Google จะถูกสร้างบัญชีเมื่อเข้าสู่ระบบครั้งแรก
และสามารถตั้งรหัสผ่านเพิ่มได้ที่หน้าตั้งค่า

## Environment variables

| ตัวแปร | ค่าเริ่มต้น | คำอธิบาย |
|---|---|---|
| `NODE_ENV` | — | ตั้ง `production` เมื่อใช้งานจริง |
| `HOST` | `0.0.0.0` | อินเทอร์เฟซที่รับการเชื่อมต่อ |
| `PORT` | `3000` | พอร์ตเซิร์ฟเวอร์ |
| `DATA_DIR` | `./data` | โฟลเดอร์เก็บข้อมูล JSON/ไฟล์เฟิร์มแวร์ (ชี้ไป HDD ได้) |
| `API_KEY` | `demo-soil-key` | คีย์สำหรับอุปกรณ์ (production ต้อง ≥32 ตัวอักษร) |
| `SESSION_SECRET` | สร้างอัตโนมัติใน `DATA_DIR` | กุญแจเซ็นคุกกี้เซสชัน (production ต้อง ≥32 ไบต์) |
| `PRIMARY_ADMIN_EMAIL` | `feenmama112@gmail.com` | อีเมลผู้ดูแลหลัก ป้องกันการถอดสิทธิ์/ระงับ |
| `ADMIN_EMAILS` | — | อีเมลผู้ดูแลเพิ่มเติม คั่นด้วย comma |
| `ALLOW_REGISTRATION` | เปิด | ตั้ง `0` เพื่อปิดการสมัครใหม่ |
| `SEED_SAMPLE_DATA` | ปิด | ตั้ง `1` เพื่อสร้างข้อมูลเซ็นเซอร์ตัวอย่าง |
| `GOOGLE_CLIENT_ID` | — | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | — | Google OAuth client secret |
| `PUBLIC_BASE_URL` | จาก request | ฐาน URL สาธารณะ เช่น `https://soil.example.com` |
| `OAUTH_REDIRECT_URI` | `<base-url>/api/auth/google/callback` | ใช้เมื่ออยู่หลัง proxy |
| `COOKIE_SECURE` | เปิดเมื่อใช้ HTTPS | บังคับคุกกี้เฉพาะ HTTPS |
| `TRUST_PROXY` | ปิด | ตั้ง `1` เมื่อรันหลัง reverse proxy |
| `OFFLINE_AFTER_MS` | `1800000` | เวลาที่ถือว่าอุปกรณ์ออฟไลน์ |
| `OTA_MAX_FILE_BYTES` | `8388608` | ขนาดไฟล์เฟิร์มแวร์สูงสุด |
| `OTA_CHECK_INTERVAL_S` | `3600` | ช่วงเวลาที่แนะนำให้อุปกรณ์ตรวจอัปเดต |
| `AUTH_LOGIN_MAX_FAILURES` | `8` | จำนวนครั้งที่ล็อกอินผิดก่อนถูกจำกัดชั่วคราว |
| `AUTH_LOGIN_WINDOW_MINUTES` | `15` | หน้าต่างนับความล้มเหลวในการล็อกอิน |
| `AUTH_LOGIN_BLOCK_MINUTES` | `15` | ระยะเวลาบล็อกหลังพยายามเกิน |
| `AUTH_REGISTER_MAX_ATTEMPTS` | `10` | จำนวนครั้งสมัครสูงสุดต่อ IP |
| `AUTH_REGISTER_WINDOW_MINUTES` | `60` | หน้าต่างนับการสมัคร |
| `EMAIL_VERIFICATION` | เปิด | เปิด/ปิดการยืนยันอีเมลเมื่อสมัคร (`1`/`0`) |
| `EMAIL_CODE_TTL_MINUTES` | `15` | อายุรหัสยืนยัน (นาที) |
| `EMAIL_CODE_MAX_ATTEMPTS` | `5` | จำนวนครั้งกรอกรหัสผิดสูงสุดก่อนทิ้งการสมัคร |
| `EMAIL_RESEND_SECONDS` | `60` | รอ (วินาที) ก่อนขอส่งรหัสใหม่ |
| `EMAIL_VERIFICATION_DEV_MODE` | ปิด | แสดงรหัสใน console แทนส่งอีเมล (`1`/`0`) |
| `SMTP_HOST` | — | ホสต์ SMTP เช่น `smtp.gmail.com` |
| `SMTP_PORT` | `465` | พอร์ต SMTP (465 TLS หรือ 587 STARTTLS) |
| `SMTP_SECURE` | เปิด | ใช้ TLS โดยทันที (`1`) หรือ plain/STARTTLS (`0`) |
| `SMTP_USER` | — | ชื่อผู้ใช้ SMTP (อีเมลผู้ส่ง) |
| `SMTP_PASS` | — | รหัสผ่าน/App Password SMTP |
| `SMTP_FROM` | — | อีเมลผู้ส่ง (เริ่มต้นใช้ค่าเดียวกับ `SMTP_USER`) |
| `SMTP_FROM_NAME` | `SOIL MONITOR` | ชื่อที่แสดงในอีเมลผู้ส่ง |
| `SMTP_TIMEOUT_MS` | `20000` | หมดเวลาเชื่อมต่อ SMTP (มิลลิวินาที) |

## Authentication

- **แดชบอร์ดและ API ข้อมูล** ใช้คุกกี้เซสชัน `soil_session` ที่ลงนามด้วย HMAC
  และผูกกับ `session_version` ของผู้ใช้
- **อุปกรณ์** ใช้ API Key สำหรับส่งข้อมูลและรับคำสั่ง
  ส่งได้ 3 ทาง: header `x-api-key: <key>` (แนะนำ), `Authorization: Bearer <key>`
  หรือ query `?api_key=<key>`

หน้า **ตั้งค่า → API Key** ใช้ทดสอบคีย์กับเซิร์ฟเวอร์ได้โดยไม่ต้องเปิดเผยคีย์จริงในโค้ด
การแจ้งเตือนในหน้าตั้งค่าจะทำงานเมื่ออนุญาตสิทธิ์ Notifications ของเว็บไซต์ และเปิดหน้าเว็บค้างไว้

## API หลัก

| Method | Endpoint | ยืนยันตัวตน | คำอธิบาย |
|---|---|---|---|
| POST | `/api/auth/register` | — | สมัครด้วยอีเมล/รหัสผ่าน |
| POST | `/api/auth/login` | — | เข้าสู่ระบบด้วยอีเมล/รหัสผ่าน |
| POST | `/api/auth/logout` | เซสชัน | ออกจากระบบ |
| POST | `/api/auth/change-password` | เซสชัน | เปลี่ยนรหัสผ่านของตนเอง |
| GET | `/api/auth/config` | — | สถานะ Google/registration และผู้ใช้ปัจจุบัน |
| GET | `/api/me` | เซสชัน | ข้อมูลผู้ใช้ปัจจุบัน |
| GET | `/api/admin/users` | admin | รายชื่อผู้ใช้ สถิติ และผู้ดูแลหลัก |
| PATCH | `/api/admin/users/:id` | admin | เปลี่ยนบทบาท/ชื่อ/ระงับบัญชี |
| POST | `/api/admin/users/:id/reset-password` | admin | รีเซ็ตรหัสผ่าน (คืนรหัสชั่วคราว) |
| POST | `/api/readings` | API Key | รับข้อมูลดิบจากอุปกรณ์ |
| GET | `/api/readings?device_id=...&limit=200` | เซสชัน | ข้อมูลย้อนหลังสำหรับกราฟ |
| GET | `/api/latest?device_id=...` | เซสชัน | ค่าล่าสุด + ผลวิเคราะห์ |
| GET | `/api/devices` | เซสชัน | สรุปอุปกรณ์ทั้งหมด + สถานะออนไลน์ |
| GET | `/api/devices/:deviceId` | เซสชัน | รายละเอียดอุปกรณ์ |
| GET | `/api/command-types` | เซสชัน | รายการคำสั่งที่รองรับ + พารามิเตอร์ |
| POST | `/api/devices/:deviceId/commands` | เซสชัน | ส่งคำสั่งเข้าคิว |
| GET | `/api/devices/:deviceId/commands` | เซสชัน | ประวัติคำสั่งล่าสุด |
| GET | `/api/devices/:deviceId/commands/pending` | API Key | อุปกรณ์ดึงคำสั่งที่รอส่ง |
| POST | `/api/devices/:deviceId/commands/:commandId/ack` | API Key | อุปกรณ์ยืนยันผลคำสั่ง |
| POST | `/api/ota/firmware` | admin | อัปโหลดไฟล์ `.bin` (`application/octet-stream`) |
| GET | `/api/ota/firmware` | admin | รายการเฟิร์มแวร์ทั้งหมด |
| GET | `/api/ota/firmware/:id/file` | admin | ดาวน์โหลดไฟล์สำหรับตรวจสอบ/ส่ง BLE |
| POST | `/api/ota/firmware/:id/activate` | admin | เปิดใช้งานเฟิร์มแวร์ |
| POST | `/api/ota/firmware/:id/deactivate` | admin | ปิดใช้งานเฟิร์มแวร์ |
| DELETE | `/api/ota/firmware/:id` | admin | ลบเฟิร์มแวร์และไฟล์ |
| GET | `/api/ota/check` | API Key | อุปกรณ์ตรวจเวอร์ชันใหม่ |
| GET | `/api/ota/download/:id` | API Key | อุปกรณ์ดาวน์โหลดเฟิร์มแวร์ (รองรับ Range) |
| POST | `/api/ota/report` | API Key | อุปกรณ์รายงานผลการอัปเดต |
| GET | `/api/ota/overview` | admin | ภาพรวม OTA, สถานะอุปกรณ์ และประวัติ |
| POST | `/api/verify-key` | เซสชัน | ตรวจสอบว่า API Key ถูกต้อง |

### ตัวอย่างการส่งข้อมูลจากอุปกรณ์

```bash
curl -X POST http://localhost:3000/api/readings \
  -H "Content-Type: application/json" \
  -H "x-api-key: demo-soil-key" \
  -d '{
    "device_id": "soil-node-01",
    "serial_number": "SN-SOIL-0001",
    "ph": 6.4, "temperature_c": 28.3, "soil_moisture_pc": 42,
    "battery_pc": 87, "battery_voltage": 4.05,
    "signal_pc": 75, "rssi_dbm": -68, "network_type": "4G",
    "firmware_version": "1.2.0",
    "gps_fixed": true, "latitude": 13.7563, "longitude": 100.5018,
    "gps_accuracy_m": 4.5, "uptime_s": 3600
  }'
```

ฟิลด์ที่จำเป็นมีเพียง `ph`, `temperature_c`, `soil_moisture_pc` (รับค่าเป็น number หรือ string ตัวเลข)
ถ้าไม่ส่ง `device_id` จะใช้ `serial_number` แทน

### ตัวอย่างการรับคำสั่งบนอุปกรณ์

```bash
# 1) ดึงคำสั่งที่รอส่ง
curl "http://localhost:3000/api/devices/soil-node-01/commands/pending" \
  -H "x-api-key: demo-soil-key"

# 2) ยืนยันผลหลังทำคำสั่งเสร็จ
curl -X POST "http://localhost:3000/api/devices/soil-node-01/commands/<commandId>/ack" \
  -H "Content-Type: application/json" -H "x-api-key: demo-soil-key" \
  -d '{"ok": true, "result": "interval updated"}'
```

## OTA firmware update

หน้า `/ota` ใช้จัดการเฟิร์มแวร์ทั้งระบบ และเปิดให้เฉพาะ admin:

- อัปโหลดไฟล์ `.bin` พร้อมกำหนด version (SemVer), channel (`stable`/`beta`), รุ่นอุปกรณ์,
  rollout %, แบตเตอรี่ขั้นต่ำ และ release notes
- ระบบคำนวณ SHA-256 และเก็บไฟล์ใน `DATA_DIR/firmware/`
- เปิด/ปิด/ลบ release ได้ และดูประวัติการอัปโหลด/ดาวน์โหลด/รายงานผล
- อุปกรณ์ตรวจเวอร์ชันและดาวน์โหลดผ่าน HTTP(S) หรืออัปเดตผ่าน Bluetooth จากเบราว์เซอร์

### สิทธิ์จัดการ

เฉพาะบัญชีที่มี role `admin` หรืออีเมลอยู่ใน `ADMIN_EMAILS`/`PRIMARY_ADMIN_EMAIL` เท่านั้น
ที่เข้าถึงหน้า OTA และ API จัดการเฟิร์มแวร์ได้ ผู้ใช้ทั่วไปไม่เห็นเมนู OTA

```bash
# ล็อกอินด้วยบัญชี admin ผ่านหน้าเว็บแล้วนำคุกกี้ไปใช้
# (หรือใช้เบราว์เซอร์/devtools เพื่อขอ cookie soil_session)

# อัปโหลดเฟิร์มแวร์ (version ต้องตรงกับ FIRMWARE_VERSION ในอุปกรณ์)
curl -b cookies.txt -X POST \
  "http://localhost:3000/api/ota/firmware?version=1.1.0&channel=stable&model=esp32-soil&activate=1&min_battery_pc=20" \
  -H "Content-Type: application/octet-stream" \
  -H "x-firmware-filename: esp32-soil-1.1.0.bin" \
  --data-binary @esp32-soil-1.1.0.bin
```

พารามิเตอร์ที่รองรับ: `version` (บังคับ), `channel`, `model`, `notes`, `activate`, `mandatory`,
`min_battery_pc`, `rollout_pc` (ทุกตัวเลือก); ไฟล์สูงสุดตาม `OTA_MAX_FILE_BYTES`

### อุปกรณ์ตรวจและดาวน์โหลด

```bash
# ตรวจเวอร์ชัน
curl "http://localhost:3000/api/ota/check?device_id=soil-node-01&current_version=1.0.0&model=esp32-soil&channel=stable" \
  -H "x-api-key: demo-soil-key"

# ดาวน์โหลด (ใช้ URL จาก firmware.url; รองรับ Range)
curl -L "http://localhost:3000/api/ota/download/<releaseId>?device_id=soil-node-01" \
  -H "x-api-key: demo-soil-key" -o firmware.bin

# รายงานผล
curl -X POST "http://localhost:3000/api/ota/report" \
  -H "Content-Type: application/json" -H "x-api-key: demo-soil-key" \
  -d '{
    "device_id": "soil-node-01",
    "status": "success",
    "release_id": "<releaseId>",
    "from_version": "1.0.0",
    "to_version": "1.1.0",
    "progress_pc": 100
  }'
```

เหตุผลที่ `/api/ota/check` อาจไม่ให้อัปเดต: `up_to_date`, `rollout_hold`, `battery_low`
(ถ้าอุปกรณ์ส่ง `battery_pc`)

### Bluetooth OTA (Web Bluetooth)

- ต้องใช้ Chrome/Edge บน HTTPS หรือ `localhost`
- หน้าเว็บดาวน์โหลดไฟล์จากเซิร์ฟเวอร์ ตรวจ SHA-256 แล้วส่งผ่าน BLE ทีละแพ็กเก็ตพร้อมรอ ack
- ต้องกรอก `BLE OTA token` ให้ตรงกับ `BLE_OTA_TOKEN` ในเฟิร์มแวร์
- Service/characteristic และโปรโตคอลอยู่ใน
  [`firmware-examples/esp32-ota/README.md`](firmware-examples/esp32-ota/README.md)
- ตัวอย่างเฟิร์มแวร์ ESP32 ที่รองรับทั้ง HTTP OTA และ BLE OTA อยู่ใน
  [`firmware-examples/esp32-ota/`](firmware-examples/esp32-ota/)

### ความปลอดภัยของ OTA

- ใช้ HTTPS และตั้ง `PUBLIC_BASE_URL` เป็น HTTPS origin ใน production
- จำกัดสิทธิ์ด้วย role admin; API ฝั่งอุปกรณ์ใช้ API Key
- เก็บ SHA-256 ของทุกไฟล์และตรวจฝั่งเบราว์เซอร์ก่อนส่ง BLE
- ใช้ `min_battery_pc` และ `rollout_pc` เพื่อลดความเสี่ยงจากการอัปเดตพร้อมกันทั้งฟาร์ม
- ควรเปิด Secure Boot / Flash Encryption และเซ็นเฟิร์มแวร์ในงานจริง
- BLE OTA ควรใช้ token ร่วมกับ pairing หรือปุ่มกดบนอุปกรณ์ เนื่องจาก BLE ไม่ได้เข้ารหัสด้วยตัวมันเอง
- สำรอง `DATA_DIR/firmware.json`, `DATA_DIR/firmware/`, `DATA_DIR/ota-events.json`
  และ `DATA_DIR/ota-device-state.json`

## การวิเคราะห์ค่าดิน

- คะแนนความเหมาะสมรวม = pH 35% + ความชื้น 40% + อุณหภูมิ 25%
- คะแนนพืชแต่ละชนิดคิดจากช่วงที่เหมาะสมของพืชนั้น ๆ ด้วยหลักการเดียวกัน
- เกรด: ≥85% ดีมาก, ≥70% ดี, ≥50% ปานกลาง, ต่ำกว่านั้นต่ำ
- ค่า pH ห่างจากช่วงเหมาะสมจะได้คะแนนลดลงแบบเส้นตรง
- เนื้อดินประมาณจากพฤติกรรมความชื้นย้อนหลัง และแสดงระดับความมั่นใจกำกับ

## การเก็บข้อมูลและสำรองข้อมูล

ข้อมูลเก็บเป็น JSON ในโฟลเดอร์ `DATA_DIR` (ไม่ต้องใช้ฐานข้อมูล)

- `users.json` — บัญชีผู้ใช้และรหัสผ่านแบบแฮช
- `session-secret.txt` — กุญแจเซ็นเซสชัน (สร้างอัตโนมัติเมื่อไม่ได้ตั้ง `SESSION_SECRET`)
- `readings.json` — ข้อมูลเซ็นเซอร์และผลวิเคราะห์
- `commands.json` — คิวและประวัติคำสั่ง
- `firmware.json` — รายการ release และ checksum
- `firmware/*.bin` — ไฟล์เฟิร์มแวร์ที่อัปโหลด
- `ota-events.json` — ประวัติ OTA (สูงสุด 5,000 รายการ)
- `ota-device-state.json` — สถานะ OTA ล่าสุดของแต่ละอุปกรณ์

สำรองทั้งโฟลเดอร์ `DATA_DIR` เป็นประจำ โดยเฉพาะ `users.json`
หากต้องการย้ายเซิร์ฟเวอร์ ให้คัดลอกทั้งโฟลเดอร์และตั้ง `DATA_DIR` ให้ชี้ไปที่ใหม่

> ข้อมูลเซ็นเซอร์เป็นข้อมูลภาพรวมของระบบเดียวกัน ผู้ใช้ที่เข้าสู่ระบบทุกคนเห็นข้อมูลชุดเดียวกัน
> แต่การจัดการบัญชีและ OTA ถูกจำกัดเฉพาะ admin

เมื่อเริ่มเซิร์ฟเวอร์ ระบบจะอัปเดตผลวิเคราะห์เก่าให้เป็นเวอร์ชันล่าสุดโดยอัตโนมัติ

## นำขึ้นใช้งานจริง (deploy)

เป็น Node.js + Express มาตรฐาน ขึ้นได้กับ Render, Railway, Fly.io หรือ VPS:
ตั้ง start command เป็น `npm install && npm start`

หรือรันโหมด production บน Windows/เครื่องด้วยตนเอง:

```powershell
$env:NODE_ENV = "production"
$env:HOST = "0.0.0.0"
$env:PORT = "3000"
$env:DATA_DIR = "D:\soil-data"
$env:API_KEY = "<api-key-สุ่มอย่างน้อย-32-ตัวอักษร>"
$env:SESSION_SECRET = "<session-secret-สุ่มอย่างน้อย-32-ไบต์>"
$env:PRIMARY_ADMIN_EMAIL = "feenmama112@gmail.com"
$env:PUBLIC_BASE_URL = "https://soil.example.com"
$env:TRUST_PROXY = "1"
$env:COOKIE_SECURE = "1"
npm run start:production
```

ในโหมด production ระบบจะไม่สร้างข้อมูลเซ็นเซอร์ตัวอย่าง บัญชีตัวอย่างแบบเดิมจะถูกบล็อก
และเซิร์ฟเวอร์จะหยุดเริ่มทำงานหาก `API_KEY`/`SESSION_SECRET` ไม่ปลอดภัยพอ

**ก่อนใช้งานจริงควร:**
- ตั้ง `API_KEY` เป็นค่าลับ และเปลี่ยนจากค่าเดโม
- ตั้ง `SESSION_SECRET` ที่คาดเดาไม่ได้
- เปิด HTTPS และตั้ง `NODE_ENV=production`
- ตั้ง `PRIMARY_ADMIN_EMAIL` และตรวจว่ามีบัญชี admin ที่ใช้งานได้อย่างน้อยหนึ่งบัญชี
- ตั้ง `ALLOW_REGISTRATION=0` เมื่อสร้างบัญชีที่ต้องการครบแล้ว เพื่อปิดรับสมัครใหม่ชั่วคราว
- สำรอง `DATA_DIR` และไฟล์เฟิร์มแวร์อย่างสม่ำเสมอ
- ตั้ง `OTA_MAX_FILE_BYTES` ให้เหมาะกับขนาด firmware จริง
- ถ้าอยู่หลัง nginx ให้ตั้ง `client_max_body_size` อย่างน้อยเท่ากับ `OTA_MAX_FILE_BYTES`
- เปิด Secure Boot / Flash Encryption และเซ็นเฟิร์มแวร์ก่อนใช้ OTA ภาคสนาม

## ข้อจำกัดของการวิเคราะห์ดิน

การจำแนก "ชนิดดิน" ที่แม่นยำต้องตรวจเนื้อดินในห้องปฏิบัติการ
ระบบนี้ใช้พฤติกรรมความชื้นย้อนหลังประมาณแบบคร่าว ๆ เท่านั้น
เป็นแนวทางเบื้องต้น ไม่ใช่ผลตรวจทางวิทยาศาสตร์ที่แม่นยำ
