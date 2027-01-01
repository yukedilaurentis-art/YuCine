import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import type {
  ChannelItem,
  DriveIndexEntry,
  HiddenChannel,
  TelegramSourceKind,
  TelegramSourcePrefs,
  SeriesOverride,
  TelegramStatus,
  ThemeMode,
  AccentColor,
  UserPreferences,
  UserRatingRecord,
  MediaKind,
  SourceOpenMode,
  UserWatchList,
  VideoItem,
  VideoSourceOption,
  WatchProgress,
  WebSource,
} from '../shared/types';
import { ACCENT_COLORS, DEFAULT_TELEGRAM_SOURCES } from '../shared/types';
import { BottomNav, type AppTab } from './components/BottomNav';
import { ChannelsScreen } from './components/ChannelsScreen';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HomeScreen, type NovelinhaGroup } from './components/HomeScreen';
import { LibraryScreen, type LibraryTab } from './components/LibraryScreen';
import { LoginScreen } from './components/LoginScreen';
import { ProfileScreen, type ProfileSubpage } from './components/ProfileScreen';
import { SearchScreen } from './components/SearchScreen';
import { CatalogScreen } from './components/CatalogScreen';
import { SourcesScreen, type OfficialSiteTarget } from './components/SourcesScreen';
import { OfficialSiteScreen, OfficialSourceScreen, type OfficialSourceId } from './components/OfficialSourceScreen';
import { fetchCatalogHome, getCachedCatalogHome, getCachedCatalogSearch, isFilmOrSeriesSearchResult, searchCatalog, type CatalogHome } from './lib/catalog';
import { episodeDisplayTitle, progressDisplayTitle, workDisplayTitle } from '../shared/displayTitle';
import { cleanWorkTitle } from '../shared/titleParser';
import { isCodeJunkTitle, isWorkTitle } from '../shared/workFilter';
import { franchiseSearchTerms, titleAliases } from '../shared/ptTitles';
import { canonicalCatalogKey, catalogCardsFromLibraryItems, catalogSearchTerms, findSourceForCatalog, isYouTubeSourceItem, linkCatalogCard, linkCatalogItems, linkSourceItems, mergeSourceCards, overrideChannelsForCatalog, sameWork, sourceCardsFromLibraryItems, withoutYouTubeSourceItems, wrapSourceAsCatalog } from './lib/catalogLink';
import { EpisodeEditModal } from './components/EpisodeEdit';
import { SettingsScreen, type SettingsPage } from './components/SettingsScreen';
import { WebSourceScreen } from './components/WebSourceScreen';
import { VideoPlayerOverlay } from './components/VideoPlayerOverlay';
import { GoogleDriveScreen } from './components/GoogleDriveScreen';
import { GoogleDocsScreen } from './components/GoogleDocsScreen';
import { YuCineLogo } from './components/YuCineLogo';
import {
  attachGoogleTokenAuthListener,
  clearGoogleAccessToken,
  getGoogleAccessToken,
  persistBrowserSession,
  restoreBrowserSession,
  restoreGoogleWorkspace,
  syncGoogleTokenToServer,
  type ParsedGoogleDocLink,
} from './lib/googleWorkspace';
import {
  fetchTelegramChannelVideos,
  fetchTelegramChannels,
  fetchTelegramStatus,
  getCachedMediaToken,
  prefetchVideoStart,
  refreshMediaToken,
  requestTelegramCode,
  requestTelegramDisconnect,
  fetchOfficialSourceBrowse,
  findWebSourceItems,
  importPdfSource,
  indexWebSources,
  addInternalSourceApi,
  scanInternalSourceApi,
  scanWebSource,
  searchTelegramApi,
  submitTelegramSignIn,
  withFreshMediaToken,
} from './lib/api';
import { MIN_VIDEO_DURATION_SEC, applyAutoArt, canonicalSeriesKey, canonicalSeriesTitle, enrichEpisodeItem, episodeOverrideId, getSeriesOverride, groupDuplicateVideos, groupSeriesVideos, isDisplayableSourceItem, isKnownTooShortDuration, longEnoughVideo, normalizeMediaKey, parseManualEpisodeTitle, seriesBaseKey, seriesBaseTitle, setSeriesOverrides, withoutTooShortVideos } from './lib/dedupe';
import { isPlaybackActive, waitForPlaybackIdle } from './lib/playbackActivity';
import { navHistoryDelta, navLayers, topNavLayer } from './lib/navigationStack';
import {
  DEFAULT_PREFERENCES,
  addFavoriteToCloud,
  addVideoToListInCloud,
  checkUsernameAvailability,
  claimUsername,
  auth,
  clearAllProgressFromCloud,
  createListInCloud,
  deleteEncryptedTelegramFromCloud,
  deleteListInCloud,
  getEncryptedTelegramFromCloud,
  getUserAccountProviders,
  listFavoritesFromCloud,
  listProgressFromCloud,
  loadListsFromCloud,
  loadOrCreateProfile,
  loadUserProfileInfo,
  loginAsGuest,
  loadRatingsFromCloud,
  logoutUser,
  normalizeSeriesOverrides,
  normalizeTelegramSourcePrefs,
  normalizeWebSources,
  removeFavoriteFromCloud,
  removeProgressFromCloud,
  removeRatingFromCloud,
  removeVideoFromListInCloud,
  saveEncryptedTelegramToCloud,
  saveProgressToCloud,
  saveGlobalSeriesOverride,
  saveRatingToCloud,
  saveUserPreferences,
  subscribeGlobalSeriesOverrides,
  setOrUpdateAccountPassword,
  updateUserProfileInfo,
} from './lib/firebase';

const THEME_STORAGE_KEY = 'yucine-theme';
const ACCENT_STORAGE_KEY = 'yucine-accent';
const THEME_COLORS: Record<ThemeMode, string> = {
  'oled-pro': '#000000',
  light: '#f4f5f9',
};
const ACCENT_IDS: AccentColor[] = ['purple', 'pink', 'blue', 'orange', 'green', 'red'];
const HIDDEN_STORAGE_KEY = 'yucine-hidden-channels';
const TELEGRAM_SOURCES_STORAGE_KEY = 'yucine-telegram-sources';

function getInitialTelegramSources(): TelegramSourcePrefs {
  try {
    return (
      normalizeTelegramSourcePrefs(JSON.parse(localStorage.getItem(TELEGRAM_SOURCES_STORAGE_KEY) || 'null')) ||
      { ...DEFAULT_TELEGRAM_SOURCES }
    );
  } catch { return { ...DEFAULT_TELEGRAM_SOURCES }; }
}

function saveTelegramSourcesLocal(sources: TelegramSourcePrefs) {
  try { localStorage.setItem(TELEGRAM_SOURCES_STORAGE_KEY, JSON.stringify(sources)); } catch { /* ignore */ }
}

const WEB_SOURCES_STORAGE_KEY = 'yucine-web-sources';
function getInitialWebSources(): WebSource[] {
  try { return normalizeWebSources(JSON.parse(localStorage.getItem(WEB_SOURCES_STORAGE_KEY) || '[]')); }
  catch { return []; }
}
function scheduleIdle(task: () => void, timeout = 2500): number {
  const idle = (window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  }).requestIdleCallback;
  return idle ? idle(task, { timeout }) : window.setTimeout(task, Math.min(timeout, 900));
}
function cancelIdle(id: number) {
  const cancel = (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
  if (cancel) cancel(id);
  window.clearTimeout(id);
}

let pendingWebSourcesSave: WebSource[] | null = null;
let pendingWebSourcesTimer = 0;
function flushWebSourcesLocal() {
  if (!pendingWebSourcesSave) return;
  const list = pendingWebSourcesSave;
  pendingWebSourcesSave = null;
  try { localStorage.setItem(WEB_SOURCES_STORAGE_KEY, JSON.stringify(normalizeWebSources(list))); } catch { /* ignore */ }
}
function saveWebSourcesLocal(list: WebSource[]) {
  // Gravar fonte grande a cada rodada travava o toque. Junta e grava
  // ocioso; sair/esconder o app força a gravação.
  pendingWebSourcesSave = list;
  window.clearTimeout(pendingWebSourcesTimer);
  pendingWebSourcesTimer = window.setTimeout(() => scheduleIdle(flushWebSourcesLocal, 1800), 700);
}
try {
  window.addEventListener('pagehide', flushWebSourcesLocal);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushWebSourcesLocal();
  });
} catch { /* sem janela */ }
function mergeSourceItems(previous: VideoItem[], fresh: VideoItem[]): VideoItem[] {
  const byKey = new Map(previous.map((item) => [item.videoKey, item]));
  for (const item of fresh || []) {
    const old = byKey.get(item.videoKey);
    // Leitura nova com código/sem nome não apaga item bom já salvo.
    if (old && isDisplayableSourceItem(old) && !isDisplayableSourceItem(item)) continue;
    byKey.set(item.videoKey, item);
  }
  return [...byKey.values()];
}

function mergeDriveEntries(previous: DriveIndexEntry[], fresh: DriveIndexEntry[]): DriveIndexEntry[] {
  const byKey = new Map((previous || []).map((entry) => [`${entry.kind}:${entry.id}`, entry]));
  for (const entry of fresh || []) {
    const key = `${entry.kind}:${entry.id}`;
    const old = byKey.get(key);
    if (!old) { byKey.set(key, entry); continue; }
    const freshTitle = entry.title && !isCodeJunkTitle(entry.title) && isWorkTitle(cleanWorkTitle(entry.title))
      ? entry.title : '';
    const oldTitle = old.title && !isCodeJunkTitle(old.title) && isWorkTitle(cleanWorkTitle(old.title))
      ? old.title : '';
    const freshContext = entry.context && !isCodeJunkTitle(entry.context) ? entry.context : '';
    const oldContext = old.context && !isCodeJunkTitle(old.context) ? old.context : '';
    byKey.set(key, {
      ...old,
      ...entry,
      title: freshTitle || oldTitle,
      context: freshContext && freshContext.length >= oldContext.length ? freshContext : oldContext || freshContext,
      pageUrl: entry.pageUrl || old.pageUrl,
    });
  }
  return [...byKey.values()];
}

// Fonte de fora é intenção escolhida: openMode quando presente, ou o
// prefixo web_ext_ no id (sobrevive à normalização/sincronização).
// Sem marca nenhuma = Fonte interna, que nunca vira navegador sozinha.
function isExternalWebSource(source: WebSource): boolean {
  return source.openMode === 'external' || source.id.startsWith('web_ext_');
}

// normalizeWebSources não guarda openMode: recoloca a intenção pelo id
// depois de normalizar, para Fonte de fora não virar interna na tela.
function withOpenModes(list: WebSource[]): WebSource[] {
  return list.map((source) => ({
    ...source,
    openMode: isExternalWebSource(source) ? 'external' as const : 'internal' as const,
  }));
}

function webSourcesSignature(list: WebSource[]): string {
  return list.map((source) => [
    source.id,
    isExternalWebSource(source) ? 'external' : 'internal',
    source.title,
    (source.items || []).map((item) => `${item.videoKey}:${item.title}:${item.posterUrl}:${item.streamUrl}:${item.year}:${item.youtubeVideoId || ''}:${item.episodes?.length || 0}`).join(','),
    (source.driveIndex || []).map((entry) => `${entry.kind}:${entry.id}:${entry.title}`).join(','),
    source.driveIndexComplete ? '1' : '0',
  ].join('|')).join(';;');
}

function mergeWebSourceLists(...lists: WebSource[][]): WebSource[] {
  const byId = new Map<string, WebSource>();
  for (const list of lists) {
    for (const rawSource of list) {
      // normalizeWebSources não guarda openMode: recoloca a intenção
      // antes de fundir, para interna e de fora do mesmo site não
      // virarem uma fonte só.
      const normalized = normalizeWebSources([rawSource])[0];
      if (!normalized) continue;
      const source: WebSource = {
        ...normalized,
        openMode: isExternalWebSource(rawSource) ? 'external' : 'internal',
      };
      const mergeKey = (() => { try { const u=new URL(source.url); const mode = isExternalWebSource(source) ? 'external:' : 'internal:'; return source.sourceKind?.startsWith('pdf') || /\.pdf$/i.test(u.pathname) ? `${mode}pdf:${u.hostname}${u.pathname}${u.search}` : `${mode}${u.hostname}${u.pathname.replace(/\/$/,'')}`; } catch { return source.id; } })();
      const previous = byId.get(mergeKey);
      if (!previous) { byId.set(mergeKey, source); continue; }
      const driveIndex = mergeDriveEntries(previous.driveIndex || [], source.driveIndex || []);
      const mergedItems = mergeSourceItems(previous.items, source.items);
      const itemsByKey = new Map(mergedItems.map((item) => [item.videoKey, item]));
      byId.set(mergeKey, {
        ...(source.updatedAt >= previous.updatedAt ? source : previous),
        items: [...itemsByKey.values()],
        driveIndex,
        driveLinkCount: driveIndex.length,
        linkCount: driveIndex.length,
        pdfLinkCount: Math.max(previous.pdfLinkCount || 0, source.pdfLinkCount || 0) || undefined,
        driveIndexComplete: Boolean(previous.driveIndexComplete || source.driveIndexComplete),
        driveIndexUpdatedAt: Math.max(previous.driveIndexUpdatedAt || 0, source.driveIndexUpdatedAt || 0),
      });
    }
  }
  return [...byId.values()];
}

const SERIES_OVERRIDES_STORAGE_KEY = 'yucine-series-overrides';
function getInitialSeriesOverrides(): SeriesOverride[] {
  try { return normalizeSeriesOverrides(JSON.parse(localStorage.getItem(SERIES_OVERRIDES_STORAGE_KEY) || '[]')); }
  catch { return []; }
}
function saveSeriesOverridesLocal(list: SeriesOverride[]) {
  try { localStorage.setItem(SERIES_OVERRIDES_STORAGE_KEY, JSON.stringify(list)); } catch { /* ignore */ }
}
const GLOBAL_SERIES_OVERRIDES_STORAGE_KEY = 'yucine-global-series-overrides';
function getInitialGlobalSeriesOverrides(): SeriesOverride[] {
  try { return normalizeSeriesOverrides(JSON.parse(localStorage.getItem(GLOBAL_SERIES_OVERRIDES_STORAGE_KEY) || '[]'), 1000); }
  catch { return []; }
}
function overrideIdentity(entry: SeriesOverride): string {
  return `${entry.channelId || ''}\u0000${entry.id}`;
}
function mergeSeriesOverrideLists(...lists: SeriesOverride[][]): SeriesOverride[] {
  const byIdentity = new Map<string, SeriesOverride>();
  for (const list of lists) {
    for (const entry of list || []) {
      const identity = overrideIdentity(entry);
      const previous = byIdentity.get(identity);
      if (!previous || (entry.updatedAt || 0) >= (previous.updatedAt || 0)) byIdentity.set(identity, entry);
    }
  }
  return [...byIdentity.values()];
}

function kindOfItem(v: { channelId: string; telegramKind?: TelegramSourceKind }): TelegramSourceKind {
  if (v.telegramKind) return v.telegramKind;
  if (v.channelId === 'saved') return 'saved';
  if ((v.channelId || '').startsWith('chat_')) return 'group';
  return 'channel';
}

function sourceKindEnabled(kind: TelegramSourceKind, sources: TelegramSourcePrefs): boolean {
  return kind === 'channel' ? sources.channels : kind === 'group' ? sources.groups : sources.saved;
}

function getInitialHidden(): HiddenChannel[] {
  try {
    const raw = JSON.parse(localStorage.getItem(HIDDEN_STORAGE_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter((c) => c && typeof c.id === 'string' && c.id).map((c) => ({ id: String(c.id), title: String(c.title || 'Canal'), photoUrl: typeof c.photoUrl === 'string' ? c.photoUrl : undefined, source: c.source || 'telegram' }));
  } catch { return []; }
}

function saveHiddenLocal(list: HiddenChannel[]) {
  try { localStorage.setItem(HIDDEN_STORAGE_KEY, JSON.stringify(list)); } catch { /* ignore */ }
}

function applyTheme(theme: ThemeMode, accentColor: AccentColor) {
  const html = document.documentElement;
  html.classList.remove('theme-oled-blue', 'theme-black', 'theme-oled-pro', 'theme-light', 'dark');
  html.classList.add(`theme-${theme}`);
  if (theme !== 'light') html.classList.add('dark');
  const accent = ACCENT_COLORS[accentColor] || ACCENT_COLORS.purple;
  html.dataset.accent = accentColor;
  html.style.setProperty('--yc-accent', accent.hex);
  html.style.setProperty('--yc-accent-rgb', accent.rgb);
  html.style.setProperty('--yc-accent-soft', `rgb(${accent.rgb} / 0.18)`);
  const meta = document.getElementById('meta-theme-color');
  if (meta) meta.setAttribute('content', THEME_COLORS[theme]);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
    localStorage.setItem(ACCENT_STORAGE_KEY, accentColor);
  } catch {
    // ignore storage quota errors
  }
}

function getInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light') return 'light';
    // Migra temas antigos (oled-blue/black) para o OLED Pro.
    if (saved) return 'oled-pro';
  } catch {
    // ignore
  }
  return 'oled-pro';
}

function getInitialAccent(): AccentColor {
  try {
    const saved = localStorage.getItem(ACCENT_STORAGE_KEY);
    if (saved && ACCENT_IDS.includes(saved as AccentColor)) return saved as AccentColor;
  } catch {
    // ignore
  }
  return 'purple';
}


const HOME_SNAPSHOT_KEY = 'yucine-home-snapshot-v3'; // v3 invalida snapshot com título em inglês
const SESSION_HINT_KEY = 'yucine-session-hint';
interface HomeSnapshot { uid?: string; name?: string; username?: string; photo?: string; tgChannels: ChannelItem[]; homeTgVideos: VideoItem[]; publicSources: ChannelItem[]; homePublicVideos: VideoItem[]; favorites: VideoItem[]; history: WatchProgress[]; }
function sanitizeSnapshotItems(raw: unknown): VideoItem[] {
  if (!Array.isArray(raw)) return [];
  const out: VideoItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as VideoItem;
    // Item salvo por versão antiga pode vir sem videoKey/título/canal:
    // completa o mínimo em vez de quebrar a abertura inteira (tela preta).
    out.push({
      ...item,
      videoKey: String(item.videoKey || `salvo_${out.length}_${String(item.title || 'video').slice(0, 40)}`),
      title: String(item.title || item.rawTitle || 'Vídeo'),
      channelId: String(item.channelId || ''),
      channelName: String(item.channelName || ''),
      posterUrl: String(item.posterUrl || ''),
      streamUrl: String(item.streamUrl || ''),
      duration: Number(item.duration || 0),
      year: String(item.year || ''),
      episodes: item.episodes?.length ? sanitizeSnapshotItems(item.episodes) : item.episodes,
    });
  }
  return out;
}
function readHomeSnapshot(): HomeSnapshot | null {
  try {
    const v = JSON.parse(localStorage.getItem(HOME_SNAPSHOT_KEY) || 'null');
    if (!v || !Array.isArray(v.homeTgVideos)) return null;
    return {
      ...v,
      tgChannels: Array.isArray(v.tgChannels) ? v.tgChannels.filter((c: ChannelItem) => c && c.id) : [],
      homeTgVideos: sanitizeSnapshotItems(v.homeTgVideos),
      publicSources: Array.isArray(v.publicSources) ? v.publicSources.filter((c: ChannelItem) => c && c.id) : [],
      homePublicVideos: sanitizeSnapshotItems(v.homePublicVideos),
      favorites: sanitizeSnapshotItems(v.favorites),
      history: Array.isArray(v.history) ? v.history.filter((h: WatchProgress) => h && h.videoKey) : [],
    };
  } catch { return null; }
}
function readSessionHint(): { uid: string; name?: string; photo?: string } | null {
  try { const v = JSON.parse(localStorage.getItem(SESSION_HINT_KEY) || 'null'); return v?.uid ? v : null; } catch { return null; }
}
const INITIAL_SNAPSHOT = typeof window !== 'undefined' ? readHomeSnapshot() : null;
const INITIAL_HINT = typeof window !== 'undefined' ? readSessionHint() : null;
const longEnough = longEnoughVideo;
function stableMergeVideos(prev: VideoItem[], next: VideoItem[]): VideoItem[] {
  prev = prev.filter(isDisplayableSourceItem);
  next = next.filter(isDisplayableSourceItem);
  // Novo primeiro: cache/snapshot nunca enterra midia recem-chegada.
  if (!next.length) return prev;
  const prevByKey = new Map(prev.map((v) => [v.videoKey, v]));
  const fresh = next.map((v) => {
    const old = prevByKey.get(v.videoKey);
    return old ? { ...old, ...v, posterUrl: v.posterUrl || old.posterUrl } : v;
  });
  const seen = new Set(fresh.map((v) => v.videoKey));
  return [...fresh, ...prev.filter((v) => !seen.has(v.videoKey))];
}

function YuCineApp() {
  const [authReady, setAuthReady] = useState(Boolean(INITIAL_HINT));
  const [authResolved, setAuthResolved] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [localGuest, setLocalGuest] = useState<boolean>(() => {
    try {
      return localStorage.getItem('yucine-local-guest') === '1';
    } catch {
      return false;
    }
  });

  const [prefs, setPrefs] = useState<UserPreferences>({ ...DEFAULT_PREFERENCES, hiddenChannels: getInitialHidden(), webSources: getInitialWebSources(), telegramSources: getInitialTelegramSources(), seriesOverrides: getInitialSeriesOverrides(), theme: getInitialTheme(), accentColor: getInitialAccent() });
  const hiddenIdsRef = useRef<Set<string>>(new Set(getInitialHidden().map((c) => c.id)));
  const telegramSourcesRef = useRef<TelegramSourcePrefs>(getInitialTelegramSources());
  const hydratedUidRef = useRef<string>('');
  const seriesBackfillRef = useRef<Set<string>>(new Set());
  // Serie ja completada nesta sessao: reabrir mostra tudo na hora.
  const completedSeriesRef = useRef<Map<string, VideoItem>>(new Map());
  const [activeTab, setActiveTab] = useState<AppTab>('home');
  const [profileSubpage, setProfileSubpage] = useState<ProfileSubpage>('root');
  // Só a Home fica montada escondida (capas não recarregam). As outras
  // abas montam só quando abertas: aba escondida não renderiza junto
  // com atualização de fonte/capa e não trava o toque.
  const [libraryTab, setLibraryTab] = useState<LibraryTab>('favorites');
  const [libraryTabNonce, setLibraryTabNonce] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState<SettingsPage | null>(null);
  const [settingsPage, setSettingsPage] = useState<SettingsPage>('root');
  const [selectedChannel, setSelectedChannel] = useState<ChannelItem | null>(null);
  const [selectedWebSourceId, setSelectedWebSourceId] = useState('');
  const [officialSourceId, setOfficialSourceId] = useState<OfficialSourceId | null>(null);
  const [officialSite, setOfficialSite] = useState<OfficialSiteTarget | null>(null);
  const [googleWorkspaceView, setGoogleWorkspaceView] = useState<'drive' | 'docs' | null>(null);
  // Fonte de fora abre sempre no navegador interno: iframe direto
  // quando o site permite, proxy do servidor quando bloqueia frame.
  const openOfficialSite = (target: OfficialSiteTarget) => {
    // Preserva o modo testado: iframe abre direto; external é
    // bloqueio real de frame e abre pelo proxy, sem tela de erro.
    setOfficialSite(target);
  };
  const playerFullscreenRef = useRef(false);
  const officialSourceRef = useRef<OfficialSourceId | null>(null);
  const officialSiteRef = useRef<OfficialSiteTarget | null>(null);
  const googleWorkspaceRef = useRef<'drive' | 'docs' | null>(null);

  // Telegram & channels
  const [telegramStatus, setTelegramStatus] = useState<TelegramStatus>({ configured: Boolean(INITIAL_SNAPSHOT?.tgChannels.length), connected: Boolean(INITIAL_SNAPSHOT?.tgChannels.length) });
  const [tgChannels, setTgChannels] = useState<ChannelItem[]>(INITIAL_SNAPSHOT?.tgChannels || []);
  const [publicSources, setPublicSources] = useState<ChannelItem[]>(INITIAL_SNAPSHOT?.publicSources || []);

  // Catalog & Search
  const [homePublicVideos, setHomePublicVideos] = useState<VideoItem[]>((INITIAL_SNAPSHOT?.homePublicVideos || []).filter(isDisplayableSourceItem));
  const [homeTgVideos, setHomeTgVideos] = useState<VideoItem[]>((INITIAL_SNAPSHOT?.homeTgVideos || []).filter(isDisplayableSourceItem));
  const [catalogLoading] = useState(false);
  const [telegramLoading, setTelegramLoading] = useState(false);
  const [sourcesRefreshing, setSourcesRefreshing] = useState(false);
  const [sourcesUpdatedAt, setSourcesUpdatedAt] = useState<number>(() => {
    try { return Number(localStorage.getItem('yucine-sources-updated-at') || 0); } catch { return 0; }
  });
  const [sourcesRefreshError, setSourcesRefreshError] = useState(false);
  const tgChannelsRef = useRef<ChannelItem[]>(INITIAL_SNAPSHOT?.tgChannels || []);
  const userRef = useRef<User | null>(null);
  const telegramStatusRef = useRef<TelegramStatus>({ configured: false, connected: false });
  const sourcesRefreshInFlightRef = useRef<Promise<boolean> | null>(null);
  const lastSourcesRefreshRef = useRef(0);

  const [searchQuery, setSearchQuery] = useState('');
  const searchSeqRef = useRef(0);
  const searchAbortRef = useRef<AbortController | null>(null);
  const catalogFindAbortRef = useRef<AbortController | null>(null);
  const [searchResults, setSearchResults] = useState<VideoItem[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);

  // User library (cloud-synced in Firestore)
  const [favorites, setFavorites] = useState<VideoItem[]>((INITIAL_SNAPSHOT?.favorites || []).filter(isDisplayableSourceItem));
  const [lists, setLists] = useState<UserWatchList[]>([]);
  const [ratings, setRatings] = useState<Record<string, UserRatingRecord>>({});
  const [history, setHistory] = useState<WatchProgress[]>(INITIAL_SNAPSHOT?.history || []);

  const [profileDisplayName, setProfileDisplayName] = useState<string>(INITIAL_SNAPSHOT?.name || INITIAL_HINT?.name || '');
  const [profilePhotoUrl, setProfilePhotoUrl] = useState<string>(INITIAL_SNAPSHOT?.photo || INITIAL_HINT?.photo || '');
  const [profileUsername, setProfileUsername] = useState<string>(INITIAL_SNAPSHOT?.username || '');

  // Player state
  const [activeVideo, setActiveVideo] = useState<VideoItem | null>(null);
  const [playerQueue, setPlayerQueue] = useState<VideoItem[]>([]);
  const [playerStartAt, setPlayerStartAt] = useState(0);
  const [playerExpanded, setPlayerExpanded] = useState(false);
  const [editingItem, setEditingItem] = useState<VideoItem | null>(null);
  // Catálogo público (filmes e séries do mundo) e item aberto dele.
  // YouTube não entra na Home: só existe dentro de Fontes. Cache da
  // antiga fileira é apagado para não voltar em nenhuma tela.
  useEffect(() => {
    try {
      localStorage.removeItem('yucine-youtube-home-v1');
      localStorage.removeItem('yucine-youtube-home-v2');
    } catch { /* ignore */ }
  }, []);
  const [catalogHome, setCatalogHome] = useState<CatalogHome>(() => getCachedCatalogHome() || { releases: [], news: [], movies: [], series: [], genres: [] });
  const [openCatalog, setOpenCatalog] = useState<VideoItem | null>(null);
  const [catalogSource, setCatalogSource] = useState<VideoItem | null>(null);
  const [catalogSearchingSource, setCatalogSearchingSource] = useState(false);
  // Fonte achada na busca para cada card do catalogo: o resultado e um
  // card so; a fonte fica guardada aqui para assistir dentro dele.
  const catalogSourceByKeyRef = useRef(new Map<string, VideoItem>());
  useEffect(() => {
    let alive = true;
    void fetchCatalogHome((data) => { if (alive) startTransition(() => setCatalogHome(data)); }).then((data) => { if (alive) startTransition(() => setCatalogHome(data)); }).catch(() => undefined);
    return () => { alive = false; };
  }, []);
  const [globalSeriesOverrides, setGlobalSeriesOverrides] = useState<SeriesOverride[]>(getInitialGlobalSeriesOverrides);
  // Nome/capa automaticos chegando da pesquisa: reagrupa para o nome
  // bonito trocar na tela na hora, sem fechar e abrir o app.
  const [autoArtNonce, setAutoArtNonce] = useState(0);
  useEffect(() => {
    let timer = 0;
    const onArt = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { if (document.visibilityState === 'visible') startTransition(() => setAutoArtNonce((n) => n + 1)); }, 1500);
    };
    window.addEventListener('yucine-nome-auto', onArt);
    return () => { window.clearTimeout(timer); window.removeEventListener('yucine-nome-auto', onArt); };
  }, []);
  useEffect(() => {
    if (!autoArtNonce) return;
    setOpenCatalog((prev) => (prev ? applyAutoArt(prev) : prev));
    setActiveVideo((prev) => (prev ? applyAutoArt(prev) : prev));
  }, [autoArtNonce]);
  // Edicao global mais recente do canal vale para todos; a copia pessoal
  // continua na conta para apagar o app e voltar sem perder nada.
  const effectiveSeriesOverrides = useMemo(() => {
    const merged = mergeSeriesOverrideLists(prefs.seriesOverrides || [], globalSeriesOverrides);
    setSeriesOverrides(merged);
    return merged;
  }, [prefs.seriesOverrides, globalSeriesOverrides]);

  useEffect(() => {
    saveSeriesOverridesLocal(prefs.seriesOverrides || []);
  }, [prefs.seriesOverrides]);

  useEffect(() => subscribeGlobalSeriesOverrides((list) => {
    setGlobalSeriesOverrides((prev) => {
      const merged = mergeSeriesOverrideLists(prev, list);
      try { localStorage.setItem(GLOBAL_SERIES_OVERRIDES_STORAGE_KEY, JSON.stringify(merged)); } catch { /* ignore */ }
      return merged;
    });
  }), []);

  useEffect(() => {
    hiddenIdsRef.current = new Set((prefs.hiddenChannels || []).map((c) => c.id));
    saveHiddenLocal(prefs.hiddenChannels || []);
  }, [prefs.hiddenChannels]);

  // Apply theme immediately
  useEffect(() => {
    applyTheme(prefs.theme, prefs.accentColor);
  }, [prefs.theme, prefs.accentColor]);

  useEffect(() => {
    if (!tgChannels.length && !homeTgVideos.length) return;
    const t = window.setTimeout(() => scheduleIdle(() => {
      const strip = (v: VideoItem): VideoItem => ({ ...v, description: undefined, overview: undefined, alternatives: undefined, episodes: undefined, linkedSource: undefined });
      try { localStorage.setItem(HOME_SNAPSHOT_KEY, JSON.stringify({ uid: user?.uid || INITIAL_HINT?.uid, name: profileDisplayName, username: profileUsername, photo: profilePhotoUrl, tgChannels, homeTgVideos: homeTgVideos.filter(isDisplayableSourceItem).slice(0, 160).map(strip), publicSources, homePublicVideos: homePublicVideos.filter(isDisplayableSourceItem).slice(0, 40).map(strip), favorites: favorites.filter(isDisplayableSourceItem).slice(0, 40).map(strip), history: history.slice(0, 40) })); } catch { /* quota */ }
    }, 3000), 2500);
    return () => window.clearTimeout(t);
  }, [user?.uid, tgChannels, homeTgVideos, publicSources, homePublicVideos, favorites, history, profileDisplayName, profileUsername, profilePhotoUrl]);

  // Listen to Firebase Auth state
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (currentUser) => {
      // Mesmo usuario nao pode remontar/recarregar o app inteiro.
      setUser((prev) =>
        prev && currentUser && prev.uid === currentUser.uid ? prev : currentUser
      );
      setAuthReady(true); setAuthResolved(true); if (currentUser) { try { localStorage.setItem(SESSION_HINT_KEY, JSON.stringify({ uid: currentUser.uid, name: currentUser.displayName || undefined, photo: currentUser.photoURL || undefined })); } catch { /* ignore */ } } else { try { localStorage.removeItem(SESSION_HINT_KEY); } catch { /* ignore */ } }
    });
    return unsub;
  }, []);

  // Clear in-memory Google Workspace OAuth token whenever auth signs out.
  useEffect(() => attachGoogleTokenAuthListener(), []);

  // Conexões vinculadas à conta: ao logar, Drive/Docs e sessão do
  // navegador voltam sozinhos (sair do app, deslogar/logar, reinstalar).
  useEffect(() => {
    if (!user || user.isAnonymous) return;
    const token = getGoogleAccessToken();
    if (token) void syncGoogleTokenToServer(token);
    else void restoreGoogleWorkspace().catch(() => false);
    void restoreBrowserSession().catch(() => false);
  }, [user]);

  // Guarda a sessão do navegador na conta de tempos em tempos e ao
  // esconder o app, para login em site não se perder no restart.
  useEffect(() => {
    if (!user || user.isAnonymous) return;
    const save = () => { void persistBrowserSession().catch(() => false); };
    const timer = window.setInterval(save, 60000);
    const onVisibility = () => { if (document.visibilityState === 'hidden') save(); };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', save);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', save);
    };
  }, [user]);

  useEffect(() => { userRef.current = user; }, [user]);
  useEffect(() => { telegramStatusRef.current = telegramStatus; }, [telegramStatus]);
  useEffect(() => { tgChannelsRef.current = tgChannels; }, [tgChannels]);

  // Home do Telegram: canais + busca vazia + videos recentes de varios canais
  // seguidos em paralelo, mesclados. Nao depende so de search('').
  const loadTelegramHome = useCallback(async (replace = false, force = false): Promise<boolean> => {
    const sources = telegramSourcesRef.current;
    if (!sources.channels && !sources.groups && !sources.saved) {
      setTgChannels([]);
      tgChannelsRef.current = [];
      setHomeTgVideos([]);
      return true;
    }
    setTelegramLoading(true);
    try {
      const fetched = await fetchTelegramChannels(sources, force);
      // Falha/vazio passageiro nunca apaga canal nem midia ja na tela:
      // usa a lista anterior como alvo e tenta as midias mesmo assim.
      const channels = fetched && fetched.length ? fetched : tgChannelsRef.current;
      if (fetched && fetched.length) {
        setTgChannels(fetched);
        tgChannelsRef.current = fetched;
      }
      const targets = channels
        .filter((c) => (c.source === 'telegram' || !c.source) && !hiddenIdsRef.current.has(c.id));
      if (!targets.length) return Boolean(fetched);
      let anyItems = false;
      let anyError = fetched === null;
      // Progressivo em lotes: uma renderização por lote, nunca uma por
      // canal, e respiro entre lotes para o toque passar na frente.
      for (let i = 0; i < targets.length; i += 4) {
        const slice = targets.slice(i, i + 4);
        const results = await Promise.allSettled(slice.map((channel, j) =>
          fetchTelegramChannelVideos(channel.id, 0, i + j < 6 ? 60 : 36, true, force, force)));
        const batchItems: VideoItem[] = [];
        for (const result of results) {
          if (result.status !== 'fulfilled') { anyError = true; continue; }
          if (result.value.error) anyError = true;
          batchItems.push(...result.value.items);
        }
        if (batchItems.length) {
          anyItems = true;
          startTransition(() => setHomeTgVideos((prev) => stableMergeVideos(prev, batchItems)));
        }
        if (i === 0) setTelegramLoading(false);
        if (i + 4 < targets.length) await new Promise((r) => setTimeout(r, 60));
      }
      return anyItems || !anyError;
    } catch {
      return false;
    } finally {
      setTelegramLoading(false);
    }
  }, []);

  // Hydrate authenticated user data & sync encrypted Telegram session
  const loadTelegramData = useCallback(async (u: User, force = false): Promise<boolean> => {
    if (u.isAnonymous) {
      setTelegramStatus({ configured: false, connected: false });
      telegramStatusRef.current = { configured: false, connected: false };
      setTgChannels([]);
      tgChannelsRef.current = [];
      setHomeTgVideos([]);
      return true;
    }
    const cloudEnvelope = await getEncryptedTelegramFromCloud(u).catch(() => null);
    let status = await fetchTelegramStatus(cloudEnvelope || undefined);
    for (let attempt = 0; !status.connected && attempt < 2; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 1200 * (attempt + 1)));
      status = await fetchTelegramStatus(cloudEnvelope || undefined);
    }
    if (status.connected) {
      setTelegramStatus(status);
      telegramStatusRef.current = status;
      void refreshMediaToken(force);
      return loadTelegramHome(false, force);
    }
    // Nao conectado agora pode ser servidor atualizando/sessao restaurando:
    // mantem canais e midias ja carregados, sem fingir que sumiu tudo.
    if (!tgChannelsRef.current.length) {
      setTelegramStatus(status);
      telegramStatusRef.current = status;
    }
    return false;
  }, [loadTelegramHome]);

  useEffect(() => {
    if (!user) {
      hydratedUidRef.current = '';
      if (localGuest) {
        try {
          const raw = localStorage.getItem('yucine-guest-state');
          if (raw) {
            const parsed = JSON.parse(raw) as {
              favorites?: VideoItem[];
              lists?: UserWatchList[];
              ratings?: Record<string, UserRatingRecord>;
              history?: WatchProgress[];
            };
            setFavorites(Array.isArray(parsed.favorites) ? parsed.favorites : []);
            setLists(Array.isArray(parsed.lists) ? parsed.lists : []);
            setRatings(parsed.ratings && typeof parsed.ratings === 'object' ? parsed.ratings : {});
            setHistory(Array.isArray(parsed.history) ? parsed.history : []);
          }
        } catch {
          // ignore corrupted storage
        }
      } else {
        setFavorites([]);
        setLists([]);
        setRatings({});
        setHistory([]);
      }
      if (authResolved) { setTgChannels([]); setHomeTgVideos([]); setTelegramStatus({ configured: false, connected: false }); }
      return;
    }

    if (hydratedUidRef.current === user.uid) return;
    hydratedUidRef.current = user.uid;
    let cancelled = false;
    // Telegram (status + home) em paralelo com a leitura da conta:
    // a home nao espera perfil/favoritos/historico para comecar a encher.
    const initialSources = getInitialTelegramSources();
    const telegramPromise = loadTelegramData(user).catch(() => undefined);
    const hydrate = async () => {
      const [profilePrefs, favs, userLists, userRatings, prog, profileInfo] = await Promise.all([
        loadOrCreateProfile(user).catch(() => ({ ...DEFAULT_PREFERENCES, theme: getInitialTheme(), accentColor: getInitialAccent(), hiddenChannels: getInitialHidden(), telegramSources: getInitialTelegramSources() })),
        listFavoritesFromCloud(user.uid).catch((): VideoItem[] => []),
        loadListsFromCloud(user.uid).catch((): UserWatchList[] => []),
        loadRatingsFromCloud(user.uid).catch((): Record<string, UserRatingRecord> => ({})),
        listProgressFromCloud(user.uid).catch((): WatchProgress[] => []),
        loadUserProfileInfo(user.uid).catch(() => ({ displayName: '', photoUrl: '', username: '' })),
      ]);
      if (cancelled) return;
      if (profileInfo.displayName) setProfileDisplayName(profileInfo.displayName);
      if (profileInfo.photoUrl) setProfilePhotoUrl(profileInfo.photoUrl);
      setProfileUsername(profileInfo.username || '');
      // Escolha deste aparelho (tema/cor) manda e sincroniza na conta:
      // nunca volta branco sem escolha.
      const localTheme = getInitialTheme();
      const localAccent = getInitialAccent();
      profilePrefs.theme = localTheme;
      profilePrefs.accentColor = localAccent;
      void saveUserPreferences(user.uid, { theme: localTheme, accentColor: localAccent }).catch(() => undefined);
      // Mescla dados de convidado deste aparelho na conta.
      try {
        const rawGuest = localStorage.getItem('yucine-guest-state');
        if (rawGuest) {
          const g = JSON.parse(rawGuest) as { favorites?: VideoItem[]; lists?: UserWatchList[]; ratings?: Record<string, UserRatingRecord>; history?: WatchProgress[] };
          for (const f of g.favorites || []) if (!favs.some((x) => x.videoKey === f.videoKey)) { favs.unshift(f); void addFavoriteToCloud(user.uid, f).catch(() => undefined); }
          for (const [k, r] of Object.entries(g.ratings || {})) if (!userRatings[k]) { userRatings[k] = r; void saveRatingToCloud(user.uid, k, r.title, r.stars, r.comment || '').catch(() => undefined); }
          for (const h of g.history || []) if (!prog.some((x) => x.videoKey === h.videoKey)) {
            prog.push(h);
            void saveProgressToCloud(user.uid, { videoKey: h.videoKey, source: h.source, title: h.title, channelId: h.channelId, channelName: h.channelName, posterUrl: h.posterUrl, streamUrl: h.streamUrl, duration: h.durationSec, sizeBytes: 0, year: h.year }, h.positionSec, h.durationSec).catch(() => undefined);
          }
          for (const gl of g.lists || []) {
            let target = userLists.find((l) => l.name.toLowerCase() === gl.name.toLowerCase());
            if (!target) { target = await createListInCloud(user.uid, gl.name).catch(() => ({ listId: gl.listId, name: gl.name, items: [] })); userLists.push(target); }
            for (const item of gl.items || []) if (!target.items.some((x) => x.videoKey === item.videoKey)) { target.items.unshift(item); void addVideoToListInCloud(user.uid, target.listId, item).catch(() => undefined); }
          }
          localStorage.removeItem('yucine-guest-state');
        }
      } catch { /* ignore guest merge errors */ }
      const accountSources = normalizeTelegramSourcePrefs(profilePrefs.telegramSources) || getInitialTelegramSources();
      profilePrefs.telegramSources = accountSources;
      telegramSourcesRef.current = accountSources;
      saveTelegramSourcesLocal(accountSources);
      void saveUserPreferences(user.uid, { telegramSources: accountSources }).catch(() => undefined);
      const mergedHidden = [...(profilePrefs.hiddenChannels || [])];
      for (const c of getInitialHidden()) if (!mergedHidden.some((h) => h.id === c.id)) mergedHidden.push(c);
      const mergedOverrides = mergeSeriesOverrideLists(profilePrefs.seriesOverrides || [], getInitialSeriesOverrides());
      setSeriesOverrides(mergedOverrides);
      const mergedWebSources = mergeWebSourceLists(profilePrefs.webSources || [], getInitialWebSources());
      saveWebSourcesLocal(mergedWebSources);
      setPrefs({ ...profilePrefs, hiddenChannels: mergedHidden, webSources: mergedWebSources, seriesOverrides: mergedOverrides });
      if (JSON.stringify(mergedWebSources) !== JSON.stringify(profilePrefs.webSources || [])) {
        void saveUserPreferences(user.uid, { webSources: mergedWebSources }).catch(() => undefined);
      }
      if (mergedHidden.length !== (profilePrefs.hiddenChannels || []).length) {
        void saveUserPreferences(user.uid, { hiddenChannels: mergedHidden }).catch(() => undefined);
      }
      if (JSON.stringify(mergedOverrides) !== JSON.stringify(profilePrefs.seriesOverrides || [])) {
        void saveUserPreferences(user.uid, { seriesOverrides: mergedOverrides }).catch(() => undefined);
      }
      setFavorites(favs);
      setLists(userLists);
      setRatings(userRatings);
      setHistory(prog);
      await telegramPromise;
      // Se a conta tinha fontes diferentes das deste aparelho, recarrega.
      if (JSON.stringify(accountSources) !== JSON.stringify(initialSources)) {
        await loadTelegramHome(true).catch(() => undefined);
      }
    };
    void hydrate();

    return () => {
      cancelled = true;
    };
  }, [user, localGuest, loadTelegramData, authResolved]);

  useEffect(() => {
    if (user || !localGuest) return;
    const compact = (item: VideoItem): VideoItem => item.linkedSource
      ? { ...item, linkedSource: { ...item.linkedSource, episodes: undefined } }
      : item;
    const timer = window.setTimeout(() => scheduleIdle(() => {
      try {
        localStorage.setItem(
          'yucine-guest-state',
          JSON.stringify({
            favorites: favorites.map(compact),
            lists: lists.map((list) => ({ ...list, items: list.items.map(compact) })),
            ratings,
            history,
          })
        );
      } catch { /* ignore storage quota errors */ }
    }, 2500), 1200);
    return () => window.clearTimeout(timer);
  }, [user, localGuest, favorites, lists, ratings, history]);

  // Combined and deduplicated home feed (identical movies across channels merged into 1 card)
  const hiddenIds = useMemo(() => new Set((prefs.hiddenChannels || []).map((c) => c.id)), [prefs.hiddenChannels]);
  const telegramSources = prefs.telegramSources || DEFAULT_TELEGRAM_SOURCES;
  const visibleChannels = useMemo(
    () => tgChannels.filter((c) => !hiddenIds.has(c.id) && sourceKindEnabled(c.kind || kindOfItem({ channelId: c.id }), telegramSources)),
    [tgChannels, hiddenIds, telegramSources]
  );
  const visiblePublicSources = useMemo(() => publicSources.filter((c) => !hiddenIds.has(c.id)), [publicSources, hiddenIds]);
  const stripHidden = useCallback((items: VideoItem[]) => items
    .filter((v) => !hiddenIds.has(v.channelId))
    .filter((v) => (v.source !== 'telegram' && v.source !== 'drive') || sourceKindEnabled(kindOfItem(v), telegramSources))
    .map((v) => v.alternatives ? { ...v, alternatives: v.alternatives.filter((a) => !hiddenIds.has(a.channelId) && sourceKindEnabled(kindOfItem(a), telegramSources)) } : v),
  [hiddenIds, telegramSources]);

  const webSourceItems = useMemo(
    // Só Fonte interna alimenta catálogo/Home/busca/detalhe. Fonte de
    // fora é navegador e não tem itens; YouTube antigo também não entra.
    () => withoutYouTubeSourceItems(
      (prefs.webSources || [])
        .filter((source) => !isExternalWebSource(source))
        .flatMap((source) => source.items),
    ).filter(isDisplayableSourceItem),
    [prefs.webSources]
  );
  const selectedWebSource = useMemo(
    () => (prefs.webSources || []).find((source) => source.id === selectedWebSourceId) || null,
    [prefs.webSources, selectedWebSourceId]
  );
  const homeCombined = useMemo(() => {
    // Fontes da pessoa (Telegram/Drive/site) só para vincular e
    // assistir dentro do card do catálogo; não focam a Home.
    return groupDuplicateVideos(
      stripHidden(withoutYouTubeSourceItems([...homeTgVideos, ...webSourceItems, ...homePublicVideos])),
      true,
    );
  }, [homeTgVideos, webSourceItems, homePublicVideos, stripHidden, effectiveSeriesOverrides, autoArtNonce]);

  // Biblioteca vinculada: tudo do Telegram/Drive e reconhecido e entra
  // dentro do filme/serie certo do catalogo (nome original, nome editado,
  // capa editada, ano e tipo). O que nao casa com o catalogo vira card
  // proprio da biblioteca, com a fonte dentro para assistir. Um card por
  // obra em todas as fileiras, sem duplicar fonte de um lado e catalogo
  // do outro.
  const catalogPool = useMemo(() => [
    ...(catalogHome.highlights || []),
    ...(catalogHome.nowPlaying || []),
    ...(catalogHome.upcoming || []),
    ...(catalogHome.trendingMovies || []),
    ...(catalogHome.trendingSeries || []),
    ...(catalogHome.popularMovies || []),
    ...(catalogHome.popularSeries || []),
    ...(catalogHome.newEpisodes || []),
    ...catalogHome.releases,
    ...catalogHome.news,
    ...catalogHome.movies,
    ...catalogHome.series,
    ...catalogHome.genres.flatMap((row) => row.items),
  ], [catalogHome]);
  const linkedCatalogHome = useMemo<CatalogHome>(() => {
    const pools = [
      catalogHome.releases,
      catalogHome.news,
      catalogHome.movies,
      catalogHome.series,
      catalogHome.highlights || [],
      catalogHome.nowPlaying || [],
      catalogHome.upcoming || [],
      catalogHome.trendingMovies || [],
      catalogHome.trendingSeries || [],
      catalogHome.popularMovies || [],
      catalogHome.popularSeries || [],
      catalogHome.newEpisodes || [],
      ...catalogHome.genres.map((row) => row.items),
    ];
    const linked = linkCatalogItems(pools.flat(), homeCombined, effectiveSeriesOverrides);
    let at = 0;
    const takePool = (pool: VideoItem[]) => {
      const items = linked.slice(at, at + pool.length);
      at += pool.length;
      return items;
    };
    const releases = takePool(catalogHome.releases);
    const news = takePool(catalogHome.news);
    const movies = takePool(catalogHome.movies);
    const series = takePool(catalogHome.series);
    const highlights = takePool(catalogHome.highlights || []);
    const nowPlaying = takePool(catalogHome.nowPlaying || []);
    const upcoming = takePool(catalogHome.upcoming || []);
    const trendingMovies = takePool(catalogHome.trendingMovies || []);
    const trendingSeries = takePool(catalogHome.trendingSeries || []);
    const popularMovies = takePool(catalogHome.popularMovies || []);
    const popularSeries = takePool(catalogHome.popularSeries || []);
    const newEpisodes = takePool(catalogHome.newEpisodes || []);
    const genres = catalogHome.genres.map((row) => ({ ...row, items: takePool(row.items) }));
    return { releases, news, movies, series, genres, highlights, nowPlaying, upcoming, trendingMovies, trendingSeries, popularMovies, popularSeries, newEpisodes };
  }, [catalogHome, homeCombined, effectiveSeriesOverrides]);
  const catalogRecommendations = useMemo(() => {
    if (!openCatalog) return [];
    const kind = openCatalog.catalogKind || openCatalog.kindOverride;
    const genres = new Set((openCatalog.genre || '').split('·').map((g) => g.trim().toLowerCase()).filter(Boolean));
    const seen = new Set<string>();
    const candidates = [...searchResults, ...catalogPool]
      .filter((candidate) => {
        if (candidate.videoKey === openCatalog.videoKey) return false;
        if ((candidate.title || '').toLowerCase() === (openCatalog.title || '').toLowerCase()
          && (!candidate.year || !openCatalog.year || candidate.year === openCatalog.year)) return false;
        const key = candidate.catalogKey || candidate.videoKey;
        if (seen.has(key)) return false;
        seen.add(key);
        return Boolean(candidate.posterUrl);
      })
      .sort((a, b) => {
        const score = (candidate: VideoItem) => {
          let value = 0;
          if ((candidate.catalogKind || candidate.kindOverride) === kind) value += 40;
          for (const genre of (candidate.genre || '').split('·').map((g) => g.trim().toLowerCase())) {
            if (genres.has(genre)) value += 15;
          }
          if (candidate.hasSource) value += 8;
          value += Math.min(10, candidate.rating || 0);
          return value;
        };
        return score(b) - score(a);
      })
      .slice(0, 24);
    return withoutTooShortVideos(candidates, { hideShortCatalog: true });
  }, [openCatalog, searchResults, catalogPool]);
  const linkedHomeItems = useMemo(() => {
    const linked = linkSourceItems(homeCombined, catalogPool, effectiveSeriesOverrides, { allowYouTubeSource: false });
    const byWork = new Map<string, VideoItem>();
    for (const item of linked) {
      const key = item.catalogKey || item.seriesKey || normalizeMediaKey(item.seriesTitle || item.title, item.year);
      const previous = byWork.get(key);
      const score = (v: VideoItem) => Number(Boolean(v.posterIsCustom)) * 100 + Number(Boolean(v.posterUrl)) * 40 + (v.episodes?.length || 0);
      if (!previous || score(item) > score(previous)) byWork.set(key, item);
    }
    return [...byWork.values()];
  }, [homeCombined, catalogPool, effectiveSeriesOverrides]);
  // Copias de exibicao: curto conhecido fora da Home/busca/listas, sem
  // apagar fonte nem associacao dos dados internos acima.
  const visibleLinkedHomeItems = useMemo(
    () => withoutTooShortVideos(linkedHomeItems, { requireVisibleSource: true, hideShortCatalog: true }),
    [linkedHomeItems]
  );
  const visibleCatalogHome = useMemo<CatalogHome>(() => {
    const visible = (items: VideoItem[]) => withoutTooShortVideos(items, { hideShortCatalog: true });
    return {
      releases: visible(linkedCatalogHome.releases),
      news: visible(linkedCatalogHome.news),
      movies: visible(linkedCatalogHome.movies),
      series: visible(linkedCatalogHome.series),
      genres: linkedCatalogHome.genres.map((row) => ({ ...row, items: visible(row.items) })),
      highlights: visible(linkedCatalogHome.highlights || []),
      nowPlaying: visible(linkedCatalogHome.nowPlaying || []),
      upcoming: visible(linkedCatalogHome.upcoming || []),
      trendingMovies: visible(linkedCatalogHome.trendingMovies || []),
      trendingSeries: visible(linkedCatalogHome.trendingSeries || []),
      popularMovies: visible(linkedCatalogHome.popularMovies || []),
      popularSeries: visible(linkedCatalogHome.popularSeries || []),
      newEpisodes: visible(linkedCatalogHome.newEpisodes || []),
    };
  }, [linkedCatalogHome]);
  useEffect(() => {
    for (const item of [
      ...linkedHomeItems,
      ...linkedCatalogHome.releases,
      ...linkedCatalogHome.news,
      ...linkedCatalogHome.movies,
      ...linkedCatalogHome.series,
      ...linkedCatalogHome.genres.flatMap((row) => row.items),
    ]) {
      if (item.linkedSource) catalogSourceByKeyRef.current.set(item.videoKey, item.linkedSource);
      if (item.catalogKey && item.linkedSource) catalogSourceByKeyRef.current.set(item.catalogKey, item.linkedSource);
    }
  }, [linkedHomeItems, linkedCatalogHome]);

  // Favoritos/listas salvos antes do vinculo (ou com a mesma obra dos
  // dois lados) sao juntados num card so da biblioteca, com a fonte
  // dentro. Vale para conta e aparelho, e o resultado e salvo de volta.
  const normalizeLibraryItems = useCallback((items: VideoItem[]): VideoItem[] => {
    if (!items.length) return items;
    const sources = groupDuplicateVideos(sourceCardsFromLibraryItems(items));
    const catalogs = [...catalogCardsFromLibraryItems(items), ...catalogPool];
    const fromSources = linkSourceItems(sources, catalogs, effectiveSeriesOverrides);
    const catalogOnly = items.filter((item) => item.source === 'catalog' && !item.linkedSource && !item.episodes?.length && !item.streamUrl);
    const fromCatalog = linkCatalogItems(catalogOnly, sources, effectiveSeriesOverrides);
    const candidates = [...fromSources, ...fromCatalog];
    const out: VideoItem[] = [];
    for (const item of items) {
      const linked = candidates.find((candidate) => sameWork(candidate, item, effectiveSeriesOverrides));
      if (linked && !out.some((existing) => sameWork(existing, linked, effectiveSeriesOverrides))) {
        out.push(linked);
      } else if (!linked && !out.some((existing) => sameWork(existing, item, effectiveSeriesOverrides))) {
        out.push(item.source === 'catalog' ? item : wrapSourceAsCatalog(item, effectiveSeriesOverrides));
      }
    }
    return out;
  }, [catalogPool, effectiveSeriesOverrides, autoArtNonce]);
  const librarySignature = (items: VideoItem[]) => items.map((item) => [
    item.videoKey,
    item.catalogKey || '',
    item.hasSource ? '1' : '0',
    item.title,
    item.posterUrl,
    (item.episodes || []).map((episode) => episode.videoKey).join(','),
    item.linkedSource?.videoKey || '',
  ].join('|')).join(';;');
  const libraryNormalizeKeyRef = useRef('');
  useEffect(() => {
    const key = [
      librarySignature(favorites),
      lists.map((list) => `${list.listId}:${librarySignature(list.items)}`).join(';;'),
      catalogPool.length,
      catalogPool[0]?.videoKey || '',
      catalogPool[catalogPool.length - 1]?.videoKey || '',
      effectiveSeriesOverrides.map((entry) => `${entry.id}:${entry.title || ''}:${entry.posterUrl || ''}`).join(','),
    ].join('|');
    if (key === libraryNormalizeKeyRef.current) return;
    libraryNormalizeKeyRef.current = key;
    const timer = window.setTimeout(() => scheduleIdle(() => {
      setFavorites((prev) => {
        const next = normalizeLibraryItems(prev);
        return librarySignature(next) === librarySignature(prev) ? prev : next;
      });
      setLists((prev) => prev.map((list) => {
        const next = normalizeLibraryItems(list.items);
        return librarySignature(next) === librarySignature(list.items) ? list : { ...list, items: next };
      }));
    }, 2500), 250);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normalizeLibraryItems, favorites, lists]);

  const continueItems = useMemo(() => {
    const kindByChannel = new Map(tgChannels.map((c) => [c.id, c.kind || kindOfItem({ channelId: c.id })]));
    return history
      .filter((h) => !hiddenIds.has(h.channelId) && !h.completed && h.positionSec > 5 && !isKnownTooShortDuration(h.durationSec))
      .filter((h) => {
        if (h.source !== 'telegram' && h.source !== 'drive') return true;
        const kind = kindByChannel.get(h.channelId) || (h.channelId === 'saved' || (h.channelId || '').startsWith('chat_') ? kindOfItem(h) : null);
        return !kind || sourceKindEnabled(kind, telegramSources);
      })
      .slice(0, 12)
      .map((h) => {
        const cleanTitle = progressDisplayTitle(h);
        return {
          ...h,
          title: cleanTitle,
          video: applyAutoArt({
            videoKey: h.videoKey,
            source: h.source,
            title: cleanTitle,
            channelId: h.channelId,
            channelName: h.channelName,
            posterUrl: h.posterUrl,
            posterSearchTitle: workDisplayTitle(h) || cleanTitle,
            streamUrl: h.streamUrl,
            duration: h.durationSec,
            sizeBytes: 0,
            year: h.year,
            seriesTitle: h.seriesTitle && !isCodeJunkTitle(h.seriesTitle) ? h.seriesTitle : undefined,
            seasonNumber: h.seasonNumber,
            episodeNumber: h.episodeNumber,
          } satisfies VideoItem),
        };
      })
      .filter((entry) => isDisplayableSourceItem(entry.video));
  }, [history, hiddenIds, tgChannels, telegramSources, autoArtNonce]);

  // Resultado da busca é só catálogo, sem fonte dentro do card. A fonte
  // é procurada ao abrir o título e só libera o Assistir lá dentro.
  const displayedSearchResults = useMemo(
    () => withoutTooShortVideos(
      withoutYouTubeSourceItems(searchResults).filter(isFilmOrSeriesSearchResult),
      { hideShortCatalog: true },
    ),
    [searchResults]
  );
  const homeCombinedRef = useRef<VideoItem[]>([]);
  homeCombinedRef.current = homeCombined;
  const linkedHomeItemsRef = useRef<VideoItem[]>([]);
  linkedHomeItemsRef.current = linkedHomeItems;
  const effectiveSeriesOverridesRef = useRef<SeriesOverride[]>([]);
  effectiveSeriesOverridesRef.current = effectiveSeriesOverrides;
  const webSourcesRef = useRef<WebSource[]>([]);
  webSourcesRef.current = prefs.webSources || [];
  const [driveIndexingIds, setDriveIndexingIds] = useState<Set<string>>(new Set());

  const refreshWebSources = useCallback(async (force = false): Promise<boolean> => {
    await waitForPlaybackIdle();
    // Fonte de fora nunca é relida/varrida: só Fonte interna atualiza.
    const sources = webSourcesRef.current.filter((source) => !isExternalWebSource(source));
    if (!sources.length) return true;
    if (!auth.currentUser) await loginAsGuest().catch(() => undefined);
    if (!auth.currentUser) return false;
    setDriveIndexingIds(new Set(sources.map((x) => x.id)));
    let ok = false;
    try {
      // Site: reler rapido em paralelo, mesclando sem apagar o achado.
      const scans = await Promise.allSettled(sources.map((source) => source.sourceKind === 'pdf-file' ? Promise.resolve({ ok: false as const, error: '' }) : scanWebSource(source.url, 'internal')));
      let next = webSourcesRef.current.map((source) => {
        const i = sources.findIndex((entry) => entry.id === source.id);
        const res = i >= 0 ? scans[i] : undefined;
        if (!res) return source;
        if (res.status !== 'fulfilled' || !res.value.ok) return source;
        ok = true;
        const fresh = res.value.source;
        const items = mergeSourceItems(source.items, fresh.items || []);
        const driveIndex = mergeDriveEntries(source.driveIndex || [], fresh.driveIndex || []);
        return { ...source, title: fresh.title || source.title, items, driveIndex, driveLinkCount: driveIndex.length, linkCount: driveIndex.length, driveIndexComplete: Boolean(source.driveIndexComplete || fresh.driveIndexComplete), driveIndexUpdatedAt: Date.now(), updatedAt: Date.now() };
      });
      next = withOpenModes(normalizeWebSources(next));
      if (webSourcesSignature(next) !== webSourcesSignature(webSourcesRef.current)) {
        webSourcesRef.current = next; saveWebSourcesLocal(next);
        startTransition(() => setPrefs((prev) => ({ ...prev, webSources: next })));
      }
      // Drive: indice progressivo em segundo plano, sem travar.
      let previousSignature = '';
      let firstIndexCall = true;
      let indexRound = 0;
      for (;;) {
        await waitForPlaybackIdle();
        const indexes = await indexWebSources(
          webSourcesRef.current
            .filter((x) => !isExternalWebSource(x))
            .map((x) => ({ url: x.url, driveIndex: x.driveIndex || [] })),
          firstIndexCall ? 6000 : 3000,
          force && firstIndexCall
        );
        indexRound += 1;
        firstIndexCall = false;
        if (!indexes.length) break;
        ok = true;
        next = webSourcesRef.current.map((source) => {
          const upd = indexes.find((e) => e.url === source.url);
          if (!upd) return source;
          const driveIndex = mergeDriveEntries(source.driveIndex || [], upd.entries || []);
          const items = mergeSourceItems(source.items, upd.items || []);
          return { ...source, items, driveIndex, driveLinkCount: driveIndex.length, linkCount: driveIndex.length, driveIndexComplete: Boolean(upd.complete && upd.materializedComplete), driveIndexUpdatedAt: Date.now(), updatedAt: Date.now() };
        });
        next = withOpenModes(normalizeWebSources(next));
        if (webSourcesSignature(next) !== webSourcesSignature(webSourcesRef.current)) {
          webSourcesRef.current = next; saveWebSourcesLocal(next);
          startTransition(() => setPrefs((prev) => ({ ...prev, webSources: next })));
        }
        const signature = indexes.map((e) => `${e.entries?.length || 0}:${(e.items || []).map((item) => item.videoKey).join(',')}:${e.hasVideos}:${e.indexing}:${e.complete}:${e.materializedComplete}`).join('|');
        if (indexes.every((e) => e.complete && e.materializedComplete)) break;
        if (signature === previousSignature && !indexes.some((e) => e.indexing)) break;
        previousSignature = signature;
        await new Promise((r) => setTimeout(r, Math.min(8000, 1800 + indexRound * 900)));
      }
      if (auth.currentUser && !auth.currentUser.isAnonymous) {
        void saveUserPreferences(auth.currentUser.uid, { webSources: webSourcesRef.current }).catch(() => undefined);
      }
      return ok;
    } catch {
      return false;
    } finally {
      setDriveIndexingIds(new Set());
    }
  }, []);

  const refreshAllSources = useCallback((force = false): Promise<boolean> => {
    if (sourcesRefreshInFlightRef.current) return sourcesRefreshInFlightRef.current;
    if (isPlaybackActive()) {
      const deferred = waitForPlaybackIdle().then(() => refreshAllSources(force));
      sourcesRefreshInFlightRef.current = deferred;
      void deferred.finally(() => { if (sourcesRefreshInFlightRef.current === deferred) sourcesRefreshInFlightRef.current = null; });
      return deferred;
    }
    const now = Date.now();
    if (!force && now - lastSourcesRefreshRef.current < 5 * 60_000) return Promise.resolve(true);
    lastSourcesRefreshRef.current = now;
    setSourcesRefreshing(true);
    const run = (async (): Promise<boolean> => {
      const jobs: Array<Promise<boolean>> = [refreshWebSources(force)];
      const currentUser = userRef.current || auth.currentUser;
      if (currentUser && !currentUser.isAnonymous) jobs.push(loadTelegramData(currentUser, force));
      const results = await Promise.allSettled(jobs);
      const ok = results.every((r) => r.status === 'fulfilled' && r.value);
      if (ok) {
        const at = Date.now();
        setSourcesUpdatedAt(at);
        try { localStorage.setItem('yucine-sources-updated-at', String(at)); } catch { /* ignore */ }
      }
      setSourcesRefreshError(!ok);
      return ok;
    })().finally(() => {
      sourcesRefreshInFlightRef.current = null;
      setSourcesRefreshing(false);
    });
    sourcesRefreshInFlightRef.current = run;
    return run;
  }, [refreshWebSources, loadTelegramData]);

  // Fontes atualizam sozinhas: abrir, voltar ao app, ficar aberto,
  // voltar a internet e depois de atualizacao do app/PWA. Sem travar:
  // tudo em segundo plano e o que ja esta na tela continua visivel.
  useEffect(() => {
    if (!authResolved) return;
    let buildChanged = false;
    try {
      const script = document.querySelector('script[src*="/assets/index-"]')?.getAttribute('src') || '';
      const previous = localStorage.getItem('yucine-build-id') || '';
      if (script && previous && previous !== script) buildChanged = true;
      if (script) localStorage.setItem('yucine-build-id', script);
    } catch { /* ignore */ }
    const initialTimer = window.setTimeout(() => scheduleIdle(() => {
      void refreshAllSources(buildChanged);
    }, 3000), buildChanged ? 300 : 1400);
    const maybeRefresh = () => {
      if (document.visibilityState !== 'visible') return;
      void refreshAllSources(false);
    };
    const onVisible = () => { if (document.visibilityState === 'visible') maybeRefresh(); };
    const onController = () => { void refreshAllSources(true); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', maybeRefresh);
    window.addEventListener('pageshow', maybeRefresh);
    window.addEventListener('online', maybeRefresh);
    navigator.serviceWorker?.addEventListener?.('controllerchange', onController);
    const timer = window.setInterval(maybeRefresh, 5 * 60 * 1000);
    return () => {
      window.clearTimeout(initialTimer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', maybeRefresh);
      window.removeEventListener('pageshow', maybeRefresh);
      window.removeEventListener('online', maybeRefresh);
      navigator.serviceWorker?.removeEventListener?.('controllerchange', onController);
      window.clearInterval(timer);
    };
  }, [authResolved, user?.uid, refreshAllSources]);

  const catalogPoolRef = useRef<VideoItem[]>([]);
  catalogPoolRef.current = catalogPool;

  // Novelinhas agrupam pela mesma regra das series (canal inteiro de uma
  // serie so, temporadas fundidas, nome editado funde, capa automatica).
  const novelinhaGroups = useMemo<NovelinhaGroup[]>(() => {
    const items: VideoItem[] = [];
    for (const rawItem of homeTgVideos) {
      const item = enrichEpisodeItem(rawItem);
      if (hiddenIds.has(item.channelId)) continue;
      if (!sourceKindEnabled(kindOfItem(item), telegramSources)) continue;
      if ((!item.seriesKey && !item.folderName) || !item.episodeNumber) continue;
      if (!(item.duration >= MIN_VIDEO_DURATION_SEC && item.duration <= 15 * 60)) continue;
      items.push(item);
    }
    const groups: NovelinhaGroup[] = groupSeriesVideos(items).map((card) => {
      const episodes = card.episodes?.length ? card.episodes : [card];
      const seriesKey = card.seriesKey || canonicalSeriesKey(card);
      const override = getSeriesOverride(seriesKey, episodes[0]?.channelId);
      return {
        seriesKey,
        title: card.episodes?.length ? card.title : seriesBaseTitle(override?.title || canonicalSeriesTitle(card)),
        posterUrl: card.posterUrl || episodes.find((it) => it.posterUrl)?.posterUrl || '',
        posterIsCustom: Boolean(card.posterIsCustom),
        posterSearchTitle: card.posterSearchTitle,
        audioType: card.audioType || episodes.find((it) => it.audioType)?.audioType,
        episodes,
      };
    }).filter((group) => group.seriesKey && group.episodes.length > 0);
    return groups.sort((a, b) => Number(Boolean(b.posterUrl)) - Number(Boolean(a.posterUrl)) || b.episodes.length - a.episodes.length);
  }, [homeTgVideos, hiddenIds, telegramSources, effectiveSeriesOverrides, autoArtNonce]);

  // Tela vazia da busca: Filmes, Séries e Gêneros do catálogo.
  const searchSuggestions = useMemo(() => ({
    movies: visibleCatalogHome.movies.slice(0, 14),
    series: visibleCatalogHome.series.slice(0, 14),
    genres: visibleCatalogHome.genres,
  }), [visibleCatalogHome]);

  // Busca rápida só no catálogo: cache na hora, resultado progressivo,
  // busca antiga cancelada/ignorada e mais popular primeiro.
  const runSearch = useCallback(async (q: string) => {
    const clean = q.trim();
    const seq = ++searchSeqRef.current;
    searchAbortRef.current?.abort();
    if (clean.length < 2) {
      setSearchResults([]);
      setHasSearched(false);
      setSearchLoading(false);
      return;
    }
    const controller = new AbortController();
    searchAbortRef.current = controller;
    setHasSearched(true);
    const cached = getCachedCatalogSearch(clean);
    const norm = (t: string) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const franchiseTerms = new Set(franchiseSearchTerms(clean).map((term) => norm(term)));
    const local = catalogPoolRef.current.filter((item) => {
      const titles = [item.title, item.rawTitle, item.posterSearchTitle].filter(Boolean) as string[];
      if (titles.some((title) => franchiseTerms.has(norm(title)))) return true;
      const hay = norm(titles.flatMap((title) => titleAliases(title)).join(' '));
      return norm(clean).split(/\s+/).filter((w) => w.length >= 2).every((w) => hay.includes(w));
    });
    const normWords = norm(clean).split(/\s+/).filter((w) => w.length >= 2);
    const localSource = linkedHomeItemsRef.current.filter((item) => {
      const titles = [item.title, item.rawTitle, item.seriesTitle, item.linkedSource?.title, item.linkedSource?.rawTitle]
        .filter(Boolean) as string[];
      if (titles.some((title) => franchiseTerms.has(norm(title)))) return true;
      const hay = norm([
        ...titles.flatMap((title) => titleAliases(title)),
        item.channelName || '',
      ].join(' '));
      return normWords.every((w) => hay.includes(w));
    });
    // Resultado do catálogo já entra vinculado com as fontes carregadas
    // (Telegram/Drive/PDF/site) pelo nome PT/EN e ano: tocar reconhece
    // a fonte, sem card novo duplicado da fonte ao lado do catálogo.
    const linkResults = (items: VideoItem[]) => linkCatalogItems(
      items, homeCombinedRef.current, effectiveSeriesOverridesRef.current);
    const mergeResults = (...lists: VideoItem[][]) => {
      const seen = new Set<string>();
      const out: VideoItem[] = [];
      // Busca geral nunca mostra YouTube como fonte, nem item antigo.
      for (const list of lists) for (const item of withoutYouTubeSourceItems(list).filter(isFilmOrSeriesSearchResult)) {
        const key = item.catalogKey || item.videoKey;
        if (seen.has(key)) continue;
        const itemWords = new Set(norm(`${item.title} ${item.rawTitle || ''} ${item.posterSearchTitle || ''}`)
          .split(/[^a-z0-9]+/).filter((w) => w.length >= 3));
        const sameIndex = out.findIndex((existing) => {
          const sharesWord = norm(`${existing.title} ${existing.rawTitle || ''} ${existing.posterSearchTitle || ''}`)
            .split(/[^a-z0-9]+/).some((w) => w.length >= 3 && itemWords.has(w));
          return sharesWord && sameWork(existing, item, effectiveSeriesOverridesRef.current);
        });
        if (sameIndex >= 0) {
          const existing = out[sameIndex];
          const existingSourceOnly = (existing.videoKey || '').includes('_fonte_');
          const itemSourceOnly = (item.videoKey || '').includes('_fonte_');
          // Catálogo com fonte dentro ganha do card só-da-fonte.
          if (existingSourceOnly && !itemSourceOnly) out[sameIndex] = item;
          else if (!existing.hasSource && item.hasSource && !itemSourceOnly) out[sameIndex] = item;
          seen.add(key);
          continue;
        }
        seen.add(key);
        out.push(item);
      }
      return out.slice(0, 140);
    };
    if (cached.length || local.length || localSource.length) {
      setSearchResults(mergeResults(linkResults(local), linkResults(cached), localSource));
    }
    setSearchLoading(true);
    // Dailymotion/PeerTube em paralelo com o catálogo, sem travar a
    // busca. YouTube NÃO entra na busca geral: só dentro de Fontes.
    // Vincula ao catálogo sem duplicar; se o catálogo não tem a obra,
    // o card oficial aparece. Só obras, sem celebridade (o
    // mergeResults já filtra pessoa) e falha de uma não derruba as outras.
    void (async () => {
      const settled = await Promise.allSettled([
        fetchOfficialSourceBrowse({ source: 'dailymotion', query: clean, signal: controller.signal })
          .then((page) => page.items || []),
        fetchOfficialSourceBrowse({ source: 'peertube', query: clean, signal: controller.signal })
          .then((page) => page.items || []),
      ]);
      if (searchSeqRef.current !== seq || controller.signal.aborted) return;
      const found = settled.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
      if (!found.length) return;
      const linked = linkSourceItems(
        groupDuplicateVideos(withoutYouTubeSourceItems(found), true),
        catalogPoolRef.current,
        effectiveSeriesOverridesRef.current,
        { allowYouTubeSource: false },
      );
      startTransition(() => setSearchResults((prev) => mergeResults(prev, linked)));
    })().catch(() => undefined);
    // Midia dos canais entra na busca tambem, sem esperar o catalogo.
    const currentUser = userRef.current || auth.currentUser;
    if (currentUser && !currentUser.isAnonymous && telegramStatusRef.current.connected) {
      void searchTelegramApi(clean, undefined, telegramSourcesRef.current)
        .then((items) => {
          if (searchSeqRef.current !== seq || controller.signal.aborted || !items.length) return;
          const linked = linkSourceItems(groupDuplicateVideos(withoutYouTubeSourceItems(items), true), catalogPoolRef.current, effectiveSeriesOverridesRef.current, { allowYouTubeSource: false });
          startTransition(() => setSearchResults((prev) => mergeResults(linked, prev)));
        })
        .catch(() => undefined);
    }
    try {
      const results = await searchCatalog(clean, {
        signal: controller.signal,
        onPartial: (items) => {
          if (searchSeqRef.current === seq && !controller.signal.aborted) {
            startTransition(() => setSearchResults((prev) => mergeResults(linkResults(items), prev)));
          }
        },
      });
      if (searchSeqRef.current === seq && !controller.signal.aborted) {
        startTransition(() => setSearchResults((prev) => mergeResults(linkResults(results), prev)));
      }
    } finally {
      if (searchSeqRef.current === seq) setSearchLoading(false);
    }
  }, []);

  // Digitar já busca (com respiro curto), sem precisar tocar na lupa.
  useEffect(() => {
    if (activeTab !== 'search') return;
    const timer = window.setTimeout(() => { void runSearch(searchQuery); }, 350);
    return () => window.clearTimeout(timer);
  }, [searchQuery, activeTab, runSearch]);

  // Serie fundida/com muita temporada: o card so traz os episodios ja
  // carregados e as outras temporadas demoravam a aparecer. Ao abrir,
  // pesquisa pelo nome e pagina os canais TODOS ao mesmo tempo, e cada
  // pedaco que chega ja entra na tela na hora (sem esperar terminar).
  const completeSeriesFromSeasonOne = useCallback(async (video: VideoItem) => {
    const episodes = withoutTooShortVideos(video.episodes || []);
    if (!episodes.length) return;
    const channelIds = [...new Set(episodes
      .filter((e) => e.source === 'telegram' || e.source === 'drive')
      .map((e) => e.channelId))];
    if (!channelIds.length) return;
    const backfillKey = `${video.seriesKey || video.title}:${channelIds.join(',')}`;
    if (seriesBackfillRef.current.has(backfillKey)) return;
    seriesBackfillRef.current.add(backfillKey);
    const originalKeys = new Set(episodes.map((e) => e.videoKey));
    const coverage = (list: VideoItem[]) =>
      new Set(list.map((e) => `${e.seasonNumber || 1}x${e.episodeNumber || 0}`)).size;
    let bestCoverage = coverage(episodes);
    const fetched: VideoItem[] = [];
    const seenFetched = new Set<string>();
    // Completa de verdade: temporadas 1..ultima e episodios sem buraco.
    const isComplete = (list: VideoItem[]) => {
      const bySeason = new Map<number, Set<number>>();
      for (const e of list) {
        const season = e.seasonNumber || 1;
        if (!bySeason.has(season)) bySeason.set(season, new Set());
        if (e.episodeNumber) bySeason.get(season)!.add(e.episodeNumber);
      }
      const seasons = [...bySeason.keys()].sort((a, b) => a - b);
      if (!seasons.length || seasons[0] !== 1) return false;
      for (let i = 0; i < seasons.length; i++) {
        if (seasons[i] !== i + 1) return false;
        const eps = bySeason.get(seasons[i])!;
        if (!eps.size) return false;
        for (let ep = 1; ep <= Math.max(...eps); ep++) if (!eps.has(ep)) return false;
      }
      return true;
    };
    let complete = isComplete(episodes);
    const applyFetched = () => {
      if (!fetched.length) return;
      const grouped = groupDuplicateVideos([...episodes, ...fetched.filter(longEnough)]);
      const completed = grouped
        .filter((card) => card.episodes?.length)
        .sort((a, b) =>
          (b.episodes || []).filter((e) => originalKeys.has(e.videoKey)).length -
          (a.episodes || []).filter((e) => originalKeys.has(e.videoKey)).length)[0];
      if (!completed?.episodes) return;
      complete = isComplete(completed.episodes);
      if (coverage(completed.episodes) <= bestCoverage) return;
      bestCoverage = coverage(completed.episodes);
      const merged: VideoItem = {
        ...completed,
        title: video.title,
        seriesTitle: video.title,
        posterUrl: video.posterIsCustom ? video.posterUrl : completed.posterUrl || video.posterUrl,
        posterIsCustom: video.posterIsCustom,
        posterSearchTitle: completed.posterSearchTitle || video.posterSearchTitle || video.title,
      };
      completedSeriesRef.current.set(backfillKey, merged);
      setCatalogSource((prev) => prev && (prev.seriesKey === video.seriesKey || prev.title === video.title) ? merged : prev);
      setOpenCatalog((prev) => {
        if (!prev || (prev.seriesKey !== video.seriesKey && prev.title !== video.title
          && prev.linkedSource?.seriesKey !== video.seriesKey && prev.linkedSource?.title !== video.title)) return prev;
        return linkCatalogCard(prev, [merged], effectiveSeriesOverridesRef.current);
      });
    };
    const addFetched = (items: VideoItem[]) => {
      const fresh = items.filter((i) => !seenFetched.has(i.videoKey) && seenFetched.add(i.videoKey));
      if (!fresh.length) return;
      fetched.push(...fresh);
      applyFetched();
    };
    try {
      // Primeiro o play: completar temporadas espera o detalhe assentar
      // e pausa enquanto qualquer episódio/filme estiver tocando.
      await new Promise((r) => setTimeout(r, 3500));
      await waitForPlaybackIdle();
      const searchTitle = video.posterSearchTitle || video.title;
      await Promise.all(channelIds.map(async (channelId) => {
        // Pesquisa pelo nome e paginas do canal ao mesmo tempo.
        const searching = (async () => {
          await waitForPlaybackIdle();
          if (searchTitle) await searchTelegramApi(searchTitle, channelId, undefined, false, true).then(addFetched).catch(() => undefined);
        })();
        const paging = (async () => {
          let offsetId = 0;
          for (let page = 0; page < 12 && !complete; page++) {
            await waitForPlaybackIdle();
            const res = await fetchTelegramChannelVideos(channelId, offsetId, 200, true, false, false, true)
              .catch(() => ({ items: [] as VideoItem[], nextOffsetId: 0 }));
            if (!res.items.length) break;
            addFetched(res.items);
            if (!res.nextOffsetId) break;
            offsetId = res.nextOffsetId;
          }
        })();
        await Promise.all([searching, paging]);
      }));
    } catch { /* silencio: fica a lista que ja estava */ }
  }, []);

  // Abrir obra e assistir são coisas diferentes: tocar num card de
  // qualquer fonte (Telegram, Drive, site) abre o mesmo layout atual
  // do catálogo/detalhe; só o play do meio, episódio, Assistir e
  // Continuar tocam direto. Nunca volta para layout antigo de série.
  const handlePlayVideo = useCallback(
    async (rawVideo: VideoItem, queue?: VideoItem[], startAt?: number, expand = true, intent: 'open' | 'watch' | 'search' = 'open') => {
      // Continuar assistindo/histórico passam posição: toca direto.
      const effectiveIntent = intent === 'open' && typeof startAt === 'number' ? 'watch' : intent;
      const playDirect = async (rawTarget: VideoItem, queueArg?: VideoItem[], startAtArg?: number, expandArg = true) => {
        // Tocar cancela a procura de fonte do detalhe: stream primeiro.
        catalogFindAbortRef.current?.abort();
        catalogFindAbortRef.current = null;
        const sortedEpisodes = withoutTooShortVideos(rawTarget.episodes || [])
          .sort((a, b) => (a.seasonNumber || 1) - (b.seasonNumber || 1) || (a.episodeNumber || 0) - (b.episodeNumber || 0));
        const target = sortedEpisodes.length ? sortedEpisodes[0] : withoutTooShortVideos([rawTarget])[0];
        if (!target) return;
        if (sortedEpisodes.length && !queueArg?.length) queueArg = sortedEpisodes;
        const savedProgress = history.find((h) => h.videoKey === target.videoKey);
        const resumeAt =
          typeof startAt === 'number'
            ? startAt
            : savedProgress && !savedProgress.completed && savedProgress.positionSec > 5
              ? savedProgress.positionSec
              : 0;

        const applyMt = (v: VideoItem, token: string): VideoItem => ({
          ...v,
          streamUrl: withFreshMediaToken(v.streamUrl, token),
          posterUrl: withFreshMediaToken(v.posterUrl, token),
          channelPhotoUrl: v.channelPhotoUrl ? withFreshMediaToken(v.channelPhotoUrl, token) : undefined,
          alternatives: v.alternatives?.map((alt) => ({
            ...alt,
            streamUrl: withFreshMediaToken(alt.streamUrl, token),
            posterUrl: withFreshMediaToken(alt.posterUrl, token),
            channelPhotoUrl: alt.channelPhotoUrl ? withFreshMediaToken(alt.channelPhotoUrl, token) : undefined,
          })),
        });

        const needsFreshMt =
          target.source === 'telegram' || target.source === 'drive' || target.source === 'website' ||
          (target.streamUrl || '').startsWith('/api/telegram/') || (target.streamUrl || '').startsWith('/api/drive/') ||
          (target.streamUrl || '').startsWith('/api/web-source/') ||
          Boolean(target.alternatives?.some((alt) => (alt.streamUrl || '').startsWith('/api/telegram/') || (alt.streamUrl || '').startsWith('/api/drive/') || (alt.streamUrl || '').startsWith('/api/web-source/')));

        // Fonte por site de convidado: entra anônimo para o proxy aceitar.
        if (target.source === 'website' && !auth.currentUser) {
          await loginAsGuest().catch(() => undefined);
        }
        const cachedMt = getCachedMediaToken();
        if (needsFreshMt && !cachedMt && (user || auth.currentUser)) {
          const freshMt = await refreshMediaToken();
          const prepared = freshMt ? applyMt(target, freshMt) : target;
          setActiveVideo(prepared);
        } else {
          const prepared = needsFreshMt && cachedMt ? applyMt(target, cachedMt) : target;
          setActiveVideo(prepared);
        }

        if (queueArg && queueArg.length > 0) {
          // Fila sem card agrupado: episodio toca com os proximos da serie embaixo.
          const flat = withoutTooShortVideos(queueArg.flatMap((v) => (v.episodes?.length ? v.episodes : [v])));
          const videoSeriesKey = target.episodeNumber ? canonicalSeriesKey(target) : '';
          const sameSeries = videoSeriesKey
            ? flat.filter((v) => v.episodeNumber && canonicalSeriesKey(v) === videoSeriesKey)
            : [];
          setPlayerQueue(sameSeries.length > 1 ? sameSeries : flat);
        }
        setPlayerStartAt(resumeAt);
        if (expandArg) setPlayerExpanded(true);
      };
      if (rawVideo.source === 'catalog' || rawVideo.catalogOnly) {
        // Vinculo na abertura: fonte ja dentro do card, fonte carregada
        // na Home ou fonte guardada de busca/favorito. Nome editado e
        // capa editada contam como identidade da obra.
        const overrides = effectiveSeriesOverridesRef.current;
        // Card aberto explicitamente dentro da fonte YouTube (Fontes)
        // ou favorito dela mantém o vídeo; catálogo normal nunca
        // descobre YouTube sozinho.
        const explicitYouTube = isYouTubeSourceItem(rawVideo.linkedSource)
          || isYouTubeSourceItem(rawVideo);
        const linked = rawVideo.linkedSource
          ? linkCatalogCard(rawVideo, [rawVideo.linkedSource], overrides, { allowYouTubeSource: explicitYouTube })
          : linkCatalogItems([rawVideo], homeCombinedRef.current, overrides)[0];
        setOpenCatalog(linked);
        const cachedSource = catalogSourceByKeyRef.current.get(rawVideo.videoKey)
          || (rawVideo.catalogKey ? catalogSourceByKeyRef.current.get(rawVideo.catalogKey) : undefined);
        const usableCached = cachedSource && !isYouTubeSourceItem(cachedSource)
          ? cachedSource
          : undefined;
        const local = linked.linkedSource
          // Fonte guardada de busca antiga só vale se ainda casar de
          // verdade com a obra; senão era associação errada presa no cache.
          || (usableCached && sameWork(linked, usableCached, overrides) ? usableCached : undefined)
          || findSourceForCatalog(linked, homeCombinedRef.current, overrides);
        setCatalogSource(local || null);
        const isSeries = (linked.catalogKind || linked.kindOverride) === 'series';
        // Play do meio / Assistir: com fonte já conhecida toca na hora,
        // série pelo primeiro episódio da fonte, filme pela fonte.
        // Nunca trailer.
        if (local && effectiveIntent === 'watch') {
          const episodes = withoutTooShortVideos(local.episodes?.length ? local.episodes : linked.episodes || [])
            .sort((a, b) => (a.seasonNumber || 1) - (b.seasonNumber || 1) || (a.episodeNumber || 0) - (b.episodeNumber || 0));
          const target = isSeries ? episodes[0] : (local.episodes?.[0] || local);
          if (target) {
            setOpenCatalog(linkCatalogCard(linked, [local], overrides, { allowYouTubeSource: explicitYouTube }));
            await playDirect(target, isSeries ? episodes : queue, startAt, expand);
            return;
          }
        }
        if (local && !isSeries) {
          setOpenCatalog(linkCatalogCard(linked, [local], overrides, { allowYouTubeSource: explicitYouTube }));
        }
        // Só Fonte interna procura a obra; Fonte de fora é navegador e
        // YouTube não é procurado no detalhe do catálogo normal.
        const webSources = webSourcesRef.current.filter((source) => !isExternalWebSource(source));
        const canTelegram = telegramStatus.connected && user && !user.isAnonymous;
        {
          // Abrir a obra procura nas fontes da pessoa (Telegram e
          // Fonte interna de site/PDF/Drive), nunca no YouTube.
          catalogFindAbortRef.current?.abort();
          const findController = new AbortController();
          catalogFindAbortRef.current = findController;
          setCatalogSearchingSource(true);
          try {
            const baseTerms = catalogSearchTerms(linked, overrides);
            // Tradução é só ajuda para achar a obra: com timeout e
            // AbortSignal ela nunca segura o "Procurando nas suas
            // fontes" — estourou o prazo, segue com os termos base.
            const translateTerm = async (term: string, langpair: string): Promise<string> => {
              const controller = new AbortController();
              const abortFromFind = () => controller.abort();
              if (findController.signal.aborted) controller.abort();
              else findController.signal.addEventListener('abort', abortFromFind, { once: true });
              const timer = window.setTimeout(() => controller.abort(), 3500);
              try {
                const response = await fetch(
                  `https://api.mymemory.translated.net/get?q=${encodeURIComponent(term)}&langpair=${langpair}`,
                  { signal: controller.signal },
                );
                const data = await response.json().catch(() => null);
                return data?.responseData?.translatedText || '';
              } catch {
                return '';
              } finally {
                window.clearTimeout(timer);
                findController.signal.removeEventListener('abort', abortFromFind);
              }
            };
            const translated = await Promise.all(baseTerms.flatMap((term) => [
              translateTerm(term, 'en|pt-BR'),
              translateTerm(term, 'pt-BR|en'),
            ]));
            const terms = [...new Set([...baseTerms, ...translated.filter(Boolean)])];
            const overrideChannels = overrideChannelsForCatalog(linked, overrides)
              .filter((entry) => !hiddenIdsRef.current.has(entry.channelId));
            const [searched, channelItems, webResult] = await Promise.all([
              canTelegram
                ? Promise.all(terms.map((term) =>
                  searchTelegramApi(term, undefined, telegramSourcesRef.current, false, true).catch(() => [] as VideoItem[])))
                : Promise.resolve([] as VideoItem[][]),
              canTelegram
                ? Promise.all(overrideChannels.map(async (entry) => {
                  const [byName, page] = await Promise.all([
                    entry.title
                      ? searchTelegramApi(entry.title, entry.channelId, telegramSourcesRef.current, false, true).catch(() => [] as VideoItem[])
                      : Promise.resolve([] as VideoItem[]),
                    fetchTelegramChannelVideos(entry.channelId, 0, 200, true, false, false, true)
                      .then((res) => res.items)
                      .catch(() => [] as VideoItem[]),
                  ]);
                  return [...byName, ...page];
                }))
                : Promise.resolve([] as VideoItem[][]),
              (async () => {
                if (!webSources.length) return { items: [] as VideoItem[], driveIndexes: [] };
                if (!auth.currentUser) await loginAsGuest().catch(() => undefined);
                if (!auth.currentUser) return { items: [] as VideoItem[], driveIndexes: [] };
                return findWebSourceItems(webSources.map((source) => ({ url: source.url, driveIndex: source.driveIndex || [] })), terms, findController.signal);
              })(),
            ]);
            const webFound = webResult.items;
            if (webFound.length || webResult.driveIndexes.length) {
              const nextSources = webSourcesRef.current.map((source) => {
                const indexUpdate = webResult.driveIndexes.find((entry) => entry.url === source.url);
                const fresh = indexUpdate?.items || [];
                if (!fresh.length && !indexUpdate) return source;
                const items = mergeSourceItems(source.items, fresh);
                const driveIndex = mergeDriveEntries(source.driveIndex || [], indexUpdate?.entries || []);
                return {
                  ...source, items, driveIndex,
                  driveLinkCount: driveIndex.length,
                  linkCount: driveIndex.length,
                  driveIndexComplete: Boolean(source.driveIndexComplete
                    || (indexUpdate?.complete && indexUpdate?.materializedComplete)),
                  driveIndexUpdatedAt: Date.now(), updatedAt: Date.now(),
                };
              });
              const cleanNextSources = withOpenModes(normalizeWebSources(nextSources));
              webSourcesRef.current = cleanNextSources;
              saveWebSourcesLocal(cleanNextSources);
              setPrefs((prev) => ({ ...prev, webSources: cleanNextSources }));
              if (user && !user.isAnonymous) {
                void saveUserPreferences(user.uid, { webSources: cleanNextSources }).catch(() => undefined);
              }
            }
            const found = groupDuplicateVideos(
              withoutYouTubeSourceItems([...searched.flat(), ...channelItems.flat(), ...webFound])
                .filter((v) => !hiddenIdsRef.current.has(v.channelId))
                .filter((v) => (v.source !== 'telegram' && v.source !== 'drive')
                  || sourceKindEnabled(kindOfItem(v), telegramSourcesRef.current)),
              true
            );
            // Só entra fonte que realmente casa com a obra. Nada de pegar
            // o primeiro item de site/Drive: era isso que trazia um monte
            // de coisa aleatória para dentro do card.
            const foundSource = findSourceForCatalog(linked, found, overrides);
            // Card explícito do YouTube mantém o vídeo dele; nos
            // outros casos vale a fonte achada ou a já conhecida.
            const source = explicitYouTube && local
              ? local
              : foundSource || local;
            setCatalogSource(source);
            if (source) {
              catalogSourceByKeyRef.current.set(linked.videoKey, source);
              if (linked.catalogKey) catalogSourceByKeyRef.current.set(linked.catalogKey, source);
              setOpenCatalog((prev) => prev && prev.videoKey === linked.videoKey
                ? linkCatalogCard(prev, [source], overrides, { allowYouTubeSource: explicitYouTube })
                : prev);
              // Assistir sem fonte conhecida: achou na busca, toca logo
              // o primeiro episódio/filme da fonte, sem trailer.
              if (effectiveIntent === 'watch' && !local) {
                const episodes = withoutTooShortVideos(source.episodes || [])
                  .sort((a, b) => (a.seasonNumber || 1) - (b.seasonNumber || 1) || (a.episodeNumber || 0) - (b.episodeNumber || 0));
                const target = isSeries ? episodes[0] : (source.episodes?.[0] || source);
                if (target) await playDirect(target, isSeries ? episodes : queue, startAt, expand);
              }
            }
          } catch { if (!local) setCatalogSource(null); }
          finally { setCatalogSearchingSource(false); }
        }
        return;
      }
      const video = withoutTooShortVideos([rawVideo])[0];
      if (!video) return;
      if (effectiveIntent === 'watch') {
        const episodes = withoutTooShortVideos(video.episodes || [])
          .sort((a, b) => (a.seasonNumber || 1) - (b.seasonNumber || 1) || (a.episodeNumber || 0) - (b.episodeNumber || 0));
        await playDirect(episodes[0] || video, episodes.length ? episodes : queue, startAt, expand);
        return;
      }
      // Obra da fonte: mesmo detalhe do catálogo, com a fonte dentro.
      // Fila do canal/fonte completa os episódios da mesma série.
      const overrides = effectiveSeriesOverridesRef.current;
      let sourceCard = video;
      if (queue?.length) {
        const flatSource = withoutTooShortVideos(queue.flatMap((item) =>
          item.linkedSource?.episodes?.length ? item.linkedSource.episodes
            : item.episodes?.length ? item.episodes
            : [item.linkedSource || item]))
          .filter((item) => item.source !== 'catalog');
        const grouped = groupDuplicateVideos(flatSource, true);
        const found = grouped.find((card) =>
          card.videoKey === video.videoKey
          || (card.episodes || []).some((episode) => episode.videoKey === video.videoKey)
          || sameWork(card, video, overrides));
        if (found && (found.episodes?.length || 0) > (video.episodes?.length || 0)) {
          sourceCard = {
            ...found,
            title: video.titleIsCustom ? video.title : found.title,
            titleIsCustom: video.titleIsCustom || found.titleIsCustom,
            posterUrl: video.posterIsCustom ? video.posterUrl : found.posterUrl || video.posterUrl,
            posterIsCustom: video.posterIsCustom || found.posterIsCustom,
          };
        }
      }
      const channelIds = [...new Set((sourceCard.episodes?.length ? sourceCard.episodes : [sourceCard])
        .filter((e) => e.source === 'telegram' || e.source === 'drive')
        .map((e) => e.channelId))];
      const cached = completedSeriesRef.current.get(
        `${sourceCard.seriesKey || sourceCard.title}:${channelIds.join(',')}`);
      const openingSource = cached && (cached.episodes?.length || 0) > (sourceCard.episodes?.length || 0)
        ? { ...cached, title: sourceCard.title, seriesTitle: sourceCard.title, posterUrl: sourceCard.posterIsCustom ? sourceCard.posterUrl : cached.posterUrl || sourceCard.posterUrl, posterIsCustom: sourceCard.posterIsCustom }
        : sourceCard;
      const opening = linkSourceItems([openingSource], catalogPoolRef.current, overrides)[0]
        || wrapSourceAsCatalog(openingSource, overrides);
      setOpenCatalog(opening);
      setCatalogSource(opening.linkedSource || openingSource);
      setCatalogSearchingSource(false);
      if (openingSource.episodes?.length || openingSource.episodeNumber) {
        void completeSeriesFromSeasonOne(openingSource);
      }
    },
    [history, user, completeSeriesFromSeasonOne, telegramStatus.connected]
  );

  // Switch between alternative channels for the same movie while preserving current playback time
  const handleSwitchSource = useCallback((option: VideoSourceOption, currentPosSec: number) => {
    setActiveVideo((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        videoKey: option.videoKey,
        source: option.source,
        channelId: option.channelId,
        channelName: option.channelName,
        channelPhotoUrl: option.channelPhotoUrl,
        posterUrl: option.posterUrl || prev.posterUrl,
        streamUrl: withFreshMediaToken(option.streamUrl, getCachedMediaToken() || ''),
        duration: option.duration || prev.duration,
        sizeBytes: option.sizeBytes,
        audioType: option.audioType,
        mimeType: option.mimeType,
      };
    });
    setPlayerStartAt(currentPosSec);
  }, []);

  const handleClosePlayer = () => {
    setActiveVideo(null);
    setPlayerExpanded(false);
  };

  // Serie favoritada/listada como um item so (capa/nome da serie,
  // episodios dentro); na nuvem guarda o primeiro episodio como entrada.
  const asSeriesItem = (video: VideoItem): VideoItem => {
    // Card da biblioteca ja guarda identidade do catalogo e fonte dentro.
    if (video.source === 'catalog' || video.catalogOnly) return video;
    if (!video.episodes?.length) {
      return linkSourceItems([video], catalogPool, effectiveSeriesOverrides)[0] || wrapSourceAsCatalog(video, effectiveSeriesOverrides);
    }
    const first = video.episodes[0];
    const sourceCard: VideoItem = {
      ...first,
      videoKey: `serie_${(video.seriesKey || canonicalSeriesKey(video)).replace(/[^a-zA-Z0-9_-]/g, '_')}`,
      title: video.title,
      rawTitle: video.title,
      seriesTitle: video.title,
      seriesKey: video.seriesKey || canonicalSeriesKey(video),
      posterUrl: video.posterUrl || first.posterUrl,
      posterIsCustom: video.posterIsCustom,
      titleIsCustom: video.titleIsCustom,
      duration: 0,
      episodeNumber: undefined,
      seasonNumber: undefined,
      episodes: video.episodes,
    };
    return linkSourceItems([sourceCard], catalogPool, effectiveSeriesOverrides)[0]
      || wrapSourceAsCatalog(sourceCard, effectiveSeriesOverrides);
  };

  const savedItemSeriesKey = (item: VideoItem): string => {
    if (item.seriesKey) return item.seriesKey;
    if (item.episodes?.length || item.episodeNumber || item.folderName || item.seriesTitle) {
      return canonicalSeriesKey(item);
    }
    return '';
  };
  const sameSavedItem = (a: VideoItem, b: VideoItem): boolean => {
    if (sameWork(a, b, effectiveSeriesOverrides)) return true;
    if (a.videoKey && a.videoKey === b.videoKey) return true;
    const aKeys = new Set([a.videoKey, ...(a.episodes || []).map((e) => e.videoKey)]);
    if (aKeys.has(b.videoKey) || (b.episodes || []).some((e) => aKeys.has(e.videoKey))) return true;
    const aSeries = savedItemSeriesKey(a);
    const bSeries = savedItemSeriesKey(b);
    if (aSeries && bSeries && aSeries === bSeries) {
      // Mesmo nome em canais diferentes so e a mesma serie salva se um dos
      // lados nao tem canal conhecido ou os canais/episodios se encontram.
      const aChannels = new Set([a.channelId, ...(a.episodes || []).map((e) => e.channelId)].filter(Boolean));
      const bChannels = new Set([b.channelId, ...(b.episodes || []).map((e) => e.channelId)].filter(Boolean));
      if (!aChannels.size || !bChannels.size || [...aChannels].some((id) => bChannels.has(id))) return true;
    }
    return false;
  };

  // Favoritos/listas sempre como obra da biblioteca: fonte reconhecida e
  // vinculada ao filme/serie do catalogo, episodios completados com o que
  // ja carregou, nome/capa editados mandando. Favorito antigo so com o
  // primeiro episodio vira serie completa sem perder a identidade.
  const normalizeSavedItems = useCallback((items: VideoItem[]): VideoItem[] => {
    if (!items.length) return items;
    const sourcePool = [
      ...homeCombined,
      ...novelinhaGroups.map((group) => ({
        ...(group.episodes[0] || ({} as VideoItem)),
        videoKey: `serie_${group.seriesKey.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
        title: group.title,
        seriesTitle: group.title,
        seriesKey: group.seriesKey,
        posterUrl: group.posterUrl,
        posterIsCustom: group.posterIsCustom,
        posterSearchTitle: group.posterSearchTitle,
        audioType: group.audioType,
        duration: 0,
        episodeNumber: undefined,
        seasonNumber: undefined,
        episodes: group.episodes,
      } satisfies VideoItem)),
    ].filter((item) => item.videoKey);
    return normalizeLibraryItems(items).map((item) => {
      const loadedSource = findSourceForCatalog(item, sourcePool, effectiveSeriesOverrides);
      if (!loadedSource) return item;
      const merged = mergeSourceCards([
        ...(item.linkedSource ? [item.linkedSource] : []),
        loadedSource,
      ]);
      return merged ? linkCatalogCard(item, [merged], effectiveSeriesOverrides) : item;
    });
  }, [homeCombined, novelinhaGroups, effectiveSeriesOverrides, normalizeLibraryItems]);

  const savedFavorites = useMemo(
    () => normalizeSavedItems(favorites),
    [favorites, normalizeSavedItems]
  );
  const savedLists = useMemo(
    () => lists.map((list) => ({ ...list, items: normalizeSavedItems(list.items) })),
    [lists, normalizeSavedItems]
  );
  // Exibicao sem videos conhecidos de menos de 2 minutos, sem apagar nada
  // da conta: favoritos, listas e historico continuam salvos por dentro.
  const visibleSavedFavorites = useMemo(() => withoutTooShortVideos(savedFavorites, { hideShortCatalog: true }), [savedFavorites]);
  const visibleSavedLists = useMemo(
    () => savedLists.map((list) => ({ ...list, items: withoutTooShortVideos(list.items, { hideShortCatalog: true }) })),
    [savedLists]
  );
  const visibleHistory = useMemo(
    () => history.filter((h) => !isKnownTooShortDuration(h.durationSec) && Boolean(workDisplayTitle(h))),
    [history]
  );

  const persistSavedCollections = async (
    nextFavorites: VideoItem[],
    nextLists: UserWatchList[],
    prevFavorites: VideoItem[],
    prevLists: UserWatchList[]
  ) => {
    if (!user) return;
    const nextFavKeys = new Set(nextFavorites.map((item) => item.videoKey));
    await Promise.all([
      ...prevFavorites.filter((item) => !nextFavKeys.has(item.videoKey))
        .map((item) => removeFavoriteFromCloud(user.uid, item.videoKey).catch(() => undefined)),
      ...nextFavorites.map((item) => addFavoriteToCloud(user.uid, item).catch(() => undefined)),
    ]);
    for (const nextList of nextLists) {
      const prevList = prevLists.find((list) => list.listId === nextList.listId);
      const nextKeys = new Set(nextList.items.map((item) => item.videoKey));
      await Promise.all([
        ...(prevList?.items || []).filter((item) => !nextKeys.has(item.videoKey))
          .map((item) => removeVideoFromListInCloud(user.uid, nextList.listId, item.videoKey).catch(() => undefined)),
        ...nextList.items.map((item) => addVideoToListInCloud(user.uid, nextList.listId, item).catch(() => undefined)),
      ]);
    }
  };

  const refreshSavedCollections = async () => {
    const nextFavorites = normalizeSavedItems(favorites);
    const nextLists = lists.map((list) => ({ ...list, items: normalizeSavedItems(list.items) }));
    setFavorites(nextFavorites);
    setLists(nextLists);
    await persistSavedCollections(nextFavorites, nextLists, favorites, lists);
  };

  // Favorito antigo (so primeiro episodio na nuvem) vira serie completa na
  // conta assim que o catalogo reconhece; edicao global nova tambem atualiza.
  const savedMigrationRef = useRef('');
  useEffect(() => {
    if (!user || user.isAnonymous) return;
    const signatureOf = (items: VideoItem[]) => items.map((item) => [
      item.videoKey, item.seriesKey || '', item.title, item.posterIsCustom ? item.posterUrl : '',
      (item.episodes || []).map((episode) => episode.videoKey).join(','),
    ].join('|')).join(';');
    const rawSignature = `${signatureOf(favorites)}#${lists.map((list) => signatureOf(list.items)).join('#')}`;
    const savedSignature = `${signatureOf(savedFavorites)}#${savedLists.map((list) => signatureOf(list.items)).join('#')}`;
    if (rawSignature === savedSignature || savedMigrationRef.current === savedSignature) return;
    savedMigrationRef.current = savedSignature;
    setFavorites(savedFavorites);
    setLists(savedLists);
    void persistSavedCollections(savedFavorites, savedLists, favorites, lists);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, favorites, lists, savedFavorites, savedLists]);

  // Toggle favorite
  const handleToggleFavorite = async (rawVideo: VideoItem) => {
    const video = asSeriesItem(rawVideo);
    if (!user && !localGuest) return;
    const matches = favorites.filter((f) => sameSavedItem(f, video) || sameSavedItem(f, rawVideo));
    if (matches.length) {
      const matchKeys = new Set(matches.map((f) => f.videoKey));
      setFavorites((prev) => prev.filter((f) => !matchKeys.has(f.videoKey)));
      if (user) await Promise.all(matches.map((f) => removeFavoriteFromCloud(user.uid, f.videoKey).catch(() => undefined)));
    } else {
      setFavorites((prev) => [video, ...prev]);
      if (user) await addFavoriteToCloud(user.uid, video).catch(() => undefined);
    }
  };

  // Watch lists CRUD
  const handleCreateList = async (name: string) => {
    if (!user && !localGuest) return;
    const created: UserWatchList = user
      ? await createListInCloud(user.uid, name)
      : { listId: `list_${Date.now()}`, name, items: [] };
    setLists((prev) => [...prev, created]);
  };

  const handleCreateListWithVideo = async (name: string, rawVideo: VideoItem) => {
    const video = asSeriesItem(rawVideo);
    if (!user && !localGuest) return;
    const created: UserWatchList = user
      ? await createListInCloud(user.uid, name)
      : { listId: `list_${Date.now()}`, name, items: [] };
    if (user) await addVideoToListInCloud(user.uid, created.listId, video).catch(() => undefined);
    setLists((prev) => [...prev, { ...created, items: [video] }]);
  };

  const handleDeleteList = async (listId: string) => {
    if (!user && !localGuest) return;
    const target = lists.find((l) => l.listId === listId);
    setLists((prev) => prev.filter((l) => l.listId !== listId));
    if (user) {
      await deleteListInCloud(
        user.uid,
        listId,
        target ? target.items.map((it) => it.videoKey) : []
      ).catch(() => undefined);
    }
  };

  const handleToggleListVideo = async (listId: string, rawVideo: VideoItem) => {
    const video = asSeriesItem(rawVideo);
    if (!user && !localGuest) return;
    const target = lists.find((l) => l.listId === listId);
    if (!target) return;
    const matches = target.items.filter((it) => sameSavedItem(it, video) || sameSavedItem(it, rawVideo));
    if (matches.length) {
      const matchKeys = new Set(matches.map((it) => it.videoKey));
      setLists((prev) =>
        prev.map((l) =>
          l.listId === listId ? { ...l, items: l.items.filter((it) => !matchKeys.has(it.videoKey)) } : l
        )
      );
      if (user) await Promise.all(matches.map((it) => removeVideoFromListInCloud(user.uid, listId, it.videoKey).catch(() => undefined)));
    } else {
      setLists((prev) =>
        prev.map((l) => (l.listId === listId ? { ...l, items: [video, ...l.items] } : l))
      );
      if (user) await addVideoToListInCloud(user.uid, listId, video).catch(() => undefined);
    }
  };

  const handleRemoveFromList = async (listId: string, videoKey: string) => {
    if (!user && !localGuest) return;
    const shown = savedLists.find((l) => l.listId === listId)?.items.find((it) => it.videoKey === videoKey);
    const target = lists.find((l) => l.listId === listId);
    const matches = target?.items.filter((it) => it.videoKey === videoKey || (shown && sameSavedItem(it, shown))) || [];
    const matchKeys = new Set(matches.map((it) => it.videoKey));
    if (!matchKeys.size) matchKeys.add(videoKey);
    setLists((prev) =>
      prev.map((l) => (l.listId === listId ? { ...l, items: l.items.filter((it) => !matchKeys.has(it.videoKey)) } : l))
    );
    if (user) await Promise.all([...matchKeys].map((key) => removeVideoFromListInCloud(user.uid, listId, key).catch(() => undefined)));
  };

  const handleRemoveFavorite = async (videoKey: string) => {
    const shown = savedFavorites.find((item) => item.videoKey === videoKey);
    const matches = favorites.filter((item) => item.videoKey === videoKey || (shown && sameSavedItem(item, shown)));
    const matchKeys = new Set(matches.map((item) => item.videoKey));
    if (!matchKeys.size) matchKeys.add(videoKey);
    setFavorites((prev) => prev.filter((item) => !matchKeys.has(item.videoKey)));
    if (user) await Promise.all([...matchKeys].map((key) => removeFavoriteFromCloud(user.uid, key).catch(() => undefined)));
  };

  // Star rating (1..5 stars or 0 to remove)
  const handleRateVideo = async (video: VideoItem, stars: number, comment = '') => {
    if (!user && !localGuest) return;
    const rKey = normalizeMediaKey(video.rawTitle || video.title, video.year);
    if (stars <= 0) {
      setRatings((prev) => {
        const copy = { ...prev };
        delete copy[rKey];
        return copy;
      });
      if (user) await removeRatingFromCloud(user.uid, rKey).catch(() => undefined);
    } else {
      setRatings((prev) => ({
        ...prev,
        [rKey]: { ratingKey: rKey, title: video.title, stars, comment: comment.trim().slice(0, 1000) || undefined },
      }));
      if (user) await saveRatingToCloud(user.uid, rKey, video.title, stars, comment).catch(() => undefined);
    }
  };

  // Watch progress save
  const handleSaveProgress = async (posSec: number, durSec: number) => {
    if ((!user && !localGuest) || !activeVideo || durSec <= 0) return;
    const completed = posSec / durSec >= 0.9;
    setHistory((prev) => {
      const next: WatchProgress = {
        videoKey: activeVideo.videoKey,
        source: activeVideo.source,
        title: episodeDisplayTitle(activeVideo),
        seriesTitle: activeVideo.seriesTitle,
        seasonNumber: activeVideo.seasonNumber,
        episodeNumber: activeVideo.episodeNumber,
        channelId: activeVideo.channelId,
        channelName: activeVideo.channelName,
        posterUrl: activeVideo.posterUrl,
        streamUrl: activeVideo.streamUrl,
        positionSec: Math.round(posSec),
        durationSec: Math.round(durSec),
        completed,
        year: activeVideo.year,
        updatedAt: Date.now(),
      };
      return [next, ...prev.filter((h) => h.videoKey !== activeVideo.videoKey)];
    });
    if (user) await saveProgressToCloud(user.uid, activeVideo, posSec, durSec).catch(() => undefined);
  };

  const handleHideChannel = (channel: ChannelItem) => {
    const entry: HiddenChannel = { id: channel.id, title: channel.title, photoUrl: channel.photoUrl, source: channel.source || 'telegram' };
    const next = [...(prefs.hiddenChannels || []).filter((c) => c.id !== channel.id), entry];
    hiddenIdsRef.current = new Set(next.map((c) => c.id));
    void handleUpdatePrefs({ hiddenChannels: next });
    if (selectedChannel?.id === channel.id) setSelectedChannel(null);
    if (activeVideo?.channelId === channel.id) { /* nao interrompe o que ja esta tocando */ }
  };

  const handleShowChannel = (channelId: string) => {
    const next = (prefs.hiddenChannels || []).filter((c) => c.id !== channelId);
    hiddenIdsRef.current = new Set(next.map((c) => c.id));
    void handleUpdatePrefs({ hiddenChannels: next });
  };

  // Editar nome/capa grava dos dois lados: na obra da biblioteca e na
  // fonte vinculada. Assim renomear o Telegram para o nome da serie
  // vincula na biblioteca, e renomear na biblioteca nao solta a fonte.
  const overrideEntriesForEdit = (
    item: VideoItem,
    title: string | undefined,
    posterUrl: string | undefined,
    kind?: MediaKind
  ): SeriesOverride[] => {
    const cleanTitle = title?.trim().slice(0, 90);
    const manual = kind === 'movie' || !cleanTitle ? null : parseManualEpisodeTitle(cleanTitle);
    const entries: SeriesOverride[] = [];
    const addEntry = (id: string, channelId?: string) => {
      if (!id) return;
      entries.push({
        id,
        channelId,
        ...(cleanTitle ? { title: cleanTitle } : {}),
        ...(posterUrl ? { posterUrl } : {}),
        ...(kind ? { kind } : {}),
        updatedAt: Date.now(),
      });
    };
    const source = item.linkedSource || (item.source !== 'catalog' ? item : null);
    if (source) {
      if (source.episodes?.length || source.seriesKey || manual) {
        addEntry(
          source.seriesKey || canonicalSeriesKey(source),
          source.channelId || source.episodes?.[0]?.channelId
        );
      } else {
        addEntry(episodeOverrideId(source.videoKey), source.channelId);
      }
    }
    if (item.source === 'catalog' && !(item.videoKey || '').includes('_fonte_')) {
      addEntry(episodeOverrideId(item.videoKey), 'catalogo');
    }
    const catalogKey = item.catalogKey || (item.source === 'catalog' ? canonicalCatalogKey(item) : '');
    if (catalogKey) addEntry(episodeOverrideId(catalogKey), 'catalogo');
    return entries.filter((entry, index) =>
      entries.findIndex((other) => overrideIdentity(other) === overrideIdentity(entry)) === index);
  };

  const saveOverrideEntries = async (entries: SeriesOverride[]) => {
    if (!entries.length) return;
    const identities = new Set(entries.map(overrideIdentity));
    const next = [
      ...(prefs.seriesOverrides || []).filter((o) => !identities.has(overrideIdentity(o))),
      ...entries,
    ].slice(-300);
    setGlobalSeriesOverrides((prev) => mergeSeriesOverrideLists(prev, entries));
    setSeriesOverrides(mergeSeriesOverrideLists(next, globalSeriesOverrides, entries));
    await handleUpdatePrefs({ seriesOverrides: next });
    if (user && !user.isAnonymous) {
      await Promise.all(entries.map((entry) => saveGlobalSeriesOverride(user, entry).catch(() => undefined)));
    }
  };

  const relinkSearchResults = (prev: VideoItem[], entries: SeriesOverride[]): VideoItem[] => {
    if (!prev.length) return prev;
    const overrides = mergeSeriesOverrideLists(effectiveSeriesOverrides, entries);
    // Busca continua só catálogo depois de editar: aplica nome/capa/tipo
    // sem trazer item de fonte para os resultados.
    return linkCatalogItems(prev.filter((v) => v.source === 'catalog'), [], overrides);
  };

  const handleSaveSeriesOverride = async (series: VideoItem, override: { title?: string; posterUrl?: string }) => {
    const entries = overrideEntriesForEdit(series, override.title, override.posterUrl, 'series');
    if (!entries.length) return;
    await saveOverrideEntries(entries);
    const entry = entries[0];
    const displayTitle = entry.title ? seriesBaseTitle(entry.title) : '';
    const applySeriesEdit = (prev: VideoItem): VideoItem => ({
      ...prev,
      title: displayTitle || prev.title,
      titleIsCustom: Boolean(displayTitle) || prev.titleIsCustom,
      seriesTitle: displayTitle || prev.seriesTitle,
      posterUrl: entry.posterUrl || prev.posterUrl,
      posterIsCustom: Boolean(entry.posterUrl) || prev.posterIsCustom,
      episodes: prev.episodes?.map((e) => ({ ...e, seriesTitle: displayTitle || e.seriesTitle, ...(entry.posterUrl ? { posterUrl: entry.posterUrl, posterIsCustom: true } : {}) })),
      linkedSource: prev.linkedSource ? {
        ...prev.linkedSource,
        title: displayTitle || prev.linkedSource.title,
        titleIsCustom: Boolean(displayTitle) || prev.linkedSource.titleIsCustom,
        seriesTitle: displayTitle || prev.linkedSource.seriesTitle,
        posterUrl: entry.posterUrl || prev.linkedSource.posterUrl,
        posterIsCustom: Boolean(entry.posterUrl) || prev.linkedSource.posterIsCustom,
        episodes: prev.linkedSource.episodes?.map((e) => ({ ...e, seriesTitle: displayTitle || e.seriesTitle, ...(entry.posterUrl ? { posterUrl: entry.posterUrl, posterIsCustom: true } : {}) })),
      } : prev.linkedSource,
    });
    setOpenCatalog((prev) => prev && sameWork(prev, series, effectiveSeriesOverrides) ? applySeriesEdit(prev) : prev);
    if (catalogSource && sameWork(catalogSource, series, effectiveSeriesOverrides)) {
      setCatalogSource(applySeriesEdit(catalogSource));
    }
    // Favoritos da serie (inclusive temporada que fundiu pelo nome)
    // acompanham nome/capa novos.
    await refreshSavedCollections();
    // Resultados ja na tela revinculam com nome/capa novos.
    setSearchResults((prev) => relinkSearchResults(prev, entries));
  };

  // Filme/episodio solto editado: nome simples muda o filme; nome no
  // formato "Sereia temporada 1 episodio 1" vincula e funde com a serie.
  const handleSaveEpisodeOverride = async (item: VideoItem, title: string, posterUrl?: string, kind?: MediaKind) => {
    // Card de série editado pelo lápis: vale para a série inteira.
    if (item.episodes?.length && kind !== 'movie') {
      await handleSaveSeriesOverride(item, { title, posterUrl });
      return;
    }
    const entries = overrideEntriesForEdit(item, title, posterUrl, kind);
    await saveOverrideEntries(entries);
    const manual = kind === 'movie' ? null : parseManualEpisodeTitle(title.trim());
    const displayTitle = manual?.seriesTitle || title.trim() || item.title;
    // Catálogo editado: nome, capa e filme/série mudam na hora e ficam
    // salvos para todos (edição global do canal "catalogo"), junto da
    // fonte vinculada para nao soltar o Telegram da obra.
    if (item.source === 'catalog') {
      const applyEdit = (v: VideoItem): VideoItem => v.videoKey === item.videoKey
        ? {
            ...v,
            title: displayTitle,
            titleIsCustom: true,
            ...(posterUrl ? { posterUrl, posterIsCustom: true } : {}),
            ...(kind ? { catalogKind: kind, kindOverride: kind } : {}),
            linkedSource: v.linkedSource ? {
              ...v.linkedSource,
              title: displayTitle,
              titleIsCustom: true,
              ...(posterUrl ? { posterUrl, posterIsCustom: true } : {}),
              ...(kind ? { kindOverride: kind } : {}),
            } : v.linkedSource,
          }
        : v;
      setOpenCatalog((prev) => (prev ? applyEdit(prev) : prev));
      setCatalogHome((prev) => ({
        releases: prev.releases.map(applyEdit),
        news: prev.news.map(applyEdit),
        movies: prev.movies.map(applyEdit),
        series: prev.series.map(applyEdit),
        genres: prev.genres.map((row) => ({ ...row, items: row.items.map(applyEdit) })),
      }));
    }
    setActiveVideo((prev) => prev && prev.videoKey === item.videoKey ? {
      ...prev,
      title: displayTitle,
      ...(manual ? {
        seriesTitle: manual.seriesTitle,
        seriesKey: manual.seriesKey,
        seasonNumber: manual.seasonNumber,
        episodeNumber: manual.episodeNumber,
      } : {}),
      ...(posterUrl ? { posterUrl, posterIsCustom: true } : {}),
    } : prev);
    await refreshSavedCollections();
    setSearchResults((prev) => relinkSearchResults(prev, entries));
    // Editou episodio dentro da obra aberta: o detalhe atualiza ja fundido.
  };

  // Adicionar fonte por URL (Configurações > Fontes). Convidado local
  // entra anônimo antes: o servidor não abre leitura/proxy sem conta,
  // mas a fonte continua salva no aparelho e na conta anônima.
  const ensureSourceAuth = async (): Promise<boolean> => {
    if (auth.currentUser) return true;
    try {
      await loginAsGuest();
      return Boolean(auth.currentUser);
    } catch {
      return false;
    }
  };

  // Intenção escolhida ao adicionar: internal (padrão) lê o catálogo
  // no servidor e, se não carregar, continua interna procurando de
  // novo, nunca vira navegador. external (Fonte de fora) não é
  // varrida e abre sempre no navegador.
  const handleAddWebSource = async (url: string, intent: SourceOpenMode = 'internal') => {
    const cleanUrl = /^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
    await ensureSourceAuth();
    // Intenção interna: salva imediatamente via /api/internal-source/add e
    // varre em segundo plano, sem travar a tela e sem rejeitar a fonte.
    const res = intent === 'internal'
      ? await addInternalSourceApi(cleanUrl).catch(() => null)
      : await scanWebSource(cleanUrl, intent).catch(() => null);
    let source = res?.ok ? normalizeWebSources([res.source])[0] : undefined;
    if (source) source = { ...source, openMode: intent };
    if (!source) {
      let host = cleanUrl;
      try { host = new URL(cleanUrl).hostname; } catch { /* mantém o texto digitado */ }
      const baseId = `web_${host.replace(/[^a-z0-9]+/gi, '_').toLowerCase()}`;
      source = normalizeWebSources([{
        id: intent === 'external' ? baseId.replace(/^web_/, 'web_ext_') : baseId,
        url: cleanUrl,
        host,
        title: host,
        addedAt: Date.now(),
        items: [],
      }])[0];
      if (source) source = { ...source, openMode: intent };
    }
    if (!source) return { ok: true };
    const next = mergeWebSourceLists(prefs.webSources || [], [source]);
    await handleUpdatePrefs({ webSources: next });
    webSourcesRef.current = next;
    if (intent === 'internal') {
      void scanInternalSourceApi({ sourceId: source.id, url: source.url, waitMs: 3000 })
        .then((scanRes) => {
          if (scanRes.ok && scanRes.source) {
            const updated = normalizeWebSources([scanRes.source])[0];
            if (updated) {
              const merged = mergeWebSourceLists(webSourcesRef.current || [], [{ ...updated, openMode: 'internal' }]);
              webSourcesRef.current = merged;
              void handleUpdatePrefs({ webSources: merged });
            }
          }
        })
        .catch(() => undefined);
      void refreshAllSources(true);
    }
    return { ok: true };
  };

  // Abrir fonte da pessoa: interna abre o catálogo dela no YuCine;
  // Fonte de fora abre sempre no navegador (navegador interno, com
  // Abrir fora se o site bloquear frame). Navegador interno só existe
  // para Fonte de fora escolhida e sites oficiais gratuitos.
  const handleOpenWebSource = (source: WebSource) => {
    if (isExternalWebSource(source)) {
      setOfficialSite({
        title: source.title || source.host,
        url: source.url,
        subtitle: 'Fonte de fora · navegador',
        mode: 'iframe',
      });
      return;
    }
    setSelectedWebSourceId(source.id);
  };

  const handleImportPdf = async (
    input: { file?: File; url?: string },
    onProgress?: (text: string) => void,
  ) => {
    await ensureSourceAuth();
    const cleanInput = input.url
      ? { url: /^https?:\/\//i.test(input.url.trim()) ? input.url.trim() : `https://${input.url.trim()}` }
      : input;
    const res = await importPdfSource(cleanInput, onProgress).catch(() => null);
    let source = res?.ok ? normalizeWebSources([res.source])[0] : undefined;
    if (!source) {
      // Sem aviso de erro: a fonte entra salva e continua procurando
      // sozinha nas atualizações em segundo plano.
      const fallbackTitle = input.file
        ? input.file.name.replace(/\.[a-z0-9]{2,8}$/i, '').replace(/[-_.+]+/g, ' ').trim() || 'PDF'
        : 'PDF';
      const seed = input.file
        ? `${input.file.name}:${input.file.size}:${input.file.lastModified}`
        : cleanInput.url || fallbackTitle;
      let hash = 2166136261;
      for (let i = 0; i < seed.length; i++) {
        hash ^= seed.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      const hex = `${(hash >>> 0).toString(16).padStart(8, '0')}${seed.length.toString(16).padStart(8, '0')}`;
      let host = 'PDF';
      let url = `https://yucine-yuapps.pages.dev/pdf-import/${hex}`;
      if (!input.file && cleanInput.url) {
        url = cleanInput.url;
        try { host = new URL(url).hostname; } catch { /* mantém PDF */ }
      }
      source = normalizeWebSources([{
        id: `web_pdf_${hex}`,
        url,
        host,
        title: fallbackTitle,
        sourceKind: input.file ? 'pdf-file' : 'pdf',
        pdfLinkCount: 0,
        linkCount: 0,
        addedAt: Date.now(),
        items: [],
        driveIndex: [],
      }])[0];
    }
    if (!source) return { ok: true, stats: { pdfLinkCount: 0, mediaLinkCount: 0, videoCount: 0, indexing: true }, title: 'PDF' };
    // Um PDF = uma fonte só: reimportar o mesmo PDF atualiza a mesma
    // fonte, com todos os links/vídeos dentro dela.
    const next = mergeWebSourceLists(prefs.webSources || [], [source]);
    await handleUpdatePrefs({ webSources: next });
    webSourcesRef.current = next;
    void refreshAllSources(true);
    return { ok: true, stats: res?.ok ? res.stats : { pdfLinkCount: 0, mediaLinkCount: 0, videoCount: 0, indexing: true }, title: source.title };
  };

  const handleRefreshWebSource = async (source: WebSource) => {
    // Fonte de fora não atualiza catálogo: é só navegador.
    if (isExternalWebSource(source)) return { ok: true };
    await ensureSourceAuth();
    if (source.sourceKind === 'pdf-file') {
      await refreshAllSources(true);
      return { ok: true };
    }
    const res = await scanWebSource(source.url, 'internal').catch(() => null);
    if (!res?.ok) return { ok: true };
    const fresh = normalizeWebSources([{
      ...res.source,
      id: source.id,
      addedAt: source.addedAt,
      // Atualizar nao apaga o que ja foi achado obra por obra nem o índice.
      items: mergeSourceItems(source.items, res.source.items || []),
      driveIndex: mergeDriveEntries(source.driveIndex || [], res.source.driveIndex || []),
      driveIndexComplete: Boolean(source.driveIndexComplete || res.source.driveIndexComplete),
    }])[0];
    if (!fresh) return { ok: true };
    const next = (prefs.webSources || []).map((item) =>
      item.id === source.id ? { ...fresh, openMode: 'internal' as const } : item);
    await handleUpdatePrefs({ webSources: next });
    webSourcesRef.current = next;
    // Atualizar = como acabou de colocar: revarre site e Drive inteiro.
    await refreshAllSources(true);
    return { ok: true };
  };

  const handleRemoveWebSource = (sourceId: string) => {
    if (selectedWebSourceId === sourceId) setSelectedWebSourceId('');
    void handleUpdatePrefs({
      webSources: (prefs.webSources || []).filter((source) => source.id !== sourceId),
    });
  };

  const handleUpdatePrefs = async (patch: Partial<UserPreferences>) => {
    const nextSources = patch.telegramSources
      ? normalizeTelegramSourcePrefs(patch.telegramSources)
      : null;
    if (nextSources) patch = { ...patch, telegramSources: nextSources };
    setPrefs((prev) => ({ ...prev, ...patch }));
    try {
      if (patch.theme) localStorage.setItem(THEME_STORAGE_KEY, patch.theme);
      if (patch.accentColor) localStorage.setItem(ACCENT_STORAGE_KEY, patch.accentColor);
      if (patch.hiddenChannels) saveHiddenLocal(patch.hiddenChannels);
      if (nextSources) saveTelegramSourcesLocal(nextSources);
      if (patch.seriesOverrides) { saveSeriesOverridesLocal(patch.seriesOverrides); }
      if (patch.webSources) saveWebSourcesLocal(patch.webSources);
    } catch { /* ignore */ }
    if (user) {
      await saveUserPreferences(user.uid, patch).catch(() => undefined);
    }
    if (nextSources) {
      telegramSourcesRef.current = nextSources;
      if (selectedChannel && !sourceKindEnabled(selectedChannel.kind || kindOfItem({ channelId: selectedChannel.id }), nextSources)) {
        setSelectedChannel(null);
      }
      if (telegramStatus.connected && user && !user.isAnonymous) {
        await loadTelegramHome(true, true);
      } else {
        setTgChannels((prev) => prev.filter((c) => sourceKindEnabled(c.kind || kindOfItem({ channelId: c.id }), nextSources)));
        setHomeTgVideos((prev) => prev.filter((v) => sourceKindEnabled(kindOfItem(v), nextSources)));
      }
    }
  };

  // Telegram Connect / Verify / Disconnect handlers
  const handleSendTelegramCode = async (phone: string) => requestTelegramCode(phone);

  const handleVerifyTelegramCode = async (code: string, password?: string) => {
    if (!user || user.isAnonymous) return { ok: false, error: 'Entre com sua conta.' };
    const res = await submitTelegramSignIn(code, password);
    if (res.ok && res.encryptedSession) {
      await saveEncryptedTelegramToCloud(user, {
        encryptedSession: res.encryptedSession,
        phoneMasked: res.phoneMasked || '',
        accountName: res.accountName || '',
        username: res.username || '',
      }).catch(() => undefined);
      setTelegramStatus({
        configured: true,
        connected: true,
        phoneMasked: res.phoneMasked,
        accountName: res.accountName,
        username: res.username,
        connectedAt: res.connectedAt,
      });
      await loadTelegramHome();
    }
    return res;
  };

  const handleDisconnectTelegram = async () => {
    if (!user || user.isAnonymous) return;
    await requestTelegramDisconnect();
    await deleteEncryptedTelegramFromCloud(user).catch(() => undefined);
    setTelegramStatus((prev) => ({ configured: prev.configured, connected: false }));
    setTgChannels([]);
    setHomeTgVideos([]);
    if (selectedChannel?.source === 'telegram') setSelectedChannel(null);
  };

  // Voltar imediato: histórico interno fecha a camada de cima na hora,
  // sem esperar fonte/capa/fundo. Botão voltar da tela fecha visualmente
  // primeiro e a sincronização só devolve a entrada do histórico.
  // Todos os hooks ficam antes de qualquer retorno antecipado para evitar
  // erro de ordem/quantidade de hooks no login, logout ou abertura.
  const showingMainApp = authReady && (Boolean(user) || localGuest || !authResolved);
  const showingMainAppRef = useRef(showingMainApp);
  showingMainAppRef.current = showingMainApp;

  const navState = {
    editing: Boolean(editingItem),
    playerExpanded,
    catalog: Boolean(openCatalog),
    webSource: Boolean(selectedWebSourceId || officialSourceId || officialSite || googleWorkspaceView),
    settingsPage: settingsOpen ? settingsPage : null,
    channel: Boolean(selectedChannel),
    profileSubpage,
    activeTab,
  };
  const navStateRef = useRef(navState);
  navStateRef.current = navState;
  officialSourceRef.current = officialSourceId;
  officialSiteRef.current = officialSite;
  googleWorkspaceRef.current = googleWorkspaceView;
  const navLayersRef = useRef<string[]>([]);
  const navSuppressRef = useRef(0);
  const navPopClosingRef = useRef(false);
  const navReadyRef = useRef(false);
  useEffect(() => {
    const onPopState = () => {
      if (!showingMainAppRef.current) return;
      if (navSuppressRef.current > 0) {
        navSuppressRef.current -= 1;
        return;
      }
      const top = topNavLayer(navStateRef.current);
      if (!top) return;
      navPopClosingRef.current = true;
      // Fecha já; nenhuma espera de rede/fonte aqui.
      if (top === 'editing') setEditingItem(null);
      else if (top === 'player' && playerFullscreenRef.current) {
        // Voltar sai primeiro da tela cheia, sem minimizar o player.
        window.dispatchEvent(new Event('yucine-exit-fullscreen'));
        try { window.history.pushState({ yucine: 'player' }, ''); } catch { /* ignore */ }
        navPopClosingRef.current = false;
      }
      else if (top === 'player') setPlayerExpanded(false);
      else if (top === 'catalog') setOpenCatalog(null);
      else if (top === 'websource') {
        // Camada websource: site oficial, fonte oficial e fonte do
        // site fecham uma de cada vez, voltando para Fontes.
        if (officialSiteRef.current) setOfficialSite(null);
        else if (googleWorkspaceRef.current) setGoogleWorkspaceView(null);
        else if (officialSourceRef.current) setOfficialSourceId(null);
        else setSelectedWebSourceId('');
      }
      else if (top === 'settings-subpage') setSettingsPage('root');
      else if (top === 'settings') setSettingsOpen(null);
      else if (top === 'channel') setSelectedChannel(null);
      else if (top === 'profile-subpage') setProfileSubpage('root');
      else if (top === 'tab') setActiveTab('home');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!showingMainApp) {
      navLayersRef.current = [];
      navPopClosingRef.current = false;
      navReadyRef.current = false;
      return;
    }
    if (!navReadyRef.current) {
      try { window.history.replaceState({ yucine: 0 }, ''); } catch { /* ignore */ }
      navLayersRef.current = navLayers(navStateRef.current);
      navReadyRef.current = true;
      return;
    }
    const next = navLayers(navState);
    const delta = navHistoryDelta(navLayersRef.current, next);
    navLayersRef.current = next;
    if (delta > 0) {
      for (let i = 0; i < delta; i += 1) {
        try { window.history.pushState({ yucine: next.length }, ''); } catch { /* ignore */ }
      }
    } else if (delta < 0 && navPopClosingRef.current) {
      navPopClosingRef.current = false;
    } else if (delta < 0) {
      navSuppressRef.current += Math.abs(delta);
      try { window.history.go(delta); } catch { navSuppressRef.current = 0; }
    }
  });

  // Wait for initial auth check without white flash
  if (!authReady) {
    return (
      <div className="fixed inset-0 flex items-center justify-center bg-[#030712]">
        <YuCineLogo size="lg" wordmarkTone="light" />
      </div>
    );
  }

  // Unauthenticated -> Fixed cat-cinema LoginScreen (unless localGuest mode active)
  if (!user && !localGuest && authResolved) {
    return (
      <LoginScreen
        onGuestFallback={() => {
          try {
            localStorage.setItem('yucine-local-guest', '1');
          } catch {
            // ignore
          }
          setLocalGuest(true);
        }}
      />
    );
  }

  const isGuestUser = !user || user.isAnonymous;
  const { hasPassword } = getUserAccountProviders(user);
  const userName = profileDisplayName || user?.displayName || user?.email?.split('@')[0] || 'Convidado';
  const userPhoto = profilePhotoUrl || user?.photoURL || undefined;
  const activeIsFavorite = activeVideo ? savedFavorites.some((f) => sameSavedItem(f, activeVideo)) : false;
  const activeRatingKey = activeVideo
    ? normalizeMediaKey(activeVideo.rawTitle || activeVideo.title, activeVideo.year)
    : '';
  const activeRating = activeRatingKey ? ratings[activeRatingKey]?.stars || 0 : 0;

  return (
    <div className="min-h-screen yc-bg">
      {(
        <div style={{ display: activeTab === 'home' ? undefined : 'none' }} aria-hidden={activeTab !== 'home'}>
        <HomeScreen
          userName={userName}
          userPhoto={userPhoto}
          continueItems={continueItems}
          favorites={visibleSavedFavorites}
          ratings={ratings}
          channels={visibleChannels}
          sourceItems={visibleLinkedHomeItems}
          sourcesRefreshing={sourcesRefreshing}
          sourcesUpdatedAt={sourcesUpdatedAt}
          sourcesRefreshError={sourcesRefreshError}
          catalogReleases={visibleCatalogHome.releases}
          catalogHighlights={visibleCatalogHome.highlights || []}
          catalogNews={visibleCatalogHome.news}
          catalogMovies={visibleCatalogHome.movies}
          catalogSeries={visibleCatalogHome.series}
          catalogGenres={visibleCatalogHome.genres}
          catalogNowPlaying={visibleCatalogHome.nowPlaying || []}
          catalogUpcoming={visibleCatalogHome.upcoming || []}
          catalogTrendingMovies={visibleCatalogHome.trendingMovies || []}
          catalogTrendingSeries={visibleCatalogHome.trendingSeries || []}
          catalogPopularMovies={visibleCatalogHome.popularMovies || visibleCatalogHome.movies}
          catalogPopularSeries={visibleCatalogHome.popularSeries || visibleCatalogHome.series}
          catalogNewEpisodes={visibleCatalogHome.newEpisodes || []}
          youtubeMovies={[]}
          youtubeLoading={false}
          loading={catalogLoading || telegramLoading}
          onPlay={(v, q, s) => void handlePlayVideo(v, q, s)}
          onToggleFavorite={(v) => void handleToggleFavorite(v)}
          onOpenSearch={() => setActiveTab('search')}
          onOpenChannel={(ch) => {
            setSelectedChannel(ch);
            setActiveTab('channels');
          }}
          onOpenProfile={() => setActiveTab('profile')}
          onEditEpisode={(item) => setEditingItem(item)}
          onOpenLibrary={(section) => {
            setLibraryTab(section);
            setLibraryTabNonce((n) => n + 1);
            setActiveTab('library');
          }}
        />
        </div>
      )}

      {activeTab === 'search' && (
        <div>
        <SearchScreen
          suggestions={searchSuggestions}
          results={displayedSearchResults}
          loading={searchLoading}
          hasSearched={hasSearched}
          query={searchQuery}
          onQueryChange={setSearchQuery}
          onSearchSubmit={(q) => void runSearch(q)}
          onPlay={(v, q) => void handlePlayVideo(v, q)}
        />
        </div>
      )}

      {activeTab === 'sources' && (
        <div>
        <SourcesScreen
          telegramStatus={telegramStatus}
          isGuest={isGuestUser}
          channels={visibleChannels}
          webSources={withOpenModes(prefs.webSources || [])}
          catalogItems={catalogPool}
          driveIndexingIds={driveIndexingIds}
          sourcesRefreshing={sourcesRefreshing}
          sourcesUpdatedAt={sourcesUpdatedAt}
          sourcesRefreshError={sourcesRefreshError}
          onOpenOfficialSource={(source) => setOfficialSourceId(source)}
          onOpenOfficialSite={openOfficialSite}
          onOpenTelegram={() => { setSettingsPage('telegram'); setSettingsOpen('telegram'); }}
          onOpenGoogleDrive={() => setGoogleWorkspaceView('drive')}
          onOpenGoogleDocs={() => setGoogleWorkspaceView('docs')}
          onOpenWebSource={handleOpenWebSource}
          onOpenChannel={(channel) => {
            setSelectedChannel(channel);
            setActiveTab('channels');
          }}
          onPlay={(video, queue) => void handlePlayVideo(video, queue)}
          onAddWebSource={handleAddWebSource}
          onImportPdf={handleImportPdf}
          onRemoveWebSource={handleRemoveWebSource}
          onRefreshWebSource={handleRefreshWebSource}
        />
        </div>
      )}

      {activeTab === 'channels' && (
        <div>
        <ChannelsScreen
          channels={visibleChannels}
          publicSources={visiblePublicSources}
          onHideChannel={handleHideChannel}
          telegramConnected={telegramStatus.connected}
          sourcesRefreshing={sourcesRefreshing}
          sourcesUpdatedAt={sourcesUpdatedAt}
          seedVideos={homeTgVideos}
          onRefreshSources={() => void refreshAllSources(true)}
          isGuest={isGuestUser}
          selectedChannel={selectedChannel}
          onSelectChannel={setSelectedChannel}
          onPlay={(v, q) => void handlePlayVideo(v, q)}
          onOpenTelegramSettings={() => { setSettingsPage('telegram'); setSettingsOpen('telegram'); }}
          seriesOverrides={effectiveSeriesOverrides}
          catalogItems={catalogPool}
          onEditEpisode={(item) => setEditingItem(item)}
        />
        </div>
      )}

      {activeTab === 'library' && (
        <div>
        <LibraryScreen
          initialTab={libraryTab}
          tabNonce={libraryTabNonce}
          favorites={visibleSavedFavorites}
          lists={visibleSavedLists}
          history={visibleHistory}
          onPlay={(v, q, s) => void handlePlayVideo(v, q, s)}
          onRemoveFavorite={handleRemoveFavorite}
          onCreateList={handleCreateList}
          onDeleteList={handleDeleteList}
          onRemoveFromList={handleRemoveFromList}
          onRemoveHistory={async (key) => {
            setHistory((prev) => prev.filter((h) => h.videoKey !== key));
            if (user) await removeProgressFromCloud(user.uid, key).catch(() => undefined);
          }}
          onClearHistory={async () => {
            const keys = history.map((h) => h.videoKey);
            setHistory([]);
            if (user) await clearAllProgressFromCloud(user.uid, keys).catch(() => undefined);
          }}
        />
        </div>
      )}

      {activeTab === 'profile' && (
        <div>
        <ProfileScreen
          userName={userName}
          userEmail={user?.email || undefined}
          username={profileUsername}
          userPhoto={userPhoto}
          isGuest={isGuestUser}
          hasPasswordProvider={hasPassword}
          theme={prefs.theme}
          favorites={visibleSavedFavorites}
          lists={visibleSavedLists}
          ratings={ratings}
          history={visibleHistory}
          onPlay={(v, q, s) => void handlePlayVideo(v, q, s)}
          onRemoveFavorite={handleRemoveFavorite}
          onCreateList={handleCreateList}
          onDeleteList={handleDeleteList}
          onRemoveFromList={handleRemoveFromList}
          onUpdateRating={async (record, stars) => {
            if (!user && !localGuest) return;
            if (stars <= 0) {
              setRatings((prev) => {
                const copy = { ...prev };
                delete copy[record.ratingKey];
                return copy;
              });
              if (user) await removeRatingFromCloud(user.uid, record.ratingKey).catch(() => undefined);
            } else {
              setRatings((prev) => ({
                ...prev,
                [record.ratingKey]: { ...record, stars },
              }));
              if (user) await saveRatingToCloud(user.uid, record.ratingKey, record.title, stars, record.comment || '').catch(() => undefined);
            }
          }}
          onRemoveProgress={async (key) => {
            setHistory((prev) => prev.filter((h) => h.videoKey !== key));
            if (user) await removeProgressFromCloud(user.uid, key).catch(() => undefined);
          }}
          onUpdateProfile={async (displayName, photoUrl) => {
            setProfileDisplayName(displayName);
            setProfilePhotoUrl(photoUrl);
            if (!user || user.isAnonymous) return { ok: true };
            try {
              await updateUserProfileInfo(user, displayName, photoUrl);
              return { ok: true };
            } catch {
              return { ok: false, error: 'Não foi possível atualizar seu perfil.' };
            }
          }}
          onUpdatePassword={async (newPassword, currentPassword) => {
            if (!user || user.isAnonymous) {
              return { ok: false, error: 'Entre com sua conta para definir uma senha.' };
            }
            return setOrUpdateAccountPassword(user, newPassword, currentPassword);
          }}
          onOpenSettings={() => { setSettingsPage('root'); setSettingsOpen('root'); }}
          subpage={profileSubpage}
          onSubpageChange={setProfileSubpage}
          onLogout={() => {
            setProfileDisplayName('');
            setProfileUsername('');
            setProfilePhotoUrl('');
            try {
              localStorage.removeItem('yucine-local-guest'); localStorage.removeItem(HOME_SNAPSHOT_KEY); localStorage.removeItem(SESSION_HINT_KEY);
            } catch {
              // ignore
            }
            setLocalGuest(false);
            clearGoogleAccessToken();
            // Logout não desconecta Drive/Docs: conexão fica na conta.
            if (user) void logoutUser();
          }}
        />
        </div>
      )}

      {/* Clean Liquid Glass Settings Overlay without top photo banner */}
      {settingsOpen && (
        <SettingsScreen
          userName={userName}
          userEmail={user?.email || undefined}
          userPhoto={userPhoto}
          username={profileUsername}
          isGuest={isGuestUser}
          prefs={prefs}
          hiddenChannels={prefs.hiddenChannels || []}
          onShowChannel={handleShowChannel}
          telegramStatus={telegramStatus}
          lists={visibleSavedLists}
          ratings={ratings}
          initialPage={settingsOpen}
          page={settingsPage}
          onPageChange={setSettingsPage}
          onBackToProfile={() => setSettingsOpen(null)}
          onOpenLibraryLists={() => {
            setSettingsOpen(null);
            setLibraryTab('lists');
            setLibraryTabNonce((n) => n + 1);
            setActiveTab('library');
          }}
          onRemoveRating={async (ratingKey) => {
            if (!user && !localGuest) return;
            setRatings((prev) => {
              const copy = { ...prev };
              delete copy[ratingKey];
              return copy;
            });
            if (user) await removeRatingFromCloud(user.uid, ratingKey).catch(() => undefined);
          }}
          onUpdatePrefs={handleUpdatePrefs}
          onLogout={() => {
            setSettingsOpen(null);
            try {
              localStorage.removeItem('yucine-local-guest'); localStorage.removeItem(HOME_SNAPSHOT_KEY); localStorage.removeItem(SESSION_HINT_KEY);
            } catch {
              // ignore
            }
            setLocalGuest(false);
            clearGoogleAccessToken();
            // Logout não desconecta Drive/Docs: conexão fica na conta.
            if (user) void logoutUser();
          }}
          onSendTelegramCode={handleSendTelegramCode}
          onVerifyTelegramCode={handleVerifyTelegramCode}
          onDisconnectTelegram={handleDisconnectTelegram}
          hasPasswordProvider={hasPassword}
          onUpdatePassword={async (newPassword, currentPassword) => {
            if (!user || user.isAnonymous) return { ok: false, error: 'Entre com sua conta para definir uma senha.' };
            return setOrUpdateAccountPassword(user, newPassword, currentPassword);
          }}
          onCheckUsername={async (name) => checkUsernameAvailability(name, user?.uid)}
          onUpdateUsername={async (name) => {
            if (!user || user.isAnonymous) return { ok: false, error: 'Entre com sua conta para alterar o nome de usuário.' };
            try {
              const res = await claimUsername(user, name);
              setProfileUsername(res.username);
              return { ok: true, username: res.username };
            } catch (err) {
              return { ok: false, error: err instanceof Error ? err.message : 'Não foi possível salvar o nome de usuário.' };
            }
          }}
          channels={visibleChannels}
          webSources={withOpenModes(prefs.webSources || [])}
          driveIndexingIds={driveIndexingIds}
          sourcesRefreshing={sourcesRefreshing}
          sourcesUpdatedAt={sourcesUpdatedAt}
          sourcesRefreshError={sourcesRefreshError}
          onAddWebSource={handleAddWebSource}
          onImportPdf={handleImportPdf}
          onRemoveWebSource={handleRemoveWebSource}
          onRefreshWebSource={handleRefreshWebSource}
          onOpenChannel={(channel) => {
            setSettingsOpen(null);
            setSelectedChannel(channel);
            setActiveTab('channels');
          }}
          onOpenWebSource={handleOpenWebSource}
          onOpenOfficialSource={(source) => setOfficialSourceId(source)}
          onOpenOfficialSite={openOfficialSite}
          onPlaySourceItem={(video, queue) => void handlePlayVideo(video, queue)}
          catalogItems={catalogPool}
        />
      )}

      {selectedWebSource && !isExternalWebSource(selectedWebSource) && (
        <WebSourceScreen
          source={selectedWebSource}
          indexing={driveIndexingIds.has(selectedWebSource.id) || sourcesRefreshing}
          catalogItems={catalogPool}
          seriesOverrides={effectiveSeriesOverrides}
          onBack={() => setSelectedWebSourceId('')}
          onPlay={(video, queue) => void handlePlayVideo(video, queue)}
        />
      )}

      {officialSourceId && (
        <OfficialSourceScreen
          source={officialSourceId}
          catalogItems={catalogPool}
          seriesOverrides={effectiveSeriesOverrides}
          onBack={() => setOfficialSourceId(null)}
          onPlay={(video, queue) => void handlePlayVideo(video, queue)}
        />
      )}

      {officialSite && (
        <OfficialSiteScreen
          title={officialSite.title}
          url={officialSite.url}
          subtitle={officialSite.subtitle}
          mode={officialSite.mode}
          onBack={() => setOfficialSite(null)}
        />
      )}

      {googleWorkspaceView === 'drive' && (
        <GoogleDriveScreen
          onBack={() => setGoogleWorkspaceView(null)}
          onPlay={(video, queue) => void handlePlayVideo(video, queue)}
        />
      )}

      {googleWorkspaceView === 'docs' && (
        <GoogleDocsScreen
          onBack={() => setGoogleWorkspaceView(null)}
          onImportLinksAsSource={async (title: string, docUrl: string, links: ParsedGoogleDocLink[]) => {
            await ensureSourceAuth();
            const driveEntries: DriveIndexEntry[] = [];
            const seen = new Set<string>();
            for (const link of links) {
              const folderMatch = /drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]{10,128})/i.exec(link.url);
              const fileMatch = /(?:drive|docs)\.google\.com\/(?:file|document)\/d\/([A-Za-z0-9_-]{10,128})/i.exec(link.url)
                || /[?&]id=([A-Za-z0-9_-]{10,128})/i.exec(link.url);
              const id = folderMatch?.[1] || fileMatch?.[1] || '';
              if (!id) continue;
              const kind: 'file' | 'folder' = folderMatch ? 'folder' : 'file';
              const key = `${kind}:${id}`;
              if (seen.has(key)) continue;
              seen.add(key);
              driveEntries.push({
                url: link.url,
                id,
                kind,
                title: link.label && link.label !== link.url ? link.label : '',
                context: link.label || '',
                pageUrl: docUrl,
                foundAt: Date.now(),
              });
            }
            const sourceId = `web_gdoc_${docUrl.replace(/[^a-zA-Z0-9]+/g, '_').slice(0, 64)}`;
            const source = normalizeWebSources([{
              id: sourceId,
              title: title || 'Google Docs',
              url: docUrl,
              host: 'docs.google.com',
              sourceKind: 'website',
              items: [],
              driveIndex: driveEntries,
              driveLinkCount: driveEntries.length,
              linkCount: driveEntries.length,
              addedAt: Date.now(),
              updatedAt: Date.now(),
            }])[0];
            if (!source) return;
            const next = mergeWebSourceLists(prefs.webSources || [], [{ ...source, openMode: 'internal' }]);
            await handleUpdatePrefs({ webSources: next });
            webSourcesRef.current = next;
            void refreshAllSources(true);
          }}
        />
      )}

      {/* Floating Liquid Glass Bottom Nav */}
      <BottomNav
        activeTab={activeTab}
        onChange={(tab) => {
          if (settingsOpen) setSettingsOpen(null);
          setOfficialSourceId(null);
          setOfficialSite(null);
          setGoogleWorkspaceView(null);
          setSelectedWebSourceId('');
          // Tocar em Canais abre a lista de canais, não o último canal.
          if (tab === 'channels') setSelectedChannel(null);
          setActiveTab(tab);
        }}
      />


      {openCatalog && (
        <CatalogScreen
          item={openCatalog}
          sourceItem={catalogSource}
          searchingSource={catalogSearchingSource}
          isFavorite={savedFavorites.some((fav) => sameSavedItem(fav, openCatalog))}
          userRating={ratings[normalizeMediaKey(openCatalog.title, openCatalog.year)]?.stars || 0}
          userRatingComment={ratings[normalizeMediaKey(openCatalog.title, openCatalog.year)]?.comment || ''}
          lists={visibleSavedLists}
          recommendations={catalogRecommendations}
          history={visibleHistory}
          onBack={() => setOpenCatalog(null)}
          onWatch={(video, queue, startAt) => void handlePlayVideo(video, queue, startAt, true, 'watch')}
          onPlayTrailer={(video) => { setPlayerQueue([]); setPlayerStartAt(0); setActiveVideo(video); setPlayerExpanded(true); }}
          onSearchSource={() => void handlePlayVideo(openCatalog, undefined, undefined, true, 'search')}
          onOpenWork={(video, queue) => void handlePlayVideo(video, queue)}
          onEditEpisode={(item) => setEditingItem(item)}
          onToggleFavorite={(item) => void handleToggleFavorite(item)}
          onToggleListVideo={handleToggleListVideo}
          onCreateListWithVideo={handleCreateListWithVideo}
          onRate={(item, stars, comment) => void handleRateVideo(item, stars, comment)}
        />
      )}

      <EpisodeEditModal
        item={editingItem}
        onClose={() => setEditingItem(null)}
        onSave={handleSaveEpisodeOverride}
      />

      {/* Persistent Streaming Video Player Overlay */}
      {activeVideo && (
        <VideoPlayerOverlay
          video={activeVideo}
          resolvedSrc={activeVideo.streamUrl}
          queue={playerQueue}
          isFavorite={activeIsFavorite}
          lists={visibleSavedLists}
          userRating={activeRating}
          userRatingComment={activeRatingKey ? ratings[activeRatingKey]?.comment || '' : ''}
          autoNext={prefs.autoNextEpisode}
          defaultSpeed={prefs.defaultSpeed}
          startAt={playerStartAt}
          isExpanded={playerExpanded}
          onMinimize={() => setPlayerExpanded(false)}
          onExpand={() => setPlayerExpanded(true)}
          onClose={handleClosePlayer}
          onToggleFavorite={() => void handleToggleFavorite(activeVideo)}
          onToggleListVideo={handleToggleListVideo}
          onCreateListWithVideo={handleCreateListWithVideo}
          onRateVideo={handleRateVideo}
          onSwitchSource={handleSwitchSource}
          onSelectVideo={(next) => void handlePlayVideo(next, playerQueue, 0, playerExpanded, 'watch')}
          onProgress={(pos, dur) => void handleSaveProgress(pos, dur)}
          onPlayStateChange={() => undefined}
          onFullscreenChange={(fullscreen) => { playerFullscreenRef.current = fullscreen; }}
        />
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <YuCineApp />
    </ErrorBoundary>
  );
}
