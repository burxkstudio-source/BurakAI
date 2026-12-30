import {useEffect, useMemo, useRef, useState} from 'react';
import {
  Download,
  Globe,
  Image as ImageIcon,
  MessageSquare,
  Play,
  Plus,
  Radio,
  Search,
  Settings,
  ShieldAlert,
  Star,
  X,
} from 'lucide-react';
import type {NavSection} from '../types';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (section: NavSection) => void;
  onNewChat: () => void;
  onOpenLiveSphere: () => void;
  onReplaySplash: () => void;
  isAdmin?: boolean;
}

export function CommandPalette({
  open,
  onClose,
  onNavigate,
  onNewChat,
  onOpenLiveSphere,
  onReplaySplash,
  isAdmin = false,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const actions = useMemo(
    () => [
      {id: 'new', label: 'Yeni Sohbet Başlat', hint: 'Neural Chat', icon: Plus, run: onNewChat},
      {id: 'live', label: 'Canlı Küre’yi Aç', hint: 'Gerçek zamanlı ses', icon: Radio, run: onOpenLiveSphere},
      {id: 'chat', label: 'Neural Chat', hint: 'Akıllı model havuzu', icon: MessageSquare, run: () => onNavigate('chat')},
      {id: 'game', label: 'Yıldız Patlat', hint: 'Coin kazan', icon: Star, run: () => onNavigate('game')},
      {id: 'studio', label: 'Resim Stüdyosu', hint: 'Görsel üret', icon: ImageIcon, run: () => onNavigate('studio')},
      {id: 'builder', label: 'Web Oluşturucu', hint: 'Canlı HTML üret', icon: Globe, run: () => onNavigate('builder')},
      ...(isAdmin
        ? [{id: 'admin', label: 'Ban & Yönetim', hint: 'Cloudflare D1', icon: ShieldAlert, run: () => onNavigate('admin')}]
        : []),
      {id: 'settings', label: 'Ayarlar & Model Havuzu', hint: 'Tercihler', icon: Settings, run: () => onNavigate('settings')},
      {id: 'download', label: 'Uygulamayı İndir', hint: 'Android, PC & Apple', icon: Download, run: () => onNavigate('download')},
      {id: 'splash', label: 'Açılış Animasyonunu Oynat', hint: 'burakai-rebuilded', icon: Play, run: onReplaySplash},
    ],
    [onNewChat, onOpenLiveSphere, onNavigate, onReplaySplash, isAdmin]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      (a) => a.label.toLowerCase().includes(q) || a.hint.toLowerCase().includes(q)
    );
  }, [actions, query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelected(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  if (!open) return null;

  const handleKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelected((s) => (s + 1) % Math.max(1, filtered.length));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelected((s) => (s - 1 + Math.max(1, filtered.length)) % Math.max(1, filtered.length));
    } else if (e.key === 'Enter' && filtered[selected]) {
      e.preventDefault();
      filtered[selected].run();
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center bg-slate-900/28 px-4 pt-[14vh] backdrop-blur-md"
      onClick={onClose}
    >
      <div
        className="glass-panel w-full max-w-lg overflow-hidden rounded-2xl animate-view-enter"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKey}
      >
        <div className="flex items-center gap-3 border-b border-slate-900/[0.07] px-4 py-3.5">
          <Search className="h-4.5 w-4.5 text-slate-400" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelected(0);
            }}
            placeholder="Araç, sayfa veya komut ara..."
            className="flex-1 bg-transparent text-[14.5px] text-slate-900 placeholder-slate-400 outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-900/[0.06] hover:text-slate-900"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="custom-scroll max-h-[340px] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-[13px] text-slate-400">
              Sonuç bulunamadı.
            </div>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    item.run();
                    onClose();
                  }}
                  className={`flex w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-left transition ${
                    idx === selected
                      ? 'bg-gradient-to-r from-sky-500/12 to-indigo-500/8 text-slate-950'
                      : 'text-slate-700 hover:bg-slate-900/[0.04]'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <div
                      className={`flex h-8 w-8 items-center justify-center rounded-lg ${
                        idx === selected
                          ? 'bg-sky-600 text-white'
                          : 'bg-slate-900/[0.05] text-slate-600'
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                    </div>
                    <span className="text-[13.5px] font-medium">{item.label}</span>
                  </div>
                  <span className="text-[11.5px] text-slate-400">{item.hint}</span>
                </button>
              );
            })
          )}
        </div>
        <div className="flex items-center justify-between border-t border-slate-900/[0.06] bg-slate-50/60 px-4 py-2 text-[11px] font-medium text-slate-400">
          <span>↑↓ Gezin · Enter Seç</span>
          <span>ESC Kapat</span>
        </div>
      </div>
    </div>
  );
}
