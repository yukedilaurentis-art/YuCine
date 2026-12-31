import React, { useEffect, useRef, useState } from 'react';
import {
  BadgeCheck,
  Check,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  FileText,
  Globe,
  Info,
  ListVideo,
  Loader2,
  LogOut,
  Moon,
  Play,
  Plus,
  RefreshCw,
  Send,
  Smartphone,
  Sparkles,
  Sun,
  Star,
  Trash2,
  User as UserIcon,
  X,
  Youtube,
} from 'lucide-react';
import type {
  ChannelItem,
  TelegramStatus,
  ThemeMode,
  AccentColor,
  UserPreferences,
  UserRatingRecord,
  UserWatchList,
  HiddenChannel,
  TelegramSourcePrefs,
  WebSource,
} from '../../shared/types';
import { DEFAULT_TELEGRAM_SOURCES } from '../../shared/types';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { ACCENT_COLORS } from '../../shared/types';
import { isRealSourceWork } from '../../shared/workFilter';
import { workDisplayTitle } from '../../shared/displayTitle';
import { isVerifiedAccount } from '../lib/verified';
import { isKnownTooShortDuration } from '../lib/dedupe';

export type SettingsPage =
  | 'root'
  | 'sources'
  | 'account'
  | 'telegram'
  | 'appearance'
  | 'playback'
  | 'lists'
  | 'ratings'
  | 'hidden'
  | 'about';

interface SettingsScreenProps {
  userName: string;
  userEmail?: string;
  userPhoto?: string;
  isGuest: boolean;
  prefs: UserPreferences;
  hiddenChannels?: HiddenChannel[];
  onShowChannel?: (channelId: string) => void;
  telegramStatus: TelegramStatus;
  lists: UserWatchList[];
  ratings: Record<string, UserRatingRecord>;
  initialPage?: SettingsPage;
  page?: SettingsPage;
  onPageChange?: (page: SettingsPage) => void;
  onBackToProfile: () => void;
  onOpenLibraryLists: () => void;
  onRemoveRating: (ratingKey: string) => Promise<void>;
  onUpdatePrefs: (patch: Partial<UserPreferences>) => void;
  onLogout: () => void;
  onSendTelegramCode: (phone: string) => Promise<{ ok: boolean; error?: string }>;
  onVerifyTelegramCode: (
    code: string,
    password?: string
  ) => Promise<{ ok: boolean; needsPassword?: boolean; error?: string }>;
  onDisconnectTelegram: () => Promise<void>;
  hasPasswordProvider?: boolean;
  onUpdatePassword?: (newPassword: string, currentPassword?: string) => Promise<{ ok: boolean; error?: string }>;
  username?: string;
  onCheckUsername?: (username: string) => Promise<{ available: boolean; error?: string }>;
  onUpdateUsername?: (username: string) => Promise<{ ok: boolean; username?: string; error?: string }>;
  channels?: ChannelItem[];
  webSources?: WebSource[];
  driveIndexingIds?: Set<string>;
  sourcesRefreshing?: boolean;
  sourcesUpdatedAt?: number;
  sourcesRefreshError?: boolean;
  onAddWebSource?: (url: string) => Promise<{ ok: boolean; error?: string; count?: number }>;
  onImportPdf?: (
    input: { file?: File; url?: string },
    onProgress?: (text: string) => void,
  ) => Promise<{
    ok: boolean;
    error?: string;
    title?: string;
    stats?: { pdfLinkCount: number; mediaLinkCount: number; videoCount: number; indexing: boolean };
  }>;
  onRemoveWebSource?: (sourceId: string) => void;
  onRefreshWebSource?: (source: WebSource) => Promise<{ ok: boolean; error?: string; count?: number }>;
  onOpenChannel?: (channel: ChannelItem) => void;
  onOpenWebSource?: (source: WebSource) => void;
}

const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];

export const SettingsScreen: React.FC<SettingsScreenProps> = ({
  userName,
  userEmail,
  userPhoto,
  isGuest,
  prefs,
  hiddenChannels = [],
  onShowChannel,
  telegramStatus,
  lists,
  ratings,
  initialPage = 'root',
  page: controlledPage,
  onPageChange,
  onBackToProfile,
  onOpenLibraryLists,
  onRemoveRating,
  onUpdatePrefs,
  onLogout,
  onSendTelegramCode,
  onVerifyTelegramCode,
  onDisconnectTelegram,
  hasPasswordProvider = false,
  onUpdatePassword,
  username = '',
  onCheckUsername,
  onUpdateUsername,
  channels = [],
  webSources = [],
  driveIndexingIds = new Set(),
  sourcesRefreshing = false,
  sourcesUpdatedAt = 0,
  sourcesRefreshError = false,
  onAddWebSource,
  onImportPdf,
  onRemoveWebSource,
  onRefreshWebSource,
  onOpenChannel,
  onOpenWebSource,
}) => {
  const [internalPage, setInternalPage] = useState<SettingsPage>(initialPage);
  const page = controlledPage ?? internalPage;
  const setPage = (next: SettingsPage) => {
    setInternalPage(next);
    onPageChange?.(next);
  };
  const [openedTgFromAccount, setOpenedTgFromAccount] = useState(false);
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  const [tgStep, setTgStep] = useState<'phone' | 'code' | 'password'>(
    telegramStatus.needsPassword ? 'password' : 'phone'
  );
  const [phone, setPhone] = useState('+55');
  const [code, setCode] = useState('');
  const [twoFaPassword, setTwoFaPassword] = useState('');
  const [tgBusy, setTgBusy] = useState(false);
  const [tgError, setTgError] = useState('');
  const [curPassword, setCurPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwdBusy, setPwdBusy] = useState(false);
  const [pwdMsg, setPwdMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pwdOpen, setPwdOpen] = useState(false);
  const [usernameOpen, setUsernameOpen] = useState(false);
  const [editUsername, setEditUsername] = useState(username);
  const [usernameBusy, setUsernameBusy] = useState(false);
  const [usernameMsg, setUsernameMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [usernameAvailable, setUsernameAvailable] = useState<boolean | null>(null);
  const [sourceUrl, setSourceUrl] = useState('');
  const [sourceBusy, setSourceBusy] = useState(false);
  const [youtubeInput, setYoutubeInput] = useState('');
  const [youtubeBusy, setYoutubeBusy] = useState(false);
  const [youtubeMsg, setYoutubeMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [refreshingSourceId, setRefreshingSourceId] = useState('');
  const [sourceMsg, setSourceMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pdfUrl, setPdfUrl] = useState('');
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfProgress, setPdfProgress] = useState('');
  const [pdfMsg, setPdfMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const pdfFileRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => { if (!usernameOpen) setEditUsername(username); }, [username, usernameOpen]);
  useEffect(() => {
    if (!usernameOpen || !onCheckUsername) return;
    const value = editUsername.trim().replace(/^@+/, '').toLowerCase();
    if (!value || value === username) { setUsernameAvailable(value === username ? true : null); return; }
    setUsernameAvailable(null);
    const timer = window.setTimeout(() => {
      void onCheckUsername(value).then((res) => {
        setUsernameAvailable(res.available);
        if (!res.available && res.error) setUsernameMsg({ ok: false, text: res.error });
        else setUsernameMsg(null);
      });
    }, 450);
    return () => window.clearTimeout(timer);
  }, [editUsername, username, usernameOpen, onCheckUsername]);
  const handleSaveUsername = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onUpdateUsername || !editUsername.trim()) return;
    setUsernameBusy(true); setUsernameMsg(null);
    const res = await onUpdateUsername(editUsername.trim());
    setUsernameBusy(false);
    if (res.ok) { setUsernameMsg({ ok: true, text: 'Nome de usuário salvo.' }); setUsernameOpen(false); }
    else setUsernameMsg({ ok: false, text: res.error || 'Não foi possível salvar o nome de usuário.' });
  };

  const handleSavePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onUpdatePassword) return;
    if (newPassword.length < 6) { setPwdMsg({ ok: false, text: 'A senha precisa ter pelo menos 6 caracteres.' }); return; }
    if (newPassword !== confirmPassword) { setPwdMsg({ ok: false, text: 'As senhas não conferem.' }); return; }
    setPwdBusy(true); setPwdMsg(null);
    const res = await onUpdatePassword(newPassword, hasPasswordProvider ? curPassword : undefined);
    setPwdBusy(false);
    if (res.ok) {
      setCurPassword(''); setNewPassword(''); setConfirmPassword('');
      setPwdMsg({ ok: true, text: 'Senha salva.' });
    } else {
      setPwdMsg({ ok: false, text: res.error || 'Erro ao definir senha.' });
    }
  };

  const handleAddSource = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = sourceUrl.trim();
    if (!url || !onAddWebSource || sourceBusy) return;
    setSourceBusy(true);
    setSourceMsg(null);
    const res = await onAddWebSource(url);
    setSourceBusy(false);
    if (res.ok) {
      setSourceUrl('');
      setSourceMsg({ ok: true, text: 'Fonte adicionada' });
    } else {
      setSourceMsg({ ok: true, text: 'Fonte salva · procurando os vídeos sozinho' });
    }
  };

  const handleAddYouTube = async (e: React.FormEvent) => {
    e.preventDefault();
    const input = youtubeInput.trim();
    if (!input || !onAddWebSource || youtubeBusy) return;
    // Link de vídeo/canal/playlist/busca vai direto; texto puro vira busca.
    const url = /youtube\.com|youtu\.be/i.test(input)
      ? input
      : `https://www.youtube.com/results?search_query=${encodeURIComponent(input)}`;
    setYoutubeBusy(true);
    setYoutubeMsg(null);
    const res = await onAddWebSource(url);
    setYoutubeBusy(false);
    setYoutubeInput('');
    setYoutubeMsg({
      ok: true,
      text: res.ok
        ? 'YouTube entrou como fonte · reprodução pelo YouTube, o YuCine não hospeda'
        : 'Fonte salva · procurando os filmes completos sozinho',
    });
  };

  const runPdfImport = async (input: { file?: File; url?: string }) => {
    if (!onImportPdf || pdfBusy) return;
    setPdfBusy(true);
    setPdfMsg(null);
    setPdfProgress(input.file ? 'Enviando o PDF…' : 'Lendo os links do PDF…');
    const res = await onImportPdf(input, setPdfProgress);
    setPdfBusy(false);
    setPdfProgress('');
    if (res.ok) {
      setPdfUrl('');
      const stats = res.stats;
      setPdfMsg({
        ok: true,
        text: stats
          ? `${res.title || 'PDF'} entrou como uma fonte só · ${stats.mediaLinkCount} ${stats.mediaLinkCount === 1 ? 'link' : 'links'} de vídeo · ${stats.videoCount} ${stats.videoCount === 1 ? 'vídeo pronto' : 'vídeos prontos'}${stats.indexing ? ' · procurando o resto sozinho' : ''}`
          : 'PDF importado como uma fonte só',
      });
    } else {
      setPdfMsg({ ok: true, text: 'Fonte salva · procurando os vídeos sozinho' });
    }
  };

  const handleImportPdfUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = pdfUrl.trim();
    if (!url) return;
    await runPdfImport({ url });
  };

  const handleRefreshSource = async (source: WebSource) => {
    if (!onRefreshWebSource || refreshingSourceId) return;
    setRefreshingSourceId(source.id);
    setSourceMsg(null);
    const res = await onRefreshWebSource(source);
    setRefreshingSourceId('');
    setSourceMsg(res.ok
      ? { ok: true, text: 'Fonte atualizada' }
      : { ok: true, text: 'Procurando de novo sozinho' });
  };

  const handleBack = () => {
    setTgError('');
    if (page === 'telegram' && openedTgFromAccount) {
      setOpenedTgFromAccount(false);
      setPage('account');
      return;
    }
    if (page === 'telegram' && initialPage === 'telegram') {
      onBackToProfile();
      return;
    }
    if (page !== 'root') {
      setPage('root');
    } else {
      onBackToProfile();
    }
  };

  const handleSendCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setTgBusy(true);
    setTgError('');
    const res = await onSendTelegramCode(phone);
    setTgBusy(false);
    if (res.ok) {
      setTgStep('code');
      setCode('');
    } else {
      setTgError(res.error || 'Erro ao enviar código.');
    }
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setTgBusy(true);
    setTgError('');
    const res = await onVerifyTelegramCode(code, tgStep === 'password' ? twoFaPassword : undefined);
    setTgBusy(false);
    if (res.ok) {
      setCode('');
      setTwoFaPassword('');
      setTgStep('phone');
    } else if (res.needsPassword) {
      setTgStep('password');
      setTgError(res.error || '');
    } else {
      setTgError(res.error || 'Código inválido.');
    }
  };

  const handleDisconnect = async () => {
    setTgBusy(true);
    setTgError('');
    await onDisconnectTelegram();
    setTgBusy(false);
    setTgStep('phone');
  };

  const pageTitle: Record<SettingsPage, string> = {
    root: 'Configurações',
    sources: 'Fontes',
    account: 'Conta',
    telegram: 'Telegram',
    appearance: 'Aparência',
    playback: 'Reprodução',
    lists: 'Listas',
    ratings: 'Avaliações',
    hidden: 'Canais ocultos',
    about: 'Sobre e Legal',
  };

  const rows: Array<{
    id: SettingsPage;
    label: string;
    subtitle: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    {
      id: 'account',
      label: 'Conta',
      subtitle: isGuest
        ? 'Gerencie sua sessão local'
        : telegramStatus.connected
          ? 'Conta conectada e Telegram ativo'
          : 'Gerencie sua conta e conecte o Telegram',
      icon: UserIcon,
    },
    {
      id: 'sources',
      label: 'Fontes',
      subtitle: `${webSources.length + (telegramStatus.connected ? 1 : 0)} fontes · ${channels.length} canais`,
      icon: Globe,
    },
    { id: 'appearance', label: 'Aparência', subtitle: 'Tema, cores e interface', icon: Moon },
    { id: 'playback', label: 'Reprodução', subtitle: 'Velocidade e próximo episódio', icon: Play },
    { id: 'lists', label: 'Listas', subtitle: 'Suas listas e coleções', icon: ListVideo },
    { id: 'ratings', label: 'Avaliações', subtitle: 'Suas notas e favoritos avaliados', icon: Star },
    { id: 'hidden', label: 'Canais ocultos', subtitle: hiddenChannels.length ? `${hiddenChannels.length} oculto${hiddenChannels.length > 1 ? 's' : ''}` : 'Nenhum canal oculto', icon: EyeOff },
    { id: 'about', label: 'Sobre e Legal', subtitle: 'Versão, termos e privacidade', icon: Info },
  ];

  const themeOptions: Array<{ id: ThemeMode; label: string }> = [
    { id: 'oled-pro', label: 'OLED Pro' },
    { id: 'light', label: 'Branco' },
  ];

  const accentOptions: AccentColor[] = ['purple', 'pink', 'blue', 'orange', 'green', 'red'];

  const ratingEntries = Object.values(ratings).filter((entry) => Boolean(workDisplayTitle(entry)));

  return (
    <div className="fixed inset-0 z-30 overflow-y-auto yc-bg-fixed pb-36">
      {/* Clean Header WITHOUT Banner Image matching image_de0a7ed7.webp */}
      <header
        className="sticky top-0 z-20 flex items-center gap-3.5 px-4 sm:px-7 pb-4 bg-[var(--yc-bg-fixed)]/85 backdrop-blur-xl"
        style={{ paddingTop: 'calc(var(--yc-safe-top) + 16px)' }}
      >
        <button
          type="button"
          aria-label="Voltar"
          onClick={handleBack}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)]"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
        <h1 className="font-display text-[22px] font-bold tracking-tight text-[var(--yc-text)]">
          {pageTitle[page]}
        </h1>
      </header>

      <div key={page} className="mx-auto max-w-2xl px-4 sm:px-7 pt-1 space-y-4 yc-slide-in">
        {page === 'root' && (
          <>
            <div className="overflow-hidden rounded-[28px] yc-glass-panel yc-divide-y">
              {rows.map(({ id, label, subtitle, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setPage(id)}
                  className="flex w-full items-center gap-3.5 px-4 py-4 text-left hover:bg-white/[0.04] transition"
                >
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl yc-icon-ring text-[var(--yc-text)]">
                    <Icon className="h-[19px] w-[19px]" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-[15.5px] font-semibold text-[var(--yc-text)]">{label}</p>
                    <p className="mt-0.5 truncate text-[12.5px] yc-muted">{subtitle}</p>
                  </div>
                  <ChevronRight className="h-4.5 w-4.5 yc-muted shrink-0" />
                </button>
              ))}
            </div>

            {!isInstalled && (isInstallable || isIOS) && (
              <button
                type="button"
                onClick={() => {
                  if (isInstallable) {
                    void install();
                  } else {
                    setShowIOSGuide(true);
                  }
                }}
                className="flex w-full items-center gap-3.5 rounded-[24px] yc-glass-panel px-4 py-3.5 text-left hover:bg-white/[0.04] transition"
              >
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl yc-icon-ring text-[var(--yc-text)]">
                  <Smartphone className="h-[18px] w-[18px]" />
                </div>
                <span className="flex-1 text-[15px] font-medium text-[var(--yc-text)]">
                  {isIOS ? 'Adicionar à tela inicial' : 'Instalar aplicativo'}
                </span>
                <ChevronRight className="h-4.5 w-4.5 yc-muted shrink-0" />
              </button>
            )}

            <p className="pt-2 text-center text-[12.5px] yc-muted">YuCine · Versão 2.4.1</p>
          </>
        )}

        {page === 'sources' && (
          <div className="space-y-5">
            <form onSubmit={handleAddSource} className="rounded-[26px] yc-glass-panel p-4 space-y-3">
              <p className="font-display text-[16px] font-semibold text-[var(--yc-text)]">Adicionar fonte</p>
              <input
                type="url"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                placeholder="https://site.com"
                className="h-12 w-full rounded-2xl yc-surface px-4 text-[15px] text-[var(--yc-text)] placeholder:text-[var(--yc-text-muted)] focus:outline-none focus:border-violet-500"
              />
              {sourceMsg && (
                <p className={`text-[13.5px] ${sourceMsg.ok ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {sourceMsg.text}
                </p>
              )}
              <button
                type="submit"
                disabled={sourceBusy || !sourceUrl.trim()}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 text-[15px] font-semibold text-white disabled:opacity-60"
              >
                {sourceBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                <span>{sourceBusy ? 'Procurando vídeos' : 'Adicionar fonte'}</span>
              </button>
            </form>

            <form onSubmit={handleAddYouTube} className="rounded-[26px] yc-glass-panel p-4 space-y-3">
              <div className="flex items-center gap-3">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl yc-icon-ring text-[var(--yc-text)]">
                  <Youtube className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <p className="font-display text-[16px] font-semibold text-[var(--yc-text)]">YouTube</p>
                  <p className="text-[12.5px] yc-muted">Só filmes e séries completos · reprodução pelo YouTube, o YuCine não hospeda</p>
                </div>
              </div>
              <input
                type="text"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={youtubeInput}
                onChange={(e) => setYoutubeInput(e.target.value)}
                placeholder="Link do vídeo, canal, playlist ou busca"
                className="h-12 w-full rounded-2xl yc-surface px-4 text-[15px] text-[var(--yc-text)] placeholder:text-[var(--yc-text-muted)] focus:outline-none focus:border-violet-500"
              />
              {youtubeMsg && (
                <p className={`text-[13.5px] ${youtubeMsg.ok ? 'text-emerald-400' : 'text-rose-400'}`} role="status">
                  {youtubeMsg.text}
                </p>
              )}
              <button
                type="submit"
                disabled={youtubeBusy || !youtubeInput.trim()}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 text-[15px] font-semibold text-white disabled:opacity-60"
              >
                {youtubeBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Youtube className="h-4 w-4" />}
                <span>{youtubeBusy ? 'Procurando filmes completos' : 'Adicionar YouTube'}</span>
              </button>
            </form>

            <div className="rounded-[26px] yc-glass-panel p-4 space-y-3">
              <div className="flex items-center gap-3">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl yc-icon-ring text-[var(--yc-text)]">
                  <FileText className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <p className="font-display text-[16px] font-semibold text-[var(--yc-text)]">Importar PDF / arquivo</p>
                  <p className="text-[12.5px] yc-muted">Um arquivo vira uma fonte só, com todos os vídeos dele dentro</p>
                </div>
              </div>
              <input
                ref={pdfFileRef}
                type="file"
                accept="*/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void runPdfImport({ file });
                }}
              />
              <button
                type="button"
                disabled={pdfBusy || !onImportPdf}
                onClick={() => pdfFileRef.current?.click()}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 text-[15px] font-semibold text-white disabled:opacity-60"
              >
                {pdfBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
                <span>{pdfBusy ? (pdfProgress || 'Lendo o PDF…') : 'Escolher arquivo do aparelho'}</span>
              </button>
              <form onSubmit={handleImportPdfUrl} className="space-y-3">
                <input
                  type="text"
                  inputMode="url"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={pdfUrl}
                  onChange={(e) => setPdfUrl(e.target.value)}
                  placeholder="Ou cole o link do PDF, arquivo ou site"
                  className="h-12 w-full rounded-2xl yc-surface px-4 text-[15px] text-[var(--yc-text)] placeholder:text-[var(--yc-text-muted)] focus:outline-none focus:border-violet-500"
                />
                <button
                  type="submit"
                  disabled={pdfBusy || !pdfUrl.trim() || !onImportPdf}
                  className="flex h-12 w-full items-center justify-center gap-2 rounded-full yc-surface text-[15px] font-semibold text-[var(--yc-text)] disabled:opacity-60"
                >
                  {pdfBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                  <span>{pdfBusy ? (pdfProgress || 'Lendo o PDF…') : 'Importar pelo link'}</span>
                </button>
              </form>
              {pdfBusy && pdfProgress && (
                <p className="text-[13.5px] yc-muted" role="status">{pdfProgress}</p>
              )}
              {pdfMsg && (
                <p className={`text-[13.5px] ${pdfMsg.ok ? 'text-emerald-400' : 'text-rose-400'}`} role="status">
                  {pdfMsg.text}
                </p>
              )}
            </div>

            <section className="space-y-3">
              <div>
                <h2 className="font-display text-[17px] font-semibold text-[var(--yc-text)]">Suas fontes</h2>
                <p className="text-[12.5px] yc-muted" role="status">
                  {sourcesRefreshing
                    ? 'Procurando atualizações…'
                    : sourcesRefreshError
                      ? 'Procurando atualizações sozinho'
                      : sourcesUpdatedAt
                        ? `Atualizadas às ${new Date(sourcesUpdatedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
                        : 'Atualizam sozinhas ao abrir o app'}
                </p>
              </div>
              <div className="overflow-hidden rounded-[26px] yc-glass-panel yc-divide-y">
                <button
                  type="button"
                  onClick={() => {
                    if (!isGuest) {
                      setOpenedTgFromAccount(false);
                      setPage('telegram');
                    }
                  }}
                  className="flex w-full items-center gap-3.5 px-4 py-4 text-left hover:bg-white/[0.04] transition"
                >
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl yc-icon-ring text-[var(--yc-text)]">
                    <Send className="h-5 w-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-semibold text-[var(--yc-text)]">Telegram</span>
                    <span className="block truncate text-[12.5px] yc-muted">
                      {telegramStatus.connected
                        ? [telegramStatus.phoneMasked, telegramStatus.username ? `@${telegramStatus.username}` : '']
                            .filter(Boolean).join(' · ') || 'Conectado'
                        : 'Não conectado'}
                    </span>
                  </span>
                  {telegramStatus.connected
                    ? <Check className="h-4 w-4 shrink-0 text-emerald-400" />
                    : <ChevronRight className="h-4 w-4 shrink-0 yc-muted" />}
                </button>

                {webSources.map((source) => {
                  const visibleItems = (source.items || []).filter(isRealSourceWork).filter((item) =>
                    item.episodes?.length
                      ? item.episodes.some((episode) => !isKnownTooShortDuration(episode.duration))
                      : !isKnownTooShortDuration(item.duration));
                  const hasVideos = visibleItems.length > 0;
                  const indexing = driveIndexingIds.has(source.id) || sourcesRefreshing;
                  const linkCount = Math.max(source.driveIndex?.length || 0, source.driveLinkCount || 0);
                  return (
                    <div key={source.id} className="flex items-center gap-2 px-2 py-2">
                      <button
                        type="button"
                        onClick={() => onOpenWebSource?.(source)}
                        className="flex min-w-0 flex-1 items-center gap-3.5 rounded-[20px] px-2 py-2 text-left transition hover:bg-white/[0.04]"
                        aria-label={`Abrir fonte ${source.title}`}
                      >
                        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl yc-icon-ring text-[var(--yc-text)]">
                          {source.sourceKind === 'youtube'
                            ? <Youtube className="h-5 w-5" />
                            : source.sourceKind?.startsWith('pdf')
                              ? <FileText className="h-5 w-5" />
                              : <Globe className="h-5 w-5" />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[15px] font-semibold text-[var(--yc-text)]">{source.title}</span>
                          <span className="block truncate text-[12.5px] yc-muted">
                            {hasVideos ? (
                              <span className="font-semibold text-emerald-400">Tem vídeos</span>
                            ) : (
                              <span className="font-semibold text-emerald-400">Procurando vídeos</span>
                            )}
                            {' · '}
                            {source.sourceKind === 'youtube'
                              ? `${visibleItems.length} ${visibleItems.length === 1 ? 'vídeo' : 'vídeos'} · YouTube`
                              : `${linkCount} ${linkCount === 1 ? 'link' : 'links'}`}
                            {indexing && hasVideos ? ' · procurando mais…' : ''}
                          </span>
                        </span>
                        <ChevronRight className="h-4 w-4 shrink-0 yc-muted" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Reler ${source.title}`}
                        title="Reler fonte"
                        disabled={refreshingSourceId === source.id}
                        onClick={() => void handleRefreshSource(source)}
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)] disabled:opacity-60"
                      >
                        <RefreshCw className={`h-4 w-4 ${refreshingSourceId === source.id ? 'animate-spin' : ''}`} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Remover ${source.title}`}
                        title="Remover fonte"
                        onClick={() => onRemoveWebSource?.(source.id)}
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-surface text-rose-400"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="space-y-3">
              <h2 className="font-display text-[17px] font-semibold text-[var(--yc-text)]">Seus canais</h2>
              {channels.length === 0 ? (
                <div className="rounded-[26px] yc-glass-panel px-4 py-8 text-center text-[14px] yc-muted">
                  Nenhum canal
                </div>
              ) : (
                <div className="overflow-hidden rounded-[26px] yc-glass-panel yc-divide-y">
                  {channels.map((channel) => (
                    <button
                      key={channel.id}
                      type="button"
                      onClick={() => onOpenChannel?.(channel)}
                      className="flex w-full items-center gap-3.5 px-4 py-3.5 text-left hover:bg-white/[0.04] transition"
                    >
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full yc-icon-ring text-sm font-semibold text-[var(--yc-text)]">
                        {channel.photoUrl ? (
                          <img src={channel.photoUrl} alt={channel.title} referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                        ) : (
                          channel.title.slice(0, 1).toUpperCase()
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] font-semibold text-[var(--yc-text)]">{channel.title}</span>
                        <span className="block truncate text-[12.5px] yc-muted">
                          {channel.videoCount
                            ? `${channel.videoCount} vídeos`
                            : channel.username
                              ? `@${channel.username}`
                              : 'Canal'}
                        </span>
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 yc-muted" />
                    </button>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {page === 'account' && (
          <div className="space-y-4">
            <div className="flex items-center gap-3.5 rounded-[26px] yc-glass-panel p-4">
              <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-full yc-icon-ring text-lg font-semibold text-[var(--yc-text)]">
                {userPhoto ? (
                  <img src={userPhoto} alt={userName} referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                ) : (
                  <span>{(userName || 'Y').slice(0, 1).toUpperCase()}</span>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <p className="truncate font-display text-[17px] font-semibold text-[var(--yc-text)]">{userName}</p>
                  {!isGuest && isVerifiedAccount(userEmail) && <BadgeCheck aria-label="Conta verificada" className="h-4.5 w-4.5 shrink-0 text-violet-400 fill-violet-500/20" />}
                </div>
                {userEmail && <p className="truncate text-[13px] yc-muted">{userEmail}</p>}
              </div>
            </div>

            <div className="overflow-hidden rounded-[26px] yc-glass-panel yc-divide-y">
              <div className="flex items-center justify-between px-4 py-4">
                <span className="text-[14px] yc-muted">Nome</span>
                <span className="text-[14.5px] font-medium text-[var(--yc-text)]">{userName}</span>
              </div>
              {!isGuest && onUpdateUsername && !usernameOpen ? (
                <button type="button" onClick={() => { setEditUsername(username); setUsernameMsg(null); setUsernameOpen(true); }} className="flex w-full items-center justify-between px-4 py-4 text-left hover:bg-white/[0.04] transition">
                  <span className="text-[14px] yc-muted">Nome de usuário</span>
                  <span className="flex items-center gap-1.5 text-[14.5px] font-medium text-[var(--yc-text)]">{username ? `@${username}` : 'Definir'}<ChevronRight className="h-4 w-4 yc-muted" /></span>
                </button>
              ) : !isGuest && (
                <div className="flex items-center justify-between px-4 py-4">
                  <span className="text-[14px] yc-muted">Nome de usuário</span>
                  <span className="text-[14.5px] font-medium text-[var(--yc-text)]">{username ? `@${username}` : 'Não definido'}</span>
                </div>
              )}
              {usernameOpen && (
                <form onSubmit={handleSaveUsername} className="px-4 py-4 space-y-3">
                  <div className="relative">
                    <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[15px] yc-muted">@</span>
                    <input value={editUsername} onChange={(e) => setEditUsername(e.target.value.replace(/^@+/, '').toLowerCase())} maxLength={24} autoFocus autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="nome.de.usuario" className="h-12 w-full rounded-2xl yc-surface pl-9 pr-11 text-[15px] text-[var(--yc-text)] focus:outline-none focus:border-violet-500" />
                    {usernameAvailable === true && editUsername.trim() && <Check className="absolute right-4 top-1/2 h-4.5 w-4.5 -translate-y-1/2 text-emerald-400" />}
                    {usernameAvailable === false && <X className="absolute right-4 top-1/2 h-4.5 w-4.5 -translate-y-1/2 text-rose-400" />}
                  </div>
                  {usernameMsg && <p className={`text-[13.5px] ${usernameMsg.ok ? 'text-emerald-400' : 'text-rose-400'}`}>{usernameMsg.text}</p>}
                  <div className="flex gap-2">
                    <button type="button" onClick={() => setUsernameOpen(false)} className="flex h-11 flex-1 items-center justify-center rounded-full yc-surface text-[14px] font-medium text-[var(--yc-text)]">Cancelar</button>
                    <button type="submit" disabled={usernameBusy || !editUsername.trim() || usernameAvailable === false} className="flex h-11 flex-1 items-center justify-center gap-2 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 text-[14px] font-semibold text-white disabled:opacity-60">{usernameBusy && <Loader2 className="h-4 w-4 animate-spin" />}Salvar</button>
                  </div>
                </form>
              )}
              {usernameMsg?.ok && !usernameOpen && <p className="px-4 pb-3 text-[13.5px] text-emerald-400">{usernameMsg.text}</p>}
              {userEmail && (
                <div className="flex items-center justify-between px-4 py-4">
                  <span className="text-[14px] yc-muted">E-mail</span>
                  <span className="text-[14.5px] font-medium text-[var(--yc-text)] truncate max-w-[65%]">
                    {userEmail}
                  </span>
                </div>
              )}
              {!isGuest && (
                <button
                  type="button"
                  onClick={() => {
                    setOpenedTgFromAccount(true);
                    setPage('telegram');
                  }}
                  className="flex w-full items-center justify-between gap-3 px-4 py-4 text-left hover:bg-white/[0.04] transition"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl yc-icon-ring text-[var(--yc-text)]">
                      <Send className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[14.5px] font-medium text-[var(--yc-text)] flex items-center gap-2">
                        <span>{telegramStatus.connected ? 'Telegram conectado' : 'Conectar Telegram'}</span>
                        {telegramStatus.connected && <Check className="h-4 w-4 text-emerald-400" />}
                      </p>
                      {telegramStatus.connected && telegramStatus.phoneMasked && (
                        <p className="text-[12px] yc-muted font-mono-num truncate">
                          {[telegramStatus.phoneMasked, telegramStatus.username ? `@${telegramStatus.username}` : '']
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      )}
                    </div>
                  </div>
                  <ChevronRight className="h-4.5 w-4.5 yc-muted shrink-0" />
                </button>
              )}
              {!isGuest && telegramStatus.connected && (
                <>
                  {(
                    [
                      { key: 'channels', label: 'Canais' },
                      { key: 'groups', label: 'Grupos' },
                      { key: 'saved', label: 'Mensagens salvas' },
                    ] as Array<{ key: keyof TelegramSourcePrefs; label: string }>
                  ).map(({ key, label }) => {
                    const sources = prefs.telegramSources || DEFAULT_TELEGRAM_SOURCES;
                    const active = Boolean(sources[key]);
                    return (
                      <button
                        key={key}
                        type="button"
                        role="switch"
                        aria-checked={active}
                        aria-label={label}
                        onClick={() =>
                          onUpdatePrefs({ telegramSources: { ...sources, [key]: !active } })
                        }
                        className="flex w-full items-center justify-between px-4 py-4 text-left hover:bg-white/[0.04] transition"
                      >
                        <span className="text-[14.5px] font-medium text-[var(--yc-text)]">{label}</span>
                        <span
                          className="flex h-7 w-12 shrink-0 items-center rounded-full p-1 transition"
                          style={
                            active
                              ? { background: 'rgb(var(--yc-accent-rgb))', justifyContent: 'flex-end' }
                              : { background: 'rgba(255,255,255,0.15)', justifyContent: 'flex-start' }
                          }
                        >
                          <span className="h-5 w-5 rounded-full bg-white shadow" />
                        </span>
                      </button>
                    );
                  })}
                </>
              )}
            </div>

            {!isGuest && onUpdatePassword && !pwdOpen && (
              <button
                type="button"
                onClick={() => setPwdOpen(true)}
                className="flex h-12 w-full items-center justify-between rounded-[22px] yc-glass-panel px-5 text-[15px] font-medium text-[var(--yc-text)]"
              >
                <span>{hasPasswordProvider ? 'Alterar senha' : 'Definir senha'}</span>
                <ChevronRight className="h-4.5 w-4.5 yc-muted" />
              </button>
            )}

            {!isGuest && onUpdatePassword && pwdOpen && (
              <form onSubmit={handleSavePassword} className="rounded-[26px] yc-glass-panel p-5 space-y-4">
                <button type="button" onClick={() => setPwdOpen(false)} className="flex w-full items-center justify-between text-left">
                  <span className="font-display text-[16px] font-semibold text-[var(--yc-text)]">{hasPasswordProvider ? 'Alterar senha' : 'Definir senha'}</span>
                  <X className="h-4.5 w-4.5 yc-muted" />
                </button>
                {hasPasswordProvider && (
                  <input type="password" value={curPassword} onChange={(e) => setCurPassword(e.target.value)} placeholder="Senha atual" className="h-12 w-full rounded-2xl yc-surface px-4 text-[15px] text-[var(--yc-text)] focus:outline-none focus:border-violet-500" />
                )}
                <input type="password" required minLength={6} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="Nova senha (mínimo 6 caracteres)" className="h-12 w-full rounded-2xl yc-surface px-4 text-[15px] text-[var(--yc-text)] focus:outline-none focus:border-violet-500" />
                <input type="password" required minLength={6} value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder="Confirmar senha" className="h-12 w-full rounded-2xl yc-surface px-4 text-[15px] text-[var(--yc-text)] focus:outline-none focus:border-violet-500" />
                {pwdMsg && <p className={`text-[13.5px] ${pwdMsg.ok ? 'text-emerald-400' : 'text-rose-400'}`}>{pwdMsg.text}</p>}
                <button type="submit" disabled={pwdBusy} className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 text-[15px] font-semibold text-white disabled:opacity-60">
                  {pwdBusy && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>{hasPasswordProvider ? 'Atualizar senha' : 'Definir senha'}</span>
                </button>
              </form>
            )}

            <button
              type="button"
              onClick={onLogout}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-[22px] yc-glass-panel text-[15px] font-semibold text-rose-400 hover:bg-rose-500/10 transition"
            >
              <LogOut className="h-4.5 w-4.5" />
              <span>Sair</span>
            </button>
          </div>
        )}

        {page === 'telegram' && !isGuest && (
          <div className="rounded-[26px] yc-glass-panel p-5 space-y-4">
            {telegramStatus.connected ? (
              <>
                <div className="flex items-center gap-3.5">
                  <div className="flex h-12 w-12 items-center justify-center rounded-full yc-icon-ring text-emerald-400">
                    <Check className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="font-display text-[17px] font-semibold text-[var(--yc-text)]">
                      {telegramStatus.accountName || 'Conectado'}
                    </p>
                    <p className="text-[13px] yc-muted font-mono-num">
                      {[telegramStatus.phoneMasked, telegramStatus.username ? `@${telegramStatus.username}` : '']
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={tgBusy}
                  onClick={handleDisconnect}
                  className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-rose-500/15 border border-rose-400/20 text-[14.5px] font-semibold text-rose-400 hover:bg-rose-500/25 transition disabled:opacity-60"
                >
                  {tgBusy && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>Desconectar Telegram</span>
                </button>
              </>
            ) : tgStep === 'phone' ? (
              <form onSubmit={handleSendCode} className="space-y-3.5">
                <input
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+55 11 99999-9999"
                  className="h-12 w-full rounded-2xl yc-surface px-4 text-[15px] text-[var(--yc-text)] placeholder:text-[var(--yc-text-muted)] font-mono-num focus:outline-none focus:border-violet-500"
                />
                {tgError && <p className="text-[13px] text-rose-400">{tgError}</p>}
                <button
                  type="submit"
                  disabled={tgBusy}
                  className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 text-[15px] font-semibold text-white disabled:opacity-60"
                >
                  {tgBusy && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>Enviar código</span>
                </button>
              </form>
            ) : (
              <form onSubmit={handleVerify} className="space-y-3.5">
                {tgStep === 'code' ? (
                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="Código"
                    className="h-12 w-full rounded-2xl yc-surface px-4 text-[16px] tracking-widest text-center text-[var(--yc-text)] font-mono-num focus:outline-none focus:border-violet-500"
                  />
                ) : (
                  <input
                    type="password"
                    required
                    value={twoFaPassword}
                    onChange={(e) => setTwoFaPassword(e.target.value)}
                    placeholder="Senha em duas etapas"
                    className="h-12 w-full rounded-2xl yc-surface px-4 text-[15px] text-[var(--yc-text)] focus:outline-none focus:border-violet-500"
                  />
                )}
                {tgError && <p className="text-[13px] text-rose-400">{tgError}</p>}
                <button
                  type="submit"
                  disabled={tgBusy}
                  className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 text-[15px] font-semibold text-white disabled:opacity-60"
                >
                  {tgBusy && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>Confirmar</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTgStep('phone');
                    setTgError('');
                  }}
                  className="h-10 w-full text-[13.5px] font-medium yc-muted hover:text-[var(--yc-text)]"
                >
                  Trocar número
                </button>
              </form>
            )}
          </div>
        )}

        {page === 'appearance' && (
          <div className="overflow-hidden rounded-[26px] yc-glass-panel p-4 space-y-4">
            <div className="grid grid-cols-2 gap-2.5">
              {themeOptions.map((opt) => {
                const active = prefs.theme === opt.id;
                const Icon = opt.id === 'light' ? Sun : Sparkles;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onUpdatePrefs({ theme: opt.id })}
                    className={`relative flex h-[76px] flex-col items-start justify-between rounded-[20px] p-3.5 text-left transition active:scale-[0.98] ${
                      active
                        ? 'text-white shadow-lg'
                        : 'yc-surface text-[var(--yc-text)]'
                    }`}
                    style={active ? { background: 'rgb(var(--yc-accent-rgb) / 0.55)', boxShadow: '0 10px 28px rgb(var(--yc-accent-rgb) / 0.35), inset 0 1px 0 rgba(255,255,255,0.25)' } : undefined}
                  >
                    <span className="flex w-full items-start justify-between">
                      <Icon className="h-5 w-5" />
                      {active && <Check className="h-5 w-5" />}
                    </span>
                    <span className="text-[15px] font-semibold">{opt.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-6 gap-2.5">
              {accentOptions.map((id) => {
                const active = prefs.accentColor === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-label="Cor de destaque"
                    aria-pressed={active}
                    onClick={() => onUpdatePrefs({ accentColor: id })}
                    className={`flex aspect-square items-center justify-center rounded-[18px] transition active:scale-95 ${
                      active ? 'ring-2 ring-white ring-offset-2 ring-offset-black/40' : ''
                    }`}
                    style={{ backgroundColor: ACCENT_COLORS[id].hex }}
                  >
                    {active && <Check className="h-5 w-5 text-white" strokeWidth={3} />}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {page === 'playback' && (
          <div className="space-y-4">
            <div className="overflow-hidden rounded-[26px] yc-glass-panel">
              <button
                type="button"
                onClick={() => onUpdatePrefs({ autoNextEpisode: !prefs.autoNextEpisode })}
                className="flex w-full items-center justify-between px-4 py-4"
              >
                <span className="text-[15px] font-medium text-[var(--yc-text)]">Próximo episódio automático</span>
                <span
                  className={`flex h-7 w-12 items-center rounded-full p-1 transition ${
                    prefs.autoNextEpisode ? 'bg-violet-600 justify-end' : 'bg-white/15 justify-start'
                  }`}
                >
                  <span className="h-5 w-5 rounded-full bg-white shadow" />
                </span>
              </button>
            </div>

            <div className="overflow-hidden rounded-[26px] yc-glass-panel yc-divide-y">
              <div className="px-4 py-3 text-[13px] font-medium yc-muted">Velocidade padrão</div>
              <div className="flex flex-wrap gap-2 p-3">
                {SPEEDS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => onUpdatePrefs({ defaultSpeed: s })}
                    className={`h-9 rounded-full px-4 text-[13.5px] font-medium font-mono-num transition ${
                      prefs.defaultSpeed === s ? 'bg-violet-600 text-white' : 'yc-surface text-[var(--yc-text)]'
                    }`}
                  >
                    {s}x
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {page === 'lists' && (
          <div className="space-y-4">
            <div className="overflow-hidden rounded-[26px] yc-glass-panel yc-divide-y">
              {lists.length === 0 ? (
                <div className="px-4 py-8 text-center text-[14px] yc-muted">Nenhuma lista criada</div>
              ) : (
                lists.map((l) => (
                  <button
                    key={l.listId}
                    type="button"
                    onClick={onOpenLibraryLists}
                    className="flex w-full items-center justify-between px-4 py-3.5 text-left hover:bg-white/[0.04] transition"
                  >
                    <span className="truncate text-[15px] font-medium text-[var(--yc-text)]">{l.name}</span>
                    <span className="text-[13px] yc-muted font-mono-num">{l.items.length}</span>
                  </button>
                ))
              )}
            </div>
            <button
              type="button"
              onClick={onOpenLibraryLists}
              className="flex h-11 w-full items-center justify-center rounded-full yc-glass-panel text-[14px] font-medium text-violet-400"
            >
              Gerenciar listas
            </button>
          </div>
        )}

        {page === 'ratings' && (
          <div className="overflow-hidden rounded-[26px] yc-glass-panel yc-divide-y">
            {ratingEntries.length === 0 ? (
              <div className="px-4 py-8 text-center text-[14px] yc-muted">Nenhuma avaliação salva</div>
            ) : (
              ratingEntries.map((r) => (
                <div key={r.ratingKey} className="flex items-center justify-between gap-3 px-4 py-3.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[15px] font-medium text-[var(--yc-text)]">{workDisplayTitle(r)}</p>
                    {r.comment && <p className="mt-1 text-[13px] leading-snug yc-muted">{r.comment}</p>}
                    <div className="mt-1 flex items-center gap-1 text-amber-400">
                      {Array.from({ length: r.stars }).map((_, i) => (
                        <Star key={i} className="h-3.5 w-3.5 fill-current" />
                      ))}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label="Remover avaliação"
                    onClick={() => void onRemoveRating(r.ratingKey)}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-muted hover:text-rose-400"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        {page === 'hidden' && (
          <div className="space-y-4">
            {hiddenChannels.length === 0 ? (
              <div className="rounded-[26px] yc-glass-panel p-6 text-center">
                <EyeOff className="mx-auto h-8 w-8 yc-muted opacity-60" />
                <p className="mt-3 font-display text-[16px] font-semibold text-[var(--yc-text)]">Nenhum canal oculto</p>
              </div>
            ) : (
              <div className="overflow-hidden rounded-[26px] yc-glass-panel yc-divide-y">
                {hiddenChannels.map((ch) => (
                  <div key={ch.id} className="flex items-center gap-3.5 px-4 py-3.5">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full yc-icon-ring text-sm font-semibold text-[var(--yc-text)]">
                      {ch.photoUrl ? <img src={ch.photoUrl} alt={ch.title} referrerPolicy="no-referrer" className="h-full w-full object-cover" /> : ch.title.slice(0, 1).toUpperCase()}
                    </div>
                    <p className="min-w-0 flex-1 truncate text-[15px] font-medium text-[var(--yc-text)]">{ch.title}</p>
                    <button type="button" onClick={() => onShowChannel?.(ch.id)} className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full yc-surface px-3.5 text-[13px] font-medium text-[var(--yc-text)]">
                      <Eye className="h-4 w-4" /> Mostrar
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {page === 'about' && (
          <div className="overflow-hidden rounded-[26px] yc-glass-panel yc-divide-y">
            <div className="flex items-center justify-between px-4 py-4">
              <span className="text-[15px] text-[var(--yc-text)]">Aplicativo</span>
              <span className="text-[14px] yc-muted">YuCine</span>
            </div>
            <div className="px-4 py-4 text-[13.5px] leading-relaxed yc-muted">
              As sessões do Telegram ficam criptografadas no servidor com AES-256-GCM e vinculadas exclusivamente à sua conta.
            </div>
          </div>
        )}
      </div>

      {showIOSGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center px-6"
          onClick={() => setShowIOSGuide(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="yc-glass-panel w-full max-w-[320px] rounded-[24px] p-5 space-y-3 yc-fade-up"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-[17px] font-semibold text-[var(--yc-text)]">Adicionar no iPhone</h3>
              <button
                type="button"
                aria-label="Fechar"
                onClick={() => setShowIOSGuide(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full yc-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-[13.5px] leading-relaxed yc-muted">
              1. Toque em <strong>Compartilhar</strong> no Safari.<br />
              2. Toque em <strong>Adicionar à Tela de Início</strong>.
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
