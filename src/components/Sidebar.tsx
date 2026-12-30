import {useMemo, useState} from 'react';
import {
  Download,
  Globe,
  Image as ImageIcon,
  LogOut,
  MessageSquare,
  Plus,
  Search,
  Settings,
  ShieldAlert,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type {AuthUser, Conversation, NavSection, UserProfile} from '../types';
import {BrandMark} from './BrandMark';

interface SidebarProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  conversations: Conversation[];
  activeConversationId: string | null;
  onSelectConversation: (id: string) => void;
  onNewChat: () => void;
  onDeleteConversation: (id: string) => void;
  profile: UserProfile;
  authUser: AuthUser | null;
  onLogout: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  icon: typeof MessageSquare;
  accent: string;
  adminOnly?: boolean;
}> = [
  {id: 'chat', label: 'Neural Chat', icon: MessageSquare, accent: 'text-sky-600'},
  {id: 'game', label: 'Yıldız Patlat', icon: Star, accent: 'text-amber-500'},
  {id: 'studio', label: 'Resim Stüdyosu', icon: ImageIcon, accent: 'text-violet-600'},
  {id: 'builder', label: 'Web Oluşturucu', icon: Globe, accent: 'text-emerald-600'},
  {id: 'admin', label: 'Ban & Yönetim', icon: ShieldAlert, accent: 'text-rose-600', adminOnly: true},
  {id: 'settings', label: 'Ayarlar', icon: Settings, accent: 'text-slate-700'},
  {id: 'download', label: 'Uygulamayı İndir', icon: Download, accent: 'text-emerald-600'},
];

export function Sidebar({
  activeSection,
  onSelectSection,
  conversations,
  activeConversationId,
  onSelectConversation,
  onNewChat,
  onDeleteConversation,
  profile,
  authUser,
  onLogout,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const [searchQuery, setSearchQuery] = useState('');

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        c.messages.some((m) => m.content.toLowerCase().includes(q))
    );
  }, [conversations, searchQuery]);

  const visibleNavItems = NAV_ITEMS.filter(
    (item) => !item.adminOnly || authUser?.role === 'admin'
  );

  const displayName = authUser ? `@${authUser.username}` : profile.name;
  const displaySub = authUser
    ? authUser.role === 'admin'
      ? 'Yönetici Hesabı'
      : 'Kullanıcı Hesabı'
    : profile.email;

  const initials = (authUser?.username || profile.name)
    .trim()
    .slice(0, 2)
    .toUpperCase() || 'B';

  const sidebarContent = (
    <aside className="glass-sidebar flex h-full w-[274px] flex-col">
      {/* Brand Lockup */}
      <div className="flex items-center justify-between px-4 py-4">
        <button
          type="button"
          onClick={() => {
            onSelectSection('chat');
            onCloseMobile();
          }}
          className="group flex items-center gap-3 text-left transition hover:opacity-95"
        >
          <BrandMark
            size={38}
            className="shadow-[0_6px_18px_-8px_rgba(37,99,235,0.35)] transition-transform duration-300 group-hover:scale-105"
          />
          <div className="flex flex-col leading-none">
            <span className="font-display text-[15.5px] font-bold tracking-[-0.03em] text-slate-900">
              burakai
              <span className="bg-gradient-to-r from-sky-600 to-violet-600 bg-clip-text text-transparent">
                -rebuilded
              </span>
            </span>
            <span className="mt-1 text-[11px] font-medium text-slate-400">
              AI Workspace
            </span>
          </div>
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-900/[0.06] hover:text-slate-900 lg:hidden"
          aria-label="Menüyü kapat"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Primary Animated Navigation */}
      <nav className="space-y-1 px-3" aria-label="Ana menü">
        {visibleNavItems.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectSection(item.id);
                onCloseMobile();
              }}
              aria-current={active ? 'page' : undefined}
              className={`group relative flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-[13.5px] font-medium whitespace-nowrap ${
                active
                  ? 'bg-gradient-to-r from-sky-50/95 via-white/95 to-violet-50/85 text-slate-950 shadow-[inset_0_0_0_1px_rgba(56,189,248,0.28),0_8px_20px_-14px_rgba(37,99,235,0.4)]'
                  : 'nav-item-glass text-slate-600 hover:text-slate-950'
              }`}
            >
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute left-1 top-2 bottom-2 w-[3px] rounded-full bg-gradient-to-b from-sky-500 via-blue-600 to-violet-500"
                />
              )}
              <Icon
                className={`h-[17px] w-[17px] shrink-0 transition-transform duration-200 group-hover:scale-110 ${
                  active ? item.accent : 'text-slate-500 group-hover:text-sky-600'
                }`}
              />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Hairline Divider */}
      <div className="mx-4 my-3.5 h-px bg-gradient-to-r from-transparent via-slate-900/[0.09] to-transparent" />

      {/* History Header */}
      <div className="flex items-center justify-between px-4 pb-2">
        <span className="text-[11.5px] font-semibold text-slate-400">Geçmiş</span>
        <button
          type="button"
          onClick={() => {
            onNewChat();
            onCloseMobile();
          }}
          className="fab-tool btn-liquid inline-flex items-center gap-1 rounded-lg border border-sky-500/25 bg-sky-50/80 px-2.5 py-1 text-[11.5px] font-semibold text-sky-700 whitespace-nowrap shrink-0"
        >
          <Plus className="h-3.5 w-3.5" />
          Yeni
        </button>
      </div>

      {/* History Search */}
      {conversations.length > 0 && (
        <div className="px-3 pb-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Sohbetlerde ara..."
              className="w-full rounded-lg border border-slate-900/[0.08] bg-white/65 py-1.5 pl-8 pr-2.5 text-[12px] text-slate-800 placeholder-slate-400 outline-none transition focus:border-sky-500/45 focus:bg-white"
            />
          </div>
        </div>
      )}

      {/* History List */}
      <div className="custom-scroll flex-1 space-y-0.5 overflow-y-auto px-2.5 pb-3">
        {filteredConversations.length === 0 ? (
          <div className="px-2 py-6 text-center text-[12px] text-slate-400">
            {conversations.length === 0
              ? 'Henüz kayıtlı sohbet yok.'
              : 'Aramayla eşleşen sohbet bulunamadı.'}
          </div>
        ) : (
          filteredConversations.map((conv) => {
            const isActive = activeSection === 'chat' && conv.id === activeConversationId;
            return (
              <div
                key={conv.id}
                className={`group flex items-center gap-1 rounded-lg px-2.5 py-2 transition ${
                  isActive
                    ? 'bg-sky-500/[0.09] text-slate-950 font-medium'
                    : 'text-slate-600 hover:bg-white/70 hover:text-slate-900'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    onSelectConversation(conv.id);
                    onCloseMobile();
                  }}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                >
                  <MessageSquare className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  <span className="truncate text-[12.5px]">{conv.title}</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteConversation(conv.id);
                  }}
                  className="rounded p-1 text-slate-400 opacity-0 transition hover:bg-rose-500/12 hover:text-rose-600 group-hover:opacity-100 focus:opacity-100"
                  aria-label="Sohbeti sil"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            );
          })
        )}
      </div>

      {/* User Profile & Logout Card */}
      <div className="border-t border-slate-900/[0.065] p-3">
        <div className="glass-card flex w-full items-center gap-2 rounded-xl px-2.5 py-2">
          <button
            type="button"
            onClick={() => {
              onSelectSection('settings');
              onCloseMobile();
            }}
            className="relative z-10 flex min-w-0 flex-1 items-center gap-2.5 text-left"
          >
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-sky-500 via-blue-600 to-violet-600 font-display text-[13px] font-bold text-white shadow-sm">
              {initials}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate font-mono text-[12.5px] font-bold text-slate-900">
                {displayName}
              </div>
              <div
                className={`truncate text-[11px] font-medium ${
                  authUser?.role === 'admin' ? 'text-violet-600' : 'text-slate-500'
                }`}
              >
                {displaySub}
              </div>
            </div>
          </button>
          <button
            type="button"
            onClick={onLogout}
            className="relative z-10 rounded-lg p-2 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600"
            title="Çıkış Yap"
            aria-label="Çıkış Yap"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden h-full lg:block">{sidebarContent}</div>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/28 backdrop-blur-sm"
            onClick={onCloseMobile}
          />
          <div className="relative z-10 h-full">{sidebarContent}</div>
        </div>
      )}
    </>
  );
}
