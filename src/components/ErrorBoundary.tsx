import {Component, type ErrorInfo, type ReactNode} from 'react';
import {RefreshCw, ShieldAlert} from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export async function clearCachesAndReload() {
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } catch {
    // ignore cleanup failures
  }
  window.location.reload();
}

function isChunkLoadError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /dynamically imported module|ChunkLoadError|Importing a module script failed|Failed to fetch/i.test(
    msg
  );
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {hasError: false, message: ''};

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Beklenmeyen bir yükleme hatası oluştu.',
    };
  }

  componentDidCatch(error: Error, _info: ErrorInfo) {
    if (isChunkLoadError(error)) {
      const flag = 'burakai_chunk_reload_once';
      if (!sessionStorage.getItem(flag)) {
        sessionStorage.setItem(flag, '1');
        clearCachesAndReload();
      }
    }
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-[100dvh] w-full items-center justify-center bg-gradient-to-br from-white via-[#F4F8FF] to-[#F3F0FF] p-6 text-slate-900">
        <div className="w-full max-w-md rounded-3xl border border-slate-900/10 bg-white/90 p-7 text-center shadow-[0_24px_60px_-24px_rgba(37,99,235,0.28)] backdrop-blur-xl">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-sky-50 text-sky-600 ring-1 ring-sky-200/80">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <h1 className="font-display text-xl font-bold tracking-tight text-slate-900">
            Sayfa yüklenirken sorun oluştu
          </h1>
          <p className="mt-2 text-[13.5px] leading-relaxed text-slate-600">
            Eski bir tarayıcı önbelleği veya bağlantı kesintisi buna sebep olmuş olabilir.
            Önbelleği temizleyip yeniden deneyebilirsin.
          </p>
          {this.state.message && (
            <p className="mt-3 rounded-xl bg-slate-50 px-3 py-2 font-mono text-[11px] text-slate-500 break-words">
              {this.state.message.slice(0, 160)}
            </p>
          )}
          <div className="mt-5 flex flex-col gap-2.5 sm:flex-row sm:justify-center">
            <button
              type="button"
              onClick={() => void clearCachesAndReload()}
              className="btn-liquid-primary inline-flex items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-[13px] font-semibold"
            >
              <RefreshCw className="h-4 w-4" />
              Önbelleği Temizle ve Yenile
            </button>
          </div>
        </div>
      </div>
    );
  }
}
