import {useState} from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Laptop,
  PlusSquare,
  Share,
  Smartphone,
} from 'lucide-react';
import {DOWNLOAD_LINKS} from '../config/downloads';
import {usePWAInstall} from '../hooks/usePWAInstall';
import {BrandMark} from './BrandMark';

export function DownloadPage() {
  const {isInstallable, isInstalled, install} = usePWAInstall();
  const [infoNotice, setInfoNotice] = useState<string | null>(null);

  const handleUnavailableClick = (platform: string) => {
    setInfoNotice(
      `${platform} indirme bağlantısı henüz eklenmedi. Geliştirici olarak src/config/downloads.ts dosyasındaki "${
        platform === 'Android' ? 'android.url' : 'windows.url'
      }" alanına bağlantını yapıştırman yeterli.`
    );
    window.setTimeout(() => setInfoNotice(null), 6000);
  };

  return (
    <div className="custom-scroll h-full overflow-y-auto p-4 md:p-6 animate-view-enter">
      <div className="mx-auto max-w-5xl space-y-6">
        {/* Hero Header */}
        <div className="glass-panel flex flex-wrap items-center justify-between gap-6 rounded-3xl p-6 md:p-8">
          <div className="max-w-xl">
            <div className="flex items-center gap-3">
              <BrandMark size={42} className="shadow-sm" />
              <div>
                <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 md:text-3xl">
                  burakai<span className="text-sky-600">-rebuilded</span> İndir
                </h1>
                <p className="text-[12.5px] font-medium text-slate-500">
                  Android, Windows PC ve Apple cihazlarda tam ekran deneyim
                </p>
              </div>
            </div>
            <p className="mt-4 text-[14px] leading-relaxed text-slate-600">
              Uygulamayı cihazına kurarak daha hızlı açılış, tam ekran çalışma alanı ve tarayıcı
              çubuksuz akıcı bir yapay zeka deneyimi elde edebilirsin.
            </p>
          </div>

          {isInstalled ? (
            <div className="inline-flex items-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 px-5 py-3 text-[13px] font-semibold text-emerald-700">
              <CheckCircle2 className="h-4.5 w-4.5" />
              Uygulama Zaten Kurulu
            </div>
          ) : isInstallable ? (
            <button
              type="button"
              onClick={install}
              className="btn-liquid-primary inline-flex items-center gap-2 rounded-2xl px-6 py-3.5 text-[14px] font-semibold"
            >
              <Download className="h-4.5 w-4.5" />
              Tarayıcıdan Hemen Kur
            </button>
          ) : null}
        </div>

        {infoNotice && (
          <div className="rounded-2xl border border-sky-200 bg-sky-50 px-4 py-3 text-[13px] font-medium text-sky-900 animate-view-enter">
            {infoNotice}
          </div>
        )}

        {/* Android & Windows Cards */}
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {/* Android */}
          <div className="glass-card flex flex-col justify-between rounded-3xl p-6">
            <div>
              <div className="flex items-start justify-between gap-4">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-emerald-200 bg-emerald-50 text-emerald-600">
                  <Smartphone className="h-6 w-6" />
                </div>
                <span className="font-mono text-[11.5px] font-medium text-slate-500">
                  {DOWNLOAD_LINKS.android.version}
                </span>
              </div>

              <h2 className="mt-4 font-display text-xl font-bold text-slate-900">
                Android (APK)
              </h2>
              <p className="mt-1 text-[12px] font-medium text-emerald-700">
                {DOWNLOAD_LINKS.android.sizeLabel}
              </p>
              <p className="mt-3 text-[13.5px] leading-relaxed text-slate-600">
                {DOWNLOAD_LINKS.android.notes}
              </p>
            </div>

            <div className="mt-6 flex flex-wrap gap-2.5">
              {DOWNLOAD_LINKS.android.url ? (
                <a
                  href={DOWNLOAD_LINKS.android.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-liquid-emerald inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-5 py-3 text-[13.5px] font-semibold text-emerald-800"
                >
                  <Download className="h-4 w-4" />
                  APK İndir
                  <ExternalLink className="h-3.5 w-3.5 opacity-70" />
                </a>
              ) : (
                <button
                  type="button"
                  onClick={() => handleUnavailableClick('Android')}
                  className="btn-liquid-emerald inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-5 py-3 text-[13.5px] font-semibold text-emerald-800"
                >
                  <Download className="h-4 w-4" />
                  Android APK Bağlantısı
                </button>
              )}
              {isInstallable && (
                <button
                  type="button"
                  onClick={install}
                  className="btn-liquid rounded-xl border border-slate-900/10 bg-white px-4 py-3 text-[13px] font-semibold text-slate-700"
                >
                  PWA Kur
                </button>
              )}
            </div>
          </div>

          {/* Windows PC */}
          <div className="glass-card flex flex-col justify-between rounded-3xl p-6">
            <div>
              <div className="flex items-start justify-between gap-4">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-sky-200 bg-sky-50 text-sky-600">
                  <Laptop className="h-6 w-6" />
                </div>
                <span className="font-mono text-[11.5px] font-medium text-slate-500">
                  {DOWNLOAD_LINKS.windows.version}
                </span>
              </div>

              <h2 className="mt-4 font-display text-xl font-bold text-slate-900">
                Windows PC
              </h2>
              <p className="mt-1 text-[12px] font-medium text-sky-700">
                {DOWNLOAD_LINKS.windows.sizeLabel}
              </p>
              <p className="mt-3 text-[13.5px] leading-relaxed text-slate-600">
                {DOWNLOAD_LINKS.windows.notes}
              </p>
            </div>

            <div className="mt-6 flex flex-wrap gap-2.5">
              {DOWNLOAD_LINKS.windows.url ? (
                <a
                  href={DOWNLOAD_LINKS.windows.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-liquid-primary inline-flex flex-1 items-center justify-center gap-2 rounded-xl px-5 py-3 text-[13.5px] font-semibold"
                >
                  <Download className="h-4 w-4" />
                  Windows İçin İndir
                  <ExternalLink className="h-3.5 w-3.5 opacity-70" />
                </a>
              ) : (
                <button
                  type="button"
                  onClick={() => handleUnavailableClick('PC (Windows)')}
                  className="btn-liquid-primary inline-flex flex-1 items-center justify-center gap-2 rounded-xl px-5 py-3 text-[13.5px] font-semibold"
                >
                  <Download className="h-4 w-4" />
                  PC Kurulum Bağlantısı
                </button>
              )}
              {isInstallable && (
                <button
                  type="button"
                  onClick={install}
                  className="btn-liquid rounded-xl border border-slate-900/10 bg-white px-4 py-3 text-[13px] font-semibold text-slate-700"
                >
                  PWA Kur
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Apple / iOS Safari PWA Guide */}
        <div className="glass-panel rounded-3xl p-6 md:p-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-xl font-bold text-slate-900">
                Apple (iPhone / iPad / Mac) Kurulum Adımları
              </h2>
              <p className="mt-1 text-[13px] text-slate-500">
                App Store gerektirmeden Safari üzerinden saniyeler içinde ana ekrana ekle ve gerçek
                bir uygulama gibi kullan.
              </p>
            </div>
            <span className="font-mono text-[11.5px] font-medium text-slate-500">
              iOS & macOS · Safari PWA
            </span>
          </div>

          <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl border border-slate-900/[0.07] bg-white/85 p-4">
              <div className="font-mono text-[11px] font-bold text-sky-600">ADIM 01</div>
              <h3 className="mt-2 font-display text-[15px] font-bold text-slate-900">
                Safari ile Aç
              </h3>
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-slate-600">
                iPhone veya iPad’inde burakai-rebuilded adresini <strong>Safari</strong> tarayıcısında aç.
              </p>
            </div>

            <div className="rounded-2xl border border-slate-900/[0.07] bg-white/85 p-4">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[11px] font-bold text-sky-600">ADIM 02</span>
                <Share className="h-4 w-4 text-sky-600" />
              </div>
              <h3 className="mt-2 font-display text-[15px] font-bold text-slate-900">
                Paylaş Simgesi
              </h3>
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-slate-600">
                Ekranın alt (veya iPad’de üst) çubuğundaki <strong>Paylaş</strong> simgesine dokun.
              </p>
            </div>

            <div className="rounded-2xl border border-slate-900/[0.07] bg-white/85 p-4">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[11px] font-bold text-sky-600">ADIM 03</span>
                <PlusSquare className="h-4 w-4 text-sky-600" />
              </div>
              <h3 className="mt-2 font-display text-[15px] font-bold text-slate-900">
                Ana Ekrana Ekle
              </h3>
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-slate-600">
                Açılan menüde aşağı kaydır ve <strong>Ana Ekrana Ekle</strong> seçeneğine dokun.
              </p>
            </div>

            <div className="rounded-2xl border border-slate-900/[0.07] bg-white/85 p-4">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[11px] font-bold text-emerald-600">ADIM 04</span>
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              </div>
              <h3 className="mt-2 font-display text-[15px] font-bold text-slate-900">
                Ekle & Başlat
              </h3>
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-slate-600">
                Sağ üstteki <strong>Ekle</strong> butonuna bas. Uygulama tam ekran olarak ana ekranında hazır!
              </p>
            </div>
          </div>

          <p className="mt-5 text-[12px] text-slate-500">
            <strong>Mac (macOS Sonoma+):</strong> Safari üst menüsünden{' '}
            <em>Dosya → Dock’a Ekle</em> seçeneğini kullanarak burakai-rebuilded’ı masaüstü uygulaması
            gibi Dock’una sabitleyebilirsin.
          </p>
        </div>
      </div>
    </div>
  );
}
