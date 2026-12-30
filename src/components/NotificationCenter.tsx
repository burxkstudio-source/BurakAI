import {AlertTriangle, CheckCircle2, Info, Sparkles, X} from 'lucide-react';

export type NoticeTone = 'info' | 'success' | 'warning';

export interface AppNotification {
  id: string;
  title: string;
  message?: string;
  tone: NoticeTone;
  createdAt: number;
}

interface NotificationCenterProps {
  items: AppNotification[];
  onDismiss: (id: string) => void;
}

const TONE_STYLE: Record<
  NoticeTone,
  {icon: typeof Info; accent: string; bar: string; border: string}
> = {
  info: {
    icon: Sparkles,
    accent: 'text-sky-600 bg-sky-50 border-sky-200/70',
    bar: 'bg-gradient-to-r from-sky-500 to-violet-500',
    border: 'border-sky-200/70',
  },
  success: {
    icon: CheckCircle2,
    accent: 'text-emerald-600 bg-emerald-50 border-emerald-200/70',
    bar: 'bg-gradient-to-r from-emerald-500 to-teal-500',
    border: 'border-emerald-200/70',
  },
  warning: {
    icon: AlertTriangle,
    accent: 'text-amber-600 bg-amber-50 border-amber-200/70',
    bar: 'bg-gradient-to-r from-amber-500 to-orange-500',
    border: 'border-amber-200/70',
  },
};

export function NotificationCenter({items, onDismiss}: NotificationCenterProps) {
  if (items.length === 0) return null;

  return (
    <div
      aria-live="polite"
      aria-label="Bildirimler"
      className="pointer-events-none fixed right-4 top-[78px] z-[110] flex w-[min(340px,calc(100vw-2rem))] flex-col gap-2.5"
    >
      {items.map((item) => {
        const cfg = TONE_STYLE[item.tone];
        const Icon = cfg.icon;
        return (
          <div
            key={item.id}
            className={`glass-panel pointer-events-auto relative overflow-hidden rounded-2xl border px-3.5 py-3 animate-message ${cfg.border}`}
          >
            <div className="flex items-start gap-3">
              <div
                className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border ${cfg.accent}`}
              >
                <Icon className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1 pr-5">
                <p className="text-[13px] font-semibold text-slate-900 leading-snug">
                  {item.title}
                </p>
                {item.message && (
                  <p className="mt-0.5 text-[11.5px] text-slate-500 leading-relaxed">
                    {item.message}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => onDismiss(item.id)}
                className="absolute right-2.5 top-2.5 rounded-lg p-1 text-slate-400 transition hover:bg-slate-900/[0.06] hover:text-slate-900"
                aria-label="Bildirimi kapat"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className={`toast-progress absolute bottom-0 left-0 right-0 h-[2px] ${cfg.bar}`} />
          </div>
        );
      })}
    </div>
  );
}
