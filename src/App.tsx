import {useCallback, useEffect, useState} from 'react';
import {Coins, Menu, Radio, Search, WifiOff} from 'lucide-react';
import type {
  AppSettings,
  AuthUser,
  BanInfo,
  ChatMessage,
  Conversation,
  NavSection,
  PoolModelSnapshot,
  UserProfile,
} from './types';
import {DEFAULT_PROFILE, DEFAULT_SETTINGS, STARTING_COINS} from './types';
import {
  loadCoins,
  loadConversations,
  loadProfile,
  loadSettings,
  saveCoins,
  saveConversations,
  saveProfile,
  saveSettings,
} from './lib/storage';
import {AmbientBackdrop} from './components/AmbientBackdrop';
import {SplashScreen} from './components/SplashScreen';
import {CommandPalette} from './components/CommandPalette';
import {Sidebar} from './components/Sidebar';
import {NeuralChat} from './components/NeuralChat';
import {LiveSphereModal} from './components/LiveSphereModal';
import {StarPopGame} from './components/StarPopGame';
import {ImageStudio} from './components/ImageStudio';
import {WebBuilder} from './components/WebBuilder';
import {SettingsView} from './components/SettingsView';
import {DownloadPage} from './components/DownloadPage';
import {AuthScreen} from './components/AuthScreen';
import {BannedScreen} from './components/BannedScreen';
import {AdminPanel} from './components/AdminPanel';
import {
  NotificationCenter,
  type AppNotification,
  type NoticeTone,
} from './components/NotificationCenter';

const SECTION_META: Record<NavSection, {title: string; subtitle: string}> = {
  chat: {title: 'Burakai-Rebuilded', subtitle: 'Akıllı model havuzu aktif'},
  game: {title: 'Yıldız Patlat', subtitle: 'Günlük kozmik yıldız ve Coin'},
  studio: {title: 'Resim Stüdyosu', subtitle: 'Görsel üretim ve düzenleme'},
  builder: {title: 'Web Oluşturucu', subtitle: 'Canlı HTML & Tailwind stüdyosu'},
  admin: {title: 'Ban & Yönetim', subtitle: 'Cloudflare D1 kullanıcı, mesaj ve IP banları'},
  settings: {title: 'Ayarlar', subtitle: 'Havuz, görünüm ve profil'},
  download: {title: 'Uygulamayı İndir', subtitle: 'Android, PC ve Apple kurulum'},
};

const FALLBACK_POOL: PoolModelSnapshot[] = [
  {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    tier: 'Birincil',
    description: 'En dengeli kalite, hızlı yanıt ve yüksek günlük kullanım limiti.',
    qualityRank: 1,
    limitLabel: 'Yüksek Limit',
    supportsSearch: true,
    supportsThinking: true,
    stats: {
      requests: 0,
      successes: 0,
      rateLimits: 0,
      errors: 0,
      cooldownUntil: 0,
      lastLatencyMs: null,
      lastError: null,
      status: 'ready',
      remainingCooldownSec: 0,
    },
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    tier: 'Yedek',
    description: 'Güçlü akıl yürütme, kodlama ve karmaşık analizler için akıllı yedek.',
    qualityRank: 2,
    limitLabel: 'Geniş Limit',
    supportsSearch: true,
    supportsThinking: true,
    stats: {
      requests: 0,
      successes: 0,
      rateLimits: 0,
      errors: 0,
      cooldownUntil: 0,
      lastLatencyMs: null,
      lastError: null,
      status: 'ready',
      remainingCooldownSec: 0,
    },
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    tier: 'Kota Kalkanı',
    description: 'Kesintisiz sohbet için ultra hızlı ve en yüksek kota kapasiteli model.',
    qualityRank: 3,
    limitLabel: 'Maksimum Limit',
    supportsSearch: true,
    supportsThinking: true,
    stats: {
      requests: 0,
      successes: 0,
      rateLimits: 0,
      errors: 0,
      cooldownUntil: 0,
      lastLatencyMs: null,
      lastError: null,
      status: 'ready',
      remainingCooldownSec: 0,
    },
  },
];

export default function App() {
  const [showSplash, setShowSplash] = useState(true);
  const [commandOpen, setCommandOpen] = useState(false);
  const [activeSection, setActiveSection] = useState<NavSection>('chat');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [liveSphereOpen, setLiveSphereOpen] = useState(false);

  const [conversations, setConversations] = useState<Conversation[]>(() => loadConversations());
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [coins, setCoins] = useState<number>(() => loadCoins());
  const [coinBump, setCoinBump] = useState(false);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [profile, setProfile] = useState<UserProfile>(() => loadProfile());
  const [poolModels, setPoolModels] = useState<PoolModelSnapshot[]>(FALLBACK_POOL);

  const [seedPrompt, setSeedPrompt] = useState<string>('');
  const [incomingBuilderHtml, setIncomingBuilderHtml] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  // Session auth token is kept strictly in React memory (never persisted to localStorage)
  const [authToken, setAuthToken] = useState<string>('');
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [activeBan, setActiveBan] = useState<BanInfo | null>(null);
  const [needsFirstAdmin, setNeedsFirstAdmin] = useState(false);
  const [storageMode, setStorageMode] = useState<'d1' | 'memory'>('memory');
  const [providers, setProviders] = useState<{gemini: boolean; groq: boolean; openai: boolean}>({
    gemini: false,
    groq: false,
    openai: false,
  });

  const pushNotification = useCallback(
    (title: string, message?: string, tone: NoticeTone = 'info') => {
      const id = crypto.randomUUID();
      setNotifications((prev) => [
        ...prev.slice(-2),
        {id, title, message, tone, createdAt: Date.now()},
      ]);
      window.setTimeout(() => {
        setNotifications((prev) => prev.filter((item) => item.id !== id));
      }, 3500);
    },
    []
  );

  // Global Ctrl+K / Cmd+K quick launcher
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    saveConversations(conversations);
  }, [conversations]);

  useEffect(() => {
    saveCoins(coins);
    setCoinBump(true);
    const t = window.setTimeout(() => setCoinBump(false), 380);
    return () => window.clearTimeout(t);
  }, [coins]);

  useEffect(() => {
    saveSettings(settings);
  }, [settings]);

  useEffect(() => {
    saveProfile(profile);
  }, [profile]);

  const fetchAuthStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/status');
      if (!res.ok) return;
      const data = (await res.json()) as {
        storageMode?: 'd1' | 'memory';
        banned?: boolean;
        ban?: BanInfo | null;
        needsFirstAdmin?: boolean;
        providers?: {gemini: boolean; groq: boolean; openai: boolean};
      };
      if (data.storageMode) setStorageMode(data.storageMode);
      if (typeof data.needsFirstAdmin === 'boolean') setNeedsFirstAdmin(data.needsFirstAdmin);
      if (data.providers) setProviders(data.providers);
      if (data.banned && data.ban) {
        setActiveBan(data.ban);
        setAuthToken('');
        setAuthUser(null);
      } else {
        setActiveBan(null);
      }
    } catch {
      // ignore network error during initial status probe
    }
  }, []);

  const fetchPoolStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/pool/status');
      if (!res.ok) return;
      const data = (await res.json()) as {
        models?: PoolModelSnapshot[];
        providers?: {gemini: boolean; groq: boolean; openai: boolean};
        storageMode?: 'd1' | 'memory';
      };
      if (Array.isArray(data.models) && data.models.length > 0) {
        setPoolModels(data.models);
      }
      if (data.providers) setProviders(data.providers);
      if (data.storageMode) setStorageMode(data.storageMode);
    } catch {
      // keep existing fallback snapshot
    }
  }, []);

  const handleBanned = useCallback(
    (ban: BanInfo) => {
      setLiveSphereOpen(false);
      setAuthToken('');
      setAuthUser(null);
      setActiveBan(ban);
      pushNotification('Erişiminiz engellendi', ban.reason, 'warning');
    },
    [pushNotification]
  );

  const handleUnauthorized = useCallback(() => {
    setLiveSphereOpen(false);
    setAuthToken('');
    setAuthUser(null);
    setActiveSection('chat');
    pushNotification('Oturum sona erdi', 'Lütfen yeniden giriş yap.', 'warning');
  }, [pushNotification]);

  const handleLogout = useCallback(async () => {
    const tokenToRevoke = authToken;
    setAuthToken('');
    setAuthUser(null);
    setActiveSection('chat');
    setLiveSphereOpen(false);
    if (tokenToRevoke) {
      try {
        await fetch('/api/auth/logout', {
          method: 'POST',
          headers: {Authorization: `Bearer ${tokenToRevoke}`},
        });
      } catch {
        // ignore
      }
    }
    fetchAuthStatus();
  }, [authToken, fetchAuthStatus]);

  const resetPool = useCallback(async () => {
    if (!authToken) return;
    try {
      const res = await fetch('/api/pool/reset', {
        method: 'POST',
        headers: {Authorization: `Bearer ${authToken}`},
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        models?: PoolModelSnapshot[];
        banned?: boolean;
        ban?: BanInfo;
      };
      if (res.status === 403 && data.banned && data.ban) {
        handleBanned(data.ban);
        return;
      }
      if (res.ok && Array.isArray(data.models)) {
        setPoolModels(data.models);
      }
    } catch {
      // ignore
    }
  }, [authToken, handleBanned, handleUnauthorized]);

  useEffect(() => {
    fetchAuthStatus();
    fetchPoolStatus();
  }, [fetchAuthStatus, fetchPoolStatus]);

  const activeConversation = conversations.find((c) => c.id === activeConversationId) ?? null;

  const handleUpdateMessages = useCallback(
    (convId: string | null, messages: ChatMessage[], firstTitle?: string): string => {
      if (messages.length === 0) {
        setActiveConversationId(null);
        return '';
      }

      if (!convId) {
        const newId = crypto.randomUUID();
        const newConv: Conversation = {
          id: newId,
          title: firstTitle || 'Yeni sohbet',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          messages,
        };
        setConversations((prev) => [newConv, ...prev]);
        setActiveConversationId(newId);
        return newId;
      }

      setConversations((prev) =>
        prev.map((c) =>
          c.id === convId
            ? {
                ...c,
                messages,
                updatedAt: Date.now(),
              }
            : c
        )
      );
      return convId;
    },
    []
  );

  const handleSpendCoins = useCallback(
    (amount: number): boolean => {
      if (coins < amount) return false;
      setCoins((prev) => Math.max(0, Math.round((prev - amount) * 10) / 10));
      return true;
    },
    [coins]
  );

  const handleEarnCoins = useCallback(
    (amount: number) => {
      setCoins((prev) => Math.round((prev + amount) * 10) / 10);
      pushNotification(`+${amount} Coin eklendi`, 'Günlük yıldız ödülü hesabına işlendi.', 'success');
    },
    [pushNotification]
  );

  const handleUpdateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => ({...prev, ...patch}));
  }, []);

  const handleNavigate = useCallback((section: NavSection, seed?: string) => {
    if (seed) setSeedPrompt(seed);
    setActiveSection(section);
  }, []);

  const handleOpenHtmlPreview = useCallback((html: string) => {
    setIncomingBuilderHtml(html);
    setActiveSection('builder');
  }, []);

  const handleResetAllData = useCallback(() => {
    setConversations([]);
    setActiveConversationId(null);
    setCoins(STARTING_COINS);
    setSettings(DEFAULT_SETTINGS);
    setProfile(DEFAULT_PROFILE);
    pushNotification('Yerel veriler sıfırlandı', `Başlangıç bakiyesi ${STARTING_COINS} Coin olarak ayarlandı.`, 'info');
  }, [pushNotification]);

  const headerInfo = SECTION_META[activeSection];

  if (activeBan && !showSplash) {
    return (
      <div className="relative h-[100dvh] w-full overflow-hidden bg-[#F8FAFD] text-slate-900">
        <AmbientBackdrop intensity={settings.ambientEffects} />
        <BannedScreen ban={activeBan} onRetryCheck={fetchAuthStatus} />
      </div>
    );
  }

  if (!authUser || !authToken) {
    return (
      <div className="relative h-[100dvh] w-full overflow-hidden bg-[#F8FAFD] text-slate-900">
        {showSplash && <SplashScreen onDone={() => setShowSplash(false)} />}
        <AmbientBackdrop intensity={settings.ambientEffects} />
        <AuthScreen
          needsFirstAdmin={needsFirstAdmin}
          storageMode={storageMode}
          onAuthenticated={(token, user) => {
            setAuthToken(token);
            setAuthUser(user);
            setActiveBan(null);
            setNeedsFirstAdmin(false);
            fetchPoolStatus();
            pushNotification(
              `Hoş geldin, @${user.username}`,
              user.role === 'admin'
                ? 'Yönetici (admin) erişimin aktif.'
                : 'burakai-rebuilded oturumun açıldı.',
              'success'
            );
          }}
          onBanned={handleBanned}
        />
      </div>
    );
  }

  return (
    <div className="relative flex h-[100dvh] w-full overflow-hidden bg-[#F8FAFD] text-slate-900">
      {showSplash && <SplashScreen onDone={() => setShowSplash(false)} />}

      <AmbientBackdrop intensity={settings.ambientEffects} />

      <div className="relative z-20 h-full shrink-0">
        <Sidebar
          activeSection={activeSection}
          onSelectSection={setActiveSection}
          conversations={conversations}
          activeConversationId={activeConversationId}
          onSelectConversation={(id) => {
            setActiveConversationId(id);
            setActiveSection('chat');
          }}
          onNewChat={() => {
            setActiveConversationId(null);
            setActiveSection('chat');
          }}
          onDeleteConversation={(id) => {
            setConversations((prev) => prev.filter((c) => c.id !== id));
            if (activeConversationId === id) {
              setActiveConversationId(null);
            }
          }}
          profile={profile}
          authUser={authUser}
          onLogout={handleLogout}
          mobileOpen={mobileMenuOpen}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />
      </div>

      <div className="relative z-10 flex min-w-0 flex-1 flex-col">
        {/* Crisp Frosted White Top Bar */}
        <header className="flex h-[66px] shrink-0 items-center justify-between gap-4 border-b border-slate-900/[0.065] bg-white/70 px-4 backdrop-blur-xl md:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="btn-liquid flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-900/10 bg-white text-slate-700 lg:hidden"
              aria-label="Menüyü aç"
            >
              <Menu className="h-4.5 w-4.5" />
            </button>
            <div className="min-w-0">
              <div className="truncate font-display text-[16px] font-bold tracking-[-0.025em] text-slate-900">
                {headerInfo.title}
              </div>
              <div className="hidden truncate text-[11px] font-medium text-slate-500 sm:block">
                {headerInfo.subtitle}
              </div>
            </div>
          </div>

          {/* Center Coin Balance + Quick Search */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              className="btn-liquid hidden h-9 items-center gap-2 rounded-xl border border-slate-900/[0.08] bg-white/90 px-3 text-[12px] font-medium text-slate-500 md:inline-flex whitespace-nowrap shrink-0"
              title="Hızlı Menü (Ctrl+K)"
            >
              <Search className="h-3.5 w-3.5" />
              <span>Hızlı Ara</span>
              <span className="font-mono text-[10.5px] opacity-60">Ctrl K</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveSection('game')}
              className={`coin-badge btn-liquid-amber inline-flex h-9 items-center gap-2 rounded-xl border border-amber-300/85 px-3.5 text-amber-800 whitespace-nowrap shrink-0 ${
                coinBump ? 'coin-bump' : ''
              }`}
              title="Günlük yıldız patlatarak Coin kazan"
            >
              <Coins className="relative z-10 h-4 w-4 shrink-0 text-amber-600" />
              <span className="relative z-10 font-mono text-[13px] font-bold tabular-nums">
                {coins.toFixed(1)}
              </span>
              <span className="relative z-10 hidden text-[10.5px] font-semibold opacity-80 sm:inline">
                COIN
              </span>
            </button>
          </div>

          {/* Right Primary Liquid Water-Fill Action */}
          <button
            type="button"
            onClick={() => setLiveSphereOpen(true)}
            className="fab-tool btn-liquid-primary inline-flex h-9 items-center gap-2 rounded-xl px-4 text-[12.5px] font-semibold whitespace-nowrap shrink-0"
          >
            <Radio className="h-3.5 w-3.5" />
            <span>Canlı Küre</span>
          </button>
        </header>

        <main className="min-h-0 flex-1 overflow-hidden">
          <div key={activeSection} className="h-full animate-view-enter">
            {activeSection === 'chat' && (
              <NeuralChat
                conversation={activeConversation}
                onUpdateMessages={handleUpdateMessages}
                coins={coins}
                onSpendCoins={handleSpendCoins}
                settings={settings}
                onUpdateSettings={handleUpdateSettings}
                poolModels={poolModels}
                onPoolUpdate={setPoolModels}
                onOpenLiveSphere={() => setLiveSphereOpen(true)}
                onNavigate={handleNavigate}
                onOpenHtmlPreview={handleOpenHtmlPreview}
                onNotify={pushNotification}
                authToken={authToken}
                onBanned={handleBanned}
                onUnauthorized={handleUnauthorized}
              />
            )}

            {activeSection === 'game' && (
              <StarPopGame onEarnCoins={handleEarnCoins} soundEnabled={settings.soundEnabled} />
            )}

            {activeSection === 'studio' && (
              <ImageStudio
                seedPrompt={seedPrompt}
                onConsumeSeedPrompt={() => setSeedPrompt('')}
                coins={coins}
                onSpendCoins={handleSpendCoins}
                authToken={authToken}
                onBanned={handleBanned}
                onUnauthorized={handleUnauthorized}
              />
            )}

            {activeSection === 'builder' && (
              <WebBuilder
                seedPrompt={seedPrompt}
                onConsumeSeedPrompt={() => setSeedPrompt('')}
                incomingHtml={incomingBuilderHtml}
                onConsumeIncomingHtml={() => setIncomingBuilderHtml(null)}
                coins={coins}
                onSpendCoins={handleSpendCoins}
                settings={settings}
                onPoolUpdate={setPoolModels}
                authToken={authToken}
                onBanned={handleBanned}
                onUnauthorized={handleUnauthorized}
              />
            )}

            {activeSection === 'admin' && authUser.role === 'admin' && (
              <AdminPanel
                authToken={authToken}
                currentUser={authUser}
                onBanned={handleBanned}
                onUnauthorized={handleUnauthorized}
                onNotify={pushNotification}
              />
            )}

            {activeSection === 'settings' && (
              <SettingsView
                settings={settings}
                onUpdateSettings={handleUpdateSettings}
                poolModels={poolModels}
                onRefreshPool={fetchPoolStatus}
                onResetPool={resetPool}
                profile={profile}
                onUpdateProfile={setProfile}
                conversations={conversations}
                coins={coins}
                onOpenStarGame={() => setActiveSection('game')}
                onResetAllData={handleResetAllData}
                onReplaySplash={() => setShowSplash(true)}
                providers={providers}
                storageMode={storageMode}
              />
            )}

            {activeSection === 'download' && <DownloadPage />}
          </div>
        </main>
      </div>

      <LiveSphereModal
        open={liveSphereOpen}
        onClose={() => setLiveSphereOpen(false)}
        settings={settings}
        coins={coins}
        onSpendCoins={handleSpendCoins}
        authToken={authToken}
        onBanned={handleBanned}
        onUnauthorized={handleUnauthorized}
      />

      <NotificationCenter
        items={notifications}
        onDismiss={(id) => setNotifications((prev) => prev.filter((item) => item.id !== id))}
      />

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        onNavigate={(sec) => setActiveSection(sec)}
        onNewChat={() => {
          setActiveConversationId(null);
          setActiveSection('chat');
        }}
        onOpenLiveSphere={() => setLiveSphereOpen(true)}
        onReplaySplash={() => setShowSplash(true)}
        isAdmin={authUser.role === 'admin'}
      />

      {!isOnline && (
        <div className="fixed bottom-4 left-4 z-[95] flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-[12px] font-semibold text-amber-800 shadow-lg">
          <WifiOff className="h-3.5 w-3.5" />
          Çevrimdışı mod — önbellek kullanılıyor
        </div>
      )}
    </div>
  );
}
