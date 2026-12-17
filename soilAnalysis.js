/*
  soilAnalysis.js
  ---------------------------------------------------------------------------
  โมดูลวิเคราะห์คุณภาพดินแบบ "rule-based" (ใช้กฎเกณฑ์ทางการเกษตรทั่วไปของไทย)

  *** ข้อจำกัดที่ต้องเข้าใจ ***
  การจำแนก "ชนิดดิน" (ดินเหนียว/ดินร่วน/ดินทราย) ที่แม่นยำต้องใช้การวิเคราะห์เนื้อดิน
  (soil texture / particle-size analysis เช่น jar test หรือ hydrometer method) ซึ่งเซ็นเซอร์
  ความชื้น+pH+อุณหภูมิเพียงอย่างเดียว "บอกไม่ได้ตรง ๆ" โมดูลนี้จึงใช้ "พฤติกรรมการอุ้ม/ระบายน้ำ"
  จากข้อมูลย้อนหลัง (history) เป็นตัวประมาณแบบคร่าว ๆ เท่านั้น ควรใช้ประกอบการตัดสินใจร่วมกับ
  การตรวจดินจริงในพื้นที่ ไม่ใช่ผลสรุปทางวิทยาศาสตร์ที่แม่นยำ
  ---------------------------------------------------------------------------
*/
const {
  rangeScore,
  assessMoisture,
  evaluatePlants,
  overallSuitability,
} = require('./plantProfiles');

// เพิ่มเลขเวอร์ชันเมื่อสูตรวิเคราะห์เปลี่ยน เพื่อให้ข้อมูลเก่าถูกคำนวณใหม่ตอนเริ่มเซิร์ฟเวอร์
const ANALYSIS_VERSION = 4;

function classifyPh(ph) {
  if (typeof ph !== 'number' || Number.isNaN(ph)) {
    return {
      category: 'ไม่ทราบค่า pH',
      code: 'unknown',
      liming: 'ยังอ่านค่า pH ไม่ได้ กรุณาตรวจสอบการเชื่อมต่อเซ็นเซอร์และสอบเทียบเครื่องมือ',
    };
  }
  if (ph < 4.5) {
    return {
      category: 'กรดจัดมาก',
      code: 'very_acidic',
      liming: 'ปูนขาว (แคลเซียมไฮดรอกไซด์) ในปริมาณสูง เพื่อปรับสภาพกรดจัด ควรใส่แบบแบ่งหลายครั้งและตรวจวัด pH ซ้ำ',
    };
  }
  if (ph < 5.5) {
    return {
      category: 'กรดจัด',
      code: 'acidic',
      liming: 'ปูนโดโลไมท์ (ให้ทั้งแคลเซียมและแมกนีเซียม) เหมาะกับดินกรดปานกลางถึงจัด',
    };
  }
  if (ph < 6.5) {
    return {
      category: 'กรดเล็กน้อย',
      code: 'slightly_acidic',
      liming: 'ปูนมาร์ลหรือปูนโดโลไมท์ในปริมาณน้อยถึงปานกลาง เพื่อขยับ pH เข้าใกล้ค่ากลาง',
    };
  }
  if (ph <= 7.3) {
    return {
      category: 'เป็นกลาง',
      code: 'neutral',
      liming: 'อยู่ในช่วงที่เหมาะสมกับพืชส่วนใหญ่แล้ว ไม่จำเป็นต้องใส่ปูนเพิ่ม',
    };
  }
  if (ph <= 8.5) {
    return {
      category: 'ด่างเล็กน้อย',
      code: 'slightly_alkaline',
      liming: 'ไม่แนะนำให้ใส่ปูนเพิ่ม หากต้องการลด pH ลง พิจารณาใช้กำมะถันผง (elemental sulfur) หรือปุ๋ยกลุ่มแอมโมเนียม',
    };
  }
  return {
    category: 'ด่างจัด',
    code: 'alkaline',
    liming: 'ดินด่างจัด ควรปรึกษาผู้เชี่ยวชาญด้านดินในพื้นที่ก่อนปรับสภาพ อาจต้องใช้กำมะถันหรือวัสดุปรับปรุงดินเฉพาะทาง',
  };
}

function estimateTexture(history) {
  const values = Array.isArray(history)
    ? history
      .map((h) => (h && typeof h.soil_moisture_pc === 'number' ? h.soil_moisture_pc : NaN))
      .filter((v) => Number.isFinite(v))
    : [];

  if (values.length < 5) {
    return {
      texture: 'ยังไม่สามารถประมาณได้',
      code: 'unknown',
      confidence: 'low',
      note: 'ต้องมีข้อมูลความชื้นย้อนหลังที่เป็นตัวเลขอย่างน้อย 5 ค่า (แนะนำ 1-2 วัน) จึงจะประมาณเนื้อดินได้แม่นยำขึ้น',
    };
  }

  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const range = max - min;

  if (avg >= 55 && range <= 15) {
    return {
      texture: 'ดินเหนียว (Clay) — สันนิษฐานจากลักษณะอุ้มน้ำสูงและค่อนข้างคงที่',
      code: 'clay',
      confidence: 'indicative',
      note: 'ดินเหนียวอุ้มน้ำดีแต่ระบายน้ำช้า ระวังน้ำขังบริเวณรากพืช',
    };
  }
  if (avg < 35 && range >= 20) {
    return {
      texture: 'ดินทราย (Sandy) — สันนิษฐานจากความชื้นต่ำและผันผวนเร็ว',
      code: 'sandy',
      confidence: 'indicative',
      note: 'ดินทรายระบายน้ำเร็วแต่อุ้มน้ำ/ธาตุอาหารต่ำ ควรให้น้ำบ่อยขึ้นและเพิ่มอินทรียวัตถุ',
    };
  }
  return {
    texture: 'ดินร่วน (Loam) — สันนิษฐานจากความสมดุลระหว่างการอุ้มน้ำและระบายน้ำ',
    code: 'loam',
    confidence: 'indicative',
    note: 'ดินร่วนเหมาะกับพืชได้หลากหลายชนิดที่สุดในบรรดาเนื้อดินหลัก 3 แบบ',
  };
}

function suggestCrops(phCategory, texture) {
  const isClay = texture.includes('เหนียว');
  const isSand = texture.includes('ทราย');
  const isLoam = texture.includes('ร่วน');

  if (phCategory === 'เป็นกลาง' || phCategory === 'กรดเล็กน้อย') {
    if (isClay) return ['ข้าว (นาข้าว)', 'พืชผักที่ทนดินชื้น เช่น ผักบุ้ง', 'อ้อย'];
    if (isSand) return ['มันสำปะหลัง', 'สับปะรด', 'ยางพารา (ถ้าฝนสม่ำเสมอ)'];
    if (isLoam) return ['ข้าวโพด', 'พืชผักทั่วไป', 'ไม้ผลหลายชนิด (มะม่วง มะละกอ)'];
    // ยังประมาณเนื้อดินไม่ได้ แต่ค่า pH เหมาะสม — แนะนำพืชทั่วไปไว้ก่อน
    return ['ข้าว', 'ข้าวโพด', 'พืชผักทั่วไป (ควรตรวจเนื้อดินเพิ่มเติม)'];
  }
  if (phCategory === 'กรดจัด' || phCategory === 'กรดจัดมาก') {
    return ['สับปะรด (ทนกรดได้ดี)', 'ชา/กาแฟ (ในพื้นที่สูง)', 'ควรปรับปรุงดินด้วยปูนก่อนปลูกพืชไวต่อกรดชนิดอื่น'];
  }
  if (phCategory === 'ด่างเล็กน้อย' || phCategory === 'ด่างจัด') {
    return ['อ้อย', 'พืชตระกูลถั่วบางชนิด', 'ควรตรวจสอบธาตุอาหารรอง (เหล็ก สังกะสี) เพิ่มเติม เพราะดินด่างมักขาดธาตุเหล่านี้'];
  }
  if (phCategory === 'ไม่ทราบค่า pH') {
    return ['ยังไม่มีคำแนะนำที่ชัดเจน กรุณาตรวจสอบค่า pH จากเซ็นเซอร์อีกครั้ง'];
  }
  return ['ยังไม่มีคำแนะนำที่ชัดเจน โปรดตรวจสอบค่า pH อีกครั้ง'];
}

function temperatureNote(tempC) {
  if (typeof tempC !== 'number' || Number.isNaN(tempC)) return null;
  if (tempC < 15) return 'อุณหภูมิดินค่อนข้างต่ำ อาจชะลอการงอกและการดูดธาตุอาหารของราก';
  if (tempC > 35) return 'อุณหภูมิดินค่อนข้างสูง อาจกระทบการเจริญเติบโตของรากและจุลินทรีย์ในดิน';
  return null;
}

function temperatureNoteCode(tempC) {
  if (typeof tempC !== 'number' || Number.isNaN(tempC)) return null;
  if (tempC < 15) return 'low';
  if (tempC > 35) return 'high';
  return null;
}

function analyzeSoil(reading, history = []) {
  const phInfo = classifyPh(reading.ph);
  const textureInfo = estimateTexture(history);
  const crops = suggestCrops(phInfo.category, textureInfo.texture);
  const tempNote = temperatureNote(reading.temperature_c);
  const moisture = assessMoisture(reading.soil_moisture_pc);
  const suitability = overallSuitability(reading);
  const plantSuitability = evaluatePlants(reading, 8);

  return {
    analysis_version: ANALYSIS_VERSION,
    ph_category: phInfo.category,
    ph_category_code: phInfo.code,
    liming_recommendation: phInfo.liming,
    ph_score: rangeScore(reading.ph, 6.0, 7.0, 2),
    ph_ideal: [6.0, 7.0],
    soil_texture_estimate: textureInfo.texture,
    texture_code: textureInfo.code,
    texture_confidence: textureInfo.confidence,
    texture_note: textureInfo.note,
    moisture_analysis: moisture,
    temperature_score: rangeScore(reading.temperature_c, 20, 32, 1.5),
    temperature_ideal: [20, 32],
    suggested_crops: crops,
    plant_suitability: plantSuitability,
    growth_suitability: suitability,
    temperature_note: tempNote,
    temperature_note_code: temperatureNoteCode(reading.temperature_c),
    disclaimer:
      'ผลวิเคราะห์นี้เป็นการประมาณจากข้อมูลเซ็นเซอร์เท่านั้น ใช้เป็นแนวทางเบื้องต้น ไม่ทดแทนการตรวจวิเคราะห์ดินโดยห้องปฏิบัติการ',
  };
}

module.exports = {
  ANALYSIS_VERSION,
  analyzeSoil,
  classifyPh,
  estimateTexture,
  suggestCrops,
  temperatureNote,
};
