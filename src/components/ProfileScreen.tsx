import React, { useEffect, useRef, useState } from 'react';
import {
  BadgeCheck,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Disc3,
  ExternalLink,
  GraduationCap,
  Heart,
  ImagePlus,
  ListVideo,
  Loader2,
  Lock,
  LogOut,
  PlayCircle,
  Plus,
  Settings,
  Share2,
  Sparkles,
  Star,
  Trash2,
  User as UserIcon,
  UtensilsCrossed,
  Wallet,
} from 'lucide-react';
import loginBg from '../assets/images/yucine_login_bg_1798662221304.jpg';
import type {
  ThemeMode,
  UserRatingRecord,
  UserWatchList,
  VideoItem,
  WatchProgress,
} from '../../shared/types';
import { formatDuration, formatRemaining } from '../lib/format';
import { isVerifiedAccount } from '../lib/verified';
import { VideoPoster } from './VideoPoster';
import { progressDisplayTitle, workDisplayTitle } from '../../shared/displayTitle';
import { YuCineLogo } from './YuCineLogo';

export type ProfileSubpage =
  | 'root'
  | 'yuapps'
  | 'lists'
  | 'favorites'
  | 'ratings'
  | 'continue'
  | 'edit-profile'
  | 'set-password';

interface ProfileScreenProps {
  userName: string;
  userEmail?: string;
  username?: string;
  userPhoto?: string;
  isGuest: boolean;
  hasPasswordProvider: boolean;
  theme: ThemeMode;
  favorites: VideoItem[];
  lists: UserWatchList[];
  ratings: Record<string, UserRatingRecord>;
  history: WatchProgress[];
  onPlay: (video: VideoItem, queue?: VideoItem[], startAt?: number) => void;
  onRemoveFavorite: (videoKey: string) => Promise<void>;
  onCreateList: (name: string) => Promise<void>;
  onDeleteList: (listId: string) => Promise<void>;
  onRemoveFromList: (listId: string, videoKey: string) => Promise<void>;
  onUpdateRating: (record: UserRatingRecord, stars: number) => Promise<void>;
  onRemoveProgress: (videoKey: string) => Promise<void>;
  onUpdateProfile: (displayName: string, photoUrl: string) => Promise<{ ok: boolean; error?: string }>;
  onUpdatePassword: (
    newPassword: string,
    currentPassword?: string
  ) => Promise<{ ok: boolean; error?: string; mode?: 'linked' | 'updated' }>;
  onOpenSettings: () => void;
  onLogout: () => void;
  subpage?: ProfileSubpage;
  onSubpageChange?: (subpage: ProfileSubpage) => void;
}

const YUAPPS_CATALOG = [
  {
    name: 'YuBooks Reader',
    subtitle: 'leia e ouça seus livros',
    url: 'https://yubooks-reader-yuapps.pages.dev/',
    icon: BookOpen,
    gradient: 'from-blue-500/35 to-indigo-600/35 border-blue-400/30 text-blue-200',
  },
  {
    name: 'Oblivion',
    subtitle: 'músicas e vídeos',
    url: 'https://oblivion-ana.pages.dev/',
    icon: Disc3,
    gradient: 'from-violet-500/35 to-purple-600/35 border-violet-400/30 text-violet-200',
  },
  {
    name: 'StarPlay',
    subtitle: 'músicas e vídeos',
    url: 'https://starplay-2br.pages.dev/',
    icon: Sparkles,
    gradient: 'from-amber-500/30 to-violet-600/35 border-amber-400/30 text-amber-200',
  },
  {
    name: 'YuEstuda',
    subtitle: 'estude para concursos',
    url: 'https://yuestuda-yuapps.pages.dev/',
    icon: GraduationCap,
    gradient: 'from-emerald-500/30 to-teal-600/35 border-emerald-400/30 text-emerald-200',
  },
  {
    name: 'YuFinance',
    subtitle: 'controle seu dinheiro',
    url: 'https://controle-financeiro-yuapps.pages.dev/',
    icon: Wallet,
    gradient: 'from-cyan-500/30 to-blue-600/35 border-cyan-400/30 text-cyan-200',
  },
  {
    name: 'YuFood',
    subtitle: 'cardápio e estoque',
    url: 'https://yufood-yuapps.pages.dev/',
    icon: UtensilsCrossed,
    gradient: 'from-orange-500/30 to-rose-600/35 border-orange-400/30 text-orange-200',
  },
];

export const ProfileScreen: React.FC<ProfileScreenProps> = ({
  userName,
  userEmail,
  username,
  userPhoto,
  isGuest,
  hasPasswordProvider,
  theme,
  favorites,
  lists,
  ratings,
  history,
  onPlay,
  onRemoveFavorite,
  onCreateList,
  onDeleteList,
  onRemoveFromList,
  onUpdateRating,
  onRemoveProgress,
  onUpdateProfile,
  onUpdatePassword,
  onOpenSettings,
  onLogout,
  subpage: controlledSubpage,
  onSubpageChange,
}) => {
  const [internalSubpage, setInternalSubpage] = useState<ProfileSubpage>('root');
  const subpage = controlledSubpage ?? internalSubpage;
  const setSubpage = (next: ProfileSubpage) => {
    setInternalSubpage(next);
    onSubpageChange?.(next);
  };
  const [sharedCopied, setSharedCopied] = useState(false);

  // Edit profile form
  const [editName, setEditName] = useState(userName);
  const [editPhoto, setEditPhoto] = useState(userPhoto || '');
  const [editBusy, setEditBusy] = useState(false);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const [editMsg, setEditMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Password form
  const [curPassword, setCurPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwdBusy, setPwdBusy] = useState(false);
  const [pwdMsg, setPwdMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Lists creation
  const [newListName, setNewListName] = useState('');
  const [creatingList, setCreatingList] = useState(false);

  useEffect(() => {
    setEditName(userName);
    setEditPhoto(userPhoto || '');
  }, [userName, userPhoto]);

  const isLight = theme === 'light';
  const ratingEntries = Object.values(ratings).filter((entry) => Boolean(workDisplayTitle(entry)));
  const continueEntries = history.filter((h) => !h.completed && h.positionSec > 5);
  const handleHandle = username ? `@${username}` : '@convidado';

  const handleShare = async () => {
    const shareUrl = window.location.origin;
    try {
      if (navigator.share) {
        await navigator.share({ title: 'YuCine', url: shareUrl });
        return;
      }
      await navigator.clipboard?.writeText(shareUrl);
      setSharedCopied(true);
      setTimeout(() => setSharedCopied(false), 1800);
    } catch {
      // ignore cancelled share
    }
  };

  const openSubpage = (next: ProfileSubpage) => {
    setEditMsg(null);
    setPwdMsg(null);
    setSubpage(next);
  };

  const handleGalleryPhoto = async (file?: File) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setEditMsg({ ok: false, text: 'Escolha uma imagem da galeria.' });
      return;
    }
    setEditBusy(true);
    setEditMsg(null);
    try {
      const bitmap = await createImageBitmap(file);
      const side = Math.min(bitmap.width, bitmap.height);
      const sx = Math.floor((bitmap.width - side) / 2);
      const sy = Math.floor((bitmap.height - side) / 2);
      let dataUrl = '';
      for (const size of [512, 384, 320, 256]) {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('canvas');
        ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, size, size);
        for (const quality of [0.86, 0.76, 0.66, 0.56]) {
          dataUrl = canvas.toDataURL('image/jpeg', quality);
          if (dataUrl.length <= 190000) break;
        }
        if (dataUrl.length <= 190000) break;
      }
      bitmap.close();
      if (!dataUrl || dataUrl.length > 240000) throw new Error('large');
      setEditPhoto(dataUrl);
    } catch {
      setEditMsg({ ok: false, text: 'Não foi possível usar essa foto. Tente outra imagem.' });
    } finally {
      setEditBusy(false);
      if (photoInputRef.current) photoInputRef.current.value = '';
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editName.trim() || editBusy) return;
    setEditBusy(true);
    setEditMsg(null);
    const res = await onUpdateProfile(editName.trim(), editPhoto.trim());
    setEditBusy(false);
    if (res.ok) {
      setEditMsg({ ok: true, text: 'Perfil atualizado.' });
    } else {
      setEditMsg({ ok: false, text: res.error || 'Não foi possível salvar.' });
    }
  };

  const handleSavePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdMsg(null);
    if (newPassword.length < 6) {
      setPwdMsg({ ok: false, text: 'A senha precisa ter pelo menos 6 caracteres.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwdMsg({ ok: false, text: 'As senhas não conferem.' });
      return;
    }
    setPwdBusy(true);
    const res = await onUpdatePassword(newPassword, hasPasswordProvider ? curPassword : undefined);
    setPwdBusy(false);
    if (res.ok) {
      setCurPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPwdMsg({
        ok: true,
        text: res.mode === 'linked' ? 'Senha definida na sua conta.' : 'Senha alterada com sucesso.',
      });
    } else {
      setPwdMsg({ ok: false, text: res.error || 'Erro ao definir senha.' });
    }
  };

  const handleCreateListSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newListName.trim() || creatingList) return;
    setCreatingList(true);
    await onCreateList(newListName.trim());
    setNewListName('');
    setCreatingList(false);
  };

  const subpageTitles: Record<Exclude<ProfileSubpage, 'root'>, string> = {
    yuapps: 'YuApps',
    lists: 'Minhas listas',
    favorites: 'Favoritos',
    ratings: 'Minhas avaliações',
    continue: 'Continuar assistindo',
    'edit-profile': 'Editar perfil',
    'set-password': 'Definir senha',
  };

  // Dedicated Perfil Subpages (Back ALWAYS returns strictly to Perfil root)
  if (subpage !== 'root') {
    return (
      <div className="min-h-screen yc-bg pb-32">
        <header className="sticky top-0 z-20 flex items-center gap-2.5 px-4 sm:px-7 pb-2.5 yc-safe-header bg-[var(--yc-bg)]/85 backdrop-blur-xl">
          <button
            type="button"
            aria-label="Voltar para o Perfil"
            onClick={() => setSubpage('root')}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)]"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <YuCineLogo size="sm" />
          <h1 className="font-display text-[18px] font-bold tracking-tight text-[var(--yc-text)]">
            {subpageTitles[subpage]}
          </h1>
        </header>

        <div key={subpage} className="mx-auto max-w-2xl px-4 sm:px-7 pt-2 space-y-4 yc-slide-in">
          {subpage === 'yuapps' && (
            <div className="overflow-hidden rounded-[26px] yc-glass-panel yc-divide-y">
              {YUAPPS_CATALOG.map((app) => {
                const AppIcon = app.icon;
                return (
                  <a
                    key={app.name}
                    href={app.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-3.5 px-4 py-4 text-left hover:bg-white/[0.04] transition"
                  >
                    <div
                      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border bg-gradient-to-br backdrop-blur-md ${app.gradient}`}
                    >
                      <AppIcon className="h-5 w-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="font-display text-[15.5px] font-semibold text-[var(--yc-text)]">{app.name}</p>
                      <p className="text-[13px] yc-muted truncate">{app.subtitle}</p>
                    </div>
                    <ExternalLink className="h-4 w-4 yc-muted shrink-0" />
                  </a>
                );
              })}
            </div>
          )}

          {subpage === 'lists' && (
            <div className="space-y-4">
              <form onSubmit={handleCreateListSubmit} className="flex gap-2.5">
                <input
                  type="text"
                  value={newListName}
                  onChange={(e) => setNewListName(e.target.value)}
                  placeholder="Nova lista"
                  className="h-11 flex-1 rounded-full yc-surface px-4 text-[14.5px] text-[var(--yc-text)] placeholder:text-[var(--yc-text-muted)] focus:outline-none focus:border-violet-500"
                />
                <button
                  type="submit"
                  disabled={!newListName.trim() || creatingList}
                  aria-label="Criar lista"
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-gradient-to-r from-blue-600 to-violet-600 text-white disabled:opacity-50"
                >
                  <Plus className="h-5 w-5" />
                </button>
              </form>

              {lists.length === 0 ? (
                <div className="rounded-[26px] yc-glass-panel px-4 py-12 text-center text-[14.5px] yc-muted">
                  Nenhuma lista criada
                </div>
              ) : (
                <div className="space-y-4">
                  {lists.map((list) => (
                    <div key={list.listId} className="overflow-hidden rounded-[26px] yc-glass-panel">
                      <div className="flex items-center justify-between px-4 py-3.5 border-b yc-divider">
                        <div className="min-w-0">
                          <h2 className="truncate font-display text-[16px] font-semibold text-[var(--yc-text)]">
                            {list.name}
                          </h2>
                          <p className="text-[12px] yc-muted font-mono-num">{list.items.length} vídeos</p>
                        </div>
                        <button
                          type="button"
                          aria-label={`Excluir ${list.name}`}
                          onClick={() => void onDeleteList(list.listId)}
                          className="flex h-9 w-9 items-center justify-center rounded-full yc-muted hover:text-rose-400"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>

                      {list.items.length > 0 && (
                        <div className="yc-divide-y">
                          {list.items.map((item) => (
                            <div key={item.videoKey} className="flex items-center gap-3 px-4 py-3">
                              <button
                                type="button"
                                onClick={() => onPlay(item, list.items)}
                                className="flex min-w-0 flex-1 items-center gap-3 text-left"
                              >
                                <div className="h-16 w-12 shrink-0 overflow-hidden rounded-xl border border-[var(--yc-border)]">
                                  <VideoPoster src={item.posterUrl} title={workDisplayTitle(item)} year={item.year} customPoster={item.posterIsCustom} officialPosterOnly directPosterIsOfficial={item.source === 'catalog'} preferWebPoster={Boolean(item.episodes?.length || item.posterSearchTitle)} webPosterTitle={item.posterSearchTitle || item.seriesTitle || item.title} aspect="video" className="h-full w-full" />
                                </div>
                                <div className="min-w-0 flex-1">
                                  <p className="truncate text-[14.5px] font-semibold text-[var(--yc-text)]">{workDisplayTitle(item)}</p>
                                  {item.episodes?.length ? (
                                    <p className="mt-0.5 text-[12px] yc-muted font-mono-num">{item.episodes.length} {item.episodes.length === 1 ? 'episódio' : 'episódios'}</p>
                                  ) : item.duration > 0 && (
                                    <p className="mt-0.5 text-[12px] yc-muted font-mono-num">{formatDuration(item.duration)}</p>
                                  )}
                                </div>
                              </button>
                              <button
                                type="button"
                                aria-label="Remover da lista"
                                onClick={() => void onRemoveFromList(list.listId, item.videoKey)}
                                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-muted hover:text-rose-400"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {subpage === 'favorites' && (
            <div className="overflow-hidden rounded-[26px] yc-glass-panel yc-divide-y">
              {favorites.length === 0 ? (
                <div className="px-4 py-12 text-center text-[14.5px] yc-muted">Nenhum filme favoritado</div>
              ) : (
                favorites.map((item) => (
                  <div key={item.videoKey} className="flex items-center gap-3 px-4 py-3">
                    <button
                      type="button"
                      onClick={() => onPlay(item, favorites)}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left"
                    >
                      <div className="h-16 w-12 shrink-0 overflow-hidden rounded-xl border border-[var(--yc-border)]">
                        <VideoPoster src={item.posterUrl} title={workDisplayTitle(item)} year={item.year} customPoster={item.posterIsCustom} officialPosterOnly directPosterIsOfficial={item.source === 'catalog'} preferWebPoster={Boolean(item.episodes?.length || item.posterSearchTitle)} webPosterTitle={item.posterSearchTitle || item.seriesTitle || item.title} aspect="video" className="h-full w-full" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[14.5px] font-semibold text-[var(--yc-text)]">{workDisplayTitle(item)}</p>
                        <p className="mt-0.5 text-[12px] yc-muted font-mono-num">
                          {[item.episodes?.length ? `${item.episodes.length} ${item.episodes.length === 1 ? 'episódio' : 'episódios'}` : '', item.year, item.genre, item.audioType, !item.episodes?.length && item.duration > 0 ? formatDuration(item.duration) : '']
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>
                    </button>
                    <button
                      type="button"
                      aria-label="Remover dos favoritos"
                      onClick={() => void onRemoveFavorite(item.videoKey)}
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-muted hover:text-rose-400"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))
              )}
            </div>
          )}

          {subpage === 'ratings' && (
            <div className="overflow-hidden rounded-[26px] yc-glass-panel yc-divide-y">
              {ratingEntries.length === 0 ? (
                <div className="px-4 py-12 text-center text-[14.5px] yc-muted">Nenhuma avaliação salva</div>
              ) : (
                ratingEntries.map((record) => (
                  <div key={record.ratingKey} className="flex items-center justify-between gap-3 px-4 py-3.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[15px] font-medium text-[var(--yc-text)]">{workDisplayTitle(record)}</p>
                      {record.comment && (
                        <p className="mt-1 text-[13px] leading-snug yc-muted">{record.comment}</p>
                      )}
                      <div className="mt-1.5 flex items-center gap-1">
                        {[1, 2, 3, 4, 5].map((star) => (
                          <button
                            key={star}
                            type="button"
                            aria-label={`${star} estrelas`}
                            onClick={() => void onUpdateRating(record, star)}
                            className="p-0.5 transition-transform active:scale-90"
                          >
                            <Star
                              className={`h-4.5 w-4.5 ${
                                star <= record.stars ? 'fill-amber-400 text-amber-400' : 'text-[var(--yc-text-muted)]/50'
                              }`}
                            />
                          </button>
                        ))}
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-label="Remover avaliação"
                      onClick={() => void onUpdateRating(record, 0)}
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-muted hover:text-rose-400"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))
              )}
            </div>
          )}

          {subpage === 'continue' && (
            <div className="overflow-hidden rounded-[26px] yc-glass-panel yc-divide-y">
              {continueEntries.length === 0 ? (
                <div className="px-4 py-12 text-center text-[14.5px] yc-muted">Nenhum vídeo em andamento</div>
              ) : (
                continueEntries.map((entry) => {
                  const pct =
                    entry.durationSec > 0 ? Math.min(100, Math.round((entry.positionSec / entry.durationSec) * 100)) : 0;
                  const video: VideoItem = {
                    videoKey: entry.videoKey,
                    source: entry.source,
                    title: progressDisplayTitle(entry),
                    seriesTitle: workDisplayTitle(entry) || undefined,
                    seasonNumber: entry.seasonNumber,
                    episodeNumber: entry.episodeNumber,
                    channelId: entry.channelId,
                    channelName: entry.channelName,
                    posterUrl: entry.posterUrl,
                    streamUrl: entry.streamUrl,
                    duration: entry.durationSec,
                    sizeBytes: 0,
                    year: entry.year,
                  };
                  return (
                    <div key={entry.videoKey} className="flex items-center gap-3 px-4 py-3">
                      <button
                        type="button"
                        onClick={() => onPlay(video, undefined, entry.positionSec)}
                        className="flex min-w-0 flex-1 items-center gap-3 text-left"
                      >
                        <div className="relative h-16 w-12 shrink-0 overflow-hidden rounded-xl border border-[var(--yc-border)]">
                          <VideoPoster src={entry.posterUrl} title={workDisplayTitle(entry) || progressDisplayTitle(entry)} year={entry.year} officialPosterOnly webPosterTitle={workDisplayTitle(entry) || progressDisplayTitle(entry)} aspect="video" className="h-full w-full" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[14.5px] font-semibold text-[var(--yc-text)]">{progressDisplayTitle(entry)}</p>
                          <p className="mt-0.5 text-[12px] yc-muted font-mono-num">
                            {entry.durationSec > 0 ? formatRemaining(entry.positionSec, entry.durationSec) : ''}
                          </p>
                          <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-white/15">
                            <div
                              className="h-full rounded-full bg-gradient-to-r from-violet-500 to-blue-400"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      </button>
                      <button
                        type="button"
                        aria-label="Remover de continuar assistindo"
                        onClick={() => void onRemoveProgress(entry.videoKey)}
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-muted hover:text-rose-400"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {subpage === 'edit-profile' && (
            <form onSubmit={handleSaveProfile} className="rounded-[26px] yc-glass-panel p-5 space-y-5">
              <div className="flex items-center gap-4">
                <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-full ring-2 ring-white/25 yc-icon-ring text-2xl font-bold text-[var(--yc-text)]">
                  {editPhoto ? (
                    <img src={editPhoto} alt={editName} referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                  ) : (
                    <span>{(editName || 'Y').slice(0, 1).toUpperCase()}</span>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <input
                    ref={photoInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => void handleGalleryPhoto(e.target.files?.[0])}
                  />
                  <button
                    type="button"
                    disabled={editBusy}
                    onClick={() => photoInputRef.current?.click()}
                    className="flex h-10 items-center gap-2 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 px-4 text-[13px] font-semibold text-white disabled:opacity-60"
                  >
                    <ImagePlus className="h-4 w-4" />
                    Galeria
                  </button>
                  {editPhoto && (
                    <button
                      type="button"
                      disabled={editBusy}
                      onClick={() => setEditPhoto('')}
                      className="flex h-10 items-center gap-2 rounded-full yc-surface px-4 text-[13px] font-medium text-rose-400 disabled:opacity-60"
                    >
                      <Trash2 className="h-4 w-4" />
                      Remover foto
                    </button>
                  )}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium yc-muted">Nome</label>
                <input
                  type="text"
                  required
                  maxLength={80}
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  placeholder="Seu nome"
                  className="h-12 w-full rounded-2xl yc-surface px-4 text-[15px] text-[var(--yc-text)] focus:outline-none focus:border-violet-500"
                />
              </div>

              {editMsg && (
                <p className={`text-[13.5px] ${editMsg.ok ? 'text-emerald-400' : 'text-rose-400'}`}>{editMsg.text}</p>
              )}

              <button
                type="submit"
                disabled={editBusy || !editName.trim()}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 text-[15px] font-semibold text-white disabled:opacity-60"
              >
                {editBusy && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>Salvar alterações</span>
              </button>
            </form>
          )}

          {subpage === 'set-password' && !isGuest && (
            <form onSubmit={handleSavePassword} className="rounded-[26px] yc-glass-panel p-5 space-y-4">
              {hasPasswordProvider && (
                <div className="space-y-1.5">
                  <label className="block text-[13px] font-medium yc-muted">Senha atual</label>
                  <input
                    type="password"
                    value={curPassword}
                    onChange={(e) => setCurPassword(e.target.value)}
                    placeholder="Senha atual"
                    className="h-12 w-full rounded-2xl yc-surface px-4 text-[15px] text-[var(--yc-text)] focus:outline-none focus:border-violet-500"
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium yc-muted">Nova senha</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Mínimo 6 caracteres"
                  className="h-12 w-full rounded-2xl yc-surface px-4 text-[15px] text-[var(--yc-text)] focus:outline-none focus:border-violet-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium yc-muted">Confirmar senha</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Repita a senha"
                  className="h-12 w-full rounded-2xl yc-surface px-4 text-[15px] text-[var(--yc-text)] focus:outline-none focus:border-violet-500"
                />
              </div>

              {pwdMsg && (
                <p className={`text-[13.5px] ${pwdMsg.ok ? 'text-emerald-400' : 'text-rose-400'}`}>{pwdMsg.text}</p>
              )}

              <button
                type="submit"
                disabled={pwdBusy}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 text-[15px] font-semibold text-white disabled:opacity-60"
              >
                {pwdBusy && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>{hasPasswordProvider ? 'Atualizar senha' : 'Definir senha'}</span>
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  // Perfil Root View matching Reference Image 1 (image_fedba44c.webp)
  const avatarSrc = userPhoto || '';

  const menuRows: Array<{
    id: string;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    onClick: () => void;
    danger?: boolean;
    hidden?: boolean;
  }> = [
    { id: 'lists', label: 'Minhas listas', icon: ListVideo, onClick: () => openSubpage('lists') },
    { id: 'favorites', label: 'Favoritos', icon: Heart, onClick: () => openSubpage('favorites') },
    { id: 'ratings', label: 'Minhas avaliações', icon: Star, onClick: () => openSubpage('ratings') },
    { id: 'continue', label: 'Continuar assistindo', icon: PlayCircle, onClick: () => openSubpage('continue') },
    { id: 'edit-profile', label: 'Editar perfil', icon: UserIcon, onClick: () => openSubpage('edit-profile') },
    { id: 'settings', label: 'Configurações', icon: Settings, onClick: onOpenSettings },
  ];

  return (
    <div className="min-h-screen yc-bg pb-36">
      {/* Top Cat-Cinema Banner fading smoothly into theme background */}
      <div className="relative h-[228px] w-full overflow-hidden select-none">
        <img
          src={loginBg}
          alt=""
          aria-hidden="true"
          className={`h-full w-full object-cover object-center ${isLight ? 'opacity-30' : 'opacity-95'}`}
        />
        <div
          className="absolute inset-0"
          style={{
            background: isLight
              ? 'linear-gradient(180deg, rgba(244,245,249,0.22) 0%, rgba(244,245,249,0.72) 72%, var(--yc-bg) 100%)'
              : 'linear-gradient(180deg, rgba(0,0,0,0.34) 0%, rgba(0,0,0,0.12) 44%, rgba(0,0,0,0.82) 84%, #000000 100%)',
          }}
        />

        {/* Top Bar over Banner */}
        <div
          className="absolute inset-x-0 top-0 z-10 flex items-center justify-between px-4 sm:px-7"
          style={{ paddingTop: 'calc(var(--yc-safe-top) + 14px)' }}
        >
          <YuCineLogo size="sm" wordmarkTone={isLight ? 'auto' : 'light'} />
          <button
            type="button"
            aria-label="Compartilhar"
            onClick={() => void handleShare()}
            className="flex h-10 w-10 items-center justify-center rounded-full yc-surface text-white"
          >
            {sharedCopied ? <Check className="h-4.5 w-4.5 text-emerald-400" /> : <Share2 className="h-4.5 w-4.5" />}
          </button>
        </div>
      </div>

      <div className="relative z-10 mx-auto max-w-2xl px-4 sm:px-7 -mt-12 space-y-4">
        {/* Profile Avatar + Identity + Edit Profile Button */}
        <div className="flex items-end gap-3.5">
          <div className="flex h-[84px] w-[84px] shrink-0 items-center justify-center overflow-hidden rounded-full border-2 border-white/30 bg-black/50 shadow-2xl">
            {avatarSrc ? (
              <img src={avatarSrc} alt={userName} referrerPolicy="no-referrer" className="h-full w-full object-cover" />
            ) : (
              <span className="text-3xl font-bold text-white">{(userName || 'Y').slice(0, 1).toUpperCase()}</span>
            )}
          </div>

          <div className="min-w-0 flex-1 pb-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <h1 className="truncate font-display text-[22px] font-bold leading-tight text-[var(--yc-text)]">
                {userName}
              </h1>
              {!isGuest && isVerifiedAccount(userEmail) && <BadgeCheck aria-label="Conta verificada" className="h-4.5 w-4.5 shrink-0 text-violet-400 fill-violet-500/20" />}
            </div>
            <p className="truncate text-[13px] yc-muted">{handleHandle}</p>
          </div>

          <button
            type="button"
            onClick={() => openSubpage('edit-profile')}
            className="mb-1 h-9 shrink-0 rounded-full yc-surface px-4 text-[13px] font-medium text-[var(--yc-text)] hover:border-white/25 transition whitespace-nowrap"
          >
            Editar perfil
          </button>
        </div>

        {/* 3-Column Stats Liquid Glass Bar */}
        <div className="grid grid-cols-3 overflow-hidden rounded-[22px] yc-glass-panel">
          <button
            type="button"
            onClick={() => openSubpage('favorites')}
            className="py-3.5 px-2 text-center hover:bg-white/[0.04] transition"
            style={{ borderRight: '1px solid var(--yc-divider)' }}
          >
            <p className="font-display text-[20px] font-bold leading-none text-[var(--yc-text)] font-mono-num">
              {favorites.length}
            </p>
            <p className="mt-1.5 text-[12px] yc-muted">Favoritos</p>
          </button>
          <button
            type="button"
            onClick={() => openSubpage('lists')}
            className="py-3.5 px-2 text-center hover:bg-white/[0.04] transition"
            style={{ borderRight: '1px solid var(--yc-divider)' }}
          >
            <p className="font-display text-[20px] font-bold leading-none text-[var(--yc-text)] font-mono-num">
              {lists.length}
            </p>
            <p className="mt-1.5 text-[12px] yc-muted">Listas</p>
          </button>
          <button
            type="button"
            onClick={() => openSubpage('ratings')}
            className="py-3.5 px-2 text-center hover:bg-white/[0.04] transition"
          >
            <p className="font-display text-[20px] font-bold leading-none text-[var(--yc-text)] font-mono-num">
              {ratingEntries.length}
            </p>
            <p className="mt-1.5 text-[12px] yc-muted">Avaliações</p>
          </button>
        </div>

        {/* Clean YuApps Glass Card (text + chevron only, no app icons inside) */}
        <button
          type="button"
          onClick={() => openSubpage('yuapps')}
          className="flex w-full items-center justify-between rounded-[22px] yc-glass-panel px-4.5 py-3.5 text-left hover:bg-white/[0.04] transition"
        >
          <div className="min-w-0">
            <p className="font-display text-[15.5px] font-semibold text-[var(--yc-text)]">YuApps</p>
            <p className="text-[12.5px] yc-muted">Conheça outros apps</p>
          </div>
          <ChevronRight className="h-4.5 w-4.5 yc-muted shrink-0" />
        </button>

        {/* Menu Card (NO Telegram here; hairline dividers) */}
        <div className="overflow-hidden rounded-[24px] yc-glass-panel yc-divide-y">
          {menuRows
            .filter((r) => !r.hidden)
            .map(({ id, label, icon: Icon, onClick, danger }) => (
              <button
                key={id}
                type="button"
                onClick={onClick}
                className={`flex w-full items-center gap-3.5 px-4 py-3 text-left transition ${
                  danger ? 'hover:bg-rose-500/10' : 'hover:bg-white/[0.04]'
                }`}
              >
                <div
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                    danger
                      ? 'bg-rose-500/12 border border-rose-400/20 text-rose-400'
                      : 'yc-icon-ring text-[var(--yc-text)]'
                  }`}
                >
                  <Icon className="h-[17px] w-[17px]" />
                </div>
                <span
                  className={`flex-1 text-[14.5px] font-medium ${
                    danger ? 'text-rose-400' : 'text-[var(--yc-text)]'
                  }`}
                >
                  {label}
                </span>
                <ChevronRight className={`h-4.5 w-4.5 shrink-0 ${danger ? 'text-rose-400/70' : 'yc-muted'}`} />
              </button>
            ))}
        </div>
      </div>
    </div>
  );
};
