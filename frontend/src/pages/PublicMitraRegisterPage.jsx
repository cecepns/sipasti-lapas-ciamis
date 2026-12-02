import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, Handshake, Loader2, Send } from 'lucide-react';
import toast from 'react-hot-toast';
import { request, extractErrorMessage } from '@/utils/request';
import { API_ENDPOINTS } from '@/utils/endpoints';

export function PublicMitraRegisterPage() {
  const [form, setForm] = useState({
    nama_lengkap: '',
    role: '',
    nip_nik: '',
    lembaga_instansi: '',
    jabatan: '',
    email: '',
    no_hp: '',
    alamat: '',
    password: '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const isWaliPas = form.role === 'wali_pas';

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (
      !form.nama_lengkap ||
      !form.role ||
      (isWaliPas ? !form.nip_nik : !form.lembaga_instansi) ||
      !form.jabatan ||
      !form.email ||
      !form.no_hp ||
      !form.alamat ||
      !form.password
    ) {
      toast.error('Mohon lengkapi seluruh kolom bertanda bintang (*)');
      return;
    }
    setSubmitting(true);
    try {
      const payload = {
        nama_lengkap: form.nama_lengkap,
        role: form.role,
        peran_asesor: isWaliPas ? 'Wali PAS Pembina' : 'Mitra Pembina Spiritual',
        nip_nik: form.nip_nik,
        lembaga_instansi: isWaliPas ? 'Lapas Kelas IIB Ciamis' : form.lembaga_instansi,
        bidang_keahlian: form.jabatan,
        jabatan: form.jabatan,
        email: form.email,
        no_hp: form.no_hp,
        alamat: form.alamat,
        password: form.password,
      };
      const res = await request.post(API_ENDPOINTS.PUBLIC.MITRA_REGISTER, payload);
      toast.success(res.message || `Registrasi ${isWaliPas ? 'Wali PAS' : 'Mitra'} berhasil dikirim!`);
      setSubmitted(true);
    } catch (err) {
      toast.error(extractErrorMessage(err, 'Gagal mengirim registrasi'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 py-10 px-4">
      <div className="mx-auto max-w-2xl">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-emerald-700 hover:text-emerald-900 mb-6"
        >
          <ArrowLeft className="h-4 w-4" />
          Kembali ke Beranda SIPASTI
        </Link>

        <div className="rounded-3xl bg-white p-6 sm:p-8 shadow-xl border border-slate-200/80">
          {submitted ? (
            <div className="text-center py-6 space-y-4">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
                <CheckCircle2 className="h-9 w-9" />
              </div>
              <h2 className="text-2xl font-extrabold text-slate-900">Registrasi Terkirim!</h2>
              <p className="text-sm text-slate-600 max-w-md mx-auto">
                Terima kasih atas pendaftaran Anda sebagai{' '}
                <strong className="text-emerald-800">{form.peran_asesor || 'Mitra Pembina Spiritual'}</strong>.
                Admin Lapas Kelas IIB Ciamis akan memverifikasi data dan mengaktifkan akun asesor SIPASTI Anda
                (Hak Akses Role: <strong className="text-slate-900">{form.peran_asesor === 'Wali PAS Pembina' ? 'Wali PAS' : 'Mitra Keagamaan'}</strong>).
              </p>
              <div className="pt-2 flex justify-center gap-3">
                <Link
                  to="/"
                  className="rounded-xl border border-slate-200 px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Ke Beranda
                </Link>
                <Link
                  to="/login"
                  className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700"
                >
                  Portal Login
                </Link>
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-4 pb-6 border-b border-slate-100">
                <img
                  src="/logo-sipasti.png"
                  alt="Logo SIPASTI"
                  className="h-14 w-14 rounded-2xl object-contain border border-emerald-100 p-1"
                />
                <div>
                  <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                    <Handshake className="h-3.5 w-3.5" />
                    Kemitraan Pembinaan Spiritual
                  </span>
                  <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900">
                    Buat Akun Baru Mitra / Wali PAS
                  </h1>
                </div>
              </div>

              <form onSubmit={handleSubmit} className="mt-6 space-y-4 max-w-lg mx-auto">
                <div>
                  <label className="block text-sm font-bold text-slate-800 mb-1.5">
                    Nama Lengkap <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={form.nama_lengkap}
                    onChange={(e) => setForm({ ...form, nama_lengkap: e.target.value })}
                    placeholder="Nama Lengkap dan Gelar"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  />
                </div>

                <div>
                  <label className="block text-sm font-bold text-slate-800 mb-1.5">
                    Hak Akses/Peran <span className="text-rose-500">*</span>
                  </label>
                  <select
                    required
                    value={form.role}
                    onChange={(e) => setForm({ ...form, role: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  >
                    <option value="">Pilih Hak Akses/Peran</option>
                    <option value="wali_pas">Wali PAS</option>
                    <option value="mitra">Mitra</option>
                  </select>
                </div>

                {isWaliPas ? (
                  <div>
                    <label className="block text-sm font-bold text-slate-800 mb-1.5">
                      NIP <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={form.nip_nik}
                      onChange={(e) => setForm({ ...form, nip_nik: e.target.value })}
                      placeholder="199XXX XXXXXX XXXX"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="block text-sm font-bold text-slate-800 mb-1.5">
                      Nama Lembaga/Instansi/Organisasi <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={form.lembaga_instansi}
                      onChange={(e) => setForm({ ...form, lembaga_instansi: e.target.value })}
                      placeholder="Lembaga/Instansi/Organisasi"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-sm font-bold text-slate-800 mb-1.5">
                    Jabatan <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={form.jabatan}
                    onChange={(e) => setForm({ ...form, jabatan: e.target.value })}
                    placeholder="Jabatan"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  />
                </div>

                <div>
                  <label className="block text-sm font-bold text-slate-800 mb-1.5">
                    Alamat Email <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="email"
                    required
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    placeholder="nama@email.anda"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  />
                </div>

                <div>
                  <label className="block text-sm font-bold text-slate-800 mb-1.5">
                    No. Whatsapp/Telepon <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={form.no_hp}
                    onChange={(e) => setForm({ ...form, no_hp: e.target.value })}
                    placeholder="081XXXXXXXXX"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  />
                </div>

                <div>
                  <label className="block text-sm font-bold text-slate-800 mb-1.5">
                    Alamat <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={form.alamat}
                    onChange={(e) => setForm({ ...form, alamat: e.target.value })}
                    placeholder="Alamat"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  />
                </div>

                <div>
                  <label className="block text-sm font-bold text-slate-800 mb-1.5">
                    Kata Sandi <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={form.password}
                    onChange={(e) => setForm({ ...form, password: e.target.value })}
                    placeholder="Minimal 6 karakter"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3 text-sm font-bold text-white shadow-md shadow-emerald-600/20 hover:bg-emerald-700 disabled:opacity-60 transition-all"
                >
                  {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                  {submitting
                    ? 'Mengirim Pendaftaran...'
                    : `Kirim Registrasi ${isWaliPas ? 'Wali PAS' : 'Mitra'}`}
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
