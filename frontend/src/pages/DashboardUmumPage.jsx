import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Award,
  BookOpen,
  Calendar,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileDown,
  Filter,
  Handshake,
  Layers,
  Minus,
  PieChart as PieChartIcon,
  PlusCircle,
  ScanFace,
  Search,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  UserCheck,
  Users,
  XCircle,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '@/context/AuthContext';
import { request, extractErrorMessage } from '@/utils/request';
import { API_ENDPOINTS } from '@/utils/endpoints';
import { LoadingSpinner } from '@/components/common/LoadingSpinner';
import { ErrorState } from '@/components/common/ErrorState';
import { SelectInput } from '@/components/common/SelectInput';
import {
  formatDate,
  formatNumber,
  ROLE_LABELS,
  TRIWULAN_OPTIONS,
  KUALIFIKASI_AKHIR_OPTIONS,
  TIPE_ASESOR_OPTIONS,
} from '@/utils/formatters';
import { exportAssessmentsPdf } from '@/utils/pdfGenerator';

export function DashboardUmumPage({ isEmbedded = false }) {
  const { user } = useAuth();

  // Filter Bar Global State
  const [selectedTw, setSelectedTw] = useState(TRIWULAN_OPTIONS[0]);
  const [selectedBulan, setSelectedBulan] = useState('Semua Bulan');
  const [selectedProgram, setSelectedProgram] = useState(null);
  const [selectedKualifikasi, setSelectedKualifikasi] = useState(KUALIFIKASI_AKHIR_OPTIONS[0]);
  const [selectedAsesor, setSelectedAsesor] = useState(TIPE_ASESOR_OPTIONS[0]);

  const [programsList, setProgramsList] = useState([]);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');

  // Fetch Program Options
  useEffect(() => {
    const fetchPrograms = async () => {
      try {
        const res = await request.get(API_ENDPOINTS.PROGRAMS.LIST, { status: 'aktif' });
        const opts = (res.data || []).map((p) => ({
          value: p.id,
          label: `${p.nama_program} (${p.bobot}%)`,
        }));
        setProgramsList([{ value: 'all', label: 'Semua Program' }, ...opts]);
      } catch {
        setProgramsList([
          { value: 'all', label: 'Semua Program' },
          { value: 1, label: 'Pembelajaran Al-Quran (30%)' },
          { value: 2, label: 'Sholat Fardhu Berjamaah (25%)' },
          { value: 3, label: 'Kajian Fiqih & Ibadah (20%)' },
          { value: 4, label: 'Bimbingan Konseling Rohani (15%)' },
          { value: 5, label: 'Peringatan Hari Besar Islam (10%)' },
        ]);
      }
    };
    fetchPrograms();
  }, []);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await request.get(API_ENDPOINTS.DASHBOARD.UMUM, {
        triwulan: selectedTw.key,
        bulan: selectedBulan,
        program_id: selectedProgram?.value !== 'all' ? selectedProgram?.value : undefined,
        kualifikasi_akhir: selectedKualifikasi?.value !== 'all' ? selectedKualifikasi?.value : undefined,
        tipe_asesor: selectedAsesor?.value !== 'all' ? selectedAsesor?.value : undefined,
      });
      setData(res.data);
    } catch (err) {
      setError(extractErrorMessage(err, 'Gagal memuat Dashboard Umum'));
    } finally {
      setLoading(false);
    }
  }, [selectedTw, selectedBulan, selectedProgram, selectedKualifikasi, selectedAsesor]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const handleExportPdf = async () => {
    setExporting(true);
    try {
      const res = await request.get(API_ENDPOINTS.REPORTS.EXPORT_DATA, {
        type: 'assessments',
        triwulan: selectedTw.key,
        bulan: selectedBulan,
        program_id: selectedProgram?.value !== 'all' ? selectedProgram?.value : undefined,
        tipe_asesor: selectedAsesor?.value !== 'all' ? selectedAsesor?.value : undefined,
      });
      await exportAssessmentsPdf(res.data || [], {
        triwulan: selectedTw.label,
        bulan: selectedBulan,
        periodLabel: `${selectedTw.label} • ${selectedBulan}`,
      });
      toast.success('Laporan Dashboard Eksekutif (PDF) berhasil diunduh');
    } catch (err) {
      toast.error(extractErrorMessage(err, 'Gagal mengunduh PDF Dashboard'));
    } finally {
      setExporting(false);
    }
  };

  // Zeroed defaults if backend fields are missing (never show hardcoded fake metrics)
  const bu = data?.bagian_utama || {
    wbp_aktif: { title: 'WBP Aktif', value: 0, unit: 'WBP', trend: '0 total', trend_status: 'stable', trend_label: 'terdaftar di sistem' },
    program_aktif: { title: 'Program Aktif', value: 0, unit: 'Program', trend: '0%', trend_status: 'stable', trend_label: 'kurikulum aktif' },
    walipas_aktif: { title: 'Walipas Aktif', value: 0, unit: 'Orang', trend: 'Aktif', trend_status: 'stable', trend_label: 'petugas pembina' },
    mitra_aktif: { title: 'Mitra Aktif', value: 0, unit: 'Orang', trend: 'Aktif', trend_status: 'stable', trend_label: 'mitra keagamaan' },
    rata_sppn: { title: 'Rata-rata SPPN', value: 0, unit: '/ 100', trend: '0%', trend_status: 'stable', trend_label: 'v. periode lalu' },
    rata_ppks: { title: 'Rata-rata PPKS', value: 0, unit: '/ 5.00', trend: '0', trend_status: 'stable', trend_label: 'v. periode lalu' },
    total_direkomendasikan: { title: 'Total Direkomendasikan', value: 0, unit: 'WBP', trend: '0 WBP', trend_status: 'stable', trend_label: 'v. periode lalu' },
  };

  const bs = data?.bagian_sekunder || {
    sebaran_pelaksanaan: [
      { name: 'Melaksanakan', count: 0, pct: 0, color: '#10b981' },
      { name: 'Tidak Melaksanakan', count: 0, pct: 0, color: '#ef4444' },
    ],
    sebaran_predikat: [
      { name: 'Memenuhi Syarat dan Direkomendasikan', count: 0, pct: 0, color: '#10b981' },
      { name: 'Memenuhi Syarat dengan Pertimbangan', count: 0, pct: 0, color: '#f59e0b' },
      { name: 'Tidak Memenuhi Syarat', count: 0, pct: 0, color: '#ef4444' },
    ],
    pelaksanaan_line: [],
    pelaksanaan_trend: 'Belum ada data',
  };

  const bt = data?.bagian_tambahan || {
    komparasi_scatter: [],
    tantangan_program: [],
    hambatan_pareto: [],
    aktivitas_walipas_mitra: [],
    tabel_ranking_predikat: [],
    tabel_tren: [],
  };

  const totalPelaksanaanChart = (bs.sebaran_pelaksanaan || []).reduce((s, i) => s + Number(i.count || 0), 0);
  const totalPredikatChart = (bs.sebaran_predikat || []).reduce((s, i) => s + Number(i.count || 0), 0);

  const renderTrendBadge = (item, defaultColorClass = 'text-emerald-700') => {
    const status = item?.trend_status || 'stable';
    const text = typeof item?.trend === 'object' ? (item.trend.pct_change || item.trend.label) : item?.trend;
    const IconComp = status === 'up' ? ArrowUpRight : status === 'down' ? ArrowDownRight : Minus;
    const colorClass =
      status === 'up'
        ? defaultColorClass
        : status === 'down'
        ? 'text-rose-600'
        : 'text-slate-500';
    return (
      <>
        <IconComp className={`h-3.5 w-3.5 shrink-0 ${colorClass}`} />
        <span className={colorClass}>{text}</span>
      </>
    );
  };

  return (
    <div className="space-y-6 pb-12">
      {/* ========================================================================= */}
      {/* 1. HEADER UTAMA (Clean, Modern, Executive)                                */}
      {/* ========================================================================= */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-xs">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="flex items-center shrink-0">
              <img
                src="/logo-sipasti.png"
                alt="Logo SIPASTI"
                className="h-12 w-12 sm:h-14 sm:w-14 object-contain rounded-xl bg-white border border-slate-100 p-1 shadow-xs"
              />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 font-semibold mb-1">
                <span className="rounded-md bg-emerald-50 text-emerald-800 px-2 py-0.5 border border-emerald-200/80">
                  Lapas Kelas IIB Ciamis
                </span>
                <span>•</span>
                <span>{ROLE_LABELS[user?.role] || 'Administrator'}</span>
                <span>•</span>
                <span>{formatDate(new Date(), 'EEEE, dd MMMM yyyy')}</span>
              </div>
              <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
                Dashboard Umum Eksekutif
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 mt-0.5 font-medium">
                Pemantauan komprehensif keterlaksanaan program pembinaan spiritual, SPPN, dan PPKS.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {['admin', 'wali_pas', 'mitra'].includes(user?.role) && (
              <Link
                to="/app/penilaian"
                className="inline-flex items-center gap-2 rounded-xl bg-amber-400 px-4 py-2.5 text-xs sm:text-sm font-bold text-slate-950 shadow-xs hover:bg-amber-300 transition-colors"
              >
                <PlusCircle className="h-4 w-4" />
                Input Penilaian
              </Link>
            )}
            <Link
              to="/app/rekap-penilaian"
              className="inline-flex items-center gap-2 rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-200 px-3.5 py-2.5 text-xs sm:text-sm font-semibold text-slate-700 transition-colors"
            >
              <Calendar className="h-4 w-4 text-slate-500" />
              Rekap Triwulan
            </Link>
            <button
              type="button"
              onClick={handleExportPdf}
              disabled={exporting || loading}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 px-4 py-2.5 text-xs sm:text-sm font-bold text-white shadow-xs disabled:opacity-50 transition-colors"
            >
              <FileDown className="h-4 w-4" />
              {exporting ? 'Menyiapkan...' : 'Unduh PDF'}
            </button>
          </div>
        </div>

        {/* Segmented Switcher Tabs between Dashboards (only if not embedded) */}
        {!isEmbedded && (
          <div className="mt-5 pt-4 border-t border-slate-100 flex items-center gap-1.5 overflow-x-auto">
            <Link
              to="/app/dashboard?tab=umum"
              className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-bold bg-emerald-700 text-white shadow-xs whitespace-nowrap"
            >
              <Layers className="h-4 w-4 text-white" />
              <span>Dashboard Umum</span>
            </Link>
            <Link
              to="/app/dashboard?tab=wbp"
              className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-all whitespace-nowrap"
            >
              <Award className="h-4 w-4 text-slate-400" />
              <span>Dashboard WBP</span>
            </Link>
            <Link
              to="/app/dashboard?tab=program"
              className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-all whitespace-nowrap"
            >
              <BookOpen className="h-4 w-4 text-slate-400" />
              <span>Dashboard Program</span>
            </Link>
            <Link
              to="/app/dashboard?tab=asesor"
              className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-all whitespace-nowrap"
            >
              <Users className="h-4 w-4 text-slate-400" />
              <span>Dashboard Asesor</span>
            </Link>
          </div>
        )}
      </div>

      {/* ========================================================================= */}
      {/* 2. FILTER BAR PERIODE & KRITERIA (Clean & Rapi)                           */}
      {/* ========================================================================= */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <Filter className="h-4 w-4 text-emerald-700" />
            <span className="text-xs font-bold uppercase tracking-wider text-slate-700">
              Filter Periode &amp; Kriteria Penilaian
            </span>
          </div>
          <span className="text-xs font-semibold text-emerald-800 bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200">
            {selectedTw.label} • {selectedBulan}
          </span>
        </div>

        {/* Global Controls Row */}
        <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
          {/* Pilih Triwulan */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">Pilih Triwulan</label>
            <div className="grid grid-cols-4 gap-1 rounded-xl bg-slate-100 p-1 border border-slate-200/80">
              {TRIWULAN_OPTIONS.map((tw) => (
                <button
                  key={tw.key}
                  type="button"
                  onClick={() => {
                    setSelectedTw(tw);
                    setSelectedBulan('Semua Bulan');
                  }}
                  className={`rounded-lg py-1.5 text-center text-xs font-bold transition-all ${
                    selectedTw.key === tw.key
                      ? 'bg-emerald-700 text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
                  }`}
                >
                  {tw.key}
                </button>
              ))}
            </div>
          </div>

          {/* Pilih Program */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">Pilih Program</label>
            <SelectInput
              options={programsList}
              value={selectedProgram}
              onChange={setSelectedProgram}
              placeholder="Semua Program..."
              isClearable={false}
              compact
            />
          </div>

          {/* Pilih Predikat Akhir */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">Pilih Predikat Akhir</label>
            <SelectInput
              options={KUALIFIKASI_AKHIR_OPTIONS}
              value={selectedKualifikasi}
              onChange={setSelectedKualifikasi}
              isClearable={false}
              compact
            />
          </div>

          {/* Pilih Tipe Asesor */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">Pilih Tipe Asesor</label>
            <SelectInput
              options={TIPE_ASESOR_OPTIONS}
              value={selectedAsesor}
              onChange={setSelectedAsesor}
              isClearable={false}
              compact
            />
          </div>
        </div>

        {/* Sub-Filter Bulan */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 text-xs">
          <span className="font-bold text-slate-600 flex items-center gap-1.5 mr-1">
            <Calendar className="h-3.5 w-3.5 text-emerald-600" />
            Rentang Bulan ({selectedTw.label}):
          </span>
          <button
            type="button"
            onClick={() => setSelectedBulan('Semua Bulan')}
            className={`rounded-lg px-3 py-1 text-xs font-bold transition-all ${
              selectedBulan === 'Semua Bulan'
                ? 'bg-slate-800 text-white shadow-xs'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            Semua Bulan
          </button>
          {selectedTw.months.map((m, idx) => (
            <button
              key={m}
              type="button"
              onClick={() => setSelectedBulan(m)}
              className={`rounded-lg px-3 py-1 text-xs font-bold transition-all ${
                selectedBulan === m
                  ? 'bg-slate-800 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              Bulan {idx + 1} ({m})
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <LoadingSpinner label="Memuat data dashboard..." />
      ) : error ? (
        <ErrorState message={error} onRetry={fetchData} />
      ) : (
        <>
          {/* ========================================================================= */}
          {/* 3. INDIKATOR UTAMA (7 Scorecards)                                         */}
          {/* ========================================================================= */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-extrabold uppercase tracking-wider text-slate-700 flex items-center gap-2">
                <Activity className="h-4 w-4 text-emerald-700" />
                Indikator Utama Triwulan
              </h2>
              <span className="text-xs text-slate-500 font-medium">
                Kondisi aktual Lapas Kelas IIB Ciamis
              </span>
            </div>

            <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
              {/* 1. WBP Aktif */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs flex flex-col justify-between hover:border-slate-300 transition-colors">
                <span className="text-xs font-bold text-slate-500">{bu.wbp_aktif.title}</span>
                <div className="my-2">
                  <p className="text-2xl font-black text-slate-900">{formatNumber(bu.wbp_aktif.value)}</p>
                  <span className="text-[11px] text-slate-400 font-medium">{bu.wbp_aktif.unit}</span>
                </div>
                <div className="flex items-center gap-1 text-[11px] font-bold pt-2 border-t border-slate-100">
                  {renderTrendBadge(bu.wbp_aktif)}
                  <span className="text-[10px] font-normal text-slate-400 truncate">{bu.wbp_aktif.trend_label}</span>
                </div>
              </div>

              {/* 2. Program Aktif */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs flex flex-col justify-between hover:border-slate-300 transition-colors">
                <span className="text-xs font-bold text-slate-500">{bu.program_aktif.title}</span>
                <div className="my-2">
                  <p className="text-2xl font-black text-slate-900">{formatNumber(bu.program_aktif.value)}</p>
                  <span className="text-[11px] text-slate-400 font-medium">{bu.program_aktif.unit}</span>
                </div>
                <div className="flex items-center gap-1 text-[11px] font-bold pt-2 border-t border-slate-100">
                  {renderTrendBadge(bu.program_aktif)}
                  <span className="text-[10px] font-normal text-slate-400 truncate">{bu.program_aktif.trend_label}</span>
                </div>
              </div>

              {/* 3. Walipas Aktif */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs flex flex-col justify-between hover:border-slate-300 transition-colors">
                <span className="text-xs font-bold text-slate-500">{bu.walipas_aktif.title}</span>
                <div className="my-2">
                  <p className="text-2xl font-black text-slate-900">{formatNumber(bu.walipas_aktif.value)}</p>
                  <span className="text-[11px] text-slate-400 font-medium">{bu.walipas_aktif.unit}</span>
                </div>
                <div className="flex items-center gap-1 text-[11px] font-bold pt-2 border-t border-slate-100">
                  {renderTrendBadge(bu.walipas_aktif)}
                  <span className="text-[10px] font-normal text-slate-400 truncate">{bu.walipas_aktif.trend_label}</span>
                </div>
              </div>

              {/* 4. Mitra Aktif */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs flex flex-col justify-between hover:border-slate-300 transition-colors">
                <span className="text-xs font-bold text-slate-500">Mitra Aktif</span>
                <div className="my-2">
                  <p className="text-2xl font-black text-slate-900">{formatNumber(bu.mitra_aktif.value)}</p>
                  <span className="text-[11px] text-slate-400 font-medium">orang</span>
                </div>
                <div className="flex items-center gap-1 text-[11px] font-bold pt-2 border-t border-slate-100">
                  {renderTrendBadge(bu.mitra_aktif)}
                  <span className="text-[10px] font-normal text-slate-400 truncate">{bu.mitra_aktif.trend_label}</span>
                </div>
              </div>

              {/* 5. Rata-rata SPPN */}
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4 shadow-xs flex flex-col justify-between">
                <span className="text-xs font-bold text-emerald-900">{bu.rata_sppn.title}</span>
                <div className="my-2 flex items-baseline gap-1">
                  <p className="text-2xl font-black text-emerald-800">{bu.rata_sppn.value}</p>
                  <span className="text-[11px] font-bold text-slate-500">{bu.rata_sppn.unit}</span>
                </div>
                <div className="flex items-center gap-1 text-[11px] font-bold pt-2 border-t border-emerald-200/60">
                  {renderTrendBadge(bu.rata_sppn)}
                  <span className="text-[10px] font-normal text-slate-500 truncate">{bu.rata_sppn.trend_label}</span>
                </div>
              </div>

              {/* 6. Rata-rata PPKS */}
              <div className="rounded-2xl border border-amber-200 bg-amber-50/50 p-4 shadow-xs flex flex-col justify-between">
                <span className="text-xs font-bold text-amber-900">{bu.rata_ppks.title}</span>
                <div className="my-2 flex items-baseline gap-1">
                  <p className="text-2xl font-black text-amber-800">{Number(bu.rata_ppks.value).toFixed(2)}</p>
                  <span className="text-[11px] font-bold text-slate-500">{bu.rata_ppks.unit}</span>
                </div>
                <div className="flex items-center gap-1 text-[11px] font-bold pt-2 border-t border-amber-200/60">
                  {renderTrendBadge(bu.rata_ppks, 'text-amber-700')}
                  <span className="text-[10px] font-normal text-slate-500 truncate">{bu.rata_ppks.trend_label}</span>
                </div>
              </div>

              {/* 7. Total WBP Direkomendasikan */}
              <div className="rounded-2xl border border-emerald-700 bg-emerald-700 text-white p-4 shadow-xs flex flex-col justify-between">
                <span className="text-xs font-bold text-emerald-100">Total WBP Direkomendasikan</span>
                <div className="my-2">
                  <p className="text-2xl font-black">{formatNumber(bu.total_direkomendasikan.value)}</p>
                  <span className="text-[11px] text-emerald-200 font-medium">WBP</span>
                </div>
                <div className="flex items-center gap-1 text-[11px] font-bold text-emerald-100 pt-2 border-t border-emerald-600">
                  {bu.total_direkomendasikan.trend_status === 'down' ? (
                    <ArrowDownRight className="h-3.5 w-3.5 shrink-0" />
                  ) : bu.total_direkomendasikan.trend_status === 'up' ? (
                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <Minus className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>{typeof bu.total_direkomendasikan.trend === 'object' ? (bu.total_direkomendasikan.trend.pct_change || bu.total_direkomendasikan.trend.label) : bu.total_direkomendasikan.trend}</span>
                  <span className="text-[10px] font-normal text-emerald-200 truncate">{bu.total_direkomendasikan.trend_label}</span>
                </div>
              </div>
            </div>
          </div>

          {/* ========================================================================= */}
          {/* 4. SEBARAN PREDIKAT & TREN PELAKSANAAN                                    */}
          {/* ========================================================================= */}
          <div className="space-y-3 pt-2">
            <h2 className="text-sm font-extrabold uppercase tracking-wider text-slate-700 flex items-center gap-2">
              <PieChartIcon className="h-4 w-4 text-emerald-700" />
              Sebaran Predikat &amp; Tren Aktivitas
            </h2>

            <div className="grid gap-4 lg:grid-cols-12">
              {/* 1. Sebaran Pelaksanaan (Donut) */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-3 flex flex-col justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Sebaran Pelaksanaan</h3>
                  <p className="text-[11px] text-slate-400">Rasio Hadir vs Tidak Hadir</p>
                  <div className="h-44 mt-2 flex items-center justify-center">
                    {totalPelaksanaanChart > 0 ? (
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie
                            data={bs.sebaran_pelaksanaan}
                            dataKey="count"
                            nameKey="name"
                            cx="50%"
                            cy="50%"
                            innerRadius={42}
                            outerRadius={68}
                            paddingAngle={3}
                          >
                            {bs.sebaran_pelaksanaan.map((entry, index) => (
                              <Cell key={`cell-pel-${index}`} fill={entry.color} />
                            ))}
                          </Pie>
                          <Tooltip />
                        </PieChart>
                      </ResponsiveContainer>
                    ) : (
                      <p className="text-xs text-slate-400 text-center px-3">
                        Belum ada data pelaksanaan pada periode ini
                      </p>
                    )}
                  </div>
                </div>
                <div className="space-y-1.5 pt-3 border-t border-slate-100 text-xs">
                  {bs.sebaran_pelaksanaan.map((item) => (
                    <div key={item.name} className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-slate-600 truncate">
                        <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ backgroundColor: item.color }} />
                        <span className="truncate">{item.name}</span>
                      </span>
                      <strong className="text-slate-900 shrink-0">{item.pct}% ({item.count})</strong>
                    </div>
                  ))}
                </div>
              </div>

              {/* 2. Sebaran Predikat (Donut) */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-4 flex flex-col justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Sebaran Predikat Akhir</h3>
                  <p className="text-[11px] text-slate-400">Memenuhi Syarat &amp; Direkomendasikan, Dengan Pertimbangan, Tidak Memenuhi Syarat</p>
                  <div className="h-44 mt-2 flex items-center justify-center">
                    {totalPredikatChart > 0 ? (
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie
                            data={bs.sebaran_predikat}
                            dataKey="count"
                            nameKey="name"
                            cx="50%"
                            cy="50%"
                            innerRadius={42}
                            outerRadius={68}
                            paddingAngle={3}
                          >
                            {bs.sebaran_predikat.map((entry, index) => (
                              <Cell key={`cell-pred-${index}`} fill={entry.color} />
                            ))}
                          </Pie>
                          <Tooltip />
                        </PieChart>
                      </ResponsiveContainer>
                    ) : (
                      <p className="text-xs text-slate-400 text-center px-3">
                        Belum ada WBP terdata pada filter ini
                      </p>
                    )}
                  </div>
                </div>
                <div className="space-y-1.5 pt-3 border-t border-slate-100 text-xs">
                  {bs.sebaran_predikat.map((item) => (
                    <div key={item.name} className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-slate-600 truncate">
                        <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ backgroundColor: item.color }} />
                        <span className="truncate">{item.name}</span>
                      </span>
                      <strong className="text-slate-900 shrink-0">{item.pct}% ({item.count})</strong>
                    </div>
                  ))}
                </div>
              </div>

              {/* 3. Pelaksanaan (Line Chart Komparasi TW Berjalan vs TW Sebelumnya) */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-5 flex flex-col justify-between">
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">Pelaksanaan / Hari</h3>
                    <p className="text-[11px] text-slate-400">Rata-rata pelaksanaan TW Berjalan vs TW Sebelumnya</p>
                  </div>
                  <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-full border border-emerald-200">
                    {bs.pelaksanaan_trend || 'Belum ada data'}
                  </span>
                </div>
                <div className="h-56 flex items-center justify-center">
                  {(bs.pelaksanaan_line || []).length > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={bs.pelaksanaan_line}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                        <XAxis dataKey="hari" tick={{ fontSize: 10, fontWeight: 600 }} />
                        <YAxis domain={[0, 100]} tick={{ fontSize: 10 }} unit="%" />
                        <Tooltip />
                        <Legend wrapperStyle={{ fontSize: 11 }} />
                        <Line
                          type="monotone"
                          dataKey="tw_berjalan"
                          name="TW Berjalan (%)"
                          stroke="#059669"
                          strokeWidth={2.5}
                          dot={{ r: 3 }}
                          connectNulls
                        />
                        <Line
                          type="monotone"
                          dataKey="tw_sebelumnya"
                          name="TW Sebelumnya (%)"
                          stroke="#94a3b8"
                          strokeWidth={2}
                          strokeDasharray="4 4"
                          dot={{ r: 2 }}
                          connectNulls
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  ) : (
                    <p className="text-xs text-slate-400 text-center px-4">
                      Belum ada riwayat pelaksanaan harian pada periode ini
                    </p>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* ========================================================================= */}
          {/* 5. MATRIKS KOMPARASI, TANTANGAN & HAMBATAN                                */}
          {/* ========================================================================= */}
          <div className="space-y-4 pt-2">
            <h2 className="text-sm font-extrabold uppercase tracking-wider text-slate-700 flex items-center gap-2">
              <Layers className="h-4 w-4 text-emerald-700" />
              Matriks Komparasi &amp; Analisis Hambatan
            </h2>

            {/* Row 1: Komparasi Scatter Plot & Tantangan Bar Chart */}
            <div className="grid gap-4 lg:grid-cols-12">
              {/* 1. Komparasi Scatter Plot (SPPN Threshold 70 vs PPKS Threshold 4.00) */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-7">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">Kuadran SPPN vs PPKS</h3>
                    <p className="text-[11px] text-slate-400">
                      Ambang Batas SPPN = 70 • Standar Mutu PPKS = 4.00
                    </p>
                  </div>
                  <div className="flex items-center gap-2 text-[10px] font-bold">
                    <span className="flex items-center gap-1 text-emerald-700">
                      <span className="h-2 w-2 rounded-full bg-emerald-500" /> Direkomendasikan
                    </span>
                    <span className="flex items-center gap-1 text-amber-700">
                      <span className="h-2 w-2 rounded-full bg-amber-500" /> Pertimbangan
                    </span>
                    <span className="flex items-center gap-1 text-rose-700">
                      <span className="h-2 w-2 rounded-full bg-rose-500" /> Tidak Memenuhi
                    </span>
                  </div>
                </div>

                <div className="h-64 flex items-center justify-center">
                  {(bt.komparasi_scatter || []).length > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <ScatterChart margin={{ top: 10, right: 20, bottom: 20, left: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                        <XAxis
                          type="number"
                          dataKey="sppn"
                          name="Nilai SPPN"
                          domain={[0, 100]}
                          unit=""
                          tick={{ fontSize: 10 }}
                          label={{ value: 'Nilai SPPN (0 - 100)', position: 'insideBottom', offset: -10, fontSize: 11, fontWeight: 600 }}
                        />
                        <YAxis
                          type="number"
                          dataKey="ppks"
                          name="Nilai PPKS"
                          domain={[0, 5.0]}
                          ticks={[0, 1.0, 2.0, 3.0, 4.0, 5.0]}
                          unit=""
                          tick={{ fontSize: 10 }}
                          label={{ value: 'Nilai PPKS (0 - 5)', angle: -90, position: 'insideLeft', fontSize: 11, fontWeight: 600 }}
                        />
                        <ZAxis range={[60, 60]} />
                        <Tooltip
                          cursor={{ strokeDasharray: '3 3' }}
                          content={({ active, payload }) => {
                            if (active && payload && payload.length) {
                              const p = payload[0].payload;
                              const samePoint = (bt.komparasi_scatter || []).filter(
                                (item) => Number(item.sppn) === Number(p.sppn) && Number(item.ppks) === Number(p.ppks)
                              );
                              return (
                                <div className="rounded-xl bg-slate-900 text-white p-2.5 text-xs shadow-lg space-y-1 max-w-xs">
                                  <p className="font-bold">
                                    {samePoint.length > 1 ? `${samePoint.length} WBP dengan nilai sama` : p.nama}
                                  </p>
                                  {samePoint.length > 1 && (
                                    <p className="text-[10px] text-slate-300 leading-snug">
                                      {samePoint.slice(0, 3).map((w) => w.nama).join(', ')}
                                      {samePoint.length > 3 ? ` +${samePoint.length - 3} lainnya` : ''}
                                    </p>
                                  )}
                                  <p className="text-emerald-300">SPPN: {p.sppn}</p>
                                  <p className="text-amber-300">PPKS: {p.ppks}</p>
                                  <p className="text-[10px] text-slate-300">{p.predikat}</p>
                                </div>
                              );
                            }
                            return null;
                          }}
                        />
                        <ReferenceLine x={70} stroke="#ef4444" strokeDasharray="3 3" label={{ value: 'Ambang SPPN (70)', fontSize: 10, fill: '#ef4444' }} />
                        <ReferenceLine y={4.0} stroke="#f59e0b" strokeDasharray="3 3" label={{ value: 'Ambang PPKS (4.00)', fontSize: 10, fill: '#f59e0b' }} />
                        <Scatter
                          data={(bt.komparasi_scatter || []).map((entry) => {
                            let pVal = Number(entry.ppks || 0);
                            if (pVal > 5.0) pVal = Number((pVal / 20).toFixed(2));
                            if (pVal < 0) pVal = 0;
                            if (pVal > 5.0) pVal = 5.0;
                            return { ...entry, ppks: pVal };
                          })}
                        >
                          {(bt.komparasi_scatter || []).map((entry, index) => (
                            <Cell key={`cell-scatter-${index}`} fill={entry.color} />
                          ))}
                        </Scatter>
                      </ScatterChart>
                    </ResponsiveContainer>
                  ) : (
                    <p className="text-xs text-slate-400 text-center px-4">
                      Belum ada data penilaian WBP untuk kuadran SPPN vs PPKS pada periode ini
                    </p>
                  )}
                </div>
              </div>

              {/* 2. Tantangan Program */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-5">
                <div className="mb-3">
                  <h3 className="text-sm font-bold text-slate-900">Tantangan Program</h3>
                  <p className="text-[11px] text-slate-400">Komparasi Bobot, Rata-rata Sesi per WBP, dan Target Sesi</p>
                </div>
                <div className="h-64">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={bt.tantangan_program}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis dataKey="nama_program" tick={{ fontSize: 9.5, fontWeight: 600 }} />
                      <YAxis tick={{ fontSize: 10 }} />
                      <Tooltip />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Bar dataKey="pelaksanaan" name="Rata-rata Sesi" fill="#10b981" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="target" name="Target Sesi" fill="#94a3b8" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="bobot" name="Bobot (%)" fill="#0284c7" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>

            {/* Row 2: Hambatan Pareto Chart & Aktivitas Walipas vs Mitra */}
            <div className="grid gap-4 lg:grid-cols-12">
              {/* 3. Hambatan Pareto Chart */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-6">
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">Hambatan Ketidakhadiran (Pareto)</h3>
                    <p className="text-[11px] text-slate-400">Distribusi alasan ketidakhadiran &amp; kurva kumulatif (%)</p>
                  </div>
                  <span className="text-[10px] font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded">Pareto 80/20</span>
                </div>
                <div className="h-60 flex items-center justify-center">
                  {(bt.hambatan_pareto || []).length > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart data={bt.hambatan_pareto}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                        <XAxis dataKey="alasan" tick={{ fontSize: 9 }} />
                        <YAxis yAxisId="left" tick={{ fontSize: 10 }} label={{ value: 'Kasus', angle: -90, position: 'insideLeft', fontSize: 10 }} />
                        <YAxis yAxisId="right" orientation="right" domain={[0, 100]} tick={{ fontSize: 10 }} unit="%" />
                        <Tooltip />
                        <Legend wrapperStyle={{ fontSize: 11 }} />
                        <Bar yAxisId="left" dataKey="count" name="Jumlah Kasus" fill="#f43f5e" radius={[4, 4, 0, 0]} />
                        <Line yAxisId="right" type="monotone" dataKey="kumulatif" name="Kumulatif %" stroke="#0f172a" strokeWidth={2} dot={{ r: 3 }} />
                      </ComposedChart>
                    </ResponsiveContainer>
                  ) : (
                    <p className="text-xs text-slate-400 text-center px-4">
                      Tidak ada catatan ketidakhadiran pada periode ini
                    </p>
                  )}
                </div>
              </div>

              {/* 4. Aktivitas Walipas vs Mitra */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-6">
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">Aktivitas Wali PAS vs Mitra</h3>
                    <p className="text-[11px] text-slate-400">Perbandingan jumlah sesi log penilaian per minggu</p>
                  </div>
                  <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded">Kolaboratif</span>
                </div>
                <div className="h-60 flex items-center justify-center">
                  {(bt.aktivitas_walipas_mitra || []).length > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={bt.aktivitas_walipas_mitra}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                        <XAxis dataKey="periode" tick={{ fontSize: 10 }} />
                        <YAxis tick={{ fontSize: 10 }} />
                        <Tooltip />
                        <Legend wrapperStyle={{ fontSize: 11 }} />
                        <Line type="monotone" dataKey="walipas" name="Wali PAS" stroke="#059669" strokeWidth={2.5} dot={{ r: 3 }} />
                        <Line type="monotone" dataKey="mitra" name="Mitra" stroke="#8b5cf6" strokeWidth={2.5} dot={{ r: 3 }} />
                      </LineChart>
                    </ResponsiveContainer>
                  ) : (
                    <p className="text-xs text-slate-400 text-center px-4">
                      Belum ada aktivitas input penilaian Wali PAS / Mitra pada periode ini
                    </p>
                  )}
                </div>
              </div>
            </div>

            {/* Row 3: Tabel Ranking Predikat & Tabel Tren */}
            <div className="grid gap-4 lg:grid-cols-12">
              {/* Tabel Ranking Predikat */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-6 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between mb-3 pb-2 border-b border-slate-100">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">Ranking Predikat Teratas</h3>
                      <p className="text-[11px] text-slate-400">Urutan WBP berdasarkan capaian SPPN &amp; PPKS</p>
                    </div>
                    <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded">Tertinggi</span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500 font-bold bg-slate-50">
                          <th className="py-2 px-3">Nama Warga Binaan</th>
                          <th className="py-2 px-2 text-center">SPPN</th>
                          <th className="py-2 px-2 text-center">PPKS</th>
                          <th className="py-2 px-3 text-right">Predikat</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {(bt.tabel_ranking_predikat || []).length === 0 ? (
                          <tr>
                            <td colSpan={4} className="py-6 text-center text-xs text-slate-400">
                              Belum ada data penilaian pada periode ini
                            </td>
                          </tr>
                        ) : (
                          bt.tabel_ranking_predikat.map((w, idx) => (
                            <tr key={idx} className="hover:bg-slate-50/60 transition-colors">
                              <td className="py-2 px-3 font-semibold text-slate-800">{w.nama}</td>
                              <td className="py-2 px-2 text-center font-bold text-emerald-700">{w.sppn}</td>
                              <td className="py-2 px-2 text-center font-bold text-amber-700">{w.ppks}</td>
                              <td className="py-2 px-3 text-right">
                                <span
                                  className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                                    w.kualifikasi === 2
                                      ? 'bg-emerald-50 text-emerald-700'
                                      : w.kualifikasi === 1
                                      ? 'bg-amber-50 text-amber-700'
                                      : 'bg-rose-50 text-rose-700'
                                  }`}
                                >
                                  {w.predikat}
                                </span>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              {/* Tabel Tren (Urutan Menurun / Perlu Pembinaan) */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-6 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between mb-3 pb-2 border-b border-slate-100">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">Pergerakan Tren (Deteksi Dini)</h3>
                      <p className="text-[11px] text-slate-400">Diurutkan dari tren menurun untuk mitigasi awal</p>
                    </div>
                    <span className="text-[10px] font-bold text-rose-700 bg-rose-50 px-2 py-0.5 rounded">Prioritas Evaluasi</span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500 font-bold bg-slate-50">
                          <th className="py-2 px-3">Nama Warga Binaan</th>
                          <th className="py-2 px-2 text-center">SPPN Kini (Lalu)</th>
                          <th className="py-2 px-2 text-center">% Tren SPPN</th>
                          <th className="py-2 px-3 text-right">Status Tren</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {(bt.tabel_tren || []).length === 0 ? (
                          <tr>
                            <td colSpan={4} className="py-6 text-center text-xs text-slate-400">
                              Belum ada data pergerakan tren pada periode ini
                            </td>
                          </tr>
                        ) : (
                          bt.tabel_tren.map((w, idx) => (
                            <tr key={idx} className="hover:bg-slate-50/60 transition-colors">
                              <td className="py-2 px-3 font-semibold text-slate-800">{w.nama}</td>
                              <td className="py-2 px-2 text-center font-mono text-slate-600">
                                {w.sppn_ini} ({w.sppn_lalu})
                              </td>
                              <td className="py-2 px-2 text-center font-mono font-bold">
                                <span className={w.sppn_trend_pct < 0 ? 'text-rose-600' : 'text-emerald-600'}>
                                  {w.sppn_trend_pct > 0 ? `+${w.sppn_trend_pct}%` : `${w.sppn_trend_pct}%`}
                                </span>
                              </td>
                              <td className="py-2 px-3 text-right">
                                <span
                                  className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                                    w.status_tren === 'Menurun'
                                      ? 'bg-rose-50 text-rose-700'
                                      : w.status_tren === 'Stabil'
                                      ? 'bg-slate-100 text-slate-700'
                                      : 'bg-emerald-50 text-emerald-700'
                                  }`}
                                >
                                  {w.status_tren}
                                </span>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
