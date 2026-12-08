import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Award,
  BookOpen,
  Calendar,
  CheckCircle2,
  Clock,
  Eye,
  FileDown,
  Filter,
  Layers,
  PlusCircle,
  ShieldCheck,
  User,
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
import { Modal } from '@/components/common/Modal';
import {
  formatDate,
  formatNumber,
  TRIWULAN_OPTIONS,
  TIPE_ASESOR_OPTIONS,
  ROLE_LABELS,
} from '@/utils/formatters';
import { exportWbpProfilePdf } from '@/utils/pdfGenerator';
import { getAssetUrl } from '@/utils/api';

export function DashboardWbpPage({ isEmbedded = false }) {
  const { user } = useAuth();

  // Filter Bar State
  const [selectedTw, setSelectedTw] = useState(TRIWULAN_OPTIONS[0]);
  const [selectedBulan, setSelectedBulan] = useState('Semua Bulan');
  const [selectedProgram, setSelectedProgram] = useState(null);
  const [selectedAsesor, setSelectedAsesor] = useState(TIPE_ASESOR_OPTIONS[0]);
  const [selectedWbp, setSelectedWbp] = useState(null);

  // Lists & Data State
  const [wbpOptions, setWbpOptions] = useState([]);
  const [programsList, setProgramsList] = useState([]);
  const [dashboardData, setDashboardData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');

  // Profile Modal State
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileDetails, setProfileDetails] = useState(null);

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

  // Fetch Dashboard Data
  const fetchData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await request.get(API_ENDPOINTS.DASHBOARD.WBP, {
        triwulan: selectedTw.key,
        bulan: selectedBulan,
        program_id: selectedProgram?.value !== 'all' ? selectedProgram?.value : undefined,
        tipe_asesor: selectedAsesor?.value !== 'all' ? selectedAsesor?.value : undefined,
        wbp_id: selectedWbp?.value || undefined,
      });

      const opts = res.wbp_options || [];
      setWbpOptions(opts);

      if (!selectedWbp && opts.length > 0) {
        setSelectedWbp(opts[0]);
      }

      setDashboardData(res.selected_wbp_dashboard);
    } catch (err) {
      setError(extractErrorMessage(err, 'Gagal memuat Dashboard WBP'));
    } finally {
      setLoading(false);
    }
  }, [selectedTw, selectedBulan, selectedProgram, selectedAsesor, selectedWbp]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const openProfileModal = async (wbpId) => {
    if (!wbpId) return;
    setProfileModalOpen(true);
    setProfileLoading(true);
    try {
      const res = await request.get(API_ENDPOINTS.WBP.DETAIL(wbpId), {
        triwulan: selectedTw.key,
        bulan: selectedBulan,
      });
      setProfileDetails(res.data);
    } catch (err) {
      toast.error(extractErrorMessage(err, 'Gagal memuat profil WBP'));
      setProfileModalOpen(false);
    } finally {
      setProfileLoading(false);
    }
  };

  const handleExportPdf = async () => {
    if (!dashboardData) return;
    setExporting(true);
    try {
      const res = await request.get(API_ENDPOINTS.WBP.DETAIL(dashboardData.identitas?.id || 1), {
        triwulan: selectedTw.key,
        bulan: selectedBulan,
      });
      const payload = {
        ...(res.data || {}),
        identitas: dashboardData.identitas,
        kualifikasi: dashboardData.kualifikasi,
        sppn: dashboardData.sppn,
        ppks: dashboardData.ppks,
      };
      await exportWbpProfilePdf(payload, {
        startDate: selectedTw.startDate,
        endDate: selectedTw.endDate,
        periodLabel: `${selectedTw.label} • ${selectedBulan}`,
      });
      toast.success(`Rapor Evaluasi WBP ${dashboardData.identitas?.nama || ''} berhasil diekspor`);
    } catch (err) {
      toast.error(extractErrorMessage(err, 'Gagal mengekspor PDF WBP'));
    } finally {
      setExporting(false);
    }
  };

  const d = dashboardData || {
    identitas: {
      id: 0,
      nama: '-',
      no_registrasi: '-',
      blok_kamar: '-',
      perkara: '-',
      lama_pidana: '-',
      tgl_masuk: null,
      tgl_ekspirasi: null,
      status_aktif: '-',
      wali_pas_nama: '-',
      mitra_nama: '-',
      foto_wajah: null,
    },
    kualifikasi: {
      kualifikasi_akhir: 0,
      predikat_label: 'Tidak Memenuhi Syarat',
      deskripsi: 'Belum ada data penilaian pada periode ini.',
      status_tren: '-',
    },
    sppn: {
      nilai: 0,
      predikat: 'Kurang',
      tren: '-',
    },
    ppks: {
      nilai: 0,
      predikat: 'Kurang',
      tren: '-',
    },
    sppn_threshold: {
      nilai: 0,
      threshold: 70,
      pct_achieved: 0,
    },
    ppks_threshold: {
      nilai: 0,
      threshold: 4.0,
      pct_achieved: 0,
    },
    pelaksanaan_line: [],
    distribusi_pelaksanaan: [
      { name: 'Melaksanakan', value: 0, pct: 0, color: '#10b981' },
      { name: 'Tidak Melaksanakan', value: 0, pct: 0, color: '#ef4444' },
    ],
    sppn_benchmark: [
      { label: 'SPPN WBP', value: 0, fill: '#10b981' },
      { label: 'All-WBP (Lapas)', value: 0, fill: '#64748b' },
    ],
    ppks_benchmark: [
      { label: 'PPKS WBP', value: 0, fill: '#f59e0b' },
      { label: 'All-WBP (Lapas)', value: 0, fill: '#64748b' },
    ],
    tabel_program_pivot: [],
    tabel_ppks_pivot: [],
  };

  const isKualifikasi2 = d.kualifikasi?.kualifikasi_akhir === 2;
  const isKualifikasi1 = d.kualifikasi?.kualifikasi_akhir === 1;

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
                <span>{ROLE_LABELS[user?.role] || 'Petugas'}</span>
                <span>•</span>
                <span>{formatDate(new Date(), 'EEEE, dd MMMM yyyy')}</span>
              </div>
              <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
                Dashboard Evaluasi Warga Binaan
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 mt-0.5 font-medium">
                Konteks peserta, capaian SPPN, PPKS, kualifikasi rekomendasi, dan perbandingan benchmark.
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
            <button
              type="button"
              onClick={() => openProfileModal(d.identitas?.id)}
              className="inline-flex items-center gap-2 rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-200 px-3.5 py-2.5 text-xs sm:text-sm font-semibold text-slate-700 transition-colors"
            >
              <Eye className="h-4 w-4 text-slate-500" />
              Detail Lengkap
            </button>
            <button
              type="button"
              onClick={handleExportPdf}
              disabled={exporting || loading}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 px-4 py-2.5 text-xs sm:text-sm font-bold text-white shadow-xs disabled:opacity-50 transition-colors"
            >
              <FileDown className="h-4 w-4" />
              {exporting ? 'Menyiapkan...' : 'Ekspor Rapor WBP'}
            </button>
          </div>
        </div>

        {/* Segmented Switcher Tabs between Dashboards (only if not embedded) */}
        {!isEmbedded && (
          <div className="mt-5 pt-4 border-t border-slate-100 flex items-center gap-1.5 overflow-x-auto">
            <Link
              to="/app/dashboard?tab=umum"
              className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-all whitespace-nowrap"
            >
              <Layers className="h-4 w-4 text-slate-400" />
              <span>Dashboard Umum</span>
            </Link>
            <Link
              to="/app/dashboard?tab=wbp"
              className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-bold bg-emerald-700 text-white shadow-xs whitespace-nowrap"
            >
              <Award className="h-4 w-4 text-white" />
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
      {/* 2. FILTER BAR GLOBAL                                                      */}
      {/* ========================================================================= */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <Filter className="h-4 w-4 text-emerald-700" />
            <span className="text-xs font-bold uppercase tracking-wider text-slate-700">
              Filter Target WBP &amp; Periode
            </span>
          </div>
          <span className="text-xs font-semibold text-emerald-800 bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200">
            {selectedTw.label} • {selectedBulan}
          </span>
        </div>

        {/* Row 1: Pilih WBP, Pilih Triwulan, Pilih Program, Pilih Tipe Asesor */}
        <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
          {/* Pilih WBP */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">Pilih Warga Binaan</label>
            <SelectInput
              options={wbpOptions}
              value={selectedWbp}
              onChange={setSelectedWbp}
              placeholder="Pilih WBP aktif / binaan..."
              isSearchable
            />
          </div>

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
              isSearchable={false}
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
              placeholder="Pilih Tipe Asesor..."
              isSearchable={false}
              compact
            />
          </div>
        </div>

        {/* Sub-filter Bulan */}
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
        <LoadingSpinner label="Memuat Dashboard WBP..." />
      ) : error ? (
        <ErrorState message={error} onRetry={fetchData} />
      ) : (
        <>
          {/* ========================================================================= */}
          {/* 3. PROFIL & PREDIKAT WBP                                                  */}
          {/* ========================================================================= */}
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-extrabold uppercase tracking-wider text-slate-700 flex items-center gap-2">
                <User className="h-4 w-4 text-emerald-700" />
                Profil &amp; Predikat Warga Binaan
              </h2>
              <span className="text-xs text-slate-500 font-medium">
                {d.identitas?.nama} ({d.identitas?.no_registrasi})
              </span>
            </div>

            {/* Profil WBP Lengkap (Top Box) */}
            <div className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-xs">
              <div className="flex flex-col md:flex-row md:items-center gap-5 sm:gap-6">
                <div className="relative h-28 w-28 sm:h-36 sm:w-36 rounded-2xl bg-slate-100 border-2 border-slate-200 overflow-hidden shrink-0 flex items-center justify-center shadow-inner">
                  {d.identitas?.foto_wajah ? (
                    <img
                      src={getAssetUrl(d.identitas.foto_wajah)}
                      alt={d.identitas.nama}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <User className="h-14 w-14 text-slate-300" />
                  )}
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 mb-1.5">
                    <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-bold text-emerald-800 border border-emerald-200">
                      {d.identitas?.blok_kamar || 'Kamar -'}
                    </span>
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-700">
                      {d.identitas?.status_aktif || 'Aktif (Santri)'}
                    </span>
                  </div>
                  <h2 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight truncate" title={d.identitas?.nama}>
                    {d.identitas?.nama}
                  </h2>
                  <p className="text-xs sm:text-sm font-mono font-bold text-slate-500 mb-3">
                    No. Reg: {d.identitas?.no_registrasi}
                  </p>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-2 text-xs pt-3 border-t border-slate-100">
                    <div className="flex items-center justify-between sm:justify-start gap-2">
                      <span className="text-slate-400 font-medium">Perkara:</span>
                      <span className="font-semibold text-slate-800 truncate">{d.identitas?.perkara || '-'}</span>
                    </div>
                    <div className="flex items-center justify-between sm:justify-start gap-2">
                      <span className="text-slate-400 font-medium">Lama Pidana:</span>
                      <span className="font-semibold text-slate-800">{d.identitas?.lama_pidana || '-'}</span>
                    </div>
                    <div className="flex items-center justify-between sm:justify-start gap-2">
                      <span className="text-slate-400 font-medium">Tgl Masuk:</span>
                      <span className="font-semibold text-slate-800">{d.identitas?.tgl_masuk ? formatDate(d.identitas.tgl_masuk) : '-'}</span>
                    </div>
                    <div className="flex items-center justify-between sm:justify-start gap-2">
                      <span className="text-slate-400 font-medium">Ekspirasi:</span>
                      <span className="font-semibold text-slate-800">{d.identitas?.tgl_ekspirasi ? formatDate(d.identitas.tgl_ekspirasi) : '-'}</span>
                    </div>
                    <div className="flex items-center justify-between sm:justify-start gap-2">
                      <span className="text-slate-400 font-medium">Wali PAS:</span>
                      <span className="font-semibold text-slate-800 truncate" title={d.identitas?.wali_pas_nama}>{d.identitas?.wali_pas_nama || '-'}</span>
                    </div>
                    <div className="flex items-center justify-between sm:justify-start gap-2">
                      <span className="text-slate-400 font-medium">Mitra Pembina:</span>
                      <span className="font-semibold text-slate-800 truncate" title={d.identitas?.mitra_nama}>{d.identitas?.mitra_nama || '-'}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* 4 Cards Predikat & Skor (Bawah Profil) */}
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {/* Card 1: Predikat Akhir */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs flex flex-col justify-between">
                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                    Predikat Akhir Berjalan
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1 text-xs font-extrabold ${
                        isKualifikasi2
                          ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                          : isKualifikasi1
                          ? 'bg-amber-100 text-amber-800 border border-amber-300'
                          : 'bg-rose-100 text-rose-800 border border-rose-300'
                      }`}
                    >
                      {isKualifikasi2 ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      ) : isKualifikasi1 ? (
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5 shrink-0" />
                      )}
                      {d.kualifikasi?.kualifikasi_akhir === 2
                        ? 'Memenuhi Syarat dan Direkomendasikan'
                        : d.kualifikasi?.kualifikasi_akhir === 1
                        ? 'Memenuhi Syarat dengan Pertimbangan'
                        : 'Tidak Memenuhi Syarat'}
                    </span>
                  </div>
                  <p className="mt-2.5 text-xs text-slate-500 line-clamp-2">
                    {d.kualifikasi?.deskripsi}
                  </p>
                </div>

                <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs">
                  <span className="text-slate-400">Tren:</span>
                  <span className="font-bold text-emerald-700 flex items-center gap-1">
                    <ArrowUpRight className="h-3.5 w-3.5" />
                    {d.kualifikasi?.status_tren}
                  </span>
                </div>
              </div>

              {/* Card 2: SPPN */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                      Skor SPPN (0-100)
                    </span>
                    <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 border border-emerald-200">
                      Nilai Utama
                    </span>
                  </div>
                  <div className="mt-2 flex items-baseline gap-1.5">
                    <span className="text-3xl font-black text-slate-900">
                      {formatNumber(d.sppn?.nilai, 1)}
                    </span>
                    <span className="text-xs text-slate-400 font-semibold">/ 100</span>
                  </div>
                  <div className="mt-1.5">
                    <span
                      className={`inline-block text-xs font-bold px-2 py-0.5 rounded ${
                        Number(d.sppn?.nilai) >= 70
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-rose-100 text-rose-800'
                      }`}
                    >
                      {Number(d.sppn?.nilai) >= 70 ? 'Baik' : 'Kurang'}
                    </span>
                  </div>
                </div>

                <div className="mt-3 pt-2.5 border-t border-slate-100 text-xs flex items-center justify-between text-slate-500">
                  <span>v. TW Lalu:</span>
                  <span className="font-bold text-emerald-700">{d.sppn?.tren}</span>
                </div>
              </div>

              {/* Card 3: PPKS */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                      Skor PPKS (1-5)
                    </span>
                    <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-700 border border-amber-200">
                      Karakter
                    </span>
                  </div>
                  <div className="mt-2 flex items-baseline gap-1.5">
                    <span className="text-3xl font-black text-slate-900">
                      {formatNumber(d.ppks?.nilai, 2)}
                    </span>
                    <span className="text-xs text-slate-400 font-semibold">/ 5.00</span>
                  </div>
                  <div className="mt-1.5">
                    <span
                      className={`inline-block text-xs font-bold px-2 py-0.5 rounded ${
                        Number(d.ppks?.nilai) >= 4.0
                          ? 'bg-emerald-100 text-emerald-800'
                          : Number(d.ppks?.nilai) >= 3.0
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-rose-100 text-rose-800'
                      }`}
                    >
                      {Number(d.ppks?.nilai) >= 4.0 ? 'Baik' : Number(d.ppks?.nilai) >= 3.0 ? 'Cukup' : 'Kurang'}
                    </span>
                  </div>
                </div>

                <div className="mt-3 pt-2.5 border-t border-slate-100 text-xs flex items-center justify-between text-slate-500">
                  <span>v. TW Lalu:</span>
                  <span className="font-bold text-emerald-700">{d.ppks?.tren}</span>
                </div>
              </div>

              {/* Card 4: Capaian vs Ambang Batas (SPPN & PPKS) */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs flex flex-col justify-between">
                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                    Capaian vs Ambang Batas
                  </div>

                  {/* SPPN Bar */}
                  <div className="space-y-1 mb-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-700">SPPN (Batas: 70)</span>
                      <span className="font-bold text-slate-900">{formatNumber(d.sppn_threshold?.nilai, 1)}</span>
                    </div>
                    <div className="relative h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          Number(d.sppn_threshold?.nilai) >= 70 ? 'bg-emerald-500' : 'bg-rose-500'
                        }`}
                        style={{ width: `${Math.min(100, (Number(d.sppn_threshold?.nilai) / 100) * 100)}%` }}
                      />
                      <div className="absolute top-0 bottom-0 w-0.5 bg-slate-900 z-10" style={{ left: '70%' }} />
                    </div>
                  </div>

                  {/* PPKS Bar */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-700">PPKS (Batas: 4.00)</span>
                      <span className="font-bold text-slate-900">{formatNumber(d.ppks_threshold?.nilai, 2)}</span>
                    </div>
                    <div className="relative h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          Number(d.ppks_threshold?.nilai) >= 4.0 ? 'bg-amber-500' : 'bg-slate-400'
                        }`}
                        style={{ width: `${Math.min(100, (Number(d.ppks_threshold?.nilai) / 5.0) * 100)}%` }}
                      />
                      <div className="absolute top-0 bottom-0 w-0.5 bg-slate-900 z-10" style={{ left: '80%' }} />
                    </div>
                  </div>
                </div>

                <div className="mt-3 pt-2.5 border-t border-slate-100 text-xs flex items-center justify-between">
                  <span className="text-slate-400">Status Ambang:</span>
                  {Number(d.sppn?.nilai) >= 70 && Number(d.ppks?.nilai) >= 4.0 ? (
                    <span className="font-bold text-emerald-700 flex items-center gap-1">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Memenuhi Syarat
                    </span>
                  ) : Number(d.sppn?.nilai) >= 70 ? (
                    <span className="font-bold text-amber-700 flex items-center gap-1">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      Dengan Pertimbangan
                    </span>
                  ) : (
                    <span className="font-bold text-rose-600 flex items-center gap-1">
                      <XCircle className="h-3.5 w-3.5" />
                      Belum Memenuhi
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* ========================================================================= */}
          {/* 4. PERFORMA & KOMPARASI BENCHMARK (4 Charts)                              */}
          {/* ========================================================================= */}
          <div className="space-y-3 pt-2">
            <h2 className="text-sm font-extrabold uppercase tracking-wider text-slate-700 flex items-center gap-2">
              <Activity className="h-4 w-4 text-emerald-700" />
              Performa Aktivitas &amp; Komparasi Standar
            </h2>

            <div className="grid gap-4 lg:grid-cols-4">
              {/* Chart 1: Pelaksanaan/Aktivitas */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="mb-2">
                  <h3 className="font-extrabold text-slate-900 text-xs sm:text-sm">
                    Pelaksanaan / Aktivitas
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    TW Berjalan vs Komparasi TW Sebelumnya
                  </p>
                </div>
                <div className="h-56 w-full flex items-center justify-center">
                  {(d.pelaksanaan_line || []).length > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={d.pelaksanaan_line} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="minggu" tick={{ fontSize: 11 }} />
                        <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} unit="%" />
                        <Tooltip formatter={(v) => [`${v}%`, '']} />
                        <Legend wrapperStyle={{ fontSize: 11, paddingTop: 6 }} />
                        <Line
                          type="monotone"
                          dataKey="tw_berjalan"
                          name="TW Berjalan"
                          stroke="#10b981"
                          strokeWidth={2.5}
                          dot={{ r: 4, fill: '#10b981' }}
                          connectNulls
                        />
                        <Line
                          type="monotone"
                          dataKey="tw_sebelumnya"
                          name="TW Sebelumnya"
                          stroke="#94a3b8"
                          strokeWidth={2}
                          strokeDasharray="4 4"
                          dot={{ r: 3, fill: '#94a3b8' }}
                          connectNulls
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  ) : (
                    <p className="text-xs text-slate-400 text-center px-3">
                      Belum ada aktivitas penilaian pada periode ini
                    </p>
                  )}
                </div>
              </div>

              {/* Chart 2: Distribusi Pelaksanaan */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="mb-2">
                  <h3 className="font-extrabold text-slate-900 text-xs sm:text-sm">
                    Distribusi Pelaksanaan
                  </h3>
                  <p className="text-[11px] text-slate-500">Hadir vs Tidak Hadir</p>
                </div>
                <div className="h-56 w-full flex items-center justify-center">
                  {(d.distribusi_pelaksanaan || []).reduce((s, i) => s + Number(i.value || 0), 0) > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={d.distribusi_pelaksanaan}
                          dataKey="value"
                          nameKey="name"
                          cx="50%"
                          cy="45%"
                          innerRadius={50}
                          outerRadius={75}
                          paddingAngle={3}
                        >
                          {d.distribusi_pelaksanaan.map((entry, index) => (
                            <Cell key={`cell-${index}`} fill={entry.color} />
                          ))}
                        </Pie>
                        <Tooltip formatter={(v, name, p) => [`${v} sesi (${p.payload.pct}%)`, name]} />
                        <Legend wrapperStyle={{ fontSize: 11, paddingTop: 4 }} />
                      </PieChart>
                    </ResponsiveContainer>
                  ) : (
                    <p className="text-xs text-slate-400 text-center px-3">
                      Belum ada catatan sesi pada periode ini
                    </p>
                  )}
                </div>
              </div>

              {/* Chart 3: SPPN vs Benchmark */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="mb-2">
                  <h3 className="font-extrabold text-slate-900 text-xs sm:text-sm">
                    SPPN vs Benchmark Lapas
                  </h3>
                  <p className="text-[11px] text-slate-500">Skor WBP vs Rata-rata All-WBP</p>
                </div>
                <div className="h-56 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={d.sppn_benchmark} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                      <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                      <Tooltip formatter={(v) => [`${v}`, 'Skor SPPN']} />
                      <ReferenceLine y={70} stroke="#ef4444" strokeDasharray="3 3" label={{ value: 'Batas (70)', fontSize: 10, fill: '#ef4444' }} />
                      <Bar dataKey="value" radius={[6, 6, 0, 0]}>
                        {d.sppn_benchmark.map((entry, index) => (
                          <Cell key={`sppn-b-${index}`} fill={entry.fill} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {/* Chart 4: PPKS vs Benchmark */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="mb-2">
                  <h3 className="font-extrabold text-slate-900 text-xs sm:text-sm">
                    PPKS vs Benchmark Lapas
                  </h3>
                  <p className="text-[11px] text-slate-500">Skor WBP vs Rata-rata All-WBP</p>
                </div>
                <div className="h-56 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={d.ppks_benchmark} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                      <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                      <YAxis domain={[0, 5]} tick={{ fontSize: 11 }} />
                      <Tooltip formatter={(v) => [`${v}`, 'Skor PPKS']} />
                      <ReferenceLine y={4.0} stroke="#ef4444" strokeDasharray="3 3" label={{ value: 'Batas (4.00)', fontSize: 10, fill: '#ef4444' }} />
                      <Bar dataKey="value" radius={[6, 6, 0, 0]}>
                        {d.ppks_benchmark.map((entry, index) => (
                          <Cell key={`ppks-b-${index}`} fill={entry.fill} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>
          </div>

          {/* ========================================================================= */}
          {/* 5. MATRIKS CAPAIAN PROGRAM & PENILAIAN PPKS PER PROGRAM (2 Pivot Tables)  */}
          {/* ========================================================================= */}
          <div className="space-y-3 pt-2">
            <h2 className="text-sm font-extrabold uppercase tracking-wider text-slate-700 flex items-center gap-2">
              <Layers className="h-4 w-4 text-emerald-700" />
              Matriks Capaian &amp; Penilaian PPKS per Program
            </h2>

            <div className="grid gap-4 lg:grid-cols-2">
              {/* Tabel Program Pivot */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                    <div>
                      <h3 className="font-extrabold text-slate-900 text-sm">
                        Matriks Pelaksanaan Program
                      </h3>
                      <p className="text-[11px] text-slate-500">
                        Kehadiran sesi per bulan dalam triwulan terpilih
                      </p>
                    </div>
                    <span className="rounded-lg bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-800 border border-emerald-200">
                      Program
                    </span>
                  </div>

                  <div className="overflow-x-auto mt-3">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 font-bold">
                          <th className="py-2.5 px-3">Program Pembinaan</th>
                          <th className="py-2.5 px-2 text-center">Bulan 1</th>
                          <th className="py-2.5 px-2 text-center">Bulan 2</th>
                          <th className="py-2.5 px-2 text-center">Bulan 3</th>
                          <th className="py-2.5 px-2 text-center">Hadir / Target</th>
                          <th className="py-2.5 px-3 text-right">Capaian</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {(d.tabel_program_pivot || []).length === 0 ? (
                          <tr>
                            <td colSpan={6} className="py-6 text-center text-xs text-slate-400">
                              Belum ada data program pada periode ini
                            </td>
                          </tr>
                        ) : (
                          d.tabel_program_pivot.map((p, idx) => {
                            const pctNum = Number(p.capaian_num ?? parseFloat(p.avg_pelaksanaan || 0));
                            return (
                              <tr key={idx} className="hover:bg-slate-50/60 transition-colors">
                                <td className="py-2.5 px-3 font-semibold text-slate-800">
                                  <div>{p.program}</div>
                                  {p.bobot ? (
                                    <span className="text-[10px] font-medium text-slate-400">
                                      Bobot {p.bobot}% • Target {p.target_bulanan}/bln
                                    </span>
                                  ) : null}
                                </td>
                                <td className="py-2.5 px-2 text-center text-slate-600 font-mono">
                                  {p.bulan1}
                                </td>
                                <td className="py-2.5 px-2 text-center text-slate-600 font-mono">
                                  {p.bulan2}
                                </td>
                                <td className="py-2.5 px-2 text-center text-slate-600 font-mono">
                                  {p.bulan3}
                                </td>
                                <td className="py-2.5 px-2 text-center font-bold text-slate-900 font-mono whitespace-nowrap">
                                  {p.count} / {p.target ?? '-'}
                                </td>
                                <td className="py-2.5 px-3 text-right">
                                  <span
                                    className={`rounded px-2 py-0.5 font-bold ${
                                      pctNum >= 70
                                        ? 'bg-emerald-50 text-emerald-700'
                                        : pctNum > 0
                                        ? 'bg-amber-50 text-amber-700'
                                        : 'bg-slate-100 text-slate-500'
                                    }`}
                                  >
                                    {p.avg_pelaksanaan}
                                  </span>
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                  <span>Satuan: Kehadiran (Ya) vs Target Periode</span>
                  <span className="font-bold text-slate-700">SPPN = Σ (Ri / Targeti × Wi)</span>
                </div>
              </div>

              {/* Tabel PPKS Pivot per Program */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                    <div>
                      <h3 className="font-extrabold text-slate-900 text-sm">
                        Matriks Penilaian PPKS per Program
                      </h3>
                      <p className="text-[11px] text-slate-500">
                        Rata-rata penilaian kualitatif kepribadian per program (Skala 1.00 - 5.00)
                      </p>
                    </div>
                    <span className="rounded-lg bg-amber-50 px-2 py-1 text-[11px] font-bold text-amber-800 border border-amber-200">
                      PPKS
                    </span>
                  </div>

                  <div className="overflow-x-auto mt-3">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 font-bold">
                          <th className="py-2.5 px-3">Program Pembinaan</th>
                          <th className="py-2.5 px-2 text-center">Bulan 1</th>
                          <th className="py-2.5 px-2 text-center">Bulan 2</th>
                          <th className="py-2.5 px-2 text-center">Bulan 3</th>
                          <th className="py-2.5 px-2 text-center">Rata-rata</th>
                          <th className="py-2.5 px-3 text-right">Predikat</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {(d.tabel_ppks_pivot || []).length === 0 ? (
                          <tr>
                            <td colSpan={6} className="py-6 text-center text-xs text-slate-400">
                              Belum ada data penilaian PPKS pada periode ini
                            </td>
                          </tr>
                        ) : (
                          d.tabel_ppks_pivot.map((dim, idx) => (
                            <tr key={idx} className="hover:bg-slate-50/60 transition-colors">
                              <td className="py-2.5 px-3 font-semibold text-slate-800">
                                {dim.dimensi}
                              </td>
                              <td className="py-2.5 px-2 text-center font-mono text-slate-600">
                                {formatNumber(dim.bulan1, 1)}
                              </td>
                              <td className="py-2.5 px-2 text-center font-mono text-slate-600">
                                {formatNumber(dim.bulan2, 1)}
                              </td>
                              <td className="py-2.5 px-2 text-center font-mono text-slate-600">
                                {formatNumber(dim.bulan3, 1)}
                              </td>
                              <td className="py-2.5 px-2 text-center font-mono font-bold text-slate-900">
                                {formatNumber(dim.avg_nilai, 2)}
                              </td>
                              <td className="py-2.5 px-3 text-right">
                                <span
                                  className={`rounded px-2 py-0.5 font-bold ${
                                    Number(dim.avg_nilai) === 0
                                      ? 'bg-slate-100 text-slate-500'
                                      : Number(dim.avg_nilai) >= 4.0
                                      ? 'bg-emerald-50 text-emerald-700'
                                      : Number(dim.avg_nilai) >= 3.0
                                      ? 'bg-amber-50 text-amber-700'
                                      : 'bg-rose-50 text-rose-700'
                                  }`}
                                >
                                  {dim.status}
                                </span>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                  <span>Skala: 1.00 (Sangat Kurang) s.d 5.00 (Sangat Baik)</span>
                  <span className="font-bold text-emerald-700">Ambang Batas Minimum: 4.00</span>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Profile Details Modal */}
      <Modal
        isOpen={profileModalOpen}
        onClose={() => setProfileModalOpen(false)}
        title={`Profil & Evaluasi Lengkap: ${profileDetails?.nama || d.identitas?.nama}`}
        size="lg"
      >
        {profileLoading ? (
          <LoadingSpinner label="Memuat rincian profil WBP..." />
        ) : (
          <div className="space-y-4">
            <div className="flex items-center gap-4 bg-slate-50 p-4 rounded-2xl border border-slate-200">
              <div className="h-16 w-16 rounded-xl bg-slate-200 flex items-center justify-center shrink-0 overflow-hidden">
                {profileDetails?.foto_wajah ? (
                  <img
                    src={getAssetUrl(profileDetails.foto_wajah)}
                    alt={profileDetails.nama}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <User className="h-8 w-8 text-slate-400" />
                )}
              </div>
              <div className="flex-1">
                <h4 className="text-base font-bold text-slate-900">{profileDetails?.nama}</h4>
                <p className="text-xs font-mono text-slate-500">
                  {profileDetails?.no_registrasi} • {profileDetails?.blok_kamar}
                </p>
                <div className="mt-1 flex items-center gap-3 text-xs text-slate-600">
                  <span>Wali PAS: <strong>{profileDetails?.wali_pas_nama || '-'}</strong></span>
                  <span>•</span>
                  <span>Mitra: <strong>{profileDetails?.mitra_nama || 'Kemenag Ciamis'}</strong></span>
                </div>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="p-3 bg-emerald-50 rounded-xl border border-emerald-200">
                <span className="text-xs text-emerald-700 font-bold uppercase">Skor SPPN</span>
                <div className="text-2xl font-black text-emerald-900 mt-1">
                  {formatNumber(profileDetails?.ringkasan?.sppn?.avgSkor ?? d.sppn?.nilai, 1)} / 100
                </div>
                <p className="text-[11px] text-emerald-700 mt-0.5">Ambang batas 70 (Syarat Remisi/Integrasi)</p>
              </div>

              <div className="p-3 bg-amber-50 rounded-xl border border-amber-200">
                <span className="text-xs text-amber-700 font-bold uppercase">Skor PPKS</span>
                <div className="text-2xl font-black text-amber-900 mt-1">
                  {formatNumber(profileDetails?.ringkasan?.ppks?.nilaiPpks ?? d.ppks?.nilai, 2)} / 5.00
                </div>
                <p className="text-[11px] text-amber-700 mt-0.5">Ambang batas 4.00 (Karakter Spiritual)</p>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setProfileModalOpen(false)}
                className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Tutup
              </button>
              <button
                type="button"
                onClick={handleExportPdf}
                disabled={exporting}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-800"
              >
                <FileDown className="h-4 w-4" />
                Unduh PDF Rapor
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
