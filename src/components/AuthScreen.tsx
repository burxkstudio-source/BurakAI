import {useState} from 'react';
import {
  AlertCircle,
  Database,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  LogIn,
  ShieldCheck,
  User,
  UserPlus,
} from 'lucide-react';
import type {AuthUser, BanInfo} from '../types';
import {BrandMark} from './BrandMark';

interface AuthScreenProps {
  needsFirstAdmin: boolean;
  storageMode: 'd1' | 'memory';
  onAuthenticated: (token: string, user: AuthUser) => void;
  onBanned: (ban: BanInfo) => void;
}

export function AuthScreen({
  needsFirstAdmin,
  storageMode,
  onAuthenticated,
  onBanned,
}: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'register'>(
    needsFirstAdmin ? 'register' : 'login'
  );
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const switchMode = (next: 'login' | 'register') => {
    setMode(next);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;

    const cleanUser = username.trim().toLowerCase();
    if (!cleanUser || !password) {
      setError('Lütfen kullanıcı adı ve şifreni gir.');
      return;
    }

    if (mode === 'register') {
      if (cleanUser.length < 3) {
        setError('Kullanıcı adı en az 3 karakter olmalıdır.');
        return;
      }
      if (password.length < 6) {
        setError('Şifre en az 6 karakter olmalıdır.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Şifreler birbiriyle eşleşmiyor.');
        return;
      }
    }

    setError(null);
    setLoading(true);
    try {
      const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const res = await fetch(endpoint, {
        method: 'POST',
        credentials: 'include',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({username: cleanUser, password}),
      });

      if (res.status === 405) {
        const isStaticShared = window.location.host.startsWith('ais-pre-');
        setError(
          isStaticShared
            ? `Paylaşılan statik önizleme (${window.location.host}) giriş sunucusunu çalıştırmıyor (HTTP 405). Canlı Dev bağlantısından veya Node.js sunucusundan (npm start) açın.`
            : `Sunucu bu isteği reddetti (HTTP 405 · ${window.location.host}). Canlı Node.js sunucusunun çalıştığından emin olun.`
        );
        return;
      }

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        token?: string;
        user?: AuthUser;
        error?: string;
        banned?: boolean;
        ban?: BanInfo;
      };

      if (res.status === 403 && data.banned && data.ban) {
        onBanned(data.ban);
        return;
      }

      if (!res.ok || !data.token || !data.user) {
        setError(data.error || 'İşlem tamamlanamadı. Bilgilerini kontrol edip tekrar dene.');
        return;
      }

      onAuthenticated(data.token, data.user);
    } catch {
      setError('Sunucuya bağlanılamadı. İnternet bağlantını kontrol edip tekrar dene.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative z-20 flex h-[100dvh] w-full items-center justify-center overflow-y-auto px-4 py-8">
      <div className="glass-panel animate-view-enter w-full max-w-[430px] rounded-[28px] p-6 sm:p-8 shadow-[0_24px_70px_-24px_rgba(37,99,235,0.28)]">
        {/* Brand Header */}
        <div className="flex flex-col items-center text-center">
          <div className="relative mb-4 flex items-center justify-center">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute h-20 w-20 rounded-full bg-gradient-to-tr from-sky-400/25 via-blue-400/15 to-violet-500/25 blur-xl"
            />
            <BrandMark
              size={54}
              className="relative shadow-[0_12px_28px_-10px_rgba(37,99,235,0.38)]"
            />
          </div>

          <h1 className="font-display text-[26px] font-extrabold tracking-[-0.035em] text-slate-900">
            burakai
            <span className="bg-gradient-to-r from-sky-600 to-violet-600 bg-clip-text text-transparent">
              -rebuilded
            </span>
          </h1>
          <p className="mt-1.5 text-[13.5px] text-slate-500">
            Devam etmek için kullanıcı adı ve şifrenle{' '}
            {mode === 'login' ? 'giriş yap.' : 'hesap oluştur.'}
          </p>
        </div>

        {/* Mode Switcher */}
        <div className="mt-6 grid grid-cols-2 gap-1 rounded-2xl border border-slate-900/[0.08] bg-slate-100/80 p-1">
          <button
            type="button"
            onClick={() => switchMode('login')}
            className={`inline-flex items-center justify-center gap-2 rounded-xl py-2.5 text-[13px] font-semibold transition ${
              mode === 'login'
                ? 'bg-white text-slate-950 shadow-sm'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <LogIn className="h-3.5 w-3.5" />
            Giriş Yap
          </button>
          <button
            type="button"
            onClick={() => switchMode('register')}
            className={`inline-flex items-center justify-center gap-2 rounded-xl py-2.5 text-[13px] font-semibold transition ${
              mode === 'register'
                ? 'bg-white text-slate-950 shadow-sm'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <UserPlus className="h-3.5 w-3.5" />
            Kayıt Ol
          </button>
        </div>

        {needsFirstAdmin && mode === 'register' && (
          <div className="mt-4 flex items-start gap-2.5 rounded-2xl border border-sky-200/80 bg-sky-50/90 px-3.5 py-3 text-[12px] leading-relaxed text-sky-800">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-sky-600" />
            <span>
              İlk kayıt olan hesap otomatik olarak <strong>yönetici (admin)</strong> yetkisi alır ve
              Ban & Yönetim sayfasına erişebilir.
            </span>
          </div>
        )}

        {/* Form */}
        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label
              htmlFor="auth-username"
              className="mb-1.5 block text-[12px] font-semibold text-slate-700"
            >
              Kullanıcı Adı
            </label>
            <div className="relative">
              <User className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                id="auth-username"
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="örn: burak_dev"
                className="w-full rounded-xl border border-slate-900/10 bg-white/85 py-3 pl-10 pr-4 text-[14px] text-slate-900 placeholder-slate-400 outline-none transition focus:border-sky-500 focus:bg-white focus:shadow-[0_0_0_3px_rgba(14,165,233,0.12)]"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="auth-password"
              className="mb-1.5 block text-[12px] font-semibold text-slate-700"
            >
              Şifre
            </label>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                id="auth-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="En az 6 karakter"
                className="w-full rounded-xl border border-slate-900/10 bg-white/85 py-3 pl-10 pr-11 text-[14px] text-slate-900 placeholder-slate-400 outline-none transition focus:border-sky-500 focus:bg-white focus:shadow-[0_0_0_3px_rgba(14,165,233,0.12)]"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 rounded-lg p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                aria-label={showPassword ? 'Şifreyi gizle' : 'Şifreyi göster'}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {mode === 'register' && (
            <div>
              <label
                htmlFor="auth-confirm"
                className="mb-1.5 block text-[12px] font-semibold text-slate-700"
              >
                Şifre Tekrar
              </label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  id="auth-confirm"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Şifreni tekrar gir"
                  className="w-full rounded-xl border border-slate-900/10 bg-white/85 py-3 pl-10 pr-4 text-[14px] text-slate-900 placeholder-slate-400 outline-none transition focus:border-sky-500 focus:bg-white focus:shadow-[0_0_0_3px_rgba(14,165,233,0.12)]"
                />
              </div>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50/95 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-rose-700">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="btn-liquid-primary flex w-full items-center justify-center gap-2 rounded-xl py-3.5 text-[14px] font-semibold shadow-[0_14px_30px_-14px_rgba(37,99,235,0.48)] disabled:cursor-not-allowed disabled:opacity-55"
          >
            {loading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Doğrulanıyor...
              </>
            ) : mode === 'login' ? (
              <>
                <LogIn className="h-4 w-4" />
                Giriş Yap
              </>
            ) : (
              <>
                <UserPlus className="h-4 w-4" />
                Hesap Oluştur
              </>
            )}
          </button>
        </form>

        {/* Subtle Storage Mode Note */}
        <div className="mt-5 flex items-center justify-center gap-2 border-t border-slate-900/[0.06] pt-4 text-[11.5px] text-slate-500">
          <Database className="h-3.5 w-3.5 text-sky-600" />
          <span>
            {storageMode === 'd1'
              ? 'Cloudflare D1 veritabanı bağlı'
              : 'Geçici bellek modu (D1 anahtarları bekleniyor)'}
          </span>
        </div>
      </div>
    </div>
  );
}
