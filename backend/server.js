require('dotenv').config();

const express = require('express');
const cors = require('cors');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const app = express();
const PORT = Number(process.env.PORT || 5000);
const JWT_SECRET = process.env.JWT_SECRET || 'sipasti_lapas_ciamis_secret_key_2026';
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';
const UPLOAD_ROOT = path.join(__dirname, process.env.UPLOAD_DIR || 'uploads-sipasti');

// Ensure upload subdirectories exist
['', 'absensi', 'wbp', 'bukti'].forEach((sub) => {
  const dir = path.join(UPLOAD_ROOT, sub);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
});

// ============================================================================
// DATABASE POOL
// ============================================================================
const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'sipasti_lapas',
  waitForConnections: true,
  connectionLimit: 15,
  queueLimit: 0,
  timezone: '+07:00',
});

// Ensure database columns exist (e.g. peran_asesor on mitra_registrations)
(async () => {
  try {
    const [cols] = await pool.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mitra_registrations' AND COLUMN_NAME = 'peran_asesor'`
    );
    if (!cols || cols.length === 0) {
      await pool.query(
        `ALTER TABLE mitra_registrations ADD COLUMN peran_asesor VARCHAR(100) NULL DEFAULT 'Mitra Pembina Spiritual' AFTER lembaga_instansi`
      );
      console.log('[DB Init] Column peran_asesor added to mitra_registrations');
    }
  } catch (err) {
    console.warn('[DB Init Warning]:', err.message);
  }
})();

// ============================================================================
// MIDDLEWARES
// ============================================================================
const allowedOrigins = (process.env.CORS_ORIGIN || 'http://localhost:5173')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
        return cb(null, true);
      }
      return cb(null, true);
    },
    credentials: true,
  })
);
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use('/uploads', express.static(UPLOAD_ROOT));

// ============================================================================
// HELPERS: SANITIZATION, PAGINATION, SORTING, DATE RANGE, SCORING
// ============================================================================
function sanitizeStr(value, maxLen = 500) {
  if (value === null || value === undefined) return null;
  const cleaned = String(value)
    .replace(/<[^>]*>?/gm, '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .trim();
  if (!cleaned) return null;
  return cleaned.slice(0, maxLen);
}

function parsePagination(query) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const rawLimit = parseInt(query.limit, 10) || 10;
  const limit = Math.min(100, Math.max(1, rawLimit));
  const offset = (page - 1) * limit;
  return { page, limit, offset };
}

function buildSort(query, allowedMap, defaultExpr) {
  const sortByKey = query.sortBy && allowedMap[query.sortBy] ? allowedMap[query.sortBy] : null;
  const sortOrder = String(query.sortOrder || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
  return sortByKey ? `${sortByKey} ${sortOrder}` : defaultExpr;
}

function appendDateRange(whereClauses, params, column, startDate, endDate) {
  if (startDate && /^\d{4}-\d{2}-\d{2}/.test(String(startDate))) {
    whereClauses.push(`${column} >= ?`);
    params.push(`${String(startDate).slice(0, 10)} 00:00:00`);
  }
  if (endDate && /^\d{4}-\d{2}-\d{2}/.test(String(endDate))) {
    whereClauses.push(`${column} <= ?`);
    params.push(`${String(endDate).slice(0, 10)} 23:59:59`);
  }
}

function computeAssessmentScore({ pelaksanaan, nilai_karakter, aspek_ibadah, aspek_kedisiplinan, aspek_akhlak, aspek_partisipasi }) {
  if (pelaksanaan !== 'Ya') return 0;
  const values = [nilai_karakter, aspek_ibadah, aspek_kedisiplinan, aspek_akhlak, aspek_partisipasi]
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v >= 1 && v <= 5);
  if (values.length === 0) return 0;
  const avg = values.reduce((acc, v) => acc + v, 0) / values.length;
  return Number((avg * 20).toFixed(2));
}

const PASSING_THRESHOLD = 70;

function evaluateSppnPpks(assessments = [], options = {}) {
  const { programs = [], monthFactor = 1, programId = null } = options || {};
  const sppnAll = assessments.filter((a) => a.jenis_penilaian === 'SPPN');
  const ppksExplicit = assessments.filter((a) => a.jenis_penilaian === 'PPKS');
  const ppksWithKarakter = assessments.filter((a) => {
    const k = Number(a.nilai_karakter);
    return Number.isFinite(k) && k >= 1 && k <= 5;
  });
  const ppksAll = ppksExplicit.length > 0 ? ppksExplicit : ppksWithKarakter;

  const calcSppn = (list) => {
    const count = assessments.length;
    const ya = assessments.filter((a) => a.pelaksanaan === 'Ya').length;
    const tidak = count - ya;
    let avgSkor = 0;

    if (programs && programs.length > 0) {
      const targetPrograms = programId
        ? programs.filter((p) => Number(p.id) === Number(programId))
        : programs;
      const factor = Math.max(0.1, Number(monthFactor || 1));

      if (programId && targetPrograms.length > 0) {
        const prog = targetPrograms[0];
        const ri = assessments.filter(
          (a) => Number(a.program_id) === Number(prog.id) && a.pelaksanaan === 'Ya'
        ).length;
        const target = Math.max(1, Math.round(Number(prog.target_bulanan || 1) * factor));
        avgSkor = Number((Math.min(1, ri / target) * 100).toFixed(2));
      } else if (targetPrograms.length > 0) {
        const totalBobot = targetPrograms.reduce((s, p) => s + Number(p.bobot || 0), 0);
        const weightScale = totalBobot > 0 ? 100 / totalBobot : 1;
        let sumWeighted = 0;
        for (const prog of targetPrograms) {
          const ri = assessments.filter(
            (a) => Number(a.program_id) === Number(prog.id) && a.pelaksanaan === 'Ya'
          ).length;
          const target = Math.max(1, Math.round(Number(prog.target_bulanan || 1) * factor));
          const wi = Number(prog.bobot || 0) * weightScale;
          sumWeighted += Math.min(1, ri / target) * wi;
        }
        avgSkor = Math.min(100, Number(sumWeighted.toFixed(2)));
      }
    } else {
      avgSkor = list.length
        ? Math.min(100, Number((list.reduce((sum, a) => sum + Number(a.skor_akhir || 0), 0) / list.length).toFixed(2)))
        : 0;
    }

    const memenuhi = count > 0 && avgSkor >= PASSING_THRESHOLD;
    const kualifikasi = memenuhi ? '1' : '0';
    const kualifikasiLabel = count === 0 ? 'Belum Dinilai' : memenuhi ? 'Baik' : 'Kurang';
    const rasioPelaksanaan = count > 0 ? Number(((ya / count) * 100).toFixed(1)) : 0;
    return { count, ya, tidak, avgSkor, memenuhi, kualifikasi, kualifikasiLabel, rasioPelaksanaan };
  };

  const calcPpks = (list) => {
    const count = list.length;
    const ya = list.filter((a) => a.pelaksanaan === 'Ya').length;
    const tidak = count - ya;
    const karakterList = list
      .map((a) => Number(a.nilai_karakter))
      .filter((v) => Number.isFinite(v) && v >= 1 && v <= 5);
    const avgKarakter = karakterList.length
      ? Number((karakterList.reduce((sum, v) => sum + v, 0) / karakterList.length).toFixed(2))
      : 0;
    const avgSkor = count
      ? Math.min(100, Number((list.reduce((sum, a) => sum + Number(a.skor_akhir || 0), 0) / count).toFixed(2)))
      : 0;
    const nilaiPpks = avgKarakter > 0 ? avgKarakter : (avgSkor > 0 ? Number((avgSkor / 20).toFixed(2)) : 0);
    // Skala PPKS 1.00 - 5.00: >= 4.00 = Baik, 3.00 - 3.99 = Cukup, < 3.00 = Kurang
    let kualifikasi = '0';
    let kualifikasiLabel = count === 0 ? 'Belum Dinilai' : 'Kurang';
    if (nilaiPpks >= 4.0) {
      kualifikasi = '2';
      kualifikasiLabel = 'Baik';
    } else if (nilaiPpks >= 3.0) {
      kualifikasi = '1';
      kualifikasiLabel = 'Cukup';
    }
    const memenuhi = count > 0 && nilaiPpks >= 4.0;
    const rasioPelaksanaan = count > 0 ? Number(((ya / count) * 100).toFixed(1)) : 0;
    return { count, ya, tidak, avgSkor, avgKarakter, nilaiPpks, kualifikasi, kualifikasiLabel, memenuhi, rasioPelaksanaan };
  };

  const sppn = calcSppn(sppnAll);
  const ppks = calcPpks(ppksAll);

  // Jika nilai SPPN = 0 (tidak ada pelaksanaan/kehadiran), maka PPKS tidak boleh > 0
  if (sppn.avgSkor === 0) {
    ppks.nilaiPpks = 0;
    ppks.avgKarakter = 0;
    ppks.avgSkor = 0;
    ppks.kualifikasi = '0';
    ppks.kualifikasiLabel = 'Kurang';
    ppks.memenuhi = false;
  }

  // Evaluasi Predikat Akhir (internal code 2 / 1 / 0 -> Predikat Akhir untuk user):
  let kualifikasiAkhir = 0;
  let rekomendasi;

  if (sppn.memenuhi && ppks.memenuhi) {
    kualifikasiAkhir = 2;
    rekomendasi = {
      code: 'direkomendasikan',
      kualifikasiAkhir: 2,
      label: 'Memenuhi Syarat dan Direkomendasikan',
      shortLabel: 'Memenuhi Syarat dan Direkomendasikan',
      color: 'emerald',
      deskripsi: 'Nilai telah memenuhi seluruh standar penilaian dan pengajuan berhak mendapatkan rekomendasi.',
      keterangan: `Nilai utama SPPN (${sppn.avgSkor}) dan PPKS (${ppks.nilaiPpks} / 5) memenuhi seluruh standar rekomendasi.`,
    };
  } else if (sppn.memenuhi) {
    kualifikasiAkhir = 1;
    rekomendasi = {
      code: 'direkomendasikan_dengan_catatan',
      kualifikasiAkhir: 1,
      label: 'Memenuhi Syarat dengan Pertimbangan',
      shortLabel: 'Memenuhi Syarat dengan Pertimbangan',
      color: 'amber',
      deskripsi: 'Memenuhi syarat dasar penilaian dan berhak mendapatkan rekomendasi, namun dengan pertimbangan dan catatan khusus.',
      keterangan:
        ppks.count === 0
          ? `Syarat dasar SPPN (${sppn.avgSkor}) terpenuhi, namun nilai PPKS belum tersedia (perlu catatan pendampingan).`
          : `Syarat dasar SPPN (${sppn.avgSkor}) terpenuhi, namun nilai PPKS (${ppks.nilaiPpks} / 5) berada pada kategori Cukup/Kurang.`,
    };
  } else {
    kualifikasiAkhir = 0;
    rekomendasi = {
      code: 'tidak_direkomendasikan',
      kualifikasiAkhir: 0,
      label: 'Tidak Memenuhi Syarat',
      shortLabel: 'Tidak Memenuhi Syarat',
      color: 'rose',
      deskripsi: 'Nilai belum memenuhi syarat dasar penilaian. Pengajuan tidak mendapatkan rekomendasi.',
      keterangan:
        sppn.count === 0
          ? 'Belum ada catatan penilaian utama SPPN pada periode ini.'
          : `Akumulasi nilai SPPN (${sppn.avgSkor}) belum mencapai ambang batas minimal 70.`,
    };
  }

  return {
    sppn: {
      ...sppn,
      status: sppn.count === 0 ? 'Belum Dinilai' : sppn.memenuhi ? 'Baik' : 'Kurang',
    },
    ppks: {
      ...ppks,
      status: ppks.count === 0 ? 'Belum Dinilai' : ppks.memenuhi ? 'Baik' : ppks.kualifikasi === '1' ? 'Cukup' : 'Kurang',
    },
    kualifikasiAkhir,
    rekomendasi,
  };
}

const TRIWULAN_META = [
  { key: 'TW-4', id: 'tw4', label: 'Triwulan IV (Berjalan)', shortLabel: 'TW-IV', months: [10, 11, 12], prevKey: 'TW-3', status: 'Aktif' },
  { key: 'TW-3', id: 'tw3', label: 'Triwulan III', shortLabel: 'TW-III', months: [7, 8, 9], prevKey: 'TW-2', status: 'Selesai' },
  { key: 'TW-2', id: 'tw2', label: 'Triwulan II', shortLabel: 'TW-II', months: [4, 5, 6], prevKey: 'TW-1', status: 'Selesai' },
  { key: 'TW-1', id: 'tw1', label: 'Triwulan I', shortLabel: 'TW-I', months: [1, 2, 3], prevKey: null, status: 'Selesai' },
];

function resolveTriwulanMeta(triwulan) {
  if (!triwulan) return TRIWULAN_META[0];
  const s = String(triwulan).toUpperCase().trim();
  if (['TW-1', 'TW1', 'TW-I', 'I', '1'].includes(s)) return TRIWULAN_META[3];
  if (['TW-2', 'TW2', 'TW-II', 'II', '2'].includes(s)) return TRIWULAN_META[2];
  if (['TW-3', 'TW3', 'TW-III', 'III', '3'].includes(s)) return TRIWULAN_META[1];
  return TRIWULAN_META[0];
}

function resolveBulanNumber(bulan) {
  if (!bulan || String(bulan).toLowerCase().includes('semua')) return null;
  const monthNames = {
    januari: 1, februari: 2, maret: 3, april: 4, mei: 5, juni: 6,
    juli: 7, agustus: 8, september: 9, oktober: 10, november: 11, desember: 12,
  };
  const bLower = String(bulan).toLowerCase().trim();
  const mNum = parseInt(bLower, 10) || monthNames[bLower] || null;
  return mNum >= 1 && mNum <= 12 ? mNum : null;
}

function summarizePeriodAssessments(assessments = [], activeWbpIds = [], options = {}) {
  const total_penilaian = assessments.length;
  const terlaksana = assessments.filter((a) => a.pelaksanaan === 'Ya').length;
  const tidak_terlaksana = total_penilaian - terlaksana;
  const tingkat_pelaksanaan = total_penilaian > 0 ? Number(((terlaksana / total_penilaian) * 100).toFixed(1)) : 0;

  const ppksRows = assessments.filter((a) => a.jenis_penilaian === 'PPKS');
  const rata_ppks_100 = ppksRows.length
    ? Number((ppksRows.reduce((s, a) => s + Number(a.skor_akhir || 0), 0) / ppksRows.length).toFixed(2))
    : 0;

  const allKarVals = assessments
    .map((a) => Number(a.nilai_karakter))
    .filter((v) => Number.isFinite(v) && v >= 1 && v <= 5);
  const rata_karakter = allKarVals.length
    ? Number((allKarVals.reduce((s, v) => s + v, 0) / allKarVals.length).toFixed(2))
    : 0;
  const rata_skor = total_penilaian > 0
    ? Number((assessments.reduce((s, a) => s + Number(a.skor_akhir || 0), 0) / total_penilaian).toFixed(2))
    : 0;

  const byWbp = new Map();
  for (const a of assessments) {
    if (!byWbp.has(a.wbp_id)) byWbp.set(a.wbp_id, []);
    byWbp.get(a.wbp_id).push(a);
  }

  const rekomendasiCount = {
    direkomendasikan: 0,
    direkomendasikan_dengan_catatan: 0,
    tidak_direkomendasikan: 0,
  };
  let sppnSum = 0;
  let ppksSum = 0;
  let ppksCountWbp = 0;

  for (const wId of activeWbpIds) {
    const ev = evaluateSppnPpks(byWbp.get(wId) || [], options);
    rekomendasiCount[ev.rekomendasi.code] += 1;
    sppnSum += Number(ev.sppn.avgSkor || 0);
    if (ev.ppks.nilaiPpks > 0) {
      ppksSum += Number(ev.ppks.nilaiPpks);
      ppksCountWbp += 1;
    }
  }

  const rata_sppn = total_penilaian > 0 && activeWbpIds.length > 0
    ? Number((sppnSum / activeWbpIds.length).toFixed(2))
    : 0;
  const rata_ppks_5 = total_penilaian > 0 && ppksCountWbp > 0
    ? Number((ppksSum / ppksCountWbp).toFixed(2))
    : 0;

  return {
    total_penilaian,
    terlaksana,
    tidak_terlaksana,
    tingkat_pelaksanaan,
    rata_sppn,
    rata_ppks_5,
    rata_ppks_100,
    rata_karakter,
    rata_skor,
    rekomendasiCount,
  };
}

function getPeriodGrouping(period = 'bulanan') {
  switch (String(period || 'bulanan').toLowerCase()) {
    case 'harian':
      return {
        period: 'harian',
        keyExpr: "DATE_FORMAT(a.tanggal, '%Y-%m-%d')",
        labelExpr: "DATE_FORMAT(a.tanggal, '%d %b %Y')",
      };
    case 'mingguan':
      return {
        period: 'mingguan',
        keyExpr: "DATE_FORMAT(a.tanggal, '%x-W%v')",
        labelExpr: "CONCAT('Minggu ', WEEK(a.tanggal, 3), ' (', DATE_FORMAT(DATE_SUB(DATE(a.tanggal), INTERVAL WEEKDAY(a.tanggal) DAY), '%d %b %Y'), ')')",
      };
    case 'triwulan':
      return {
        period: 'triwulan',
        keyExpr: "CONCAT(YEAR(a.tanggal), '-Q', QUARTER(a.tanggal))",
        labelExpr: "CONCAT('Triwulan ', ELT(QUARTER(a.tanggal), 'I (Jan-Mar)', 'II (Apr-Jun)', 'III (Jul-Sep)', 'IV (Okt-Des)'), ' ', YEAR(a.tanggal))",
      };
    case 'bulanan':
    default:
      return {
        period: 'bulanan',
        keyExpr: "DATE_FORMAT(a.tanggal, '%Y-%m')",
        labelExpr: "DATE_FORMAT(a.tanggal, '%M %Y')",
      };
  }
}

function computePeriodMonthFactor(startDate, endDate) {
  if (!startDate || !endDate) return 1;
  const s = new Date(startDate);
  const e = new Date(endDate);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e < s) return 1;
  const days = Math.max(1, Math.round((e - s) / (1000 * 60 * 60 * 24)) + 1);
  return Math.max(0.25, days / 30);
}

function paginatedResponse(res, data, total, page, limit, extra = {}) {
  return res.json({
    success: true,
    data,
    pagination: {
      page,
      limit,
      total: Number(total || 0),
      totalPages: Math.max(1, Math.ceil(Number(total || 0) / limit)),
    },
    ...extra,
  });
}

// ============================================================================
// SECURE MULTER UPLOAD
// ============================================================================
function createUploader(folder) {
  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
      cb(null, path.join(UPLOAD_ROOT, folder));
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '.jpg').toLowerCase();
      const safeExt = ['.jpg', '.jpeg', '.png', '.webp'].includes(ext) ? ext : '.jpg';
      cb(null, `${folder}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${safeExt}`);
    },
  });

  return multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      const allowed = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
      if (!allowed.includes(file.mimetype)) {
        return cb(new Error('Format file harus berupa gambar (JPG, PNG, atau WEBP)'));
      }
      return cb(null, true);
    },
  });
}

const uploadAbsensi = createUploader('absensi');
const uploadWbp = createUploader('wbp');
const uploadBukti = createUploader('bukti');

// ============================================================================
// AUTH MIDDLEWARES
// ============================================================================
function authenticate(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
  if (!token) {
    return res.status(401).json({ success: false, message: 'Token autentikasi tidak ditemukan' });
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    return next();
  } catch (_err) {
    return res.status(401).json({ success: false, message: 'Sesi berakhir atau token tidak valid' });
  }
}

function authorize(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: 'Anda tidak memiliki hak akses untuk tindakan ini',
      });
    }
    return next();
  };
}

// ============================================================================
// 1. HEALTH & PUBLIC ENDPOINTS
// ============================================================================
app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    return res.json({
      success: true,
      service: 'SIPASTI Lapas Kelas IIB Ciamis API',
      database: 'connected',
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      service: 'SIPASTI Lapas Kelas IIB Ciamis API',
      database: 'disconnected',
      message: err.message,
    });
  }
});

app.get('/api/public/summary', async (req, res, next) => {
  try {
    const { startDate, endDate, triwulan } = req.query;
    const curMeta = resolveTriwulanMeta(triwulan);

    const where = [];
    const params = [];
    if (startDate || endDate) {
      appendDateRange(where, params, 'a.tanggal', startDate, endDate);
    } else {
      where.push(`MONTH(a.tanggal) IN (${curMeta.months.join(', ')})`);
    }

    const [[wbpStats]] = await pool.query(
      `SELECT COUNT(*) AS total_wbp, SUM(CASE WHEN status = 'aktif' THEN 1 ELSE 0 END) AS wbp_aktif FROM wbp`
    );
    const [activeWbpRows] = await pool.query(`SELECT id FROM wbp WHERE status = 'aktif'`);
    const activeWbpIds = activeWbpRows.map((w) => w.id);
    const totalWbpCount = Number(wbpStats.total_wbp || 0);
    const activeWbpCount = Number(wbpStats.wbp_aktif || activeWbpIds.length || 0);

    const [[progStats]] = await pool.query(
      `SELECT COUNT(*) AS total_program FROM programs WHERE status = 'aktif'`
    );
    const [[mitraStats]] = await pool.query(
      `SELECT COUNT(*) AS total_mitra FROM users WHERE role = 'mitra' AND status = 'aktif'`
    );
    const [[walipasStats]] = await pool.query(
      `SELECT COUNT(*) AS total_walipas FROM users WHERE role = 'wali_pas' AND status = 'aktif'`
    );

    const [programs] = await pool.query(
      `SELECT p.id, p.kode_program, p.nama_program, p.kategori, p.bobot, p.target_bulanan, p.jadwal, p.lokasi,
        COUNT(a.id) AS total_log,
        SUM(CASE WHEN a.pelaksanaan = 'Ya' THEN 1 ELSE 0 END) AS jumlah_ya,
        SUM(CASE WHEN a.jenis_penilaian = 'SPPN' AND a.pelaksanaan = 'Ya' THEN 1 ELSE 0 END) AS sppn_ya,
        SUM(CASE WHEN a.jenis_penilaian = 'PPKS' AND a.pelaksanaan = 'Ya' THEN 1 ELSE 0 END) AS ppks_ya,
        ROUND(AVG(CASE WHEN a.jenis_penilaian = 'SPPN' THEN a.skor_akhir END), 2) AS rata_sppn,
        ROUND(AVG(CASE WHEN a.jenis_penilaian = 'PPKS' AND a.nilai_karakter IS NOT NULL THEN a.nilai_karakter END), 2) AS rata_ppks,
        ROUND(AVG(a.nilai_karakter), 2) AS rata_karakter
       FROM programs p
       LEFT JOIN assessments a ON a.program_id = p.id ${where.length ? `AND ${where.join(' AND ')}` : ''}
       WHERE p.status = 'aktif'
       GROUP BY p.id
       ORDER BY p.bobot DESC`,
      params
    );

    // Fetch all assessments once to compute accurate live metrics across all 4 triwulans
    const [allAssessments] = await pool.query(
      `SELECT a.wbp_id, a.program_id, a.jenis_penilaian, a.pelaksanaan, a.nilai_karakter, a.skor_akhir,
        a.tanggal, MONTH(a.tanggal) AS bulan
       FROM assessments a`
    );

    // Build real summary for every triwulan (TW-1 through TW-4) using official SPPN target-weight formula
    const rawTwStats = new Map();
    for (const meta of TRIWULAN_META) {
      const twRows = allAssessments.filter((a) => meta.months.includes(Number(a.bulan)));
      rawTwStats.set(meta.key, {
        meta,
        ...summarizePeriodAssessments(twRows, activeWbpIds, { programs, monthFactor: 3 }),
      });
    }

    const formatTrendText = (metaKey) => {
      const cur = rawTwStats.get(metaKey);
      const prev = cur?.meta?.prevKey ? rawTwStats.get(cur.meta.prevKey) : null;
      if (!prev) return { pct_change: '0%', direction: 'stable', label: 'Baseline' };
      if (cur.total_penilaian === 0) return { pct_change: '0%', direction: 'stable', label: 'Belum ada data' };
      if (prev.total_penilaian === 0) return { pct_change: '0%', direction: 'stable', label: `Data baru (${cur.meta.shortLabel})` };
      const diff = Number((cur.tingkat_pelaksanaan - prev.tingkat_pelaksanaan).toFixed(1));
      const sign = diff > 0 ? '+' : '';
      return {
        pct_change: `${sign}${diff}%`,
        direction: diff > 0 ? 'up' : diff < 0 ? 'down' : 'stable',
        label: `${sign}${diff}% vs ${prev.meta.shortLabel}`,
      };
    };

    const triwulanList = TRIWULAN_META.map((meta) => {
      const st = rawTwStats.get(meta.key);
      const tInfo = formatTrendText(meta.key);
      return {
        id: meta.id,
        key: meta.key,
        label: meta.label,
        status: meta.status,
        wbp_aktif: activeWbpCount,
        total_wbp: totalWbpCount,
        total_penilaian: st.total_penilaian,
        terlaksana: st.terlaksana,
        tingkat_pelaksanaan: st.tingkat_pelaksanaan,
        rata_sppn: st.rata_sppn,
        rata_ppks: st.rata_ppks_5,
        rata_ppks_5: st.rata_ppks_5,
        rata_ppks_100: st.rata_ppks_100,
        rekomendasi: st.rekomendasiCount.direkomendasikan,
        wbp_direkomendasikan: st.rekomendasiCount.direkomendasikan,
        wbp_pertimbangan: st.rekomendasiCount.direkomendasikan_dengan_catatan,
        wbp_tidak_memenuhi: st.rekomendasiCount.tidak_direkomendasikan,
        trend: tInfo.label,
        trend_detail: tInfo,
      };
    });

    // If custom startDate/endDate was provided, compute custom period stats; otherwise use curMeta from rawTwStats
    let curStats;
    if (startDate || endDate) {
      const [customAssess] = await pool.query(
        `SELECT a.wbp_id, a.program_id, a.jenis_penilaian, a.pelaksanaan, a.nilai_karakter, a.skor_akhir, a.tanggal
         FROM assessments a WHERE ${where.join(' AND ')}`,
        params
      );
      const customFactor = computePeriodMonthFactor(startDate, endDate);
      curStats = summarizePeriodAssessments(customAssess, activeWbpIds, { programs, monthFactor: customFactor });
    } else {
      curStats = rawTwStats.get(curMeta.key);
    }

    const curTrend = formatTrendText(curMeta.key);
    const prevTwItem = curMeta.prevKey
      ? triwulanList.find((t) => t.key === curMeta.prevKey) || null
      : null;

    return res.json({
      success: true,
      data: {
        triwulan: curMeta.key,
        triwulan_id: curMeta.id,
        triwulan_label: curMeta.label,
        total_wbp: totalWbpCount,
        wbp_aktif: activeWbpCount,
        total_program: Number(progStats.total_program || 0),
        total_mitra: Number(mitraStats.total_mitra || 0),
        total_walipas: Number(walipasStats.total_walipas || 0),
        total_penilaian: curStats.total_penilaian,
        terlaksana: curStats.terlaksana,
        tingkat_pelaksanaan: curStats.tingkat_pelaksanaan,
        rata_sppn: curStats.rata_sppn,
        rata_ppks: curStats.rata_ppks_5,
        rata_ppks_5: curStats.rata_ppks_5,
        rata_ppks_100: curStats.rata_ppks_100,
        rata_karakter: curStats.rata_karakter,
        rata_skor: curStats.rata_skor,
        wbp_direkomendasikan: curStats.rekomendasiCount.direkomendasikan,
        wbp_pertimbangan: curStats.rekomendasiCount.direkomendasikan_dengan_catatan,
        wbp_tidak_memenuhi: curStats.rekomendasiCount.tidak_direkomendasikan,
        trend: curTrend.label,
        trend_detail: curTrend,
        triwulan_sebelumnya: prevTwItem,
        triwulan_list: triwulanList,
        programs,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// Public debounced WBP search for Kiosk Absensi Face ID
app.get('/api/public/wbp-search', async (req, res, next) => {
  try {
    const search = sanitizeStr(req.query.search, 120) || '';
    const limit = Math.min(30, Math.max(5, parseInt(req.query.limit, 10) || 15));
    const where = [`w.status = 'aktif'`];
    const params = [];

    if (search) {
      where.push(`(w.nama LIKE ? OR w.no_registrasi LIKE ? OR w.blok_kamar LIKE ?)`);
      const q = `%${search}%`;
      params.push(q, q, q);
    }

    const [rows] = await pool.query(
      `SELECT w.id, w.no_registrasi, w.nama, w.blok_kamar, w.foto_wajah, w.face_descriptor,
        u.nama AS wali_pas_nama
       FROM wbp w
       LEFT JOIN users u ON u.id = w.wali_pas_id
       WHERE ${where.join(' AND ')}
       ORDER BY w.nama ASC
       LIMIT ?`,
      [...params, limit]
    );

    const formatted = rows.map((row) => ({
      ...row,
      face_descriptor: row.face_descriptor ? JSON.parse(row.face_descriptor) : null,
      has_face_id: Boolean(row.face_descriptor),
    }));

    return res.json({ success: true, data: formatted });
  } catch (err) {
    return next(err);
  }
});

app.get('/api/public/programs', async (_req, res, next) => {
  try {
    const [rows] = await pool.query(
      `SELECT id, kode_program, nama_program, kategori, bobot, target_bulanan, jadwal, lokasi
       FROM programs WHERE status = 'aktif' ORDER BY bobot DESC, nama_program ASC`
    );
    return res.json({ success: true, data: rows });
  } catch (err) {
    return next(err);
  }
});

// Public Kiosk Absensi Face ID & Selfie
app.post('/api/public/absensi', uploadAbsensi.single('foto_selfie'), async (req, res, next) => {
  try {
    const wbpId = parseInt(req.body.wbp_id, 10);
    const programId = parseInt(req.body.program_id, 10);
    if (!wbpId || !programId) {
      return res.status(400).json({ success: false, message: 'Warga Binaan dan Program wajib dipilih' });
    }
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Foto selfie Face ID wajib diambil melalui kamera' });
    }

    const [[wbpRow]] = await pool.query(`SELECT id, nama FROM wbp WHERE id = ?`, [wbpId]);
    if (!wbpRow) {
      return res.status(404).json({ success: false, message: 'Data Warga Binaan tidak ditemukan' });
    }

    const fotoPath = `/uploads/absensi/${req.file.filename}`;
    const faceMatchScore = Math.min(100, Math.max(0, Number(req.body.face_match_score || 0)));
    const faceVerified = req.body.face_verified === 'true' || req.body.face_verified === '1' || req.body.face_verified === true ? 1 : 0;
    const statusKehadiran = ['Hadir', 'Terlambat', 'Izin', 'Sakit'].includes(req.body.status_kehadiran)
      ? req.body.status_kehadiran
      : 'Hadir';
    const lokasi = sanitizeStr(req.body.lokasi, 150) || 'Masjid At-Taubah Lapas Kelas IIB Ciamis';
    const catatan = sanitizeStr(req.body.catatan, 500);

    const [result] = await pool.query(
      `INSERT INTO attendances (wbp_id, program_id, tanggal_absen, foto_selfie, face_match_score, face_verified, status_kehadiran, metode, lokasi, catatan)
       VALUES (?, ?, NOW(), ?, ?, ?, ?, 'face_id_selfie', ?, ?)`,
      [wbpId, programId, fotoPath, faceMatchScore, faceVerified, statusKehadiran, lokasi, catatan]
    );

    const [[created]] = await pool.query(
      `SELECT att.*, w.nama AS wbp_nama, w.no_registrasi, p.nama_program
       FROM attendances att
       JOIN wbp w ON w.id = att.wbp_id
       JOIN programs p ON p.id = att.program_id
       WHERE att.id = ?`,
      [result.insertId]
    );

    return res.status(201).json({
      success: true,
      message: `Absensi Face ID berhasil dicatat untuk ${wbpRow.nama}`,
      data: created,
    });
  } catch (err) {
    return next(err);
  }
});

// Public Registrasi Mitra & Wali PAS
app.post('/api/public/mitra-register', async (req, res, next) => {
  try {
    const nama_lengkap = sanitizeStr(req.body.nama_lengkap, 150);
    const lembaga_instansi = sanitizeStr(req.body.lembaga_instansi, 160);
    const peran_asesor = sanitizeStr(req.body.peran_asesor, 100) || 'Mitra Pembina Spiritual';
    const bidang_keahlian = sanitizeStr(req.body.bidang_keahlian, 150);
    const email = sanitizeStr(req.body.email, 150)?.toLowerCase();
    const no_hp = sanitizeStr(req.body.no_hp, 30);
    const alamat = sanitizeStr(req.body.alamat, 500);

    if (!nama_lengkap || !lembaga_instansi || !bidang_keahlian || !email || !no_hp) {
      return res.status(400).json({
        success: false,
        message: 'Nama lengkap, lembaga/instansi, bidang keahlian, email, dan nomor HP wajib diisi',
      });
    }

    let insertId;
    try {
      const [result] = await pool.query(
        `INSERT INTO mitra_registrations (nama_lengkap, lembaga_instansi, peran_asesor, bidang_keahlian, email, no_hp, alamat, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
        [nama_lengkap, lembaga_instansi, peran_asesor, bidang_keahlian, email, no_hp, alamat]
      );
      insertId = result.insertId;
    } catch (_insErr) {
      // Fallback if peran_asesor column is missing in legacy schema
      const bkWithPeran = bidang_keahlian ? `[Peran: ${peran_asesor}] ${bidang_keahlian}` : `[Peran: ${peran_asesor}]`;
      const [result] = await pool.query(
        `INSERT INTO mitra_registrations (nama_lengkap, lembaga_instansi, bidang_keahlian, email, no_hp, alamat, status)
         VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
        [nama_lengkap, lembaga_instansi, bkWithPeran, email, no_hp, alamat]
      );
      insertId = result.insertId;
    }

    const isWaliPas = peran_asesor.toLowerCase().includes('wali pas');
    return res.status(201).json({
      success: true,
      message: `Registrasi ${isWaliPas ? 'Wali PAS' : 'Mitra'} berhasil dikirim. Menunggu persetujuan Admin Lapas Ciamis.`,
      data: { id: insertId, nama_lengkap, email, peran_asesor, status: 'pending' },
    });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// 2. AUTHENTICATION ENDPOINTS
// ============================================================================
app.post('/api/auth/login', async (req, res, next) => {
  try {
    const email = sanitizeStr(req.body.email, 150)?.toLowerCase();
    const password = String(req.body.password || '');

    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Email dan kata sandi wajib diisi' });
    }

    const [[user]] = await pool.query(
      `SELECT id, nama, nip_nik, email, password_hash, role, instansi, jabatan, no_hp, status, avatar
       FROM users WHERE email = ? LIMIT 1`,
      [email]
    );

    if (!user) {
      return res.status(401).json({ success: false, message: 'Email atau kata sandi salah' });
    }
    if (user.status !== 'aktif') {
      return res.status(403).json({
        success: false,
        message: 'Akun Anda belum aktif atau sedang menunggu persetujuan Admin',
      });
    }

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      return res.status(401).json({ success: false, message: 'Email atau kata sandi salah' });
    }

    const payload = { id: user.id, email: user.email, role: user.role, nama: user.nama };
    const token = jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });

    const { password_hash: _ph, ...safeUser } = user;
    return res.json({
      success: true,
      message: 'Login berhasil',
      data: { token, user: safeUser },
    });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/auth/register', async (req, res, next) => {
  try {
    const nama = sanitizeStr(req.body.nama, 150);
    const email = sanitizeStr(req.body.email, 150)?.toLowerCase();
    const password = String(req.body.password || '');
    const instansi = sanitizeStr(req.body.instansi, 150) || 'Mitra Eksternal';
    const jabatan = sanitizeStr(req.body.jabatan, 120) || 'Pembimbing Rohani';
    const no_hp = sanitizeStr(req.body.no_hp, 30);
    const nip_nik = sanitizeStr(req.body.nip_nik, 50);

    if (!nama || !email || password.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'Nama, email valid, dan kata sandi (minimal 6 karakter) wajib diisi',
      });
    }

    const [[existing]] = await pool.query(`SELECT id FROM users WHERE email = ?`, [email]);
    if (existing) {
      return res.status(409).json({ success: false, message: 'Email sudah terdaftar' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const [result] = await pool.query(
      `INSERT INTO users (nama, nip_nik, email, password_hash, role, instansi, jabatan, no_hp, status)
       VALUES (?, ?, ?, ?, 'mitra', ?, ?, ?, 'pending')`,
      [nama, nip_nik, email, passwordHash, instansi, jabatan, no_hp]
    );

    await pool.query(
      `INSERT INTO mitra_registrations (user_id, nama_lengkap, lembaga_instansi, bidang_keahlian, email, no_hp, status)
       VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
      [result.insertId, nama, instansi, jabatan, email, no_hp || '-']
    );

    return res.status(201).json({
      success: true,
      message: 'Pendaftaran akun Mitra berhasil. Mohon tunggu aktivasi oleh Admin.',
      data: { id: result.insertId, nama, email, role: 'mitra', status: 'pending' },
    });
  } catch (err) {
    return next(err);
  }
});

app.get('/api/auth/profile', authenticate, async (req, res, next) => {
  try {
    const [[user]] = await pool.query(
      `SELECT id, nama, nip_nik, email, role, instansi, jabatan, no_hp, status, avatar, created_at
       FROM users WHERE id = ?`,
      [req.user.id]
    );
    if (!user) {
      return res.status(404).json({ success: false, message: 'Pengguna tidak ditemukan' });
    }
    return res.json({ success: true, data: user });
  } catch (err) {
    return next(err);
  }
});

app.put('/api/auth/profile', authenticate, async (req, res, next) => {
  try {
    const nama = sanitizeStr(req.body.nama, 150);
    const no_hp = sanitizeStr(req.body.no_hp, 30);
    const instansi = sanitizeStr(req.body.instansi, 150);
    const jabatan = sanitizeStr(req.body.jabatan, 120);
    const newPassword = req.body.password ? String(req.body.password) : null;

    if (!nama) {
      return res.status(400).json({ success: false, message: 'Nama lengkap wajib diisi' });
    }

    if (newPassword) {
      if (newPassword.length < 6) {
        return res.status(400).json({ success: false, message: 'Kata sandi baru minimal 6 karakter' });
      }
      const hash = await bcrypt.hash(newPassword, 10);
      await pool.query(
        `UPDATE users SET nama = ?, no_hp = ?, instansi = ?, jabatan = ?, password_hash = ? WHERE id = ?`,
        [nama, no_hp, instansi, jabatan, hash, req.user.id]
      );
    } else {
      await pool.query(
        `UPDATE users SET nama = ?, no_hp = ?, instansi = ?, jabatan = ? WHERE id = ?`,
        [nama, no_hp, instansi, jabatan, req.user.id]
      );
    }

    const [[updated]] = await pool.query(
      `SELECT id, nama, nip_nik, email, role, instansi, jabatan, no_hp, status, avatar FROM users WHERE id = ?`,
      [req.user.id]
    );
    return res.json({ success: true, message: 'Profil berhasil diperbarui', data: updated });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// 3. USERS MANAGEMENT (WALI PAS, MITRA, PETUGAS, PIMPINAN)
// ============================================================================
app.get('/api/users', authenticate, async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const search = sanitizeStr(req.query.search, 120);
    const role = sanitizeStr(req.query.role, 30);
    const rolesCsv = sanitizeStr(req.query.roles, 120);
    const status = sanitizeStr(req.query.status, 20);
    const { startDate, endDate } = req.query;

    const where = [];
    const params = [];

    if (search) {
      where.push(`(u.nama LIKE ? OR u.email LIKE ? OR u.nip_nik LIKE ? OR u.instansi LIKE ?)`);
      const q = `%${search}%`;
      params.push(q, q, q, q);
    }
    if (role) {
      where.push(`u.role = ?`);
      params.push(role);
    } else if (rolesCsv) {
      const validRoles = rolesCsv
        .split(',')
        .map((r) => r.trim())
        .filter((r) => ['admin', 'wali_pas', 'mitra', 'kasubsi', 'kasi_binadik', 'kalapas'].includes(r));
      if (validRoles.length) {
        where.push(`u.role IN (${validRoles.map(() => '?').join(',')})`);
        params.push(...validRoles);
      }
    }
    if (status) {
      where.push(`u.status = ?`);
      params.push(status);
    }
    appendDateRange(where, params, 'u.created_at', startDate, endDate);

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const orderSql = buildSort(
      req.query,
      { nama: 'u.nama', email: 'u.email', role: 'u.role', status: 'u.status', created_at: 'u.created_at' },
      'u.created_at DESC'
    );

    const [[countRow]] = await pool.query(`SELECT COUNT(*) AS total FROM users u ${whereSql}`, params);
    const [rows] = await pool.query(
      `SELECT u.id, u.nama, u.nip_nik, u.email, u.role, u.instansi, u.jabatan, u.no_hp, u.status, u.created_at,
        (SELECT COUNT(*) FROM wbp w WHERE w.wali_pas_id = u.id) AS total_wbp_binaan,
        (SELECT COUNT(*) FROM assessments a WHERE a.asesor_id = u.id) AS total_penilaian
       FROM users u
       ${whereSql}
       ORDER BY ${orderSql}
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    return paginatedResponse(res, rows, countRow.total, page, limit);
  } catch (err) {
    return next(err);
  }
});

app.get('/api/users/:id', authenticate, async (req, res, next) => {
  try {
    const [[row]] = await pool.query(
      `SELECT id, nama, nip_nik, email, role, instansi, jabatan, no_hp, status, created_at FROM users WHERE id = ?`,
      [req.params.id]
    );
    if (!row) return res.status(404).json({ success: false, message: 'Pengguna tidak ditemukan' });
    return res.json({ success: true, data: row });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/users', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    const nama = sanitizeStr(req.body.nama, 150);
    const nip_nik = sanitizeStr(req.body.nip_nik, 50);
    const email = sanitizeStr(req.body.email, 150)?.toLowerCase();
    const password = String(req.body.password || 'sipasti123');
    const role = ['admin', 'wali_pas', 'mitra', 'kasubsi', 'kasi_binadik', 'kalapas'].includes(req.body.role)
      ? req.body.role
      : 'wali_pas';
    const instansi = sanitizeStr(req.body.instansi, 150) || 'Lapas Kelas IIB Ciamis';
    const jabatan = sanitizeStr(req.body.jabatan, 120);
    const no_hp = sanitizeStr(req.body.no_hp, 30);
    const status = ['aktif', 'pending', 'nonaktif'].includes(req.body.status) ? req.body.status : 'aktif';

    if (!nama || !email) {
      return res.status(400).json({ success: false, message: 'Nama dan email wajib diisi' });
    }
    if (password.length < 6) {
      return res.status(400).json({ success: false, message: 'Kata sandi minimal 6 karakter' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const [result] = await pool.query(
      `INSERT INTO users (nama, nip_nik, email, password_hash, role, instansi, jabatan, no_hp, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [nama, nip_nik, email, passwordHash, role, instansi, jabatan, no_hp, status]
    );

    const [[created]] = await pool.query(
      `SELECT id, nama, nip_nik, email, role, instansi, jabatan, no_hp, status, created_at FROM users WHERE id = ?`,
      [result.insertId]
    );
    return res.status(201).json({ success: true, message: 'Data pengguna berhasil ditambahkan', data: created });
  } catch (err) {
    return next(err);
  }
});

app.put('/api/users/:id', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const nama = sanitizeStr(req.body.nama, 150);
    const nip_nik = sanitizeStr(req.body.nip_nik, 50);
    const email = sanitizeStr(req.body.email, 150)?.toLowerCase();
    const role = ['admin', 'wali_pas', 'mitra', 'kasubsi', 'kasi_binadik', 'kalapas'].includes(req.body.role)
      ? req.body.role
      : 'wali_pas';
    const instansi = sanitizeStr(req.body.instansi, 150);
    const jabatan = sanitizeStr(req.body.jabatan, 120);
    const no_hp = sanitizeStr(req.body.no_hp, 30);
    const status = ['aktif', 'pending', 'nonaktif'].includes(req.body.status) ? req.body.status : 'aktif';
    const password = req.body.password ? String(req.body.password) : null;

    if (!nama || !email) {
      return res.status(400).json({ success: false, message: 'Nama dan email wajib diisi' });
    }

    if (password) {
      const hash = await bcrypt.hash(password, 10);
      await pool.query(
        `UPDATE users SET nama=?, nip_nik=?, email=?, password_hash=?, role=?, instansi=?, jabatan=?, no_hp=?, status=? WHERE id=?`,
        [nama, nip_nik, email, hash, role, instansi, jabatan, no_hp, status, id]
      );
    } else {
      await pool.query(
        `UPDATE users SET nama=?, nip_nik=?, email=?, role=?, instansi=?, jabatan=?, no_hp=?, status=? WHERE id=?`,
        [nama, nip_nik, email, role, instansi, jabatan, no_hp, status, id]
      );
    }

    const [[updated]] = await pool.query(
      `SELECT id, nama, nip_nik, email, role, instansi, jabatan, no_hp, status, created_at FROM users WHERE id = ?`,
      [id]
    );
    return res.json({ success: true, message: 'Data pengguna berhasil diperbarui', data: updated });
  } catch (err) {
    return next(err);
  }
});

app.delete('/api/users/:id', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (id === req.user.id) {
      return res.status(400).json({ success: false, message: 'Tidak dapat menghapus akun sendiri' });
    }
    await pool.query(`DELETE FROM users WHERE id = ?`, [id]);
    return res.json({ success: true, message: 'Pengguna berhasil dihapus' });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// 4. MITRA REGISTRATIONS MANAGEMENT
// ============================================================================
app.get('/api/mitra', authenticate, async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const search = sanitizeStr(req.query.search, 120);
    const status = sanitizeStr(req.query.status, 20);
    const { startDate, endDate } = req.query;

    const where = [];
    const params = [];
    if (search) {
      where.push(`(m.nama_lengkap LIKE ? OR m.lembaga_instansi LIKE ? OR m.bidang_keahlian LIKE ? OR m.email LIKE ?)`);
      const q = `%${search}%`;
      params.push(q, q, q, q);
    }
    if (status) {
      where.push(`m.status = ?`);
      params.push(status);
    }
    appendDateRange(where, params, 'm.created_at', startDate, endDate);

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const orderSql = buildSort(
      req.query,
      { nama_lengkap: 'm.nama_lengkap', lembaga_instansi: 'm.lembaga_instansi', status: 'm.status', created_at: 'm.created_at' },
      'm.created_at DESC'
    );

    const [[countRow]] = await pool.query(`SELECT COUNT(*) AS total FROM mitra_registrations m ${whereSql}`, params);
    const [rows] = await pool.query(
      `SELECT m.*, u.status AS user_status, u.role AS user_role
       FROM mitra_registrations m
       LEFT JOIN users u ON u.id = m.user_id
       ${whereSql}
       ORDER BY ${orderSql}
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    const formattedRows = rows.map((r) => {
      let peran = r.peran_asesor;
      if (!peran) {
        if (r.bidang_keahlian && r.bidang_keahlian.includes('[Peran:')) {
          const m = r.bidang_keahlian.match(/\[Peran:\s*([^\]]+)\]/);
          if (m) peran = m[1].trim();
        } else if (r.catatan_admin && r.catatan_admin.includes('[Peran:')) {
          const m = r.catatan_admin.match(/\[Peran:\s*([^\]]+)\]/);
          if (m) peran = m[1].trim();
        } else if (r.user_role === 'wali_pas') {
          peran = 'Wali PAS Pembina';
        } else {
          peran = 'Mitra Pembina Spiritual';
        }
      }
      const isWaliPas = String(peran).toLowerCase().includes('wali pas') || r.user_role === 'wali_pas';
      return {
        ...r,
        peran_asesor: peran,
        role: r.user_role || (isWaliPas ? 'wali_pas' : 'mitra'),
      };
    });

    return paginatedResponse(res, formattedRows, countRow.total, page, limit);
  } catch (err) {
    return next(err);
  }
});

app.post('/api/mitra', authenticate, authorize('admin', 'mitra'), async (req, res, next) => {
  try {
    const nama_lengkap = sanitizeStr(req.body.nama_lengkap, 150);
    const lembaga_instansi = sanitizeStr(req.body.lembaga_instansi, 160);
    const peran_asesor = sanitizeStr(req.body.peran_asesor, 100) || 'Mitra Pembina Spiritual';
    const bidang_keahlian = sanitizeStr(req.body.bidang_keahlian, 150);
    const email = sanitizeStr(req.body.email, 150)?.toLowerCase();
    const no_hp = sanitizeStr(req.body.no_hp, 30);
    const alamat = sanitizeStr(req.body.alamat, 500);
    const status = req.user.role === 'admin' && ['pending', 'disetujui', 'ditolak'].includes(req.body.status)
      ? req.body.status
      : 'pending';
    const catatan_admin = sanitizeStr(req.body.catatan_admin, 500);

    const isWaliPas = (req.body.role === 'wali_pas') || peran_asesor.toLowerCase().includes('wali pas');
    const targetRole = req.body.role ? sanitizeStr(req.body.role, 30) : (isWaliPas ? 'wali_pas' : 'mitra');
    const targetJabatan = targetRole === 'wali_pas' ? 'Wali PAS Pembina' : (bidang_keahlian || 'Mitra Pembina Spiritual');

    if (!nama_lengkap || !lembaga_instansi || !bidang_keahlian || !email || !no_hp) {
      return res.status(400).json({ success: false, message: 'Semua field wajib mitra harus diisi' });
    }

    let userId = null;
    if (status === 'disetujui') {
      const [[existingUser]] = await pool.query(`SELECT id FROM users WHERE email = ?`, [email]);
      if (existingUser) {
        userId = existingUser.id;
        await pool.query(
          `UPDATE users SET nama=?, role=?, instansi=?, jabatan=?, no_hp=?, status='aktif' WHERE id=?`,
          [nama_lengkap, targetRole, lembaga_instansi, targetJabatan, no_hp, userId]
        );
      } else {
        const hash = await bcrypt.hash(String(req.body.password || 'sipasti123'), 10);
        const [uRes] = await pool.query(
          `INSERT INTO users (nama, email, password_hash, role, instansi, jabatan, no_hp, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'aktif')`,
          [nama_lengkap, email, hash, targetRole, lembaga_instansi, targetJabatan, no_hp]
        );
        userId = uRes.insertId;
      }
    }

    let result;
    try {
      const [resInsert] = await pool.query(
        `INSERT INTO mitra_registrations (user_id, nama_lengkap, lembaga_instansi, peran_asesor, bidang_keahlian, email, no_hp, alamat, status, catatan_admin)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [userId, nama_lengkap, lembaga_instansi, peran_asesor, bidang_keahlian, email, no_hp, alamat, status, catatan_admin]
      );
      result = resInsert;
    } catch (_insErr) {
      const bkWithPeran = bidang_keahlian ? `[Peran: ${peran_asesor}] ${bidang_keahlian}` : `[Peran: ${peran_asesor}]`;
      const [resInsert] = await pool.query(
        `INSERT INTO mitra_registrations (user_id, nama_lengkap, lembaga_instansi, bidang_keahlian, email, no_hp, alamat, status, catatan_admin)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [userId, nama_lengkap, lembaga_instansi, bkWithPeran, email, no_hp, alamat, status, catatan_admin]
      );
      result = resInsert;
    }

    const [[created]] = await pool.query(`SELECT * FROM mitra_registrations WHERE id = ?`, [result.insertId]);
    return res.status(201).json({ success: true, message: 'Data registrasi berhasil disimpan', data: created });
  } catch (err) {
    return next(err);
  }
});

app.put('/api/mitra/:id', authenticate, authorize('admin', 'mitra'), async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const [[existing]] = await pool.query(`SELECT * FROM mitra_registrations WHERE id = ?`, [id]);
    if (!existing) return res.status(404).json({ success: false, message: 'Data mitra tidak ditemukan' });

    const nama_lengkap = sanitizeStr(req.body.nama_lengkap, 150) || existing.nama_lengkap;
    const lembaga_instansi = sanitizeStr(req.body.lembaga_instansi, 160) || existing.lembaga_instansi;
    const peran_asesor = sanitizeStr(req.body.peran_asesor, 100) || existing.peran_asesor || 'Mitra Pembina Spiritual';
    const bidang_keahlian = sanitizeStr(req.body.bidang_keahlian, 150) || existing.bidang_keahlian;
    const email = sanitizeStr(req.body.email, 150)?.toLowerCase() || existing.email;
    const no_hp = sanitizeStr(req.body.no_hp, 30) || existing.no_hp;
    const alamat = sanitizeStr(req.body.alamat, 500);
    const status = req.user.role === 'admin' && ['pending', 'disetujui', 'ditolak'].includes(req.body.status)
      ? req.body.status
      : existing.status;
    const catatan_admin = sanitizeStr(req.body.catatan_admin, 500);

    const isWaliPas = (req.body.role === 'wali_pas') ||
      (peran_asesor && String(peran_asesor).toLowerCase().includes('wali pas')) ||
      (existing.bidang_keahlian && existing.bidang_keahlian.toLowerCase().includes('wali pas')) ||
      (existing.catatan_admin && existing.catatan_admin.toLowerCase().includes('wali pas'));

    const targetRole = req.body.role ? sanitizeStr(req.body.role, 30) : (isWaliPas ? 'wali_pas' : 'mitra');
    const targetJabatan = targetRole === 'wali_pas' ? 'Wali PAS Pembina' : (bidang_keahlian || 'Mitra Pembina Spiritual');

    let userId = existing.user_id;
    if (status === 'disetujui') {
      if (userId) {
        await pool.query(
          `UPDATE users SET nama=?, role=?, instansi=?, jabatan=?, no_hp=?, status='aktif' WHERE id=?`,
          [nama_lengkap, targetRole, lembaga_instansi, targetJabatan, no_hp, userId]
        );
      } else {
        const [[existingUser]] = await pool.query(`SELECT id FROM users WHERE email = ?`, [email]);
        if (existingUser) {
          userId = existingUser.id;
          await pool.query(
            `UPDATE users SET nama=?, role=?, instansi=?, jabatan=?, no_hp=?, status='aktif' WHERE id=?`,
            [nama_lengkap, targetRole, lembaga_instansi, targetJabatan, no_hp, userId]
          );
        } else {
          const hash = await bcrypt.hash('sipasti123', 10);
          const [uRes] = await pool.query(
            `INSERT INTO users (nama, email, password_hash, role, instansi, jabatan, no_hp, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'aktif')`,
            [nama_lengkap, email, hash, targetRole, lembaga_instansi, targetJabatan, no_hp]
          );
          userId = uRes.insertId;
        }
      }
    } else if (status === 'ditolak' && userId) {
      await pool.query(`UPDATE users SET status = 'nonaktif' WHERE id = ?`, [userId]);
    }

    try {
      await pool.query(
        `UPDATE mitra_registrations
         SET user_id=?, nama_lengkap=?, lembaga_instansi=?, peran_asesor=?, bidang_keahlian=?, email=?, no_hp=?, alamat=?, status=?, catatan_admin=?
         WHERE id=?`,
        [userId, nama_lengkap, lembaga_instansi, peran_asesor, bidang_keahlian, email, no_hp, alamat, status, catatan_admin, id]
      );
    } catch (_uErr) {
      await pool.query(
        `UPDATE mitra_registrations
         SET user_id=?, nama_lengkap=?, lembaga_instansi=?, bidang_keahlian=?, email=?, no_hp=?, alamat=?, status=?, catatan_admin=?
         WHERE id=?`,
        [userId, nama_lengkap, lembaga_instansi, bidang_keahlian, email, no_hp, alamat, status, catatan_admin, id]
      );
    }

    const [[updated]] = await pool.query(`SELECT * FROM mitra_registrations WHERE id = ?`, [id]);
    return res.json({
      success: true,
      message: `Data pendaftaran berhasil diperbarui (Role akun: ${targetRole === 'wali_pas' ? 'Wali PAS' : 'Mitra Keagamaan'})`,
      data: { ...updated, role: targetRole, peran_asesor },
    });
  } catch (err) {
    return next(err);
  }
});

app.delete('/api/mitra/:id', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    await pool.query(`DELETE FROM mitra_registrations WHERE id = ?`, [req.params.id]);
    return res.json({ success: true, message: 'Data registrasi mitra berhasil dihapus' });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// 5. WBP MANAGEMENT (DATA SDP + FACE ID ENROLLMENT)
// ============================================================================
app.get('/api/wbp', authenticate, async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const search = sanitizeStr(req.query.search, 120);
    const status = sanitizeStr(req.query.status, 20);
    const wali_pas_id = parseInt(req.query.wali_pas_id, 10) || null;
    const { startDate, endDate } = req.query;

    const where = [];
    const params = [];

    if (search) {
      where.push(`(w.nama LIKE ? OR w.no_registrasi LIKE ? OR w.nik LIKE ? OR w.blok_kamar LIKE ?)`);
      const q = `%${search}%`;
      params.push(q, q, q, q);
    }
    if (status) {
      where.push(`w.status = ?`);
      params.push(status);
    }
    if (wali_pas_id) {
      where.push(`w.wali_pas_id = ?`);
      params.push(wali_pas_id);
    }
    appendDateRange(where, params, 'w.created_at', startDate, endDate);

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const orderSql = buildSort(
      req.query,
      {
        nama: 'w.nama',
        no_registrasi: 'w.no_registrasi',
        blok_kamar: 'w.blok_kamar',
        tanggal_masuk: 'w.tanggal_masuk',
        status: 'w.status',
        created_at: 'w.created_at',
      },
      'w.nama ASC'
    );

    const [[countRow]] = await pool.query(`SELECT COUNT(*) AS total FROM wbp w ${whereSql}`, params);
    const [rows] = await pool.query(
      `SELECT w.id, w.no_registrasi, w.nama, w.nik, w.tempat_lahir, w.tanggal_lahir, w.agama,
        w.blok_kamar, w.perkara, w.lama_pidana, w.tanggal_masuk, w.ekspirasi, w.wali_pas_id,
        w.foto_wajah, (w.face_descriptor IS NOT NULL) AS has_face_id, w.status, w.created_at,
        u.nama AS wali_pas_nama,
        (SELECT COUNT(*) FROM assessments a WHERE a.wbp_id = w.id) AS total_penilaian,
        (SELECT ROUND(AVG(a.nilai_karakter), 2) FROM assessments a WHERE a.wbp_id = w.id AND a.nilai_karakter IS NOT NULL) AS rata_karakter,
        (SELECT COUNT(*) FROM attendances att WHERE att.wbp_id = w.id) AS total_absensi
       FROM wbp w
       LEFT JOIN users u ON u.id = w.wali_pas_id
       ${whereSql}
       ORDER BY ${orderSql}
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    return paginatedResponse(res, rows, countRow.total, page, limit);
  } catch (err) {
    return next(err);
  }
});

app.get('/api/wbp/:id', authenticate, async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const { startDate, endDate, triwulan, bulan } = req.query;
    const mNum = resolveBulanNumber(bulan);

    const [[wbpRow]] = await pool.query(
      `SELECT w.*, u.nama AS wali_pas_nama, u.nip_nik AS wali_pas_nip, u.no_hp AS wali_pas_hp
       FROM wbp w
       LEFT JOIN users u ON u.id = w.wali_pas_id
       WHERE w.id = ?`,
      [id]
    );
    if (!wbpRow) {
      return res.status(404).json({ success: false, message: 'Data WBP tidak ditemukan' });
    }

    const assessWhere = ['a.wbp_id = ?'];
    const assessParams = [id];
    if (startDate || endDate) {
      appendDateRange(assessWhere, assessParams, 'a.tanggal', startDate, endDate);
    } else if (triwulan) {
      const twMeta = resolveTriwulanMeta(triwulan);
      assessWhere.push(`MONTH(a.tanggal) IN (${twMeta.months.join(', ')})`);
    }
    if (mNum) {
      assessWhere.push('MONTH(a.tanggal) = ?');
      assessParams.push(mNum);
    }

    const attWhere = ['att.wbp_id = ?'];
    const attParams = [id];
    if (startDate || endDate) {
      appendDateRange(attWhere, attParams, 'att.tanggal_absen', startDate, endDate);
    } else if (triwulan) {
      const twMeta = resolveTriwulanMeta(triwulan);
      attWhere.push(`MONTH(att.tanggal_absen) IN (${twMeta.months.join(', ')})`);
    }
    if (mNum) {
      attWhere.push('MONTH(att.tanggal_absen) = ?');
      attParams.push(mNum);
    }

    const [programs] = await pool.query(`SELECT * FROM programs WHERE status = 'aktif' ORDER BY bobot DESC`);
    const [assessments] = await pool.query(
      `SELECT a.*, p.nama_program, p.bobot, p.target_bulanan, u.nama AS asesor_nama, u.role AS asesor_role
       FROM assessments a
       JOIN programs p ON p.id = a.program_id
       JOIN users u ON u.id = a.asesor_id
       WHERE ${assessWhere.join(' AND ')}
       ORDER BY a.tanggal DESC`,
      assessParams
    );
    const [attendances] = await pool.query(
      `SELECT att.*, p.nama_program
       FROM attendances att
       JOIN programs p ON p.id = att.program_id
       WHERE ${attWhere.join(' AND ')}
       ORDER BY att.tanggal_absen DESC`,
      attParams
    );

    const monthFactor = (startDate || endDate)
      ? computePeriodMonthFactor(startDate, endDate)
      : (req.query.bulan && !String(req.query.bulan).toLowerCase().includes('semua') ? 1 : req.query.triwulan ? 3 : 1);
    const evalResult = evaluateSppnPpks(assessments, { programs, monthFactor });

    const buildProgramBreakdown = (subset) =>
      programs.map((prog) => {
        const pLogs = subset.filter((a) => a.program_id === prog.id);
        const yaCount = pLogs.filter((a) => a.pelaksanaan === 'Ya').length;
        const tidakCount = pLogs.filter((a) => a.pelaksanaan === 'Tidak').length;
        const karakterVals = pLogs.map((a) => Number(a.nilai_karakter)).filter((v) => v >= 1 && v <= 5);
        const avgKarakter = karakterVals.length
          ? Number((karakterVals.reduce((s, v) => s + v, 0) / karakterVals.length).toFixed(2))
          : 0;
        const avgSkor = pLogs.length
          ? Number((pLogs.reduce((s, a) => s + Number(a.skor_akhir || 0), 0) / pLogs.length).toFixed(2))
          : 0;
        const scaledTarget = Math.max(1, Math.round(Number(prog.target_bulanan || 1) * monthFactor));
        const capaianPersen = Number(Math.min(100, (yaCount / scaledTarget) * 100).toFixed(1));
        return {
          program_id: prog.id,
          kode_program: prog.kode_program,
          nama_program: prog.nama_program,
          kategori: prog.kategori,
          bobot: Number(prog.bobot),
          target_periode: scaledTarget,
          jumlah_ya: yaCount,
          jumlah_tidak: tidakCount,
          total_log: pLogs.length,
          capaian_persen: capaianPersen,
          rata_karakter: avgKarakter,
          rata_skor: avgSkor,
        };
      });

    const sppnAssessments = assessments.filter((a) => a.jenis_penilaian === 'SPPN');
    const ppksAssessments = assessments.filter((a) => a.jenis_penilaian === 'PPKS');
    const sppnProgramSummary = buildProgramBreakdown(sppnAssessments);
    const ppksProgramSummary = buildProgramBreakdown(ppksAssessments);

    return res.json({
      success: true,
      data: {
        ...wbpRow,
        face_descriptor: wbpRow.face_descriptor ? JSON.parse(wbpRow.face_descriptor) : null,
        has_face_id: Boolean(wbpRow.face_descriptor),
        ringkasan: {
          sppn: evalResult.sppn,
          ppks: evalResult.ppks,
          rekomendasi: evalResult.rekomendasi,
          sppn_avg: evalResult.sppn.avgSkor,
          sppn_count: evalResult.sppn.count,
          ppks_avg: evalResult.ppks.avgSkor,
          ppks_count: evalResult.ppks.count,
          total_penilaian: assessments.length,
          total_ya: assessments.filter((a) => a.pelaksanaan === 'Ya').length,
          total_absensi: attendances.length,
          total_face_verified: attendances.filter((a) => a.face_verified === 1).length,
        },
        sppn_program_summary: sppnProgramSummary,
        ppks_program_summary: ppksProgramSummary,
        sppn_assessments: sppnAssessments,
        ppks_assessments: ppksAssessments,
        assessments,
        attendances,
      },
    });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/wbp', authenticate, authorize('admin', 'wali_pas'), uploadWbp.single('foto_wajah'), async (req, res, next) => {
  try {
    const no_registrasi = sanitizeStr(req.body.no_registrasi, 60);
    const nama = sanitizeStr(req.body.nama, 160);
    if (!no_registrasi || !nama) {
      return res.status(400).json({ success: false, message: 'Nomor registrasi dan Nama WBP wajib diisi' });
    }

    const nik = sanitizeStr(req.body.nik, 30);
    const tempat_lahir = sanitizeStr(req.body.tempat_lahir, 100);
    const tanggal_lahir = sanitizeStr(req.body.tanggal_lahir, 20) || null;
    const agama = sanitizeStr(req.body.agama, 40) || 'Islam';
    const blok_kamar = sanitizeStr(req.body.blok_kamar, 60);
    const perkara = sanitizeStr(req.body.perkara, 120);
    const lama_pidana = sanitizeStr(req.body.lama_pidana, 60);
    const tanggal_masuk = sanitizeStr(req.body.tanggal_masuk, 20) || null;
    const ekspirasi = sanitizeStr(req.body.ekspirasi, 20) || null;
    const wali_pas_id = parseInt(req.body.wali_pas_id, 10) || null;
    const status = ['aktif', 'bebas', 'pindah'].includes(req.body.status) ? req.body.status : 'aktif';
    const foto_wajah = req.file ? `/uploads/wbp/${req.file.filename}` : null;
    const face_descriptor = req.body.face_descriptor ? String(req.body.face_descriptor) : null;

    const [result] = await pool.query(
      `INSERT INTO wbp (no_registrasi, nama, nik, tempat_lahir, tanggal_lahir, agama, blok_kamar, perkara, lama_pidana, tanggal_masuk, ekspirasi, wali_pas_id, foto_wajah, face_descriptor, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [no_registrasi, nama, nik, tempat_lahir, tanggal_lahir, agama, blok_kamar, perkara, lama_pidana, tanggal_masuk, ekspirasi, wali_pas_id, foto_wajah, face_descriptor, status]
    );

    const [[created]] = await pool.query(`SELECT * FROM wbp WHERE id = ?`, [result.insertId]);
    return res.status(201).json({ success: true, message: 'Data WBP berhasil ditambahkan', data: created });
  } catch (err) {
    return next(err);
  }
});

app.put('/api/wbp/:id', authenticate, authorize('admin', 'wali_pas'), uploadWbp.single('foto_wajah'), async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const [[existing]] = await pool.query(`SELECT * FROM wbp WHERE id = ?`, [id]);
    if (!existing) return res.status(404).json({ success: false, message: 'Data WBP tidak ditemukan' });

    const no_registrasi = sanitizeStr(req.body.no_registrasi, 60) || existing.no_registrasi;
    const nama = sanitizeStr(req.body.nama, 160) || existing.nama;
    const nik = sanitizeStr(req.body.nik, 30);
    const tempat_lahir = sanitizeStr(req.body.tempat_lahir, 100);
    const tanggal_lahir = sanitizeStr(req.body.tanggal_lahir, 20) || null;
    const agama = sanitizeStr(req.body.agama, 40) || existing.agama;
    const blok_kamar = sanitizeStr(req.body.blok_kamar, 60);
    const perkara = sanitizeStr(req.body.perkara, 120);
    const lama_pidana = sanitizeStr(req.body.lama_pidana, 60);
    const tanggal_masuk = sanitizeStr(req.body.tanggal_masuk, 20) || null;
    const ekspirasi = sanitizeStr(req.body.ekspirasi, 20) || null;
    const wali_pas_id = req.body.wali_pas_id ? parseInt(req.body.wali_pas_id, 10) : null;
    const status = ['aktif', 'bebas', 'pindah'].includes(req.body.status) ? req.body.status : existing.status;
    const foto_wajah = req.file ? `/uploads/wbp/${req.file.filename}` : existing.foto_wajah;
    const face_descriptor = req.body.face_descriptor ? String(req.body.face_descriptor) : existing.face_descriptor;

    await pool.query(
      `UPDATE wbp
       SET no_registrasi=?, nama=?, nik=?, tempat_lahir=?, tanggal_lahir=?, agama=?, blok_kamar=?, perkara=?,
           lama_pidana=?, tanggal_masuk=?, ekspirasi=?, wali_pas_id=?, foto_wajah=?, face_descriptor=?, status=?
       WHERE id=?`,
      [no_registrasi, nama, nik, tempat_lahir, tanggal_lahir, agama, blok_kamar, perkara, lama_pidana, tanggal_masuk, ekspirasi, wali_pas_id, foto_wajah, face_descriptor, status, id]
    );

    const [[updated]] = await pool.query(`SELECT * FROM wbp WHERE id = ?`, [id]);
    return res.json({ success: true, message: 'Data WBP berhasil diperbarui', data: updated });
  } catch (err) {
    return next(err);
  }
});

// Dedicated Face ID Enrollment for WBP
app.post('/api/wbp/:id/enroll-face', authenticate, authorize('admin', 'wali_pas'), uploadWbp.single('foto_wajah'), async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const [[existing]] = await pool.query(`SELECT id, nama FROM wbp WHERE id = ?`, [id]);
    if (!existing) return res.status(404).json({ success: false, message: 'Data WBP tidak ditemukan' });

    if (!req.file || !req.body.face_descriptor) {
      return res.status(400).json({ success: false, message: 'Foto wajah dan data biometrik Face ID wajib dikirim' });
    }

    const fotoPath = `/uploads/wbp/${req.file.filename}`;
    await pool.query(
      `UPDATE wbp SET foto_wajah = ?, face_descriptor = ? WHERE id = ?`,
      [fotoPath, String(req.body.face_descriptor), id]
    );

    return res.json({
      success: true,
      message: `Data Face ID untuk ${existing.nama} berhasil didaftarkan`,
      data: { id, foto_wajah: fotoPath, has_face_id: true },
    });
  } catch (err) {
    return next(err);
  }
});

app.delete('/api/wbp/:id', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    await pool.query(`DELETE FROM wbp WHERE id = ?`, [req.params.id]);
    return res.json({ success: true, message: 'Data WBP berhasil dihapus' });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// 6. PROGRAMS MANAGEMENT (BOBOT & TARGET)
// ============================================================================
app.get('/api/programs', authenticate, async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const search = sanitizeStr(req.query.search, 120);
    const kategori = sanitizeStr(req.query.kategori, 20);
    const status = sanitizeStr(req.query.status, 20);
    const { startDate, endDate } = req.query;

    const where = [];
    const params = [];
    if (search) {
      where.push(`(p.nama_program LIKE ? OR p.kode_program LIKE ? OR p.deskripsi LIKE ? OR p.lokasi LIKE ?)`);
      const q = `%${search}%`;
      params.push(q, q, q, q);
    }
    if (kategori) {
      where.push(`p.kategori = ?`);
      params.push(kategori);
    }
    if (status) {
      where.push(`p.status = ?`);
      params.push(status);
    }
    appendDateRange(where, params, 'p.created_at', startDate, endDate);

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const orderSql = buildSort(
      req.query,
      { nama_program: 'p.nama_program', bobot: 'p.bobot', target_bulanan: 'p.target_bulanan', created_at: 'p.created_at' },
      'p.bobot DESC, p.nama_program ASC'
    );

    const [[countRow]] = await pool.query(`SELECT COUNT(*) AS total FROM programs p ${whereSql}`, params);
    const [rows] = await pool.query(
      `SELECT p.*,
        (SELECT COUNT(*) FROM assessments a WHERE a.program_id = p.id) AS total_penilaian,
        (SELECT SUM(CASE WHEN a.pelaksanaan = 'Ya' THEN 1 ELSE 0 END) FROM assessments a WHERE a.program_id = p.id) AS total_ya,
        (SELECT ROUND(AVG(a.nilai_karakter), 2) FROM assessments a WHERE a.program_id = p.id AND a.nilai_karakter IS NOT NULL) AS rata_karakter
       FROM programs p
       ${whereSql}
       ORDER BY ${orderSql}
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    const [[bobotRow]] = await pool.query(
      `SELECT ROUND(COALESCE(SUM(bobot), 0), 2) AS total_bobot FROM programs WHERE status = 'aktif'`
    );

    return res.json({
      success: true,
      data: rows,
      total_bobot_aktif: Number(bobotRow.total_bobot || 0),
      pagination: {
        page,
        limit,
        total: countRow.total,
        totalPages: Math.ceil(countRow.total / limit),
      },
    });
  } catch (err) {
    return next(err);
  }
});

app.get('/api/programs/:id', authenticate, async (req, res, next) => {
  try {
    const [[row]] = await pool.query(`SELECT * FROM programs WHERE id = ?`, [req.params.id]);
    if (!row) return res.status(404).json({ success: false, message: 'Program tidak ditemukan' });
    return res.json({ success: true, data: row });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/programs', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    const kode_program = sanitizeStr(req.body.kode_program, 30);
    const nama_program = sanitizeStr(req.body.nama_program, 150);
    if (!kode_program || !nama_program) {
      return res.status(400).json({ success: false, message: 'Kode program dan Nama program wajib diisi' });
    }
    const kategori = ['SPPN', 'PPKS'].includes(req.body.kategori) ? req.body.kategori : 'SPPN';
    const deskripsi = sanitizeStr(req.body.deskripsi, 1000);
    const bobot = Math.min(100, Math.max(0, Number(req.body.bobot || 0)));
    const target_bulanan = Math.max(1, parseInt(req.body.target_bulanan, 10) || 10);
    const jadwal = sanitizeStr(req.body.jadwal, 120);
    const lokasi = sanitizeStr(req.body.lokasi, 120) || 'Lapas Kelas IIB Ciamis';
    const status = ['aktif', 'nonaktif'].includes(req.body.status) ? req.body.status : 'aktif';

    const [result] = await pool.query(
      `INSERT INTO programs (kode_program, nama_program, kategori, deskripsi, bobot, target_bulanan, jadwal, lokasi, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [kode_program, nama_program, kategori, deskripsi, bobot, target_bulanan, jadwal, lokasi, status]
    );

    const [[created]] = await pool.query(`SELECT * FROM programs WHERE id = ?`, [result.insertId]);
    return res.status(201).json({ success: true, message: 'Program pembinaan berhasil ditambahkan', data: created });
  } catch (err) {
    return next(err);
  }
});

app.put('/api/programs/:id', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const kode_program = sanitizeStr(req.body.kode_program, 30);
    const nama_program = sanitizeStr(req.body.nama_program, 150);
    if (!kode_program || !nama_program) {
      return res.status(400).json({ success: false, message: 'Kode program dan Nama program wajib diisi' });
    }
    const kategori = ['SPPN', 'PPKS'].includes(req.body.kategori) ? req.body.kategori : 'SPPN';
    const deskripsi = sanitizeStr(req.body.deskripsi, 1000);
    const bobot = Math.min(100, Math.max(0, Number(req.body.bobot || 0)));
    const target_bulanan = Math.max(1, parseInt(req.body.target_bulanan, 10) || 10);
    const jadwal = sanitizeStr(req.body.jadwal, 120);
    const lokasi = sanitizeStr(req.body.lokasi, 120) || 'Lapas Kelas IIB Ciamis';
    const status = ['aktif', 'nonaktif'].includes(req.body.status) ? req.body.status : 'aktif';

    await pool.query(
      `UPDATE programs SET kode_program=?, nama_program=?, kategori=?, deskripsi=?, bobot=?, target_bulanan=?, jadwal=?, lokasi=?, status=? WHERE id=?`,
      [kode_program, nama_program, kategori, deskripsi, bobot, target_bulanan, jadwal, lokasi, status, id]
    );

    const [[updated]] = await pool.query(`SELECT * FROM programs WHERE id = ?`, [id]);
    return res.json({ success: true, message: 'Program pembinaan berhasil diperbarui', data: updated });
  } catch (err) {
    return next(err);
  }
});

app.delete('/api/programs/:id', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    await pool.query(`DELETE FROM programs WHERE id = ?`, [req.params.id]);
    return res.json({ success: true, message: 'Program pembinaan berhasil dihapus' });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// 7. ASSESSMENTS (TABEL SENTRAL SI PASTI — NILAI SPPN & PPKS)
// ============================================================================
app.get('/api/assessments', authenticate, async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const search = sanitizeStr(req.query.search, 120);
    const wbp_id = parseInt(req.query.wbp_id, 10) || null;
    const asesor_id = parseInt(req.query.asesor_id, 10) || null;
    const program_id = parseInt(req.query.program_id, 10) || null;
    const jenis_penilaian = sanitizeStr(req.query.jenis_penilaian, 10);
    const pelaksanaan = sanitizeStr(req.query.pelaksanaan, 10);
    const verifikasi_kasubsi = sanitizeStr(req.query.verifikasi_kasubsi, 20);
    const { startDate, endDate } = req.query;

    const where = [];
    const params = [];

    if (search) {
      where.push(`(w.nama LIKE ? OR w.no_registrasi LIKE ? OR u.nama LIKE ? OR p.nama_program LIKE ? OR a.keterangan LIKE ?)`);
      const q = `%${search}%`;
      params.push(q, q, q, q, q);
    }
    if (wbp_id) {
      where.push(`a.wbp_id = ?`);
      params.push(wbp_id);
    }
    if (asesor_id) {
      where.push(`a.asesor_id = ?`);
      params.push(asesor_id);
    }
    if (program_id) {
      where.push(`a.program_id = ?`);
      params.push(program_id);
    }
    if (['SPPN', 'PPKS'].includes(jenis_penilaian)) {
      where.push(`a.jenis_penilaian = ?`);
      params.push(jenis_penilaian);
    }
    if (['Ya', 'Tidak'].includes(pelaksanaan)) {
      where.push(`a.pelaksanaan = ?`);
      params.push(pelaksanaan);
    }
    if (['menunggu', 'terverifikasi', 'revisi'].includes(verifikasi_kasubsi)) {
      where.push(`a.verifikasi_kasubsi = ?`);
      params.push(verifikasi_kasubsi);
    }
    appendDateRange(where, params, 'a.tanggal', startDate, endDate);

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const orderSql = buildSort(
      req.query,
      {
        tanggal: 'a.tanggal',
        wbp_nama: 'w.nama',
        program_nama: 'p.nama_program',
        nilai_karakter: 'a.nilai_karakter',
        skor_akhir: 'a.skor_akhir',
        jenis_penilaian: 'a.jenis_penilaian',
      },
      'a.tanggal DESC, a.id DESC'
    );

    const [[countRow]] = await pool.query(
      `SELECT COUNT(*) AS total
       FROM assessments a
       JOIN wbp w ON w.id = a.wbp_id
       JOIN users u ON u.id = a.asesor_id
       JOIN programs p ON p.id = a.program_id
       ${whereSql}`,
      params
    );

    const [rows] = await pool.query(
      `SELECT a.*,
        w.nama AS wbp_nama, w.no_registrasi AS wbp_no_registrasi, w.blok_kamar AS wbp_blok_kamar,
        u.nama AS asesor_nama, u.role AS asesor_role, u.instansi AS asesor_instansi,
        p.nama_program, p.kode_program, p.bobot AS program_bobot,
        v.nama AS verifier_nama
       FROM assessments a
       JOIN wbp w ON w.id = a.wbp_id
       JOIN users u ON u.id = a.asesor_id
       JOIN programs p ON p.id = a.program_id
       LEFT JOIN users v ON v.id = a.verified_by
       ${whereSql}
       ORDER BY ${orderSql}
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    return paginatedResponse(res, rows, countRow.total, page, limit);
  } catch (err) {
    return next(err);
  }
});

app.post('/api/assessments', authenticate, authorize('admin', 'wali_pas', 'mitra'), uploadBukti.single('bukti_foto'), async (req, res, next) => {
  try {
    const wbp_id = parseInt(req.body.wbp_id, 10);
    const program_id = parseInt(req.body.program_id, 10);
    const asesor_id = (['admin', 'wali_pas'].includes(req.user.role) && req.body.asesor_id)
      ? parseInt(req.body.asesor_id, 10)
      : req.user.id;

    if (!wbp_id || !program_id) {
      return res.status(400).json({ success: false, message: 'Warga Binaan dan Program wajib dipilih' });
    }

    let jenis_penilaian = req.body.jenis_penilaian;
    if (!jenis_penilaian || !['SPPN', 'PPKS'].includes(jenis_penilaian)) {
      const [[pRow]] = await pool.query(`SELECT kategori FROM programs WHERE id = ?`, [program_id]);
      jenis_penilaian = pRow?.kategori === 'PPKS' ? 'PPKS' : 'SPPN';
    }

    const pelaksanaan = ['Ya', 'Tidak'].includes(req.body.pelaksanaan) ? req.body.pelaksanaan : 'Ya';
    const tanggal = sanitizeStr(req.body.tanggal, 30) || new Date().toISOString().slice(0, 19).replace('T', ' ');

    const toScore = (val) => {
      if (pelaksanaan === 'Tidak') return null;
      const n = parseInt(val, 10);
      return Number.isFinite(n) && n >= 1 && n <= 5 ? n : null;
    };

    const nilai_karakter = toScore(req.body.nilai_karakter);
    const aspek_ibadah = toScore(req.body.aspek_ibadah) ?? nilai_karakter;
    const aspek_kedisiplinan = toScore(req.body.aspek_kedisiplinan) ?? nilai_karakter;
    const aspek_akhlak = toScore(req.body.aspek_akhlak) ?? nilai_karakter;
    const aspek_partisipasi = toScore(req.body.aspek_partisipasi) ?? nilai_karakter;

    if (pelaksanaan === 'Ya' && !nilai_karakter) {
      return res.status(400).json({ success: false, message: 'Nilai Karakter (1-5) wajib diisi jika kegiatan terlaksana' });
    }

    const skor_akhir = computeAssessmentScore({
      pelaksanaan,
      nilai_karakter,
      aspek_ibadah,
      aspek_kedisiplinan,
      aspek_akhlak,
      aspek_partisipasi,
    });
    const keterangan = sanitizeStr(req.body.keterangan, 1000);
    const bukti_foto = req.file ? `/uploads/bukti/${req.file.filename}` : null;

    const [result] = await pool.query(
      `INSERT INTO assessments
        (tanggal, wbp_id, asesor_id, program_id, jenis_penilaian, pelaksanaan, nilai_karakter, aspek_ibadah, aspek_kedisiplinan, aspek_akhlak, aspek_partisipasi, skor_akhir, keterangan, bukti_foto, verifikasi_kasubsi)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'menunggu')`,
      [tanggal, wbp_id, asesor_id, program_id, jenis_penilaian, pelaksanaan, nilai_karakter, aspek_ibadah, aspek_kedisiplinan, aspek_akhlak, aspek_partisipasi, skor_akhir, keterangan, bukti_foto]
    );

    const [[created]] = await pool.query(
      `SELECT a.*, w.nama AS wbp_nama, p.nama_program, u.nama AS asesor_nama
       FROM assessments a
       JOIN wbp w ON w.id = a.wbp_id
       JOIN programs p ON p.id = a.program_id
       JOIN users u ON u.id = a.asesor_id
       WHERE a.id = ?`,
      [result.insertId]
    );

    return res.status(201).json({
      success: true,
      message: `Penilaian ${jenis_penilaian} berhasil dicatat`,
      data: created,
    });
  } catch (err) {
    return next(err);
  }
});

app.put('/api/assessments/:id', authenticate, authorize('admin', 'wali_pas', 'mitra'), uploadBukti.single('bukti_foto'), async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const [[existing]] = await pool.query(`SELECT * FROM assessments WHERE id = ?`, [id]);
    if (!existing) return res.status(404).json({ success: false, message: 'Data penilaian tidak ditemukan' });

    if (req.user.role !== 'admin' && existing.asesor_id !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Anda hanya dapat mengubah penilaian yang Anda input' });
    }

    const wbp_id = parseInt(req.body.wbp_id, 10) || existing.wbp_id;
    const program_id = parseInt(req.body.program_id, 10) || existing.program_id;
    const jenis_penilaian = ['SPPN', 'PPKS'].includes(req.body.jenis_penilaian) ? req.body.jenis_penilaian : existing.jenis_penilaian;
    const pelaksanaan = ['Ya', 'Tidak'].includes(req.body.pelaksanaan) ? req.body.pelaksanaan : existing.pelaksanaan;
    const tanggal = sanitizeStr(req.body.tanggal, 30) || existing.tanggal;

    const toScore = (val, fallback) => {
      if (pelaksanaan === 'Tidak') return null;
      const n = parseInt(val, 10);
      return Number.isFinite(n) && n >= 1 && n <= 5 ? n : fallback;
    };

    const nilai_karakter = toScore(req.body.nilai_karakter, existing.nilai_karakter);
    const aspek_ibadah = toScore(req.body.aspek_ibadah, existing.aspek_ibadah ?? nilai_karakter);
    const aspek_kedisiplinan = toScore(req.body.aspek_kedisiplinan, existing.aspek_kedisiplinan ?? nilai_karakter);
    const aspek_akhlak = toScore(req.body.aspek_akhlak, existing.aspek_akhlak ?? nilai_karakter);
    const aspek_partisipasi = toScore(req.body.aspek_partisipasi, existing.aspek_partisipasi ?? nilai_karakter);
    const skor_akhir = computeAssessmentScore({
      pelaksanaan,
      nilai_karakter,
      aspek_ibadah,
      aspek_kedisiplinan,
      aspek_akhlak,
      aspek_partisipasi,
    });
    const keterangan = sanitizeStr(req.body.keterangan, 1000);
    const bukti_foto = req.file ? `/uploads/bukti/${req.file.filename}` : existing.bukti_foto;

    await pool.query(
      `UPDATE assessments
       SET tanggal=?, wbp_id=?, program_id=?, jenis_penilaian=?, pelaksanaan=?, nilai_karakter=?,
           aspek_ibadah=?, aspek_kedisiplinan=?, aspek_akhlak=?, aspek_partisipasi=?, skor_akhir=?, keterangan=?, bukti_foto=?
       WHERE id=?`,
      [tanggal, wbp_id, program_id, jenis_penilaian, pelaksanaan, nilai_karakter, aspek_ibadah, aspek_kedisiplinan, aspek_akhlak, aspek_partisipasi, skor_akhir, keterangan, bukti_foto, id]
    );

    const [[updated]] = await pool.query(`SELECT * FROM assessments WHERE id = ?`, [id]);
    return res.json({ success: true, message: 'Data penilaian berhasil diperbarui', data: updated });
  } catch (err) {
    return next(err);
  }
});

// Kasubsi Reg & Bimkemas verification endpoint
app.patch('/api/assessments/:id/verify', authenticate, authorize('admin', 'kasubsi', 'kasi_binadik'), async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const status = ['menunggu', 'terverifikasi', 'revisi'].includes(req.body.verifikasi_kasubsi)
      ? req.body.verifikasi_kasubsi
      : null;
    if (!status) {
      return res.status(400).json({ success: false, message: 'Status verifikasi tidak valid' });
    }
    const catatan = sanitizeStr(req.body.catatan_verifikasi, 500);

    await pool.query(
      `UPDATE assessments SET verifikasi_kasubsi=?, catatan_verifikasi=?, verified_by=?, verified_at=NOW() WHERE id=?`,
      [status, catatan, req.user.id, id]
    );

    return res.json({ success: true, message: `Status respon penilaian diperbarui menjadi ${status}` });
  } catch (err) {
    return next(err);
  }
});

app.delete('/api/assessments/:id', authenticate, authorize('admin', 'wali_pas', 'mitra'), async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const [[existing]] = await pool.query(`SELECT asesor_id FROM assessments WHERE id = ?`, [id]);
    if (!existing) return res.status(404).json({ success: false, message: 'Data penilaian tidak ditemukan' });
    if (req.user.role !== 'admin' && existing.asesor_id !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Tidak diizinkan menghapus penilaian milik asesor lain' });
    }
    await pool.query(`DELETE FROM assessments WHERE id = ?`, [id]);
    return res.json({ success: true, message: 'Data penilaian berhasil dihapus' });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// 8. ATTENDANCES (ABSENSI WBP FACE ID & SELFIE)
// ============================================================================
app.get('/api/attendances', authenticate, async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const search = sanitizeStr(req.query.search, 120);
    const wbp_id = parseInt(req.query.wbp_id, 10) || null;
    const program_id = parseInt(req.query.program_id, 10) || null;
    const status_kehadiran = sanitizeStr(req.query.status_kehadiran, 20);
    const face_verified = req.query.face_verified;
    const { startDate, endDate } = req.query;

    const where = [];
    const params = [];

    if (search) {
      where.push(`(w.nama LIKE ? OR w.no_registrasi LIKE ? OR p.nama_program LIKE ? OR att.lokasi LIKE ?)`);
      const q = `%${search}%`;
      params.push(q, q, q, q);
    }
    if (wbp_id) {
      where.push(`att.wbp_id = ?`);
      params.push(wbp_id);
    }
    if (program_id) {
      where.push(`att.program_id = ?`);
      params.push(program_id);
    }
    if (['Hadir', 'Terlambat', 'Izin', 'Sakit'].includes(status_kehadiran)) {
      where.push(`att.status_kehadiran = ?`);
      params.push(status_kehadiran);
    }
    if (face_verified === '1' || face_verified === '0') {
      where.push(`att.face_verified = ?`);
      params.push(Number(face_verified));
    }
    appendDateRange(where, params, 'att.tanggal_absen', startDate, endDate);

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const orderSql = buildSort(
      req.query,
      {
        tanggal_absen: 'att.tanggal_absen',
        wbp_nama: 'w.nama',
        face_match_score: 'att.face_match_score',
        status_kehadiran: 'att.status_kehadiran',
      },
      'att.tanggal_absen DESC'
    );

    const [[countRow]] = await pool.query(
      `SELECT COUNT(*) AS total
       FROM attendances att
       JOIN wbp w ON w.id = att.wbp_id
       JOIN programs p ON p.id = att.program_id
       ${whereSql}`,
      params
    );

    const [rows] = await pool.query(
      `SELECT att.*, w.nama AS wbp_nama, w.no_registrasi AS wbp_no_registrasi, w.blok_kamar, w.foto_wajah AS wbp_foto_referensi,
        p.nama_program, u.nama AS recorder_nama
       FROM attendances att
       JOIN wbp w ON w.id = att.wbp_id
       JOIN programs p ON p.id = att.program_id
       LEFT JOIN users u ON u.id = att.recorded_by
       ${whereSql}
       ORDER BY ${orderSql}
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    return paginatedResponse(res, rows, countRow.total, page, limit);
  } catch (err) {
    return next(err);
  }
});

app.post('/api/attendances', authenticate, uploadAbsensi.single('foto_selfie'), async (req, res, next) => {
  try {
    const wbp_id = parseInt(req.body.wbp_id, 10);
    const program_id = parseInt(req.body.program_id, 10);
    if (!wbp_id || !program_id) {
      return res.status(400).json({ success: false, message: 'Warga Binaan dan Program wajib dipilih' });
    }

    const foto_selfie = req.file ? `/uploads/absensi/${req.file.filename}` : null;
    const face_match_score = Math.min(100, Math.max(0, Number(req.body.face_match_score || 0)));
    const face_verified = req.body.face_verified === 'true' || req.body.face_verified === '1' || req.body.face_verified === true ? 1 : 0;
    const status_kehadiran = ['Hadir', 'Terlambat', 'Izin', 'Sakit'].includes(req.body.status_kehadiran)
      ? req.body.status_kehadiran
      : 'Hadir';
    const metode = req.file ? 'face_id_selfie' : (req.body.metode === 'manual' ? 'manual' : 'face_id_selfie');
    const lokasi = sanitizeStr(req.body.lokasi, 150) || 'Masjid At-Taubah Lapas Kelas IIB Ciamis';
    const catatan = sanitizeStr(req.body.catatan, 500);

    const [result] = await pool.query(
      `INSERT INTO attendances (wbp_id, program_id, tanggal_absen, foto_selfie, face_match_score, face_verified, status_kehadiran, metode, lokasi, catatan, recorded_by)
       VALUES (?, ?, NOW(), ?, ?, ?, ?, ?, ?, ?, ?)`,
      [wbp_id, program_id, foto_selfie, face_match_score, face_verified, status_kehadiran, metode, lokasi, catatan, req.user.id]
    );

    const [[created]] = await pool.query(
      `SELECT att.*, w.nama AS wbp_nama, p.nama_program
       FROM attendances att
       JOIN wbp w ON w.id = att.wbp_id
       JOIN programs p ON p.id = att.program_id
       WHERE att.id = ?`,
      [result.insertId]
    );

    return res.status(201).json({ success: true, message: 'Absensi berhasil disimpan', data: created });
  } catch (err) {
    return next(err);
  }
});

app.delete('/api/attendances/:id', authenticate, authorize('admin', 'wali_pas', 'kasubsi'), async (req, res, next) => {
  try {
    await pool.query(`DELETE FROM attendances WHERE id = ?`, [req.params.id]);
    return res.json({ success: true, message: 'Data absensi berhasil dihapus' });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// 9. DASHBOARDS & ANALYTICS (4 DASBOR ARSITEKTUR SI PASTI)
// ============================================================================

// 9A. DASBOR UMUM (PEMISAHAN SPPN & PPKS + TREN PERIODIK + DISTRIBUSI REKOMENDASI)
app.get('/api/dashboard/umum', authenticate, async (req, res, next) => {
  try {
    const {
      startDate,
      endDate,
      program_id,
      jenis_penilaian,
      triwulan,
      bulan,
      tipe_asesor,
      kualifikasi_akhir,
      trend,
      period = 'bulanan',
    } = req.query;

    const curMeta = resolveTriwulanMeta(triwulan);
    const prevMeta = curMeta.prevKey ? resolveTriwulanMeta(curMeta.prevKey) : null;
    const mNum = resolveBulanNumber(bulan);

    const buildAssessFilter = (metaObj, monthNumOverride = mNum) => {
      const w = [];
      const p = [];
      if (startDate || endDate) {
        appendDateRange(w, p, 'a.tanggal', startDate, endDate);
      } else if (metaObj) {
        w.push(`MONTH(a.tanggal) IN (${metaObj.months.join(', ')})`);
      }
      if (monthNumOverride) {
        w.push('MONTH(a.tanggal) = ?');
        p.push(monthNumOverride);
      }
      if (program_id) {
        w.push('a.program_id = ?');
        p.push(parseInt(program_id, 10));
      }
      if (['SPPN', 'PPKS'].includes(jenis_penilaian)) {
        w.push('a.jenis_penilaian = ?');
        p.push(jenis_penilaian);
      }
      if (tipe_asesor && ['wali_pas', 'mitra'].includes(String(tipe_asesor).toLowerCase())) {
        w.push('u_as.role = ?');
        p.push(String(tipe_asesor).toLowerCase());
      }
      return {
        where: w,
        params: p,
        sql: w.length ? `WHERE ${w.join(' AND ')}` : '',
      };
    };

    const curFilter = buildAssessFilter(triwulan || (!startDate && !endDate) ? curMeta : null, mNum);

    const attWhere = [];
    const attParams = [];
    if (startDate || endDate) {
      appendDateRange(attWhere, attParams, 'att.tanggal_absen', startDate, endDate);
    } else if (curMeta) {
      attWhere.push(`MONTH(att.tanggal_absen) IN (${curMeta.months.join(', ')})`);
    }
    if (mNum) {
      attWhere.push('MONTH(att.tanggal_absen) = ?');
      attParams.push(mNum);
    }
    if (program_id) {
      attWhere.push('att.program_id = ?');
      attParams.push(parseInt(program_id, 10));
    }
    const attWhereSql = attWhere.length ? `WHERE ${attWhere.join(' AND ')}` : '';

    const [[kpi]] = await pool.query(
      `SELECT
        COUNT(*) AS total_penilaian,
        SUM(CASE WHEN a.pelaksanaan = 'Ya' THEN 1 ELSE 0 END) AS total_ya,
        SUM(CASE WHEN a.pelaksanaan = 'Tidak' THEN 1 ELSE 0 END) AS total_tidak,
        SUM(CASE WHEN a.jenis_penilaian = 'SPPN' THEN 1 ELSE 0 END) AS total_sppn,
        SUM(CASE WHEN a.jenis_penilaian = 'PPKS' THEN 1 ELSE 0 END) AS total_ppks,
        ROUND(AVG(CASE WHEN a.jenis_penilaian = 'SPPN' THEN a.skor_akhir END), 2) AS rata_sppn,
        ROUND(AVG(CASE WHEN a.jenis_penilaian = 'PPKS' THEN a.skor_akhir END), 2) AS rata_ppks,
        ROUND(AVG(CASE WHEN a.jenis_penilaian = 'SPPN' AND a.nilai_karakter IS NOT NULL THEN a.nilai_karakter END), 2) AS karakter_sppn,
        ROUND(AVG(CASE WHEN a.jenis_penilaian = 'PPKS' AND a.nilai_karakter IS NOT NULL THEN a.nilai_karakter END), 2) AS karakter_ppks,
        SUM(CASE WHEN a.verifikasi_kasubsi = 'menunggu' THEN 1 ELSE 0 END) AS menunggu_verifikasi
       FROM assessments a
       LEFT JOIN users u_as ON u_as.id = a.asesor_id
       ${curFilter.sql}`,
      curFilter.params
    );

    const [[wbpKpi]] = await pool.query(
      `SELECT COUNT(*) AS total_wbp,
        SUM(CASE WHEN status = 'aktif' THEN 1 ELSE 0 END) AS wbp_aktif,
        SUM(CASE WHEN face_descriptor IS NOT NULL THEN 1 ELSE 0 END) AS wbp_enrolled_face
       FROM wbp`
    );

    const [[asesorCounts]] = await pool.query(
      `SELECT
        SUM(CASE WHEN role = 'wali_pas' AND status = 'aktif' THEN 1 ELSE 0 END) AS walipas_aktif,
        SUM(CASE WHEN role = 'mitra' AND status = 'aktif' THEN 1 ELSE 0 END) AS mitra_aktif
       FROM users`
    );

    const [[attKpi]] = await pool.query(
      `SELECT COUNT(*) AS total_absensi,
        SUM(CASE WHEN att.face_verified = 1 THEN 1 ELSE 0 END) AS face_verified_count
       FROM attendances att ${attWhereSql}`,
      attParams
    );

    const grouping = getPeriodGrouping(period);
    const [periodTrend] = await pool.query(
      `SELECT ${grouping.keyExpr} AS period_key,
        ${grouping.labelExpr} AS period_label,
        COUNT(*) AS total,
        SUM(CASE WHEN a.pelaksanaan = 'Ya' THEN 1 ELSE 0 END) AS terlaksana,
        SUM(CASE WHEN a.jenis_penilaian = 'SPPN' THEN 1 ELSE 0 END) AS sppn,
        SUM(CASE WHEN a.jenis_penilaian = 'PPKS' THEN 1 ELSE 0 END) AS ppks,
        ROUND(AVG(CASE WHEN a.jenis_penilaian = 'SPPN' THEN a.skor_akhir END), 2) AS rata_sppn,
        ROUND(AVG(CASE WHEN a.jenis_penilaian = 'PPKS' THEN a.skor_akhir END), 2) AS rata_ppks
       FROM assessments a
       LEFT JOIN users u_as ON u_as.id = a.asesor_id
       ${curFilter.sql}
       GROUP BY period_key, period_label
       ORDER BY period_key ASC`,
      curFilter.params
    );

    const progJoinConds = [];
    const progParams = [];
    if (startDate || endDate) {
      appendDateRange(progJoinConds, progParams, 'a.tanggal', startDate, endDate);
    } else if (curMeta) {
      progJoinConds.push(`MONTH(a.tanggal) IN (${curMeta.months.join(', ')})`);
    }
    if (mNum) {
      progJoinConds.push('MONTH(a.tanggal) = ?');
      progParams.push(mNum);
    }
    if (['SPPN', 'PPKS'].includes(jenis_penilaian)) {
      progJoinConds.push('a.jenis_penilaian = ?');
      progParams.push(jenis_penilaian);
    }
    if (tipe_asesor && ['wali_pas', 'mitra'].includes(String(tipe_asesor).toLowerCase())) {
      progJoinConds.push('a.asesor_id IN (SELECT id FROM users WHERE role = ?)');
      progParams.push(String(tipe_asesor).toLowerCase());
    }
    const progWhereClause = program_id ? 'AND p.id = ?' : '';
    if (program_id) progParams.push(parseInt(program_id, 10));

    const [programBreakdown] = await pool.query(
      `SELECT p.id, p.nama_program, p.bobot, p.target_bulanan, p.kategori,
        COUNT(a.id) AS total_log,
        SUM(CASE WHEN a.jenis_penilaian = 'SPPN' AND a.pelaksanaan = 'Ya' THEN 1 ELSE 0 END) AS sppn_ya,
        SUM(CASE WHEN a.jenis_penilaian = 'PPKS' AND a.pelaksanaan = 'Ya' THEN 1 ELSE 0 END) AS ppks_ya,
        SUM(CASE WHEN a.pelaksanaan = 'Ya' THEN 1 ELSE 0 END) AS jumlah_ya,
        ROUND(AVG(CASE WHEN a.jenis_penilaian = 'SPPN' THEN a.skor_akhir END), 2) AS rata_sppn,
        ROUND(AVG(CASE WHEN a.jenis_penilaian = 'PPKS' THEN a.skor_akhir END), 2) AS rata_ppks
       FROM programs p
       LEFT JOIN assessments a ON a.program_id = p.id ${progJoinConds.length ? `AND ${progJoinConds.join(' AND ')}` : ''}
       WHERE p.status = 'aktif' ${progWhereClause}
       GROUP BY p.id
       ORDER BY p.bobot DESC`,
      progParams
    );

    const [allActivePrograms] = await pool.query(
      `SELECT id, nama_program, bobot, target_bulanan, kategori
       FROM programs WHERE status = 'aktif' ORDER BY bobot DESC`
    );
    const monthFactor = (startDate || endDate)
      ? computePeriodMonthFactor(startDate, endDate)
      : (mNum ? 1 : 3);
    const evalOpts = {
      programs: allActivePrograms,
      monthFactor,
      programId: program_id ? parseInt(program_id, 10) : null,
    };
    const prevEvalOpts = {
      programs: allActivePrograms,
      monthFactor: 3,
      programId: program_id ? parseInt(program_id, 10) : null,
    };

    const [activeWbpList] = await pool.query(
      `SELECT w.id, w.no_registrasi, w.nama, w.blok_kamar, w.foto_wajah, u.nama AS wali_pas_nama
       FROM wbp w
       LEFT JOIN users u ON u.id = w.wali_pas_id
       WHERE w.status = 'aktif'`
    );
    const [allAssessPeriod] = await pool.query(
      `SELECT a.wbp_id, a.program_id, a.jenis_penilaian, a.pelaksanaan, a.nilai_karakter, a.skor_akhir, a.tanggal
       FROM assessments a
       LEFT JOIN users u_as ON u_as.id = a.asesor_id
       ${curFilter.sql}`,
      curFilter.params
    );

    // Fetch previous triwulan assessments for real comparison & trend metrics
    let prevAssessPeriod = [];
    if (prevMeta && !startDate && !endDate) {
      const prevFilter = buildAssessFilter(prevMeta, null);
      const [prevRows] = await pool.query(
        `SELECT a.wbp_id, a.program_id, a.jenis_penilaian, a.pelaksanaan, a.nilai_karakter, a.skor_akhir, a.tanggal
         FROM assessments a
         LEFT JOIN users u_as ON u_as.id = a.asesor_id
         ${prevFilter.sql}`,
        prevFilter.params
      );
      prevAssessPeriod = prevRows;
    }

    const activeWbpIds = activeWbpList.map((w) => w.id);
    const prevSummary = prevAssessPeriod.length
      ? summarizePeriodAssessments(prevAssessPeriod, activeWbpIds, prevEvalOpts)
      : null;

    // Group assessments by WBP id for current & previous periods
    const curByWbp = new Map();
    for (const a of allAssessPeriod) {
      if (!curByWbp.has(a.wbp_id)) curByWbp.set(a.wbp_id, []);
      curByWbp.get(a.wbp_id).push(a);
    }
    const prevByWbp = new Map();
    for (const a of prevAssessPeriod) {
      if (!prevByWbp.has(a.wbp_id)) prevByWbp.set(a.wbp_id, []);
      prevByWbp.get(a.wbp_id).push(a);
    }

    const evaluatedWbp = activeWbpList.map((w) => {
      const wLogs = curByWbp.get(w.id) || [];
      const ev = evaluateSppnPpks(wLogs, evalOpts);
      const prevLogs = prevByWbp.get(w.id) || [];
      const prevEv = prevLogs.length ? evaluateSppnPpks(prevLogs, prevEvalOpts) : null;

      const sppnNow = ev.sppn.avgSkor;
      const ppksNow = ev.ppks.nilaiPpks;
      const sppnLast = prevEv ? prevEv.sppn.avgSkor : 0;
      const ppksLast = prevEv ? prevEv.ppks.nilaiPpks : 0;

      const sppnTrendPct = sppnLast > 0
        ? Number((((sppnNow - sppnLast) / sppnLast) * 100).toFixed(1))
        : (sppnNow > 0 && prevLogs.length > 0 ? 100.0 : 0);
      const ppksTrendPct = ppksLast > 0
        ? Number((((ppksNow - ppksLast) / ppksLast) * 100).toFixed(1))
        : (ppksNow > 0 && prevLogs.length > 0 ? 100.0 : 0);

      let statusTren = 'Stabil';
      if (prevLogs.length > 0) {
        if (sppnTrendPct < -1.5) statusTren = 'Menurun';
        else if (sppnTrendPct > 1.5) statusTren = 'Meningkat';
      }

      return {
        ...w,
        assessed_count: wLogs.length,
        sppn_skor: sppnNow,
        sppn_count: ev.sppn.count,
        sppn_status: ev.sppn.status,
        ppks_skor: ppksNow,
        ppks_count: ev.ppks.count,
        ppks_status: ev.ppks.status,
        kualifikasi_akhir: ev.kualifikasiAkhir,
        rekomendasi: ev.rekomendasi,
        sppn_lalu: sppnLast,
        ppks_lalu: ppksLast,
        sppn_trend_pct: sppnTrendPct,
        ppks_trend_pct: ppksTrendPct,
        status_tren: statusTren,
      };
    });

    // Apply kualifikasi_akhir and trend filters if requested
    let filteredWbp = evaluatedWbp;
    if (kualifikasi_akhir !== undefined && ['0', '1', '2'].includes(String(kualifikasi_akhir))) {
      filteredWbp = filteredWbp.filter((w) => String(w.kualifikasi_akhir) === String(kualifikasi_akhir));
    }
    if (trend && ['meningkat', 'stabil', 'menurun'].includes(String(trend).toLowerCase())) {
      const tLower = String(trend).toLowerCase();
      filteredWbp = filteredWbp.filter((w) => w.status_tren.toLowerCase() === tLower);
    }

    const rekomendasiCount = {
      direkomendasikan: 0,
      direkomendasikan_dengan_catatan: 0,
      tidak_direkomendasikan: 0,
    };
    filteredWbp.forEach((w) => {
      rekomendasiCount[w.rekomendasi.code] += 1;
    });

    filteredWbp.sort((a, b) => (b.sppn_skor - a.sppn_skor) || (b.ppks_skor - a.ppks_skor));

    const [recentActivities] = await pool.query(
      `SELECT a.id, a.tanggal, a.jenis_penilaian, a.pelaksanaan, a.nilai_karakter, a.skor_akhir, a.keterangan, a.verifikasi_kasubsi,
        w.nama AS wbp_nama, p.nama_program, u.nama AS asesor_nama
       FROM assessments a
       JOIN wbp w ON w.id = a.wbp_id
       JOIN programs p ON p.id = a.program_id
       JOIN users u ON u.id = a.asesor_id
       LEFT JOIN users u_as ON u_as.id = a.asesor_id
       ${curFilter.sql}
       ORDER BY a.tanggal DESC
       LIMIT 8`,
      curFilter.params
    );

    const totalP = Number(kpi.total_penilaian || 0);
    const totalYa = Number(kpi.total_ya || 0);
    const totalTidak = Number(kpi.total_tidak || 0);
    const tingkatPelaksanaan = totalP > 0 ? Number(((totalYa / totalP) * 100).toFixed(1)) : 0;
    const wbpWithPpks = filteredWbp.filter((w) => Number(w.ppks_skor || 0) > 0);
    const rataSppn = totalP > 0 && filteredWbp.length > 0
      ? Number((filteredWbp.reduce((s, w) => s + Number(w.sppn_skor || 0), 0) / filteredWbp.length).toFixed(2))
      : 0;
    const rataPpks5 = totalP > 0 && wbpWithPpks.length > 0
      ? Number((wbpWithPpks.reduce((s, w) => s + Number(w.ppks_skor || 0), 0) / wbpWithPpks.length).toFixed(2))
      : 0;
    const rataPpks100 = rataPpks5 > 0 ? Number((rataPpks5 * 20).toFixed(2)) : 0;

    const section0_system = {
      wbp_aktif: Number(wbpKpi.wbp_aktif || 0),
      wbp_enrolled_face: Number(wbpKpi.wbp_enrolled_face || 0),
      total_absensi: Number(attKpi.total_absensi || 0),
      face_verified_count: Number(attKpi.face_verified_count || 0),
      menunggu_verifikasi: Number(kpi.menunggu_verifikasi || 0),
      total_wbp: Number(wbpKpi.total_wbp || 0),
    };

    const totalFilteredWbp = filteredWbp.length;
    const kual2Count = rekomendasiCount.direkomendasikan;
    const kual1Count = rekomendasiCount.direkomendasikan_dengan_catatan;
    const kual0Count = rekomendasiCount.tidak_direkomendasikan;

    const formatNumericDelta = (curVal, prevVal, suffix = '%', isRelativePct = false) => {
      if (!prevMeta) return { trend: 'Baseline', trend_status: 'stable', trend_label: 'Periode Awal' };
      if (!prevSummary || prevSummary.total_penilaian === 0) {
        return { trend: '0' + suffix, trend_status: 'stable', trend_label: `v. ${prevMeta.shortLabel}` };
      }
      let diff = 0;
      if (isRelativePct) {
        diff = prevVal > 0 ? Number((((curVal - prevVal) / prevVal) * 100).toFixed(1)) : (curVal > 0 ? 100 : 0);
      } else {
        diff = Number((curVal - prevVal).toFixed(2));
      }
      const sign = diff > 0 ? '+' : '';
      return {
        trend: `${sign}${diff}${suffix}`,
        trend_status: diff > 0 ? 'up' : diff < 0 ? 'down' : 'stable',
        trend_label: `v. ${prevMeta.shortLabel}`,
      };
    };

    const sppnTrendInfo = formatNumericDelta(rataSppn, prevSummary?.rata_sppn || 0, '%', true);
    const ppksTrendInfo = formatNumericDelta(rataPpks5, prevSummary?.rata_ppks_5 || 0, '', false);
    const rekTrendInfo = formatNumericDelta(
      kual2Count,
      prevSummary?.rekomendasiCount?.direkomendasikan || 0,
      ' WBP',
      false
    );

    // BAGIAN UTAMA (7 Scorecards Aktual dari Database)
    const bagian_utama = {
      wbp_aktif: {
        title: 'WBP Aktif',
        value: Number(wbpKpi.wbp_aktif || 0),
        unit: 'WBP',
        trend: `${Number(wbpKpi.total_wbp || 0)} total`,
        trend_status: 'stable',
        trend_label: 'terdaftar di sistem',
      },
      program_aktif: {
        title: 'Program Aktif',
        value: Number(programBreakdown.length || 0),
        unit: 'Program',
        trend: '100% bobot',
        trend_status: 'stable',
        trend_label: 'kurikulum aktif',
      },
      walipas_aktif: {
        title: 'Walipas Aktif',
        value: Number(asesorCounts.walipas_aktif || 0),
        unit: 'Orang',
        trend: 'Aktif',
        trend_status: 'stable',
        trend_label: 'petugas pembina',
      },
      mitra_aktif: {
        title: 'Mitra Aktif',
        value: Number(asesorCounts.mitra_aktif || 0),
        unit: 'Orang',
        trend: 'Aktif',
        trend_status: 'stable',
        trend_label: 'mitra keagamaan',
      },
      rata_sppn: {
        title: 'Rata-rata SPPN',
        value: rataSppn,
        unit: '/ 100',
        ...sppnTrendInfo,
      },
      rata_ppks: {
        title: 'Rata-rata PPKS',
        value: rataPpks5,
        unit: '/ 5.00',
        ...ppksTrendInfo,
      },
      total_direkomendasikan: {
        title: 'Total Direkomendasikan',
        value: kual2Count,
        unit: 'WBP',
        ...rekTrendInfo,
      },
    };

    // Real execution line chart by 10-day interval within the triwulan (H-10 .. H-90)
    const bucketLabels = ['H-10', 'H-20', 'H-30', 'H-40', 'H-50', 'H-60', 'H-70', 'H-80', 'H-90'];
    const buildIntervalBuckets = (rows, metaObj) => {
      const mStart = metaObj ? metaObj.months[0] : 1;
      const buckets = bucketLabels.map(() => ({ ya: 0, total: 0 }));
      for (const a of rows) {
        const d = new Date(a.tanggal);
        if (Number.isNaN(d.getTime())) continue;
        const m = d.getMonth() + 1;
        const day = d.getDate();
        const relMonth = ((m - mStart) + 12) % 12;
        const dayOffset = Math.max(1, Math.min(90, relMonth * 30 + day));
        const idx = Math.min(8, Math.floor((dayOffset - 1) / 10));
        buckets[idx].total += 1;
        if (a.pelaksanaan === 'Ya') buckets[idx].ya += 1;
      }
      return buckets;
    };

    const curBuckets = buildIntervalBuckets(allAssessPeriod, curMeta);
    const prevBuckets = buildIntervalBuckets(prevAssessPeriod, prevMeta || curMeta);
    const pelaksanaan_line = bucketLabels
      .map((hari, idx) => {
        const c = curBuckets[idx];
        const p = prevBuckets[idx];
        if (c.total === 0 && p.total === 0) return null;
        return {
          hari,
          tw_berjalan: c.total > 0 ? Number(((c.ya / c.total) * 100).toFixed(1)) : null,
          tw_sebelumnya: p.total > 0 ? Number(((p.ya / p.total) * 100).toFixed(1)) : null,
        };
      })
      .filter(Boolean);

    let pelaksanaanTrendLabel = 'Belum ada data';
    if (totalP > 0) {
      if (prevSummary && prevSummary.total_penilaian > 0) {
        const diff = Number((tingkatPelaksanaan - prevSummary.tingkat_pelaksanaan).toFixed(1));
        pelaksanaanTrendLabel = `Tren ${diff > 0 ? '+' : ''}${diff}%`;
      } else {
        pelaksanaanTrendLabel = `Capaian ${tingkatPelaksanaan}%`;
      }
    }

    // BAGIAN SEKUNDER (Real Percentages, Zero Fake Fallbacks)
    const bagian_sekunder = {
      sebaran_pelaksanaan: [
        {
          name: 'Melaksanakan',
          count: totalYa,
          pct: totalP > 0 ? tingkatPelaksanaan : 0,
          color: '#10b981',
        },
        {
          name: 'Tidak Melaksanakan',
          count: totalTidak,
          pct: totalP > 0 ? Number(((totalTidak / totalP) * 100).toFixed(1)) : 0,
          color: '#ef4444',
        },
      ],
      sebaran_predikat: [
        {
          name: 'Memenuhi Syarat dan Direkomendasikan',
          count: kual2Count,
          pct: totalFilteredWbp > 0 ? Number(((kual2Count / totalFilteredWbp) * 100).toFixed(1)) : 0,
          color: '#10b981',
        },
        {
          name: 'Memenuhi Syarat dengan Pertimbangan',
          count: kual1Count,
          pct: totalFilteredWbp > 0 ? Number(((kual1Count / totalFilteredWbp) * 100).toFixed(1)) : 0,
          color: '#f59e0b',
        },
        {
          name: 'Tidak Memenuhi Syarat',
          count: kual0Count,
          pct: totalFilteredWbp > 0 ? Number(((kual0Count / totalFilteredWbp) * 100).toFixed(1)) : 0,
          color: '#ef4444',
        },
      ],
      pelaksanaan_line,
      pelaksanaan_trend: pelaksanaanTrendLabel,
    };

    // BAGIAN TAMBAHAN (100% Real Data from Database)
    const assessedWbp = filteredWbp.filter((w) => w.assessed_count > 0);
    const komparasi_scatter = assessedWbp.map((w) => {
      const sppnVal = Number(w.sppn_skor || 0);
      const ppksVal = Number(w.ppks_skor || 0);
      const kual = w.kualifikasi_akhir;
      return {
        id: w.id,
        nama: w.nama,
        sppn: sppnVal,
        ppks: ppksVal,
        kualifikasi: kual,
        predikat:
          kual === 2
            ? 'Memenuhi Syarat dan Direkomendasikan'
            : kual === 1
            ? 'Memenuhi Syarat dengan Pertimbangan'
            : 'Tidak Memenuhi Syarat',
        color: kual === 2 ? '#10b981' : kual === 1 ? '#f59e0b' : '#ef4444',
      };
    });

    const monthMultiplier = monthFactor;
    const activeWbpDivisor = Math.max(1, Number(wbpKpi.wbp_aktif || activeWbpList.length || 1));
    const tantangan_program = (programBreakdown || []).map((p) => ({
      nama_program: p.nama_program.replace('Pembelajaran ', '').replace('Bimbingan ', ''),
      bobot: Number(p.bobot),
      pelaksanaan: Number((Number(p.jumlah_ya || 0) / activeWbpDivisor).toFixed(1)),
      target: Number(p.target_bulanan || 10) * monthMultiplier,
    }));

    // Real Pareto Hambatan Ketidakhadiran from assessments
    let hambatanRows = [];
    try {
      const paretoWhere = [...curFilter.where, `a.pelaksanaan = 'Tidak'`];
      const [pRows] = await pool.query(
        `SELECT COALESCE(NULLIF(TRIM(a.alasan_tidak_hadir), ''), NULLIF(TRIM(a.keterangan), ''), 'Tanpa Keterangan') AS alasan,
          COUNT(*) AS count
         FROM assessments a
         LEFT JOIN users u_as ON u_as.id = a.asesor_id
         WHERE ${paretoWhere.join(' AND ')}
         GROUP BY alasan
         ORDER BY count DESC
         LIMIT 8`,
        curFilter.params
      );
      hambatanRows = pRows;
    } catch {
      const paretoWhere = [...curFilter.where, `a.pelaksanaan = 'Tidak'`];
      const [pRows] = await pool.query(
        `SELECT COALESCE(NULLIF(TRIM(a.keterangan), ''), 'Tanpa Keterangan') AS alasan,
          COUNT(*) AS count
         FROM assessments a
         LEFT JOIN users u_as ON u_as.id = a.asesor_id
         WHERE ${paretoWhere.join(' AND ')}
         GROUP BY alasan
         ORDER BY count DESC
         LIMIT 8`,
        curFilter.params
      );
      hambatanRows = pRows;
    }

    const totalHambatan = hambatanRows.reduce((s, r) => s + Number(r.count || 0), 0);
    let runningKumulatif = 0;
    const hambatan_pareto = hambatanRows.map((r) => {
      const cnt = Number(r.count || 0);
      const pct = totalHambatan > 0 ? Number(((cnt / totalHambatan) * 100).toFixed(1)) : 0;
      runningKumulatif = Math.min(100, Number((runningKumulatif + pct).toFixed(1)));
      return {
        alasan: r.alasan,
        count: cnt,
        persentase: pct,
        kumulatif: runningKumulatif,
      };
    });

    // Real Aktivitas Wali PAS vs Mitra per week
    const [asesorWeekRows] = await pool.query(
      `SELECT YEARWEEK(a.tanggal, 3) AS yw,
        MIN(DATE(a.tanggal)) AS first_date,
        SUM(CASE WHEN u_as.role = 'wali_pas' THEN 1 ELSE 0 END) AS walipas,
        SUM(CASE WHEN u_as.role = 'mitra' THEN 1 ELSE 0 END) AS mitra
       FROM assessments a
       LEFT JOIN users u_as ON u_as.id = a.asesor_id
       ${curFilter.sql}
       GROUP BY yw
       ORDER BY yw ASC`,
      curFilter.params
    );
    const aktivitas_walipas_mitra = asesorWeekRows.map((r, idx) => ({
      periode: `Mg ${idx + 1}`,
      walipas: Number(r.walipas || 0),
      mitra: Number(r.mitra || 0),
    }));

    const tabel_ranking_predikat = komparasi_scatter
      .slice()
      .sort((a, b) => b.sppn - a.sppn || b.ppks - a.ppks)
      .slice(0, 15);

    const tabel_tren = assessedWbp
      .map((w) => ({
        id: w.id,
        nama: w.nama,
        sppn_ini: w.sppn_skor,
        sppn_lalu: w.sppn_lalu,
        sppn_trend_pct: w.sppn_trend_pct,
        ppks_ini: w.ppks_skor,
        ppks_lalu: w.ppks_lalu,
        ppks_trend_pct: w.ppks_trend_pct,
        status_tren: w.status_tren,
      }))
      .sort((a, b) => a.sppn_trend_pct - b.sppn_trend_pct);

    const bagian_tambahan = {
      komparasi_scatter,
      tantangan_program,
      hambatan_pareto,
      aktivitas_walipas_mitra,
      tabel_ranking_predikat,
      tabel_tren,
    };

    return res.json({
      success: true,
      data: {
        period: grouping.period,
        section0_system,
        section1_program: {
          triwulan_key: curMeta.key,
          triwulan_label: curMeta.label,
          total_penilaian: totalP,
          total_ya: totalYa,
          total_tidak: totalTidak,
          tingkat_pelaksanaan: tingkatPelaksanaan,
          total_sppn: Number(kpi.total_sppn || 0),
          total_ppks: Number(kpi.total_ppks || 0),
          rata_sppn: rataSppn,
          rata_ppks: rataPpks5,
        },
        bagian_utama,
        bagian_sekunder,
        bagian_tambahan,
        kpi: {
          total_wbp: Number(wbpKpi.total_wbp || 0),
          wbp_aktif: Number(wbpKpi.wbp_aktif || 0),
          wbp_enrolled_face: Number(wbpKpi.wbp_enrolled_face || 0),
          total_penilaian: totalP,
          total_ya: totalYa,
          total_tidak: totalTidak,
          tingkat_pelaksanaan: tingkatPelaksanaan,
          rata_sppn: rataSppn,
          rata_ppks: rataPpks100,
          rata_ppks_5: rataPpks5,
        },
        rekomendasi_distribution: bagian_sekunder.sebaran_predikat,
        period_trend: periodTrend,
        program_breakdown: programBreakdown,
        top_wbp: filteredWbp.slice(0, 8),
        recent_activities: recentActivities,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// 9B. DASBOR WBP (EVALUASI TERPISAH SPPN UTAMA & PPKS PENDUKUNG MONITORING)
app.get('/api/dashboard/wbp', authenticate, async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const { startDate, endDate, wbp_id, triwulan, bulan, program_id, tipe_asesor } = req.query;
    const search = sanitizeStr(req.query.search, 120);
    const wali_pas_id = req.user.role === 'wali_pas' ? req.user.id : (parseInt(req.query.wali_pas_id, 10) || null);
    const rekomendasiFilter = sanitizeStr(req.query.rekomendasi, 40);

    const wbpWhere = [];
    const wbpParams = [];
    if (search) {
      wbpWhere.push(`(w.nama LIKE ? OR w.no_registrasi LIKE ? OR w.blok_kamar LIKE ?)`);
      const q = `%${search}%`;
      wbpParams.push(q, q, q);
    }
    if (wali_pas_id) {
      wbpWhere.push(`w.wali_pas_id = ?`);
      wbpParams.push(wali_pas_id);
    }
    const wbpWhereSql = wbpWhere.length ? `WHERE ${wbpWhere.join(' AND ')}` : '';

    const curMeta = resolveTriwulanMeta(triwulan);
    const prevMeta = curMeta.prevKey ? resolveTriwulanMeta(curMeta.prevKey) : null;
    const mNum = resolveBulanNumber(bulan);
    const monthFactor = (startDate || endDate)
      ? computePeriodMonthFactor(startDate, endDate)
      : (mNum ? 1 : 3);

    const aWhere = [];
    const aParams = [];
    if (startDate || endDate) {
      appendDateRange(aWhere, aParams, 'a.tanggal', startDate, endDate);
    } else if (triwulan) {
      aWhere.push(`MONTH(a.tanggal) IN (${curMeta.months.join(', ')})`);
    }
    if (mNum) {
      aWhere.push('MONTH(a.tanggal) = ?');
      aParams.push(mNum);
    }
    if (program_id) {
      aWhere.push('a.program_id = ?');
      aParams.push(parseInt(program_id, 10));
    }
    if (tipe_asesor && ['wali_pas', 'mitra'].includes(String(tipe_asesor).toLowerCase())) {
      aWhere.push('u_as.role = ?');
      aParams.push(String(tipe_asesor).toLowerCase());
    }
    const aWhereSql = aWhere.length ? `WHERE ${aWhere.join(' AND ')}` : '';

    const attWhere = [];
    const attParams = [];
    appendDateRange(attWhere, attParams, 'att.tanggal_absen', startDate, endDate);
    const attWhereSql = attWhere.length ? `WHERE ${attWhere.join(' AND ')}` : '';

    const [activePrograms] = await pool.query(
      `SELECT id, nama_program, bobot, target_bulanan, kategori
       FROM programs WHERE status = 'aktif' ORDER BY bobot DESC`
    );
    const evalOpts = {
      programs: activePrograms,
      monthFactor,
      programId: program_id ? parseInt(program_id, 10) : null,
    };

    const [allWbp] = await pool.query(
      `SELECT w.id, w.no_registrasi, w.nama, w.blok_kamar, w.perkara, w.lama_pidana, w.tanggal_masuk, w.ekspirasi, w.status, w.foto_wajah,
        (w.face_descriptor IS NOT NULL) AS has_face_id,
        u.nama AS wali_pas_nama,
        COALESCE(
          (
            SELECT um.nama
            FROM assessments am
            JOIN users um ON um.id = am.asesor_id
            WHERE am.wbp_id = w.id AND um.role = 'mitra'
            ORDER BY am.tanggal DESC
            LIMIT 1
          ),
          'Kemenag Ciamis'
        ) AS mitra_nama
       FROM wbp w
       LEFT JOIN users u ON u.id = w.wali_pas_id
       ${wbpWhereSql}
       ORDER BY w.nama ASC`,
      wbpParams
    );

    const [assessments] = await pool.query(
      `SELECT a.wbp_id, a.program_id, p.nama_program, a.jenis_penilaian, a.pelaksanaan, a.nilai_karakter,
        a.sub_ibadah, a.sub_pemahaman, a.sub_kedisiplinan, a.sub_akhlak, a.sub_sosial,
        a.skor_akhir, a.tanggal
       FROM assessments a
       LEFT JOIN programs p ON p.id = a.program_id
       LEFT JOIN users u_as ON u_as.id = a.asesor_id
       ${aWhereSql}`,
      aParams
    );
    const [attendances] = await pool.query(
      `SELECT att.wbp_id, att.face_verified FROM attendances att ${attWhereSql}`,
      attParams
    );

    // Fetch previous triwulan assessments for real comparison on selected WBP
    let prevAssessments = [];
    if (prevMeta && !startDate && !endDate) {
      const pWhere = [`MONTH(a.tanggal) IN (${prevMeta.months.join(', ')})`];
      const pParams = [];
      if (program_id) {
        pWhere.push('a.program_id = ?');
        pParams.push(parseInt(program_id, 10));
      }
      if (tipe_asesor && ['wali_pas', 'mitra'].includes(String(tipe_asesor).toLowerCase())) {
        pWhere.push('u_as.role = ?');
        pParams.push(String(tipe_asesor).toLowerCase());
      }
      const [pRows] = await pool.query(
        `SELECT a.wbp_id, a.program_id, a.jenis_penilaian, a.pelaksanaan, a.nilai_karakter, a.skor_akhir, a.tanggal
         FROM assessments a
         LEFT JOIN users u_as ON u_as.id = a.asesor_id
         WHERE ${pWhere.join(' AND ')}`,
        pParams
      );
      prevAssessments = pRows;
    }

    let scored = allWbp.map((w) => {
      const wLogs = assessments.filter((a) => a.wbp_id === w.id);
      const wAtts = attendances.filter((att) => att.wbp_id === w.id);
      const ev = evaluateSppnPpks(wLogs, evalOpts);

      const totalLog = wLogs.length;
      const totalYa = wLogs.filter((a) => a.pelaksanaan === 'Ya').length;
      const pelaksanaanPct = totalLog > 0 ? Number(((totalYa / totalLog) * 100).toFixed(1)) : 0;

      return {
        ...w,
        total_penilaian: totalLog,
        jumlah_ya: totalYa,
        pelaksanaan_pct: pelaksanaanPct,
        sppn_count: ev.sppn.count,
        sppn_ya: ev.sppn.ya,
        sppn_karakter: ev.sppn.avgKarakter,
        sppn_skor: ev.sppn.avgSkor || 0,
        sppn_kualifikasi: ev.sppn.kualifikasi,
        sppn_kualifikasi_label: ev.sppn.kualifikasiLabel,
        sppn_memenuhi: ev.sppn.memenuhi,
        sppn_status: ev.sppn.status,
        ppks_count: ev.ppks.count,
        ppks_ya: ev.ppks.ya,
        ppks_karakter: ev.ppks.avgKarakter,
        ppks_skor: ev.ppks.nilaiPpks || 0,
        ppks_skor_100: ev.ppks.avgSkor,
        ppks_kualifikasi: ev.ppks.kualifikasi,
        ppks_kualifikasi_label: ev.ppks.kualifikasiLabel,
        ppks_memenuhi: ev.ppks.memenuhi,
        ppks_status: ev.ppks.status,
        kualifikasi_akhir: ev.kualifikasiAkhir,
        rekomendasi: ev.rekomendasi,
        total_absensi: wAtts.length,
        absensi_face_verified: wAtts.filter((a) => a.face_verified === 1).length,
      };
    });

    if (rekomendasiFilter && ['direkomendasikan', 'direkomendasikan_dengan_catatan', 'tidak_direkomendasikan'].includes(rekomendasiFilter)) {
      scored = scored.filter((item) => item.rekomendasi.code === rekomendasiFilter);
    }

    const sortBy = req.query.sortBy || 'sppn_skor';
    const sortDir = String(req.query.sortOrder || 'DESC').toUpperCase() === 'ASC' ? 1 : -1;
    scored.sort((a, b) => {
      if (sortBy === 'nama') return a.nama.localeCompare(b.nama) * sortDir;
      return ((Number(a[sortBy]) || 0) - (Number(b[sortBy]) || 0)) * sortDir;
    });

    // Single Selected WBP details
    const targetWbpId = wbp_id ? parseInt(wbp_id, 10) : scored[0]?.id;
    const currentWbp = scored.find((w) => w.id === targetWbpId) || scored[0] || {
      id: 0,
      nama: '-',
      no_registrasi: '-',
      blok_kamar: '-',
      wali_pas_nama: '-',
      mitra_nama: '-',
      sppn_skor: 0,
      ppks_skor: 0,
      kualifikasi_akhir: 0,
    };

    const targetWbpAssessments = assessments.filter((a) => Number(a.wbp_id) === Number(currentWbp.id));
    const targetWbpPrevAssessments = prevAssessments.filter((a) => Number(a.wbp_id) === Number(currentWbp.id));
    const prevEval = targetWbpPrevAssessments.length
      ? evaluateSppnPpks(targetWbpPrevAssessments, { ...evalOpts, monthFactor: 3 })
      : null;

    const sppnVal = Number(currentWbp.sppn_skor || 0);
    const ppksVal = Number(currentWbp.ppks_skor || 0);
    const kualVal = currentWbp.kualifikasi_akhir ?? (sppnVal >= 70 ? (ppksVal >= 4.0 ? 2 : 1) : 0);

    let sppnTrenText = prevMeta ? `0% vs ${prevMeta.shortLabel}` : 'Periode Awal';
    let ppksTrenText = prevMeta ? `0.00 vs ${prevMeta.shortLabel}` : 'Periode Awal';
    let kualTrenText = prevMeta ? `Belum ada pembanding ${prevMeta.shortLabel}` : 'Periode Awal';
    if (prevEval) {
      const sppnPrev = Number(prevEval.sppn.avgSkor || 0);
      const sppnDiff = sppnPrev > 0 ? Number((((sppnVal - sppnPrev) / sppnPrev) * 100).toFixed(1)) : (sppnVal > 0 ? 100 : 0);
      sppnTrenText = `${sppnDiff > 0 ? '+' : ''}${sppnDiff}% vs ${prevMeta.shortLabel}`;
      const ppksPrev = Number(prevEval.ppks.nilaiPpks || 0);
      const ppksDiff = Number((ppksVal - ppksPrev).toFixed(2));
      ppksTrenText = `${ppksDiff > 0 ? '+' : ''}${ppksDiff} vs ${prevMeta.shortLabel}`;
      kualTrenText = sppnDiff > 1.5
        ? `Meningkat (${sppnTrenText})`
        : sppnDiff < -1.5
        ? `Menurun (${sppnTrenText})`
        : `Stabil (${sppnTrenText})`;
    }

    const scoredWithPpks = scored.filter((w) => Number(w.ppks_skor || 0) > 0);

    const selected_wbp_dashboard = {
      identitas: {
        id: currentWbp.id,
        nama: currentWbp.nama,
        no_registrasi: currentWbp.no_registrasi,
        blok_kamar: currentWbp.blok_kamar,
        perkara: currentWbp.perkara || '-',
        lama_pidana: currentWbp.lama_pidana || '-',
        tgl_masuk: currentWbp.tanggal_masuk || null,
        tgl_ekspirasi: currentWbp.ekspirasi || null,
        status_aktif: currentWbp.status === 'aktif' ? 'Aktif (Santri)' : (currentWbp.status || '-'),
        foto_wajah: currentWbp.foto_wajah,
        wali_pas_nama: currentWbp.wali_pas_nama || '-',
        mitra_nama: currentWbp.mitra_nama || '-',
      },
      kualifikasi: {
        kualifikasi_akhir: kualVal,
        predikat_label: kualVal === 2 ? 'Memenuhi Syarat dan Direkomendasikan' : kualVal === 1 ? 'Memenuhi Syarat dengan Pertimbangan' : 'Tidak Memenuhi Syarat',
        deskripsi: kualVal === 2 ? 'Nilai telah memenuhi seluruh standar penilaian dan pengajuan berhak mendapatkan rekomendasi.' : kualVal === 1 ? 'Memenuhi syarat dasar penilaian dan berhak mendapatkan rekomendasi, namun dengan pertimbangan dan catatan khusus.' : 'Nilai belum memenuhi syarat dasar penilaian. Pengajuan tidak mendapatkan rekomendasi.',
        status_tren: kualTrenText,
      },
      sppn: {
        nilai: sppnVal,
        predikat: sppnVal >= 70 ? 'Baik' : 'Kurang',
        tren: sppnTrenText,
      },
      ppks: {
        nilai: ppksVal,
        predikat: ppksVal >= 4.0 ? 'Baik' : ppksVal >= 3.0 ? 'Cukup' : 'Kurang',
        tren: ppksTrenText,
      },
      sppn_threshold: {
        nilai: sppnVal,
        threshold: 70,
        pct_achieved: Number(((sppnVal / 70) * 100).toFixed(1)),
      },
      ppks_threshold: {
        nilai: ppksVal,
        threshold: 4.00,
        pct_achieved: Number(((ppksVal / 4.00) * 100).toFixed(1)),
      },
      pelaksanaan_line: (() => {
        const byMonth = {};
        for (const a of targetWbpAssessments) {
          const d = new Date(a.tanggal);
          const key = isNaN(d.getTime()) ? 'Lainnya' : d.toLocaleDateString('id-ID', { month: 'short', year: '2-digit' });
          if (!byMonth[key]) byMonth[key] = { minggu: key, ya: 0, total: 0 };
          byMonth[key].total += 1;
          if (a.pelaksanaan === 'Ya') byMonth[key].ya += 1;
        }
        const prevTotal = targetWbpPrevAssessments.length;
        const prevYa = targetWbpPrevAssessments.filter((a) => a.pelaksanaan === 'Ya').length;
        const prevRate = prevTotal > 0 ? Number(((prevYa / prevTotal) * 100).toFixed(1)) : null;
        return Object.values(byMonth).map((m) => ({
          minggu: m.minggu,
          tw_berjalan: m.total ? Number(((m.ya / m.total) * 100).toFixed(1)) : 0,
          tw_sebelumnya: prevRate,
        }));
      })(),
      distribusi_pelaksanaan: (() => {
        const total = targetWbpAssessments.length;
        const yaCount = targetWbpAssessments.filter((a) => a.pelaksanaan === 'Ya').length;
        const tidakCount = total - yaCount;
        const pctYa = total ? Number(((yaCount / total) * 100).toFixed(1)) : 0;
        const pctTidak = total ? Number(((tidakCount / total) * 100).toFixed(1)) : 0;
        return [
          { name: 'Melaksanakan', value: yaCount, pct: pctYa, color: '#10b981' },
          { name: 'Tidak Melaksanakan', value: tidakCount, pct: pctTidak, color: '#ef4444' },
        ];
      })(),
      sppn_benchmark: [
        { label: 'SPPN WBP', value: sppnVal, fill: '#10b981' },
        {
          label: 'All-WBP (Lapas)',
          value: scored.length
            ? Number((scored.reduce((s, w) => s + Number(w.sppn_skor || 0), 0) / scored.length).toFixed(1))
            : 0,
          fill: '#64748b',
        },
      ],
      ppks_benchmark: [
        { label: 'PPKS WBP', value: ppksVal, fill: '#f59e0b' },
        {
          label: 'All-WBP (Lapas)',
          value: scoredWithPpks.length
            ? Number((scoredWithPpks.reduce((s, w) => s + Number(w.ppks_skor || 0), 0) / scoredWithPpks.length).toFixed(2))
            : 0,
          fill: '#64748b',
        },
      ],
      tabel_program_pivot: (() => {
        const [m1, m2, m3] = curMeta.months;
        const progSubset = program_id
          ? activePrograms.filter((p) => Number(p.id) === parseInt(program_id, 10))
          : activePrograms;

        return progSubset.map((prog) => {
          const pLogs = targetWbpAssessments.filter((a) => Number(a.program_id) === Number(prog.id));
          let bulan1 = 0;
          let bulan2 = 0;
          let bulan3 = 0;
          let ya = 0;
          for (const a of pLogs) {
            if (a.pelaksanaan === 'Ya') {
              ya += 1;
              const d = new Date(a.tanggal);
              const mon = Number.isNaN(d.getTime()) ? 0 : d.getMonth() + 1;
              if (mon === m1) bulan1 += 1;
              else if (mon === m2) bulan2 += 1;
              else if (mon === m3) bulan3 += 1;
            }
          }
          const targetPeriode = Math.max(1, Math.round(Number(prog.target_bulanan || 1) * monthFactor));
          const capaianPct = Number(Math.min(100, (ya / targetPeriode) * 100).toFixed(1));
          return {
            program_id: prog.id,
            program: prog.nama_program,
            bobot: Number(prog.bobot || 0),
            bulan1,
            bulan2,
            bulan3,
            count: ya,
            total_log: pLogs.length,
            tidak: pLogs.length - ya,
            target: targetPeriode,
            target_bulanan: Number(prog.target_bulanan || 1),
            avg_pelaksanaan: `${capaianPct}%`,
            capaian_num: capaianPct,
          };
        });
      })(),
      tabel_ppks_pivot: (() => {
        const [m1, m2, m3] = curMeta.months;
        const progSubset = program_id
          ? activePrograms.filter((p) => Number(p.id) === parseInt(program_id, 10))
          : activePrograms;

        return progSubset.map((prog) => {
          const pLogs = targetWbpAssessments.filter((a) => Number(a.program_id) === Number(prog.id));
          const vals = { b1: [], b2: [], b3: [], all: [] };
          for (const a of pLogs) {
            if (a.pelaksanaan === 'Tidak' || a.nilai_karakter == null) continue;
            const raw = Number(a.nilai_karakter);
            if (!Number.isFinite(raw) || raw < 1 || raw > 5) continue;
            vals.all.push(raw);
            const d = new Date(a.tanggal);
            const mon = Number.isNaN(d.getTime()) ? 0 : d.getMonth() + 1;
            if (mon === m1) vals.b1.push(raw);
            else if (mon === m2) vals.b2.push(raw);
            else if (mon === m3) vals.b3.push(raw);
          }
          const avg = (arr) => (arr.length ? Number((arr.reduce((s, v) => s + v, 0) / arr.length).toFixed(2)) : 0);
          const avgAll = sppnVal === 0 ? 0 : avg(vals.all);
          return {
            program_id: prog.id,
            dimensi: prog.nama_program,
            bobot: Number(prog.bobot || 0),
            bulan1: sppnVal === 0 ? 0 : avg(vals.b1),
            bulan2: sppnVal === 0 ? 0 : avg(vals.b2),
            bulan3: sppnVal === 0 ? 0 : avg(vals.b3),
            avg_nilai: avgAll,
            status: avgAll === 0 ? '-' : avgAll >= 4.0 ? 'Baik' : avgAll >= 3.0 ? 'Cukup' : 'Kurang',
          };
        });
      })(),
    };

    const paged = scored.slice(offset, offset + limit);
    return res.json({
      success: true,
      data: paged,
      selected_wbp_dashboard,
      wbp_options: scored.map((w) => ({ value: w.id, label: `${w.nama} (${w.no_registrasi}) - ${w.blok_kamar || '-'}` })),
      pagination: {
        page,
        limit,
        total: scored.length,
        totalPages: Math.ceil(scored.length / limit) || 1,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// 9C. DASBOR PROGRAM (BOBOT, TARGET, REALISASI, KOMPARASI)
app.get('/api/dashboard/program', authenticate, async (req, res, next) => {
  try {
    const { startDate, endDate, kategori, program_id, triwulan, bulan } = req.query;
    const pWhere = [`p.status = 'aktif'`];
    const pParams = [];
    if (['SPPN', 'PPKS'].includes(kategori)) {
      pWhere.push('p.kategori = ?');
      pParams.push(kategori);
    }
    if (program_id) {
      pWhere.push('p.id = ?');
      pParams.push(parseInt(program_id, 10));
    }

    const aWhere = [];
    const aParams = [];
    appendDateRange(aWhere, aParams, 'a.tanggal', startDate, endDate);
    if (triwulan && !startDate && !endDate) {
      const twUpper = String(triwulan).toUpperCase().trim();
      if (twUpper === 'TW-I' || twUpper === 'TW-1' || twUpper === 'TW1' || twUpper === 'I' || twUpper === '1') {
        aWhere.push('MONTH(a.tanggal) IN (1, 2, 3)');
      } else if (twUpper === 'TW-II' || twUpper === 'TW-2' || twUpper === 'TW2' || twUpper === 'II' || twUpper === '2') {
        aWhere.push('MONTH(a.tanggal) IN (4, 5, 6)');
      } else if (twUpper === 'TW-III' || twUpper === 'TW-3' || twUpper === 'TW3' || twUpper === 'III' || twUpper === '3') {
        aWhere.push('MONTH(a.tanggal) IN (7, 8, 9)');
      } else if (twUpper === 'TW-IV' || twUpper === 'TW-4' || twUpper === 'TW4' || twUpper === 'IV' || twUpper === '4') {
        aWhere.push('MONTH(a.tanggal) IN (10, 11, 12)');
      }
    }
    if (bulan && !String(bulan).toLowerCase().includes('semua')) {
      const monthNames = {
        januari: 1, februari: 2, maret: 3, april: 4, mei: 5, juni: 6,
        juli: 7, agustus: 8, september: 9, oktober: 10, november: 11, desember: 12,
      };
      const bLower = String(bulan).toLowerCase().trim();
      const mNum = parseInt(bLower, 10) || monthNames[bLower] || null;
      if (mNum >= 1 && mNum <= 12) {
        aWhere.push('MONTH(a.tanggal) = ?');
        aParams.push(mNum);
      }
    }

    const [[wbpActive]] = await pool.query(`SELECT COUNT(*) AS cnt FROM wbp WHERE status = 'aktif'`);
    const activeWbpCount = Math.max(1, Number(wbpActive.cnt || 0));

    const [rows] = await pool.query(
      `SELECT p.id, p.kode_program, p.nama_program, p.kategori, p.bobot, p.target_bulanan, p.jadwal, p.lokasi,
        COUNT(a.id) AS total_penilaian,
        SUM(CASE WHEN a.pelaksanaan = 'Ya' THEN 1 ELSE 0 END) AS jumlah_ya,
        SUM(CASE WHEN a.pelaksanaan = 'Tidak' THEN 1 ELSE 0 END) AS jumlah_tidak,
        COUNT(DISTINCT a.wbp_id) AS wbp_terlibat,
        ROUND(AVG(CASE WHEN a.jenis_penilaian = 'SPPN' AND a.pelaksanaan = 'Ya' THEN a.skor_akhir END), 2) AS rata_sppn,
        ROUND(AVG(CASE WHEN a.jenis_penilaian = 'PPKS' AND a.nilai_karakter IS NOT NULL THEN a.nilai_karakter END), 2) AS rata_ppks,
        ROUND(AVG(CASE WHEN a.nilai_karakter IS NOT NULL THEN a.nilai_karakter END), 2) AS rata_karakter,
        ROUND(AVG(CASE WHEN a.pelaksanaan = 'Ya' THEN a.skor_akhir END), 2) AS rata_skor
       FROM programs p
       LEFT JOIN assessments a ON a.program_id = p.id ${aWhere.length ? `AND ${aWhere.join(' AND ')}` : ''}
       WHERE ${pWhere.join(' AND ')}
       GROUP BY p.id
       ORDER BY p.bobot DESC`,
      [...aParams, ...pParams]
    );

    const enriched = rows.map((r) => {
      const targetKolektif = Math.max(1, Math.round(Number(r.target_bulanan || 10) * activeWbpCount * 3));
      const jumlahYa = Number(r.jumlah_ya || 0);
      const totalLog = Number(r.total_penilaian || 0);
      const rasioPelaksanaan = totalLog > 0 ? Number(((jumlahYa / totalLog) * 100).toFixed(1)) : 0;

      const rataSppn = r.rata_sppn !== null ? Math.min(100, Number(r.rata_sppn)) : 0;
      const kualifikasiSppn = rataSppn >= 70 ? '1' : '0';

      const rataPpks = r.rata_ppks !== null ? Number(r.rata_ppks) : 0;
      const kualifikasiPpks = rataPpks >= 4.0 ? '2' : rataPpks >= 3.0 ? '1' : '0';

      return {
        ...r,
        bobot: Number(r.bobot),
        total_penilaian: totalLog,
        jumlah_ya: jumlahYa,
        jumlah_tidak: Number(r.jumlah_tidak || 0),
        wbp_terlibat: Number(r.wbp_terlibat || 0),
        target_kolektif: targetKolektif,
        target: Number(r.target_bulanan || 10) * 3,
        pelaksanaan_pct: rasioPelaksanaan,
        capaian_target: Math.min(100, Number(((jumlahYa / targetKolektif) * 100).toFixed(1))),
        rata_sppn: rataSppn,
        kualifikasi_sppn: kualifikasiSppn,
        rata_ppks: rataPpks,
        kualifikasi_ppks: kualifikasiPpks,
      };
    });

    // Wireframe Image 3 Data Structures:
    // BAGIAN UTAMA
    const totalTargetTriwulan = enriched.reduce((s, p) => s + (p.target || 0), 0) * activeWbpCount;
    const totalPelaksanaanTriwulan = enriched.reduce((s, p) => s + (p.jumlah_ya || 0), 0);
    const progres_program = {
      sum_pelaksanaan: totalPelaksanaanTriwulan,
      sum_target: totalTargetTriwulan,
      persentase: totalTargetTriwulan > 0 ? Number(((totalPelaksanaanTriwulan / totalTargetTriwulan) * 100).toFixed(1)) : 0,
    };

    const horizontal_bar = enriched.map((p) => ({
      program: p.nama_program.length > 20 ? p.nama_program.slice(0, 18) + '...' : p.nama_program,
      full_name: p.nama_program,
      target: p.target || 36,
      pelaksanaan: Math.round((p.target || 36) * (p.pelaksanaan_pct / 100)),
    }));

    // Ambil data assessments aktual sesuai filter untuk menghitung chart & tabel secara real-time
    const [rawAssess] = await pool.query(
      `SELECT a.wbp_id, w.nama AS wbp_nama, w.no_registrasi, w.status AS wbp_status, a.program_id, p.nama_program, p.bobot,
        a.pelaksanaan, a.nilai_karakter, a.tanggal
       FROM assessments a
       JOIN programs p ON p.id = a.program_id
       JOIN wbp w ON w.id = a.wbp_id
       ${aWhere.length ? `WHERE ${aWhere.join(' AND ')}` : ''}
       ORDER BY a.tanggal ASC`,
      aParams
    );

    const activeProgNames = enriched.map((p) => p.nama_program);

    // 1. pelaksanaan_program_line (per minggu/bulan aktual)
    const weekMap = {};
    for (const a of rawAssess) {
      const d = new Date(a.tanggal);
      if (isNaN(d.getTime())) continue;
      const weekLabel = `Mg ${Math.ceil(d.getDate() / 7)} (${d.toLocaleDateString('id-ID', { month: 'short' })})`;
      if (!weekMap[weekLabel]) weekMap[weekLabel] = { minggu: weekLabel, _counts: {} };
      const pName = a.nama_program;
      if (!weekMap[weekLabel]._counts[pName]) weekMap[weekLabel]._counts[pName] = { ya: 0, total: 0 };
      weekMap[weekLabel]._counts[pName].total += 1;
      if (a.pelaksanaan === 'Ya') weekMap[weekLabel]._counts[pName].ya += 1;
    }
    const pelaksanaan_program_line = Object.values(weekMap).map((w) => {
      const row = { minggu: w.minggu };
      for (const pName of activeProgNames) {
        const c = w._counts[pName];
        row[pName] = c && c.total > 0 ? Number(((c.ya / c.total) * 100).toFixed(1)) : 0;
      }
      return row;
    });

    // 2. distribusi_bobot_vertikal (akumulasi kontribusi bobot SPPN aktual per bulan; 0 bila belum ada realisasi)
    const twMonthsMeta = {
      'TW-I': [{ m: 1, label: 'Bulan 1 (Jan)' }, { m: 2, label: 'Bulan 2 (Feb)' }, { m: 3, label: 'Bulan 3 (Mar)' }],
      'TW-1': [{ m: 1, label: 'Bulan 1 (Jan)' }, { m: 2, label: 'Bulan 2 (Feb)' }, { m: 3, label: 'Bulan 3 (Mar)' }],
      'TW1': [{ m: 1, label: 'Bulan 1 (Jan)' }, { m: 2, label: 'Bulan 2 (Feb)' }, { m: 3, label: 'Bulan 3 (Mar)' }],
      'TW-II': [{ m: 4, label: 'Bulan 1 (Apr)' }, { m: 5, label: 'Bulan 2 (Mei)' }, { m: 6, label: 'Bulan 3 (Jun)' }],
      'TW-2': [{ m: 4, label: 'Bulan 1 (Apr)' }, { m: 5, label: 'Bulan 2 (Mei)' }, { m: 6, label: 'Bulan 3 (Jun)' }],
      'TW2': [{ m: 4, label: 'Bulan 1 (Apr)' }, { m: 5, label: 'Bulan 2 (Mei)' }, { m: 6, label: 'Bulan 3 (Jun)' }],
      'TW-III': [{ m: 7, label: 'Bulan 1 (Jul)' }, { m: 8, label: 'Bulan 2 (Agu)' }, { m: 9, label: 'Bulan 3 (Sep)' }],
      'TW-3': [{ m: 7, label: 'Bulan 1 (Jul)' }, { m: 8, label: 'Bulan 2 (Agu)' }, { m: 9, label: 'Bulan 3 (Sep)' }],
      'TW3': [{ m: 7, label: 'Bulan 1 (Jul)' }, { m: 8, label: 'Bulan 2 (Agu)' }, { m: 9, label: 'Bulan 3 (Sep)' }],
      'TW-IV': [{ m: 10, label: 'Bulan 1 (Okt)' }, { m: 11, label: 'Bulan 2 (Nov)' }, { m: 12, label: 'Bulan 3 (Des)' }],
      'TW-4': [{ m: 10, label: 'Bulan 1 (Okt)' }, { m: 11, label: 'Bulan 2 (Nov)' }, { m: 12, label: 'Bulan 3 (Des)' }],
      'TW4': [{ m: 10, label: 'Bulan 1 (Okt)' }, { m: 11, label: 'Bulan 2 (Nov)' }, { m: 12, label: 'Bulan 3 (Des)' }],
    };
    const mMetaList = twMonthsMeta[String(triwulan || 'TW-IV').toUpperCase().trim()] || twMonthsMeta['TW-IV'];
    const monthProgWbpYa = new Map();
    for (const a of rawAssess) {
      if (a.pelaksanaan !== 'Ya' || a.wbp_status !== 'aktif') continue;
      const d = new Date(a.tanggal);
      if (Number.isNaN(d.getTime())) continue;
      const m = d.getMonth() + 1;
      const key = `${m}:${a.program_id}`;
      if (!monthProgWbpYa.has(key)) monthProgWbpYa.set(key, new Map());
      const wMap = monthProgWbpYa.get(key);
      wMap.set(a.wbp_id, (wMap.get(a.wbp_id) || 0) + 1);
    }

    const distribusi_bobot_vertikal = mMetaList.map(({ m, label }) => {
      const row = { bulan: label };
      for (const p of enriched) {
        const wMap = monthProgWbpYa.get(`${m}:${p.id}`);
        if (!wMap || wMap.size === 0) {
          row[p.nama_program] = 0;
          continue;
        }
        const targetBulanan = Math.max(1, Number(p.target_bulanan || 1));
        const bobot = Number(p.bobot || 0);
        let sumRatio = 0;
        for (const yaCount of wMap.values()) {
          sumRatio += Math.min(1, yaCount / targetBulanan);
        }
        const avgRatio = sumRatio / activeWbpCount;
        row[p.nama_program] = Number((avgRatio * bobot).toFixed(2));
      }
      return row;
    });

    // 3 & 4. pelaksanaan_harian_line & karakter_harian_line (Senin - Minggu aktual)
    const hariNames = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
    const orderedHari = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];
    const hariStats = {};
    for (const h of orderedHari) hariStats[h] = { ya: 0, total: 0, karSum: 0, karCnt: 0 };
    for (const a of rawAssess) {
      const d = new Date(a.tanggal);
      if (isNaN(d.getTime())) continue;
      const hName = hariNames[d.getDay()];
      if (!hariStats[hName]) continue;
      hariStats[hName].total += 1;
      if (a.pelaksanaan === 'Ya') hariStats[hName].ya += 1;
      const k = Number(a.nilai_karakter);
      if (Number.isFinite(k) && k >= 1 && k <= 5) {
        hariStats[hName].karSum += k;
        hariStats[hName].karCnt += 1;
      }
    }
    const pelaksanaan_harian_line = rawAssess.length
      ? orderedHari.map((h) => ({
          hari: h,
          ya_rate: hariStats[h].total > 0 ? Number(((hariStats[h].ya / hariStats[h].total) * 100).toFixed(1)) : 0,
          total_sesi: hariStats[h].total,
        }))
      : [];
    const karakter_harian_line = rawAssess.some((a) => Number(a.nilai_karakter) >= 1)
      ? orderedHari.map((h) => ({
          hari: h,
          avg_karakter: hariStats[h].karCnt > 0 ? Number((hariStats[h].karSum / hariStats[h].karCnt).toFixed(2)) : 0,
        }))
      : [];

    // 5. tabel_pivot_kepatuhan (aktual per WBP & per program aktif)
    const wbpPivotMap = {};
    for (const a of rawAssess) {
      if (!wbpPivotMap[a.wbp_id]) {
        wbpPivotMap[a.wbp_id] = { id: a.wbp_id, nama: a.wbp_nama, no_registrasi: a.no_registrasi, progs: {}, ya: 0, total: 0 };
      }
      const w = wbpPivotMap[a.wbp_id];
      w.total += 1;
      if (a.pelaksanaan === 'Ya') w.ya += 1;
      if (!w.progs[a.nama_program]) w.progs[a.nama_program] = { ya: 0, total: 0 };
      w.progs[a.nama_program].total += 1;
      if (a.pelaksanaan === 'Ya') w.progs[a.nama_program].ya += 1;
    }
    const tabel_pivot_kepatuhan = Object.values(wbpPivotMap)
      .map((w) => {
        const totalKepatuhan = w.total > 0 ? Number(((w.ya / w.total) * 100).toFixed(1)) : 0;
        const row = {
          id: w.id,
          nama: w.nama,
          no_registrasi: w.no_registrasi,
          total_kepatuhan: `${totalKepatuhan}%`,
          kepatuhan_num: totalKepatuhan,
          predikat: totalKepatuhan >= 90 ? 'Sangat Patuh' : totalKepatuhan >= 80 ? 'Patuh' : 'Perlu Evaluasi',
        };
        for (const pName of activeProgNames) {
          const pc = w.progs[pName];
          row[pName] = pc && pc.total > 0 ? `${Math.round((pc.ya / pc.total) * 100)}%` : '-';
        }
        return row;
      })
      .sort((a, b) => b.kepatuhan_num - a.kepatuhan_num)
      .slice(0, 15);

    return res.json({
      success: true,
      data: enriched,
      bagian_utama: {
        pelaksanaan_program_line,
        progres_program,
        horizontal_bar,
        distribusi_bobot_vertikal,
      },
      bagian_sekunder: {
        pelaksanaan_harian_line,
        karakter_harian_line,
      },
      bagian_tambahan: {
        tabel_pivot_kepatuhan,
      },
      program_options: enriched.map((p) => ({ value: p.id, label: `${p.nama_program} (${p.bobot}%)` })),
    });
  } catch (err) {
    return next(err);
  }
});

// 9D. DASBOR ASESOR (KINERJA WALI PAS & MITRA)
app.get('/api/dashboard/asesor', authenticate, async (req, res, next) => {
  try {
    const { startDate, endDate, role, search, triwulan, bulan } = req.query;
    const uWhere = [`u.role IN ('wali_pas', 'mitra')`];
    const uParams = [];

    if (['wali_pas', 'mitra'].includes(role)) {
      uWhere.push('u.role = ?');
      uParams.push(role);
    }
    if (search) {
      uWhere.push('(u.nama LIKE ? OR u.instansi LIKE ? OR u.email LIKE ?)');
      const q = `%${sanitizeStr(search, 100)}%`;
      uParams.push(q, q, q);
    }

    const aWhere = [];
    const aParams = [];
    appendDateRange(aWhere, aParams, 'a.tanggal', startDate, endDate);
    if (triwulan && !startDate && !endDate) {
      const twUpper = String(triwulan).toUpperCase().trim();
      if (twUpper === 'TW-I' || twUpper === 'TW-1' || twUpper === 'TW1' || twUpper === 'I' || twUpper === '1') {
        aWhere.push('MONTH(a.tanggal) IN (1, 2, 3)');
      } else if (twUpper === 'TW-II' || twUpper === 'TW-2' || twUpper === 'TW2' || twUpper === 'II' || twUpper === '2') {
        aWhere.push('MONTH(a.tanggal) IN (4, 5, 6)');
      } else if (twUpper === 'TW-III' || twUpper === 'TW-3' || twUpper === 'TW3' || twUpper === 'III' || twUpper === '3') {
        aWhere.push('MONTH(a.tanggal) IN (7, 8, 9)');
      } else if (twUpper === 'TW-IV' || twUpper === 'TW-4' || twUpper === 'TW4' || twUpper === 'IV' || twUpper === '4') {
        aWhere.push('MONTH(a.tanggal) IN (10, 11, 12)');
      }
    }
    if (bulan && !String(bulan).toLowerCase().includes('semua')) {
      const monthNames = {
        januari: 1, februari: 2, maret: 3, april: 4, mei: 5, juni: 6,
        juli: 7, agustus: 8, september: 9, oktober: 10, november: 11, desember: 12,
      };
      const bLower = String(bulan).toLowerCase().trim();
      const mNum = parseInt(bLower, 10) || monthNames[bLower] || null;
      if (mNum >= 1 && mNum <= 12) {
        aWhere.push('MONTH(a.tanggal) = ?');
        aParams.push(mNum);
      }
    }

    const [rows] = await pool.query(
      `SELECT u.id, u.nama, u.role, u.instansi, u.jabatan, u.email, u.status,
        (SELECT COUNT(*) FROM wbp w WHERE w.wali_pas_id = u.id) AS total_wbp_binaan,
        COUNT(a.id) AS total_penilaian,
        SUM(CASE WHEN a.jenis_penilaian = 'SPPN' THEN 1 ELSE 0 END) AS total_sppn,
        SUM(CASE WHEN a.jenis_penilaian = 'PPKS' THEN 1 ELSE 0 END) AS total_ppks,
        SUM(CASE WHEN a.pelaksanaan = 'Ya' THEN 1 ELSE 0 END) AS jumlah_ya,
        COUNT(DISTINCT a.wbp_id) AS wbp_dinilai,
        ROUND(AVG(CASE WHEN a.nilai_karakter IS NOT NULL THEN a.nilai_karakter END), 2) AS rata_karakter,
        ROUND(AVG(CASE WHEN a.pelaksanaan = 'Ya' THEN a.skor_akhir END), 2) AS rata_skor
       FROM users u
       LEFT JOIN assessments a ON a.asesor_id = u.id ${aWhere.length ? `AND ${aWhere.join(' AND ')}` : ''}
       WHERE ${uWhere.join(' AND ')}
       GROUP BY u.id
       ORDER BY total_penilaian DESC, u.nama ASC`,
      [...aParams, ...uParams]
    );

    const enriched = rows.map((r) => {
      const total = Number(r.total_penilaian || 0);
      const ya = Number(r.jumlah_ya || 0);
      const rasioYa = total > 0 ? Number(((ya / total) * 100).toFixed(1)) : 0;
      const wbpDibina = Number(r.total_wbp_binaan || 0) > 0 ? Number(r.total_wbp_binaan) : Number(r.wbp_dinilai || 0);
      const rataSkor = Number(r.rata_skor || 0);
      const rataKarakter = Number(r.rata_karakter || 0);
      const kualifikasiSppn = total > 0 ? (rataSkor >= 70 ? 'Baik' : 'Kurang') : '-';
      const kualifikasiPpks = total > 0 && rataKarakter > 0 ? (rataKarakter >= 4.0 ? 'Baik' : rataKarakter >= 3.0 ? 'Cukup' : 'Kurang') : '-';

      return {
        ...r,
        total_penilaian: total,
        total_sppn: Number(r.total_sppn || 0),
        total_ppks: Number(r.total_ppks || 0),
        jumlah_ya: ya,
        total_wbp_dibina: wbpDibina,
        pelaksanaan_pct: rasioYa,
        rasio_ya: rasioYa,
        rata_karakter: rataKarakter,
        rata_skor: rataSkor,
        kualifikasi_sppn: kualifikasiSppn,
        kualifikasi_ppks: kualifikasiPpks,
      };
    });

    return res.json({ success: true, data: enriched });
  } catch (err) {
    return next(err);
  }
});

// 9E. REKAP PENILAIAN PERIODIK (HARIAN, MINGGUAN, BULANAN, PER 3 BULANAN / TRIWULAN)
app.get('/api/reports/rekap-periodik', authenticate, async (req, res, next) => {
  try {
    const period = ['harian', 'mingguan', 'bulanan', 'triwulan'].includes(req.query.period)
      ? req.query.period
      : 'bulanan';
    const { startDate, endDate, triwulan } = req.query;
    const wbp_id = parseInt(req.query.wbp_id, 10) || null;
    const program_id = parseInt(req.query.program_id, 10) || null;
    const asesor_id = parseInt(req.query.asesor_id, 10) || null;

    const where = [];
    const params = [];
    appendDateRange(where, params, 'a.tanggal', startDate, endDate);
    if (triwulan && !startDate && !endDate) {
      const twUpper = String(triwulan).toUpperCase().trim();
      if (twUpper === 'TW-I' || twUpper === 'TW-1' || twUpper === 'TW1' || twUpper === 'I' || twUpper === '1') {
        where.push('MONTH(a.tanggal) IN (1, 2, 3)');
      } else if (twUpper === 'TW-II' || twUpper === 'TW-2' || twUpper === 'TW2' || twUpper === 'II' || twUpper === '2') {
        where.push('MONTH(a.tanggal) IN (4, 5, 6)');
      } else if (twUpper === 'TW-III' || twUpper === 'TW-3' || twUpper === 'TW3' || twUpper === 'III' || twUpper === '3') {
        where.push('MONTH(a.tanggal) IN (7, 8, 9)');
      } else if (twUpper === 'TW-IV' || twUpper === 'TW-4' || twUpper === 'TW4' || twUpper === 'IV' || twUpper === '4') {
        where.push('MONTH(a.tanggal) IN (10, 11, 12)');
      }
    }
    if (wbp_id) { where.push('a.wbp_id = ?'); params.push(wbp_id); }
    if (program_id) { where.push('a.program_id = ?'); params.push(program_id); }
    if (asesor_id) { where.push('a.asesor_id = ?'); params.push(asesor_id); }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const grouping = getPeriodGrouping(period);

    const [buckets] = await pool.query(
      `SELECT ${grouping.keyExpr} AS period_key,
        ${grouping.labelExpr} AS period_label,
        COUNT(*) AS total_penilaian,
        COUNT(DISTINCT a.wbp_id) AS wbp_dinilai,
        SUM(CASE WHEN a.jenis_penilaian = 'SPPN' THEN 1 ELSE 0 END) AS total_sppn,
        SUM(CASE WHEN a.jenis_penilaian = 'SPPN' AND a.pelaksanaan = 'Ya' THEN 1 ELSE 0 END) AS sppn_ya,
        ROUND(AVG(CASE WHEN a.jenis_penilaian = 'SPPN' THEN a.skor_akhir END), 2) AS rata_sppn,
        ROUND(AVG(CASE WHEN a.jenis_penilaian = 'SPPN' AND a.nilai_karakter IS NOT NULL THEN a.nilai_karakter END), 2) AS karakter_sppn,
        SUM(CASE WHEN a.jenis_penilaian = 'PPKS' THEN 1 ELSE 0 END) AS total_ppks,
        SUM(CASE WHEN a.jenis_penilaian = 'PPKS' AND a.pelaksanaan = 'Ya' THEN 1 ELSE 0 END) AS ppks_ya,
        ROUND(AVG(CASE WHEN a.jenis_penilaian = 'PPKS' THEN a.skor_akhir END), 2) AS rata_ppks,
        ROUND(COALESCE(
          AVG(CASE WHEN a.jenis_penilaian = 'PPKS' AND a.nilai_karakter BETWEEN 1 AND 5 THEN a.nilai_karakter END),
          AVG(CASE WHEN a.nilai_karakter BETWEEN 1 AND 5 THEN a.nilai_karakter END)
        ), 2) AS karakter_ppks
       FROM assessments a
       ${whereSql}
       GROUP BY period_key, period_label
       ORDER BY period_key DESC`,
      params
    );

    const [activePrograms] = await pool.query(
      `SELECT id, nama_program, bobot, target_bulanan, kategori
       FROM programs WHERE status = 'aktif' ORDER BY bobot DESC`
    );
    const rekapMonthFactor = (startDate || endDate)
      ? computePeriodMonthFactor(startDate, endDate)
      : (period === 'triwulan' ? 3 : period === 'bulanan' ? 1 : period === 'mingguan' ? 0.25 : 0.1);
    const rekapEvalOpts = {
      programs: activePrograms,
      monthFactor: rekapMonthFactor,
      programId: program_id || null,
    };

    // Compute per-period recommendation counts by evaluating each WBP within each period bucket
    const [rawLogs] = await pool.query(
      `SELECT ${grouping.keyExpr} AS period_key, a.wbp_id, a.program_id, a.jenis_penilaian, a.pelaksanaan, a.nilai_karakter, a.skor_akhir,
              w.nama AS wbp_nama, w.no_registrasi, w.blok_kamar AS wbp_kamar, u.nama AS walipas_nama
       FROM assessments a
       JOIN wbp w ON a.wbp_id = w.id
       LEFT JOIN users u ON w.wali_pas_id = u.id
       ${whereSql}`,
      params
    );

    const byPeriodWbp = new Map();
    rawLogs.forEach((row) => {
      if (!byPeriodWbp.has(row.period_key)) byPeriodWbp.set(row.period_key, new Map());
      const wMap = byPeriodWbp.get(row.period_key);
      if (!wMap.has(row.wbp_id)) wMap.set(row.wbp_id, []);
      wMap.get(row.wbp_id).push(row);
    });

    const enriched = buckets.map((b) => {
      const wMap = byPeriodWbp.get(b.period_key) || new Map();
      let direkomendasikan = 0;
      let denganCatatan = 0;
      let tidakDirekomendasikan = 0;
      const wbpList = [];

      wMap.forEach((logs, wbpId) => {
        const ev = evaluateSppnPpks(logs, rekapEvalOpts);
        if (ev.rekomendasi.code === 'direkomendasikan') direkomendasikan += 1;
        else if (ev.rekomendasi.code === 'direkomendasikan_dengan_catatan') denganCatatan += 1;
        else tidakDirekomendasikan += 1;

        const yaCount = logs.filter((l) => l.pelaksanaan === 'Ya').length;
        const totalLogs = logs.length;
        const pelaksanaanPct = totalLogs > 0 ? Number(((yaCount / totalLogs) * 100).toFixed(1)) : 0;

        wbpList.push({
          id: wbpId,
          wbp_id: wbpId,
          nama: logs[0]?.wbp_nama || 'Warga Binaan',
          no_registrasi: logs[0]?.no_registrasi || '-',
          kamar: logs[0]?.wbp_kamar || '-',
          wali_pas: logs[0]?.walipas_nama || '-',
          total_sesi: totalLogs,
          pelaksanaan_ya: yaCount,
          pelaksanaan_pct: pelaksanaanPct,
          sppn: ev.sppn.avgSkor || 0,
          sppn_lulus: ev.sppn.memenuhi,
          ppks: ev.ppks.nilaiPpks || 0,
          kualifikasi: ev.rekomendasi.kualifikasiAkhir,
          rekomendasi: ev.rekomendasi.label,
          rekomendasi_code: ev.rekomendasi.code,
        });
      });

      // Sort WBP by Kualifikasi descending, then SPPN descending
      wbpList.sort((x, y) => y.kualifikasi - x.kualifikasi || y.sppn - x.sppn || x.nama.localeCompare(y.nama));

      const totalPenilaian = Number(b.total_penilaian || 0);
      const totalYa = Number(b.sppn_ya || 0) + Number(b.ppks_ya || 0);
      const pelaksanaanPct = totalPenilaian > 0 ? Number(((totalYa / totalPenilaian) * 100).toFixed(1)) : 0;
      const rataSppn = wbpList.length > 0
        ? Number((wbpList.reduce((s, w) => s + Number(w.sppn || 0), 0) / wbpList.length).toFixed(2))
        : Number(b.rata_sppn || 0);
      const kualifikasiSppn = (Number(b.total_sppn || 0) > 0 || wbpList.length > 0) ? (rataSppn >= 70 ? 'Baik' : 'Kurang') : '-';
      const rataPpks = Number(b.karakter_ppks || (b.rata_ppks ? (Number(b.rata_ppks) / 20).toFixed(2) : 0));
      const kualifikasiPpks = (Number(b.total_ppks || 0) > 0 || rataPpks > 0) ? (rataPpks >= 4.0 ? 'Baik' : rataPpks >= 3.0 ? 'Cukup' : 'Kurang') : '-';

      return {
        ...b,
        triwulan: b.period_label || b.period_key,
        total_penilaian: totalPenilaian,
        wbp_dinilai: Number(b.wbp_dinilai || 0),
        pelaksanaan_pct: pelaksanaanPct,
        total_sppn: Number(b.total_sppn || 0),
        sppn_ya: Number(b.sppn_ya || 0),
        rata_sppn: rataSppn,
        kualifikasi_sppn: kualifikasiSppn,
        karakter_sppn: Number(b.karakter_sppn || 0),
        total_ppks: Number(b.total_ppks || 0),
        ppks_ya: Number(b.ppks_ya || 0),
        rata_ppks: rataPpks,
        kualifikasi_ppks: kualifikasiPpks,
        karakter_ppks: Number(b.karakter_ppks || 0),
        direkomendasikan,
        dengan_catatan: denganCatatan,
        tidak_direkomendasikan: tidakDirekomendasikan,
        wbp_list: wbpList,
      };
    });

    return res.json({
      success: true,
      period,
      data: enriched,
    });
  } catch (err) {
    return next(err);
  }
});

// 9F. EXPORT DATA FOR OFFICIAL PDF REPORTS
app.get('/api/reports/export-data', authenticate, async (req, res, next) => {
  try {
    const type = sanitizeStr(req.query.type, 30) || 'assessments';
    const { startDate, endDate, triwulan, bulan, tipe_asesor } = req.query;
    const wbp_id = parseInt(req.query.wbp_id, 10) || null;
    const program_id = parseInt(req.query.program_id, 10) || null;
    const jenis_penilaian = sanitizeStr(req.query.jenis_penilaian, 10);
    const mNum = resolveBulanNumber(bulan);

    if (type === 'attendances') {
      const where = [];
      const params = [];
      if (startDate || endDate) {
        appendDateRange(where, params, 'att.tanggal_absen', startDate, endDate);
      } else if (triwulan) {
        const twMeta = resolveTriwulanMeta(triwulan);
        where.push(`MONTH(att.tanggal_absen) IN (${twMeta.months.join(', ')})`);
      }
      if (mNum) {
        where.push('MONTH(att.tanggal_absen) = ?');
        params.push(mNum);
      }
      if (wbp_id) { where.push('att.wbp_id = ?'); params.push(wbp_id); }
      if (program_id) { where.push('att.program_id = ?'); params.push(program_id); }
      const [rows] = await pool.query(
        `SELECT att.tanggal_absen, w.no_registrasi, w.nama AS wbp_nama, w.blok_kamar,
          p.nama_program, att.status_kehadiran, att.face_verified, att.face_match_score, att.lokasi, att.catatan
         FROM attendances att
         JOIN wbp w ON w.id = att.wbp_id
         JOIN programs p ON p.id = att.program_id
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY att.tanggal_absen DESC
         LIMIT 1000`,
        params
      );
      return res.json({ success: true, data: rows });
    }

    const where = [];
    const params = [];
    if (startDate || endDate) {
      appendDateRange(where, params, 'a.tanggal', startDate, endDate);
    } else if (triwulan) {
      const twMeta = resolveTriwulanMeta(triwulan);
      where.push(`MONTH(a.tanggal) IN (${twMeta.months.join(', ')})`);
    }
    if (mNum) {
      where.push('MONTH(a.tanggal) = ?');
      params.push(mNum);
    }
    if (wbp_id) { where.push('a.wbp_id = ?'); params.push(wbp_id); }
    if (program_id) { where.push('a.program_id = ?'); params.push(program_id); }
    if (['SPPN', 'PPKS'].includes(jenis_penilaian)) {
      where.push('a.jenis_penilaian = ?');
      params.push(jenis_penilaian);
    }
    if (tipe_asesor && ['wali_pas', 'mitra'].includes(String(tipe_asesor).toLowerCase())) {
      where.push('u.role = ?');
      params.push(String(tipe_asesor).toLowerCase());
    }

    const [rows] = await pool.query(
      `SELECT a.tanggal, w.no_registrasi, w.nama AS wbp_nama, w.blok_kamar,
        p.nama_program, p.bobot, a.jenis_penilaian, a.pelaksanaan,
        a.nilai_karakter, a.skor_akhir, a.keterangan, a.verifikasi_kasubsi,
        u.nama AS asesor_nama, u.role AS asesor_role
       FROM assessments a
       JOIN wbp w ON w.id = a.wbp_id
       JOIN programs p ON p.id = a.program_id
       JOIN users u ON u.id = a.asesor_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY a.tanggal DESC
       LIMIT 1000`,
      params
    );

    return res.json({ success: true, data: rows });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// 404 & GLOBAL ERROR HANDLER
// ============================================================================
app.use((req, res) => {
  res.status(404).json({ success: false, message: `Endpoint ${req.method} ${req.originalUrl} tidak ditemukan` });
});

app.use((err, _req, res, _next) => {
  console.error('[SIPASTI API Error]:', err);
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ success: false, message: `Upload gagal: ${err.message}` });
  }
  if (err.code === 'ER_DUP_ENTRY') {
    return res.status(409).json({ success: false, message: 'Data sudah terdaftar (duplikat unik)' });
  }
  if (err.code === 'ER_ROW_IS_REFERENCED_2') {
    return res.status(409).json({
      success: false,
      message: 'Data tidak dapat dihapus karena masih digunakan pada riwayat penilaian/absensi',
    });
  }
  return res.status(err.status || 500).json({
    success: false,
    message: err.message || 'Terjadi kesalahan internal server',
  });
});

app.listen(PORT, () => {
  console.log(`SIPASTI Lapas Kelas IIB Ciamis Backend running on http://localhost:${PORT}`);
});
