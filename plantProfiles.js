/*
  plantProfiles.js
  ---------------------------------------------------------------------------
  ฐานข้อมูลพืชเศรษฐกิจ/พืชสวนของไทย พร้อมช่วงค่าที่เหมาะสมของ pH, ความชื้นในดิน (%)
  และอุณหภูมิดิน (°C) ใช้สำหรับคำนวณ "เปอร์เซ็นต์ความเหมาะสมต่อการเจริญเติบโต"

  ตัวเลขช่วงค่าอ้างอิงจากคำแนะนำทางการเกษตรทั่วไป (ไม่ใช่ค่าตายตัว)
  ควรใช้เป็นแนวทางเบื้องต้นเท่านั้น
  ---------------------------------------------------------------------------
*/

const PLANT_PROFILES = [
  { id: 'rice', name: 'ข้าว', name_en: 'Rice', ph: [5.5, 7.0], moisture: [60, 80], temp: [25, 35], note: 'ชอบดินชื้นถึงมีน้ำขังตื้น ๆ และอากาศอบอุ่น' },
  { id: 'corn', name: 'ข้าวโพด', name_en: 'Maize', ph: [5.8, 7.0], moisture: [50, 70], temp: [24, 32], note: 'ระบายน้ำดี หลีกเลี่ยงน้ำขังบริเวณราก' },
  { id: 'sugarcane', name: 'อ้อย', name_en: 'Sugarcane', ph: [5.5, 7.5], moisture: [50, 70], temp: [26, 34], note: 'ทนแล้งปานกลาง ต้องการน้ำสม่ำเสมอในช่วงเจริญเติบโต' },
  { id: 'cassava', name: 'มันสำปะหลัง', name_en: 'Cassava', ph: [5.5, 7.0], moisture: [40, 60], temp: [25, 32], note: 'ทนดินเสื่อมโทรมได้ดี ระวังน้ำขังทำให้รากเน่า' },
  { id: 'rubber', name: 'ยางพารา', name_en: 'Rubber', ph: [5.0, 6.5], moisture: [50, 70], temp: [25, 32], note: 'เหมาะกับพื้นที่ฝนสม่ำเสมอและดินระบายน้ำดี' },
  { id: 'water_spinach', name: 'ผักบุ้ง', name_en: 'Water spinach', ph: [5.5, 7.0], moisture: [60, 85], temp: [25, 32], note: 'ชอบความชื้นสูง เติบโตเร็วในดินร่วน' },
  { id: 'chili', name: 'พริก', name_en: 'Chili', ph: [6.0, 7.0], moisture: [50, 70], temp: [24, 32], note: 'ระวังน้ำขังและดินแน่น เพราะทำให้รากเน่า' },
  { id: 'tomato', name: 'มะเขือเทศ', name_en: 'Tomato', ph: [6.0, 7.0], moisture: [55, 75], temp: [22, 30], note: 'ต้องการน้ำสม่ำเสมอและดินร่วนระบายน้ำดี' },
  { id: 'mango', name: 'มะม่วง', name_en: 'Mango', ph: [5.5, 7.5], moisture: [45, 65], temp: [25, 33], note: 'ทนแล้งได้ดี แต่ช่วงออกดอกควรลดน้ำ' },
  { id: 'papaya', name: 'มะละกอ', name_en: 'Papaya', ph: [5.5, 7.0], moisture: [55, 75], temp: [25, 33], note: 'ไม่ชอบน้ำขัง ควรปลูกในดินร่วนระบายน้ำดี' },
  { id: 'pineapple', name: 'สับปะรด', name_en: 'Pineapple', ph: [4.5, 6.0], moisture: [45, 65], temp: [25, 32], note: 'ทนกรดได้ดี ระวังน้ำขังที่โคนต้น' },
  { id: 'tea', name: 'ชา', name_en: 'Tea', ph: [4.5, 6.0], moisture: [55, 75], temp: [20, 28], note: 'เหมาะกับพื้นที่สูง อากาศเย็น และดินกรดเล็กน้อย' },
  { id: 'coffee', name: 'กาแฟ', name_en: 'Coffee', ph: [5.0, 6.5], moisture: [55, 75], temp: [22, 30], note: 'ชอบร่มเงาบางส่วนและดินระบายน้ำดี' },
  { id: 'soybean', name: 'ถั่วเหลือง', name_en: 'Soybean', ph: [6.0, 7.0], moisture: [50, 70], temp: [24, 32], note: 'ไวต่อน้ำขัง โดยเฉพาะช่วงออกดอก' },
  { id: 'banana', name: 'กล้วย', name_en: 'Banana', ph: [5.5, 7.0], moisture: [60, 80], temp: [25, 33], note: 'ต้องการน้ำและธาตุอาหารสูง เติบโตเร็ว' },
];

const PH_WEIGHT = 0.35;
const MOISTURE_WEIGHT = 0.4;
const TEMPERATURE_WEIGHT = 0.25;

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * ให้คะแนน 0-100 จากค่าที่วัดได้เทียบกับช่วงที่เหมาะสม
 * - อยู่ในช่วง = 100
 * - อยู่นอกช่วง = ลดลงแบบเส้นตรง จนเป็น 0 ที่ระยะ toleranceFactor เท่าของความกว้างช่วง
 */
function rangeScore(value, min, max, toleranceFactor = 2) {
  if (!isFiniteNumber(value)) return 0;
  if (value >= min && value <= max) return 100;
  const span = Math.max(max - min, 1);
  const distance = value < min ? min - value : value - max;
  const tolerance = span * toleranceFactor;
  // ค่าที่อยู่นอกช่วงต้องไม่ได้ 100 เต็ม เพื่อไม่ให้เข้าใจผิดว่าอยู่ในช่วงเหมาะสม
  return Math.min(99, Math.round(clamp(100 * (1 - distance / tolerance), 0, 100)));
}

function weightedScore(factors) {
  const raw = (factors.ph * PH_WEIGHT)
    + (factors.moisture * MOISTURE_WEIGHT)
    + (factors.temperature * TEMPERATURE_WEIGHT);
  const allIdeal = factors.ph === 100 && factors.moisture === 100 && factors.temperature === 100;
  return allIdeal ? 100 : Math.min(99, Math.round(raw));
}

function gradeFor(score) {
  if (!isFiniteNumber(score)) return { grade: 'ไม่มีข้อมูล', tone: 'muted' };
  if (score >= 85) return { grade: 'ดีมาก', tone: 'good' };
  if (score >= 70) return { grade: 'ดี', tone: 'good' };
  if (score >= 50) return { grade: 'ปานกลาง', tone: 'warn' };
  return { grade: 'ต่ำ', tone: 'bad' };
}

function assessMoisture(value) {
  if (!isFiniteNumber(value)) {
    return { value: null, score: 0, status: 'ไม่มีข้อมูล', status_code: 'unknown', tone: 'muted', ideal_min: 40, ideal_max: 70 };
  }
  let status;
  let statusCode;
  let tone;
  if (value < 30) {
    status = 'แห้งเกินไป';
    statusCode = 'too_dry';
    tone = 'bad';
  } else if (value < 40) {
    status = 'ต่ำกว่าเหมาะสมเล็กน้อย';
    statusCode = 'slightly_low';
    tone = 'warn';
  } else if (value <= 70) {
    status = 'เหมาะสม';
    statusCode = 'optimal';
    tone = 'good';
  } else if (value <= 85) {
    status = 'สูงกว่าเหมาะสมเล็กน้อย';
    statusCode = 'slightly_high';
    tone = 'warn';
  } else {
    status = 'แฉะ/น้ำขัง';
    statusCode = 'waterlogged';
    tone = 'bad';
  }
  return {
    value,
    score: rangeScore(value, 40, 70, 1.5),
    status,
    status_code: statusCode,
    tone,
    ideal_min: 40,
    ideal_max: 70,
  };
}

function evaluatePlant(profile, reading) {
  const phScore = rangeScore(reading.ph, profile.ph[0], profile.ph[1], 2);
  const moistureScore = rangeScore(reading.soil_moisture_pc, profile.moisture[0], profile.moisture[1], 1.5);
  const temperatureScore = rangeScore(reading.temperature_c, profile.temp[0], profile.temp[1], 1.5);

  const score = weightedScore({ ph: phScore, moisture: moistureScore, temperature: temperatureScore });

  return {
    id: profile.id,
    name: profile.name,
    name_en: profile.name_en,
    score,
    ...gradeFor(score),
    note: profile.note,
    ideal: {
      ph: profile.ph,
      moisture: profile.moisture,
      temperature: profile.temp,
    },
    factor_scores: {
      ph: phScore,
      moisture: moistureScore,
      temperature: temperatureScore,
    },
  };
}

function evaluatePlants(reading, limit = 8) {
  if (!reading || typeof reading !== 'object') return [];
  const results = PLANT_PROFILES.map((profile) => evaluatePlant(profile, reading));
  results.sort((a, b) => b.score - a.score);
  return results.slice(0, limit);
}

function overallSuitability(reading) {
  const phScore = rangeScore(reading && reading.ph, 6.0, 7.0, 2);
  const moistureScore = rangeScore(reading && reading.soil_moisture_pc, 40, 70, 1.5);
  const temperatureScore = rangeScore(reading && reading.temperature_c, 20, 32, 1.5);

  const score = weightedScore({ ph: phScore, moisture: moistureScore, temperature: temperatureScore });

  const factors = { ph: phScore, moisture: moistureScore, temperature: temperatureScore };
  const weakest = Object.entries(factors).sort((a, b) => a[1] - b[1])[0];
  const advice = {
    ph: 'ค่า pH ยังไม่เหมาะ ควรปรับด้วยปูนหรือกำมะถันตามผลวิเคราะห์',
    moisture: 'ความชื้นดินไม่เหมาะสม ควรปรับการให้น้ำหรือการระบายน้ำ',
    temperature: 'อุณหภูมิดินไม่เหมาะสม อาจต้องพรางแสงหรือคลุมดิน',
  };

  return {
    overall_score: score,
    ...gradeFor(score),
    factors,
    summary: weakest[1] >= 85
      ? 'สภาพดินโดยรวมเหมาะสมกับพืชส่วนใหญ่'
      : `จุดที่ควรปรับก่อนคือ${weakest[0] === 'ph' ? 'ค่า pH' : weakest[0] === 'moisture' ? 'ความชื้นดิน' : 'อุณหภูมิดิน'} — ${advice[weakest[0]]}`,
  };
}

module.exports = {
  PLANT_PROFILES,
  rangeScore,
  gradeFor,
  assessMoisture,
  evaluatePlant,
  evaluatePlants,
  overallSuitability,
};
