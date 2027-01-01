import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FilePlus2,
  FileText,
  Globe,
  Layers,
  Link2,
  Loader2,
  Minus,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  SlidersHorizontal,
  Star,
  Trash2,
} from 'lucide-react';
import type { ChannelItem, TelegramStatus, VideoItem, WebSource } from '../../shared/types';
import { isRealSourceWork } from '../../shared/workFilter';
import { isKnownTooShortDuration } from '../lib/dedupe';
import { OFFICIAL_SOURCES, type OfficialSourceId, type OfficialSiteMode } from './OfficialSourceScreen';
import { YuCineLogo } from './YuCineLogo';

export interface OfficialSiteTarget {
  title: string;
  url: string;
  subtitle: string;
  mode?: OfficialSiteMode;
}

export interface OfficialFreeSiteSource extends OfficialSiteTarget {
  id: string;
  host: string;
  aliases: string[];
  mode: OfficialSiteMode;
  note: string;
}

export interface ExternalSourceShortcut {
  id: string;
  title: string;
  url: string;
  host: string;
}

// Fontes de fora abrem no navegador interno do YuCine. As três de
// catálogo (YouTube, Dailymotion e PeerTube) ficam em
// OFFICIAL_SOURCES e nunca viram navegador.
export const OFFICIAL_FREE_SITE_SOURCES: OfficialFreeSiteSource[] = [
  { id: 'pluto-tv', title: 'Pluto TV', url: 'https://pluto.tv/br/', host: 'pluto.tv', aliases: ['pluto', 'pluto tv', 'pluto.tv'], mode: 'iframe', note: '', subtitle: '' },
  { id: 'mercado-play', title: 'Mercado Play', url: 'https://play.mercadolivre.com.br/', host: 'play.mercadolivre.com.br', aliases: ['mercado livre play', 'mercadolivre', 'play.mercadolivre.com.br'], mode: 'external', note: '', subtitle: '' },
  { id: 'rakuten-viki', title: 'Rakuten Viki', url: 'https://www.viki.com/', host: 'viki.com', aliases: ['viki', 'rakuten viki', 'viki.com'], mode: 'iframe', note: '', subtitle: '' },
  { id: 'iqiyi', title: 'iQIYI', url: 'https://www.iq.com/', host: 'iq.com', aliases: ['iqiyi', 'i qiyi', 'aiqiyi', 'iq.com'], mode: 'iframe', note: '', subtitle: '' },
  { id: 'kocowa', title: 'KOCOWA+', url: 'https://www.kocowa.com/', host: 'kocowa.com', aliases: ['kocowa', 'kocowa plus', 'kocowa.com'], mode: 'iframe', note: '', subtitle: '' },
  { id: 'wetv', title: 'WeTV', url: 'https://wetv.vip/', host: 'wetv.vip', aliases: ['we tv', 'wetv', 'wetv.vip'], mode: 'external', note: '', subtitle: '' },
  { id: 'asiancrush', title: 'AsianCrush', url: 'https://www.asiancrush.com/', host: 'asiancrush.com', aliases: ['asian crush', 'asiancrush', 'asiancrush.com'], mode: 'external', note: '', subtitle: '' },
  { id: 'plex', title: 'Plex', url: 'https://watch.plex.tv/', host: 'watch.plex.tv', aliases: ['plex tv', 'watch plex', 'plex.tv', 'watch.plex.tv'], mode: 'external', note: '', subtitle: '' },
  { id: 'filmzie', title: 'Filmzie', url: 'https://filmzie.com/', host: 'filmzie.com', aliases: ['filmzie', 'filmzie.com'], mode: 'external', note: '', subtitle: '' },
  { id: 'rakuten-tv', title: 'Rakuten TV', url: 'https://www.rakuten.tv/br', host: 'rakuten.tv', aliases: ['rakuten tv', 'rakuten.tv'], mode: 'external', note: '', subtitle: '' },
  { id: 'filmrise', title: 'FilmRise', url: 'https://filmrise.com/', host: 'filmrise.com', aliases: ['film rise', 'filmrise', 'filmrise.com'], mode: 'external', note: '', subtitle: '' },
  { id: 'tubi', title: 'Tubi', url: 'https://tubitv.com/', host: 'tubitv.com', aliases: ['tubi tv', 'tubi', 'tubitv.com'], mode: 'external', note: '', subtitle: '' },
  { id: 'roku-channel', title: 'Roku Channel', url: 'https://therokuchannel.roku.com/', host: 'therokuchannel.roku.com', aliases: ['roku', 'roku channel', 'the roku channel', 'therokuchannel.roku.com'], mode: 'external', note: '', subtitle: '' },
  { id: 'libreflix', title: 'Libreflix', url: 'https://libreflix.org/', host: 'libreflix.org', aliases: ['libreflix', 'libreflix.org'], mode: 'iframe', note: '', subtitle: '' },
  { id: 'bandplay', title: 'BandPlay', url: 'https://www.bandplay.com.br/', host: 'bandplay.com.br', aliases: ['bandplay', 'band play', 'bandplay.com.br'], mode: 'iframe', note: '', subtitle: '' },
  { id: 'sesc-digital', title: 'Sesc Digital', url: 'https://sesc.digital/', host: 'sesc.digital', aliases: ['sesc', 'sesc digital', 'sesc.digital'], mode: 'iframe', note: '', subtitle: '' },
  { id: 'cultura-play', title: 'Cultura Play', url: 'https://culturaplay.com.br/', host: 'culturaplay.com.br', aliases: ['cultura play', 'tv cultura', 'culturaplay.com.br'], mode: 'iframe', note: '', subtitle: '' },
  { id: 'spcine-play', title: 'SPCine Play', url: 'https://www.spcineplay.com.br/', host: 'spcineplay.com.br', aliases: ['spcine', 'spcine play', 'spcineplay.com.br'], mode: 'external', note: '', subtitle: '' },
  { id: 'vix', title: 'ViX', url: 'https://vix.com/', host: 'vix.com', aliases: ['vix', 'vix.com'], mode: 'external', note: '', subtitle: '' },
  { id: 'canela-tv', title: 'Canela.TV', url: 'https://www.canela.tv/', host: 'canela.tv', aliases: ['canela', 'canela tv', 'canela.tv'], mode: 'external', note: '', subtitle: '' },
  { id: 'xumo-play', title: 'Xumo Play', url: 'https://www.xumo.tv/', host: 'xumo.tv', aliases: ['xumo', 'xumo play', 'xumo.tv'], mode: 'external', note: '', subtitle: '' },
  { id: 'fawesome', title: 'Fawesome', url: 'https://fawesome.tv/', host: 'fawesome.tv', aliases: ['fawesome', 'fawesome.tv'], mode: 'external', note: '', subtitle: '' },
  { id: 'retrocrush', title: 'RetroCrush', url: 'https://www.retrocrush.tv/', host: 'retrocrush.tv', aliases: ['retrocrush', 'retro crush', 'retrocrush.tv'], mode: 'external', note: '', subtitle: '' },
];

export const PLUTO_TV_TARGET: OfficialSiteTarget = OFFICIAL_FREE_SITE_SOURCES[0];
export const MERCADO_PLAY_TARGET: OfficialSiteTarget = OFFICIAL_FREE_SITE_SOURCES[1];

interface SourcesScreenProps {
  telegramStatus: TelegramStatus;
  isGuest?: boolean;
  channels?: ChannelItem[];
  webSources?: WebSource[];
  catalogItems?: VideoItem[];
  driveIndexingIds?: Set<string>;
  sourcesRefreshing?: boolean;
  sourcesUpdatedAt?: number;
  sourcesRefreshError?: boolean;
  embedded?: boolean;
  // Opcionais: quando o App ligar a sincronização, ele passa a lista
  // e recebe as mudanças. Sem isso, a tela guarda no aparelho.
  favoriteSourceIds?: string[];
  onToggleFavoriteSource?: (sourceKey: string) => void;
  externalSources?: ExternalSourceShortcut[];
  onAddExternalSource?: (source: ExternalSourceShortcut) => void | Promise<void>;
  onRemoveExternalSource?: (sourceId: string) => void;
  onOpenOfficialSource: (source: OfficialSourceId) => void;
  onOpenOfficialSite: (target: OfficialSiteTarget) => void;
  onOpenTelegram: () => void;
  onOpenWebSource: (source: WebSource) => void;
  onOpenChannel?: (channel: ChannelItem) => void;
  onPlay: (video: VideoItem, queue?: VideoItem[]) => void;
  onAddWebSource?: (url: string, intent?: 'internal' | 'external') => Promise<{ ok: boolean; error?: string; count?: number }>;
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
}

const FAVORITES_KEY = 'yucine-favorite-sources-v1';
const FAVORITES_MINIMIZED_KEY = 'yucine-favorite-sources-minimized-v1';
const EXTERNAL_SOURCES_KEY = 'yucine-external-sources-v1';
const DEFAULT_FAVORITES = [
  'official-youtube',
  'official-dailymotion',
  'official-peertube',
  'telegram',
];

function normalized(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function normalizedSearch(text: string): string {
  return normalized(text).replace(/[^a-z0-9]+/g, ' ').trim();
}

export function sourceDirectoryMatches(
  entry: { name: string; host: string; aliases: string[]; state: string; detail: string },
  query: string,
): boolean {
  const words = normalizedSearch(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = normalizedSearch(
    `${entry.name} ${entry.host} ${entry.aliases.join(' ')} ${entry.state} ${entry.detail}`,
  );
  return words.every((word) => hay.includes(word));
}

function isPdfSource(source: WebSource): boolean {
  return Boolean(source.sourceKind?.startsWith('pdf'));
}

function visibleSourceItems(source: WebSource): VideoItem[] {
  return (source.items || []).filter(isRealSourceWork).filter((item) =>
    item.episodes?.length
      ? item.episodes.some((episode) => !isKnownTooShortDuration(episode.duration))
      : !isKnownTooShortDuration(item.duration));
}

function foundCount(source: WebSource): number {
  const ready = visibleSourceItems(source).length;
  const links = Math.max(source.driveIndex?.length || 0, source.driveLinkCount || 0);
  return Math.max(ready, links);
}

function normalizeSiteUrl(raw: string): { url: string; host: string } | null {
  const value = raw.trim();
  if (!value || /\s/.test(value)) return null;
  const withProtocol = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  try {
    const parsed = new URL(withProtocol);
    if (!parsed.hostname.includes('.')) return null;
    return { url: parsed.toString(), host: parsed.hostname.replace(/^www\./, '') };
  } catch {
    return null;
  }
}

// Chave do atalho de fonte de fora recém-adicionada. A fonte salva de
// verdade volta como webSource (chave web-<id>); o alias abaixo faz o
// favorito grudar nela assim que ela aparece, sem sumir da Favoritas.
export function externalSourceSlug(url: string): string {
  return normalized(url).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function sameSiteUrl(a: string, b: string): boolean {
  const clean = (raw: string) => normalized(raw).replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
  return clean(a) === clean(b);
}

function titleFromHost(host: string): string {
  const label = host.split('.')[0] || host;
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function readStoredFavorites(): string[] {
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    if (raw === null) return DEFAULT_FAVORITES;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : DEFAULT_FAVORITES;
  } catch {
    return DEFAULT_FAVORITES;
  }
}

function readStoredExternalSources(): ExternalSourceShortcut[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(EXTERNAL_SOURCES_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) =>
      item && typeof item.id === 'string' && typeof item.title === 'string'
      && typeof item.url === 'string' && typeof item.host === 'string');
  } catch {
    return [];
  }
}

type SourceKind = 'internal' | 'external' | 'file' | 'telegram';
type SourceFilter = 'all' | 'internal' | 'external' | 'mine';
type AddPanel = 'file-link' | 'internal' | 'external' | null;

interface SourceEntry {
  key: string;
  name: string;
  detail: string;
  host: string;
  iconHost: string;
  aliases: string[];
  state: string;
  kind: SourceKind;
  categories: Array<'internal' | 'external' | 'mine'>;
  actionLabel: 'Abrir';
  open: () => void;
  webSource?: WebSource;
  externalSource?: ExternalSourceShortcut;
  favoriteAliases?: string[];
}

const SourceIcon: React.FC<{ entry: Pick<SourceEntry, 'name' | 'iconHost' | 'kind'>; size?: 'sm' | 'md' }> = ({
  entry,
  size = 'md',
}) => {
  const [iconFailed, setIconFailed] = useState(false);
  const box = size === 'sm' ? 'h-9 w-9 rounded-xl' : 'h-11 w-11 rounded-2xl';
  const glyph = size === 'sm' ? 'h-4.5 w-4.5' : 'h-5 w-5';
  const showFavicon = Boolean(entry.iconHost.includes('.')) && !iconFailed;
  return (
    <span className={`relative flex ${box} shrink-0 items-center justify-center overflow-hidden yc-icon-ring text-[var(--yc-text)]`}>
      {entry.kind === 'telegram' ? <Send className={glyph} />
        : entry.kind === 'file' ? <FileText className={glyph} />
          : entry.kind === 'external' ? <Globe className={glyph} />
            : <Play className={`${glyph} fill-current`} />}
      {showFavicon && (
        <img
          src={`https://www.google.com/s2/favicons?domain=${encodeURIComponent(entry.iconHost)}&sz=64`}
          alt=""
          aria-hidden="true"
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setIconFailed(true)}
          className="absolute inset-0 h-full w-full bg-white object-contain p-1"
        />
      )}
    </span>
  );
};

export const SourcesScreen: React.FC<SourcesScreenProps> = ({
  telegramStatus,
  isGuest = false,
  channels = [],
  webSources = [],
  driveIndexingIds = new Set(),
  sourcesRefreshing = false,
  sourcesUpdatedAt = 0,
  sourcesRefreshError = false,
  embedded = false,
  favoriteSourceIds,
  onToggleFavoriteSource,
  externalSources: controlledExternalSources,
  onAddExternalSource,
  onRemoveExternalSource,
  onOpenOfficialSource,
  onOpenOfficialSite,
  onOpenTelegram,
  onOpenWebSource,
  onOpenChannel,
  onAddWebSource,
  onImportPdf,
  onRemoveWebSource,
  onRefreshWebSource,
}) => {
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [filterOpen, setFilterOpen] = useState(false);
  const [localFavorites, setLocalFavorites] = useState<string[]>(readStoredFavorites);
  const [favoritesMinimized, setFavoritesMinimized] = useState(() => {
    try { return localStorage.getItem(FAVORITES_MINIMIZED_KEY) === '1'; } catch { return false; }
  });
  const [localExternalSources, setLocalExternalSources] = useState<ExternalSourceShortcut[]>(readStoredExternalSources);
  const [addPanel, setAddPanel] = useState<AddPanel>(null);
  const [addUrl, setAddUrl] = useState('');
  const [addBusy, setAddBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [refreshingId, setRefreshingId] = useState('');
  const [mineExpanded, setMineExpanded] = useState(false);
  const [channelsExpanded, setChannelsExpanded] = useState(false);
  const [freeExpanded, setFreeExpanded] = useState(false);
  const [pendingInternalHost, setPendingInternalHost] = useState('');
  const pdfFileRef = useRef<HTMLInputElement | null>(null);
  const favoriteLongPressRef = useRef(0);
  const favoriteLongPressedRef = useRef('');
  const pendingTimerRef = useRef(0);

  const favoriteIds = favoriteSourceIds ?? localFavorites;
  const favoriteSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);
  const externalSources = controlledExternalSources ?? localExternalSources;

  useEffect(() => () => window.clearTimeout(pendingTimerRef.current), []);

  // Fonte interna só abre quando entra como catálogo. Se não entrar,
  // fica nesta tela com o aviso; nunca vira navegador.
  useEffect(() => {
    if (!pendingInternalHost) return;
    const found = webSources.find((source) =>
      normalized(source.host || '') === pendingInternalHost
      || normalized(source.url).includes(pendingInternalHost));
    if (found) {
      window.clearTimeout(pendingTimerRef.current);
      setPendingInternalHost('');
      setAddBusy(false);
      setAddPanel(null);
      setAddUrl('');
      setQuery('');
      setStatusMsg(null);
      onOpenWebSource(found);
    }
  }, [onOpenWebSource, pendingInternalHost, webSources]);

  const toggleFavorite = (key: string, aliases: string[] = []) => {
    const keys = [key, ...aliases];
    const present = keys.filter((item) => favoriteSet.has(item));
    if (present.length) {
      // Desfavoritar remove a chave e qualquer alias dela.
      present.forEach((item) => onToggleFavoriteSource?.(item));
    } else {
      onToggleFavoriteSource?.(key);
    }
    if (favoriteSourceIds === undefined) {
      setLocalFavorites((previous) => {
        const next = previous.some((item) => keys.includes(item))
          ? previous.filter((item) => !keys.includes(item))
          : [...previous, key];
        try { localStorage.setItem(FAVORITES_KEY, JSON.stringify(next)); } catch { /* ignore */ }
        return next;
      });
    }
  };

  const isFavorite = (entry: SourceEntry) =>
    [entry.key, ...(entry.favoriteAliases || [])].some((key) => favoriteSet.has(key));

  const toggleFavoritesMinimized = () => {
    setFavoritesMinimized((previous) => {
      const next = !previous;
      try { localStorage.setItem(FAVORITES_MINIMIZED_KEY, next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  };

  const openExternal = (title: string, url: string, mode: OfficialSiteMode = 'iframe') => {
    onOpenOfficialSite({ title, url, subtitle: '', mode });
  };

  const entries = useMemo<SourceEntry[]>(() => [
    ...OFFICIAL_SOURCES.map((official) => ({
      key: `official-${official.id}`,
      name: official.name,
      detail: 'Filmes e séries completos',
      host: official.host,
      iconHost: official.id === 'peertube' ? 'joinpeertube.org' : official.host,
      aliases: official.aliases,
      state: 'Fonte interna',
      kind: 'internal' as const,
      categories: ['internal' as const],
      actionLabel: 'Abrir' as const,
      open: () => onOpenOfficialSource(official.id),
    })),
    {
      key: 'telegram',
      name: 'Telegram',
      detail: telegramStatus.connected
        ? [telegramStatus.phoneMasked, telegramStatus.username ? `@${telegramStatus.username}` : '']
            .filter(Boolean).join(' · ') || 'Conectado'
        : 'Não conectado',
      host: 'telegram.org',
      iconHost: 'telegram.org',
      aliases: ['telegram'],
      state: telegramStatus.connected ? 'Conectado' : 'Não conectado',
      kind: 'telegram' as const,
      categories: ['internal' as const, 'mine' as const],
      actionLabel: 'Abrir' as const,
      open: () => { if (!isGuest) onOpenTelegram(); },
    },
    ...webSources.map((source) => {
      const externalIntent = source.openMode === 'external' || source.id.startsWith('web_ext_');
      const hasVideos = visibleSourceItems(source).length > 0;
      const links = Math.max(source.driveIndex?.length || 0, source.driveLinkCount || 0);
      const indexing = driveIndexingIds.has(source.id) || sourcesRefreshing;
      return {
        key: `web-${source.id}`,
        name: source.title,
        detail: externalIntent
          ? (source.host || source.url)
          : isPdfSource(source)
            ? `${foundCount(source)} ${foundCount(source) === 1 ? 'filme encontrado' : 'filmes encontrados'}`
            : `${hasVideos ? 'Tem vídeos' : 'Procurando vídeos'}${links > 0 ? ` · ${links} ${links === 1 ? 'link' : 'links'}` : ''}${indexing && hasVideos ? ' · procurando mais…' : ''}`,
        host: source.host || '',
        iconHost: source.host || '',
        aliases: [source.host || ''],
        state: externalIntent ? 'Fonte de fora' : 'Fonte interna',
        kind: externalIntent ? 'external' as const : isPdfSource(source) ? 'file' as const : 'internal' as const,
        categories: externalIntent ? ['external' as const, 'mine' as const] : ['internal' as const, 'mine' as const],
        actionLabel: 'Abrir' as const,
        open: () => externalIntent ? openExternal(source.title, source.url) : onOpenWebSource(source),
        webSource: source,
        favoriteAliases: externalIntent ? [`external-${externalSourceSlug(source.url)}`] : [],
      };
    }),
    ...externalSources
      .filter((source) => !webSources.some((saved) =>
        (saved.openMode === 'external' || saved.id.startsWith('web_ext_'))
        && sameSiteUrl(saved.url, source.url)))
      .map((source) => ({
        key: `external-${source.id}`,
        name: source.title,
        detail: source.host,
        host: source.host,
        iconHost: source.host,
        aliases: [source.host],
        state: 'Fonte de fora',
        kind: 'external' as const,
        categories: ['external' as const, 'mine' as const],
        actionLabel: 'Abrir' as const,
        open: () => openExternal(source.title, source.url),
        externalSource: source,
      })),
    ...OFFICIAL_FREE_SITE_SOURCES.map((official) => ({
      key: `official-site-${official.id}`,
      name: official.title,
      detail: official.host,
      host: official.host,
      iconHost: official.host,
      aliases: official.aliases,
      state: 'Fonte de fora',
      kind: 'external' as const,
      categories: ['external' as const],
      actionLabel: 'Abrir' as const,
      open: () => openExternal(official.title, official.url, official.mode),
    })),
    // openExternal só monta o alvo a partir das props atuais.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [driveIndexingIds, externalSources, isGuest, onOpenOfficialSite, onOpenOfficialSource, onOpenTelegram, onOpenWebSource, sourcesRefreshing, telegramStatus, webSources]);

  const favoriteEntries = entries.filter((entry) => isFavorite(entry));
  const mineEntries = entries.filter((entry) =>
    entry.key.startsWith('official-') && !entry.key.startsWith('official-site-')
    || entry.key === 'telegram'
    || entry.webSource
    || entry.externalSource);
  const freeEntries = entries.filter((entry) => entry.key.startsWith('official-site-'));

  const directory = useMemo(() => {
    const byFilter = sourceFilter === 'all'
      ? entries
      : entries.filter((entry) => entry.categories.includes(sourceFilter));
    const clean = normalizedSearch(query.trim());
    if (!clean) return { entries: byFilter, newSite: null as null | { url: string; host: string } };
    const filtered = byFilter.filter((entry) => sourceDirectoryMatches(entry, clean));
    const site = normalizeSiteUrl(query);
    let newSite: null | { url: string; host: string } = null;
    if (site) {
      const known = entries.some((entry) =>
        [entry.host, ...entry.aliases].some((knownHost) => {
          const cleanKnown = normalized(knownHost).replace(/^www\./, '');
          return cleanKnown === normalized(site.host)
            || normalized(site.host).endsWith(`.${cleanKnown}`)
            || cleanKnown.endsWith(`.${normalized(site.host)}`);
        }));
      if (!known) newSite = site;
    }
    return { entries: filtered, newSite };
  }, [entries, query, sourceFilter]);

  const addInternalSource = async (rawUrl: string) => {
    const site = normalizeSiteUrl(rawUrl);
    if (!site) {
      setStatusMsg('Cole um endereço válido');
      return;
    }
    if (!onAddWebSource || addBusy) return;
    setAddBusy(true);
    setStatusMsg('Procurando vídeos');
    setPendingInternalHost(normalized(site.host));
    const res = await onAddWebSource(site.url, 'internal').catch(() => ({ ok: false }));
    if (!res.ok) {
      // Sem mensagem de falha: a fonte fica salva procurando sozinha
      // e abre aqui quando entrar como catálogo.
      setAddBusy(false);
      setStatusMsg('Procurando vídeos');
      return;
    }
    window.clearTimeout(pendingTimerRef.current);
    pendingTimerRef.current = window.setTimeout(() => {
      setAddBusy(false);
      setStatusMsg('Procurando vídeos');
    }, 20000);
  };

  const addExternalSource = async (rawUrl: string) => {
    const site = normalizeSiteUrl(rawUrl);
    if (!site) {
      setStatusMsg('Cole um endereço válido');
      return;
    }
    const source: ExternalSourceShortcut = {
      id: externalSourceSlug(site.url),
      title: titleFromHost(site.host),
      url: site.url,
      host: site.host,
    };
    const saved = onAddWebSource
      ? await onAddWebSource(site.url, 'external').catch(() => ({ ok: false }))
      : { ok: false };
    if (!saved.ok && controlledExternalSources === undefined) {
      setLocalExternalSources((previous) => {
        const next = [source, ...previous.filter((item) => item.id !== source.id)];
        try { localStorage.setItem(EXTERNAL_SOURCES_KEY, JSON.stringify(next)); } catch { /* ignore */ }
        return next;
      });
    }
    await onAddExternalSource?.(source);
    if (!favoriteSet.has(`external-${source.id}`)) toggleFavorite(`external-${source.id}`);
    setAddPanel(null);
    setAddUrl('');
    setQuery('');
    setStatusMsg(null);
    openExternal(source.title, source.url);
  };

  const removeExternalSource = (source: ExternalSourceShortcut) => {
    onRemoveExternalSource?.(source.id);
    if (controlledExternalSources === undefined) {
      setLocalExternalSources((previous) => {
        const next = previous.filter((item) => item.id !== source.id);
        try { localStorage.setItem(EXTERNAL_SOURCES_KEY, JSON.stringify(next)); } catch { /* ignore */ }
        return next;
      });
    }
    if (favoriteSet.has(`external-${source.id}`)) toggleFavorite(`external-${source.id}`);
  };

  const runFileImport = async (input: { file?: File; url?: string }) => {
    if (!onImportPdf || addBusy) return;
    setAddBusy(true);
    setStatusMsg(input.file ? 'Importando o arquivo…' : 'Importando pelo link…');
    const res = await onImportPdf(input, setStatusMsg).catch(() => ({ ok: false } as const));
    setAddBusy(false);
    if (res.ok) {
      setAddPanel(null);
      setAddUrl('');
      setStatusMsg('Arquivo importado');
    } else {
      setStatusMsg('Procurando vídeos');
    }
  };

  const handleRefresh = async (source: WebSource) => {
    if (!onRefreshWebSource || refreshingId) return;
    setRefreshingId(source.id);
    const res = await onRefreshWebSource(source).catch(() => ({ ok: false }));
    setRefreshingId('');
    setStatusMsg(res.ok ? 'Fonte atualizada' : 'Procurando de novo sozinho');
  };

  const favoriteButton = (entry: SourceEntry) => {
    const favorite = isFavorite(entry);
    return (
      <button
        type="button"
        aria-label={favorite ? `Desfavoritar ${entry.name}` : `Favoritar ${entry.name}`}
        aria-pressed={favorite}
        onClick={(event) => {
          event.stopPropagation();
          toggleFavorite(entry.key, entry.favoriteAliases);
        }}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--yc-text)] active:scale-90 transition"
      >
        <Star className={`h-4.5 w-4.5 ${favorite ? 'fill-amber-400 text-amber-400' : 'yc-muted'}`} />
      </button>
    );
  };

  const sourceRow = (entry: SourceEntry, showAction = false) => (
    <div key={entry.key} className="flex items-center gap-1 px-2 py-1.5 yc-virtual-card">
      <button
        type="button"
        onClick={entry.open}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-[18px] px-2 py-1.5 text-left transition hover:bg-white/[0.04]"
        aria-label={`${entry.actionLabel} ${entry.name}`}
      >
        <SourceIcon entry={entry} size="sm" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14.5px] font-semibold text-[var(--yc-text)]">{entry.name}</span>
          <span className="block truncate text-[12px] yc-muted">{entry.detail || entry.host}</span>
        </span>
        {showAction ? (
          <span className="flex h-8 shrink-0 items-center rounded-full bg-gradient-to-r from-blue-600 to-violet-600 px-3 text-[12.5px] font-semibold text-white">
            {entry.actionLabel}
          </span>
        ) : entry.kind === 'external' ? (
          <span className="flex h-8 shrink-0 items-center gap-1 rounded-full yc-surface px-3 text-[12.5px] font-semibold text-[var(--yc-text)]">
            Abrir
          </span>
        ) : (
          <ChevronRight className="h-4 w-4 shrink-0 yc-muted" />
        )}
      </button>
      {favoriteButton(entry)}
      {entry.webSource && onRefreshWebSource && (
        <button
          type="button"
          aria-label={`Reler ${entry.name}`}
          title="Reler fonte"
          disabled={refreshingId === entry.webSource.id}
          onClick={() => void handleRefresh(entry.webSource!)}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full yc-muted disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 ${refreshingId === entry.webSource.id ? 'animate-spin' : ''}`} />
        </button>
      )}
      {entry.webSource && onRemoveWebSource && (
        <button
          type="button"
          aria-label={`Remover ${entry.name}`}
          title="Remover fonte"
          onClick={() => onRemoveWebSource(entry.webSource!.id)}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-rose-400"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      )}
      {entry.externalSource && (
        <button
          type="button"
          aria-label={`Remover ${entry.name}`}
          title="Remover fonte"
          onClick={() => removeExternalSource(entry.externalSource!)}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-rose-400"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      )}
    </div>
  );

  const sectionHeader = (
    title: string,
    expanded: boolean,
    onToggle: () => void,
    showToggle = true,
  ) => (
    <div className="flex items-center justify-between gap-3">
      <h2 className="font-display text-[16px] font-semibold text-[var(--yc-text)]">{title}</h2>
      {showToggle && (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="flex h-8 shrink-0 items-center gap-1 rounded-full px-2 text-[12.5px] font-semibold text-violet-400 active:scale-95 transition"
        >
          {expanded ? 'Ver menos' : 'Ver todas'}
          <ChevronDown className={`h-4 w-4 transition-transform ${expanded ? 'rotate-180' : ''}`} />
        </button>
      )}
    </div>
  );

  const filters: Array<{ id: SourceFilter; label: string }> = [
    { id: 'all', label: 'Todas' },
    { id: 'internal', label: 'Internas' },
    { id: 'external', label: 'De fora' },
    { id: 'mine', label: 'Minhas' },
  ];
  const activeFilterLabel = filters.find((filter) => filter.id === sourceFilter)?.label || 'Todas';
  const searching = query.trim().length >= 1 || sourceFilter !== 'all';
  const visibleMine = mineExpanded ? mineEntries : mineEntries.slice(0, 5);
  const visibleFree = freeExpanded ? freeEntries : freeEntries.slice(0, 4);
  const visibleChannels = channelsExpanded ? channels : channels.slice(0, 4);

  const addSquares = [
    {
      id: 'file',
      label: 'Importar arquivo',
      icon: FilePlus2,
      onClick: () => pdfFileRef.current?.click(),
    },
    {
      id: 'file-link',
      label: 'Arquivo por link',
      icon: Link2,
      onClick: () => { setAddPanel(addPanel === 'file-link' ? null : 'file-link'); setAddUrl(''); setStatusMsg(null); },
    },
    {
      id: 'internal',
      label: 'Fonte interna',
      icon: Layers,
      onClick: () => { setAddPanel(addPanel === 'internal' ? null : 'internal'); setAddUrl(''); setStatusMsg(null); },
    },
    {
      id: 'external',
      label: 'Fonte de fora',
      icon: ExternalLink,
      onClick: () => { setAddPanel(addPanel === 'external' ? null : 'external'); setAddUrl(''); setStatusMsg(null); },
    },
  ] as const;

  const submitAddPanel = (event: React.FormEvent) => {
    event.preventDefault();
    if (!addUrl.trim() || addBusy) return;
    if (addPanel === 'file-link') void runFileImport({ url: addUrl.trim() });
    if (addPanel === 'internal') void addInternalSource(addUrl);
    if (addPanel === 'external') void addExternalSource(addUrl);
  };

  const content = (
    <div className="space-y-5">
      <div className="relative">
        <Search className="pointer-events-none absolute left-4 top-1/2 h-4.5 w-4.5 -translate-y-1/2 yc-muted" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Buscar fonte por nome ou site"
          aria-label="Buscar fonte por nome ou site"
          className="h-11 w-full rounded-full yc-surface pl-11 pr-[118px] text-[14.5px] text-[var(--yc-text)] placeholder:text-[var(--yc-text-muted)] focus:border-violet-500 focus:outline-none"
        />
        <button
          type="button"
          aria-label={`Filtro de fontes: ${activeFilterLabel}`}
          aria-expanded={filterOpen}
          onClick={() => setFilterOpen((open) => !open)}
          className="absolute right-1.5 top-1/2 flex h-8 -translate-y-1/2 items-center gap-1.5 rounded-full bg-violet-500/25 px-3 text-[12.5px] font-semibold text-[var(--yc-text)] active:scale-95 transition"
        >
          <SlidersHorizontal className="h-4 w-4" />
          {activeFilterLabel}
        </button>
        {filterOpen && (
          <div className="absolute right-0 top-[calc(100%+8px)] z-30 w-40 overflow-hidden rounded-[20px] yc-glass-panel p-1.5">
            {filters.map((filter) => (
              <button
                key={filter.id}
                type="button"
                onClick={() => {
                  setSourceFilter(filter.id);
                  setFilterOpen(false);
                }}
                className={`flex h-10 w-full items-center justify-between rounded-[14px] px-3 text-left text-[13.5px] font-medium transition ${
                  sourceFilter === filter.id
                    ? 'bg-violet-500/25 text-[var(--yc-text)]'
                    : 'text-[var(--yc-text)] hover:bg-white/[0.05]'
                }`}
              >
                {filter.label}
                {sourceFilter === filter.id && <Check className="h-4 w-4" />}
              </button>
            ))}
          </div>
        )}
      </div>

      {searching ? (
        <section className="space-y-2.5" aria-label="Fontes encontradas">
          <h2 className="font-display text-[16px] font-semibold text-[var(--yc-text)]">Fontes</h2>
          {directory.entries.length === 0 && !directory.newSite ? (
            <div className="rounded-[24px] yc-glass-panel px-5 py-8 text-center">
              <p className="text-[14.5px] font-semibold text-[var(--yc-text)]">Nenhuma fonte com esse nome</p>
              <p className="mt-1 text-[12.5px] yc-muted">Digite o site ou domínio para adicionar.</p>
            </div>
          ) : (
            <div className="overflow-hidden rounded-[24px] yc-glass-panel yc-divide-y">
              {directory.entries.map((entry) => sourceRow(entry, true))}
              {directory.newSite && (
                <div className="px-4 py-3.5">
                  <div className="flex items-center gap-3">
                    <SourceIcon entry={{ name: directory.newSite.host, iconHost: directory.newSite.host, kind: 'external' }} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14.5px] font-semibold text-[var(--yc-text)]">{directory.newSite.host}</span>
                      <span className="block truncate text-[12px] yc-muted">{directory.newSite.url}</span>
                    </span>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={!onAddWebSource || addBusy}
                      onClick={() => void addInternalSource(directory.newSite!.url)}
                      className="flex h-10 items-center justify-center gap-1.5 rounded-full yc-surface px-3 text-[13px] font-semibold text-[var(--yc-text)] disabled:opacity-60 active:scale-95 transition"
                    >
                      {addBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Layers className="h-4 w-4" />}
                      Fonte interna
                    </button>
                    <button
                      type="button"
                      disabled={addBusy}
                      onClick={() => void addExternalSource(directory.newSite!.url)}
                      className="flex h-10 items-center justify-center gap-1.5 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 px-3 text-[13px] font-semibold text-white disabled:opacity-60 active:scale-95 transition"
                    >
                      <ExternalLink className="h-4 w-4" />
                      Fonte de fora
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
          {statusMsg && <p className="px-1 text-[13px] text-emerald-400" role="status">{statusMsg}</p>}
        </section>
      ) : (
        <>
          <section className="space-y-2.5" aria-label="Favoritas">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-display text-[16px] font-semibold text-[var(--yc-text)]">Favoritas</h2>
              <button
                type="button"
                onClick={toggleFavoritesMinimized}
                aria-expanded={!favoritesMinimized}
                aria-label={favoritesMinimized ? 'Mostrar favoritas' : 'Minimizar favoritas'}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)] active:scale-95 transition"
              >
                {favoritesMinimized ? <Plus className="h-4 w-4" /> : <Minus className="h-4 w-4" />}
              </button>
            </div>
            {!favoritesMinimized && (
              favoriteEntries.length > 0 ? (
                <div className="grid grid-cols-4 gap-x-2 gap-y-4 rounded-[24px] yc-glass-panel px-3 py-4">
                  {favoriteEntries.map((entry) => (
                    <button
                      key={entry.key}
                      type="button"
                      onClick={() => {
                        if (favoriteLongPressedRef.current === entry.key) {
                          favoriteLongPressedRef.current = '';
                          return;
                        }
                        entry.open();
                      }}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        toggleFavorite(entry.key, entry.favoriteAliases);
                      }}
                      onPointerDown={() => {
                        window.clearTimeout(favoriteLongPressRef.current);
                        favoriteLongPressRef.current = window.setTimeout(() => {
                          favoriteLongPressedRef.current = entry.key;
                          toggleFavorite(entry.key, entry.favoriteAliases);
                        }, 550);
                      }}
                      onPointerUp={() => window.clearTimeout(favoriteLongPressRef.current)}
                      onPointerLeave={() => window.clearTimeout(favoriteLongPressRef.current)}
                      onPointerCancel={() => window.clearTimeout(favoriteLongPressRef.current)}
                      title="Segure para desfavoritar"
                      className="flex min-w-0 flex-col items-center gap-1.5 text-center active:scale-95 transition"
                      aria-label={`${entry.actionLabel} ${entry.name}. Segure para desfavoritar`}
                    >
                      <SourceIcon entry={entry} />
                      <span className="block w-full truncate text-[11.5px] font-medium leading-tight text-[var(--yc-text)]">
                        {entry.name}
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="rounded-[24px] yc-glass-panel px-4 py-5 text-center text-[13px] yc-muted">
                  Toque na estrela de uma fonte para ela ficar aqui.
                </div>
              )
            )}
          </section>

          <section className="space-y-2.5" aria-label="Adicionar fonte">
            <h2 className="font-display text-[16px] font-semibold text-[var(--yc-text)]">Adicionar fonte</h2>
            <input
              ref={pdfFileRef}
              type="file"
              accept="*/*"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void runFileImport({ file });
              }}
            />
            <div className="grid grid-cols-4 gap-2">
              {addSquares.map(({ id, label, icon: Icon, onClick }) => {
                const active = addPanel === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={onClick}
                    aria-expanded={id === 'file' ? undefined : active}
                    className={`flex min-h-[76px] flex-col items-center justify-center gap-1.5 rounded-[20px] px-1.5 py-2.5 text-center transition active:scale-95 ${
                      active ? 'bg-violet-500/30 text-[var(--yc-text)]' : 'yc-glass-panel text-[var(--yc-text)]'
                    }`}
                  >
                    <Icon className="h-5 w-5" />
                    <span className="text-[11px] font-semibold leading-tight">{label}</span>
                  </button>
                );
              })}
            </div>
            {addPanel && (
              <form onSubmit={submitAddPanel} className="rounded-[24px] yc-glass-panel p-3">
                <div className="flex gap-2">
                  <input
                    type="text"
                    inputMode="url"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    autoFocus
                    value={addUrl}
                    onChange={(event) => setAddUrl(event.target.value)}
                    placeholder={addPanel === 'file-link' ? 'Cole o link do arquivo' : 'Cole o endereço do site'}
                    aria-label={addPanel === 'file-link' ? 'Link do arquivo' : 'Endereço do site'}
                    className="h-11 min-w-0 flex-1 rounded-full yc-surface px-4 text-[14px] text-[var(--yc-text)] placeholder:text-[var(--yc-text-muted)] focus:border-violet-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={addBusy || !addUrl.trim()}
                    className="flex h-11 shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 px-4 text-[13.5px] font-semibold text-white disabled:opacity-60 active:scale-95 transition"
                  >
                    {addBusy && <Loader2 className="h-4 w-4 animate-spin" />}
                    {addPanel === 'external' ? 'Abrir' : addPanel === 'internal' ? 'Adicionar' : 'Importar'}
                  </button>
                </div>
              </form>
            )}
            {statusMsg && <p className="px-1 text-[13px] text-emerald-400" role="status">{statusMsg}</p>}
          </section>

          <section className="space-y-2.5" aria-label="Suas fontes">
            {sectionHeader('Suas fontes', mineExpanded, () => setMineExpanded((open) => !open), mineEntries.length > 5)}
            <div className="overflow-hidden rounded-[24px] yc-glass-panel yc-divide-y">
              {visibleMine.map((entry) => sourceRow(entry))}
            </div>
          </section>

          {channels.length > 0 && onOpenChannel && (
            <section className="space-y-2.5" aria-label="Seus canais">
              {sectionHeader('Seus canais', channelsExpanded, () => setChannelsExpanded((open) => !open), channels.length > 4)}
              {!channelsExpanded ? (
                <div className="grid grid-cols-4 gap-x-2 gap-y-4 rounded-[24px] yc-glass-panel px-3 py-4">
                  {visibleChannels.map((channel) => (
                    <button
                      key={channel.id}
                      type="button"
                      onClick={() => onOpenChannel(channel)}
                      className="flex min-w-0 flex-col items-center gap-1.5 text-center active:scale-95 transition"
                    >
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full yc-icon-ring text-sm font-semibold text-[var(--yc-text)]">
                        {channel.photoUrl ? (
                          <img src={channel.photoUrl} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                        ) : channel.title.slice(0, 1).toUpperCase()}
                      </span>
                      <span className="block w-full truncate text-[11.5px] font-medium leading-tight text-[var(--yc-text)]">{channel.title}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="overflow-hidden rounded-[24px] yc-glass-panel yc-divide-y">
                  {visibleChannels.map((channel) => (
                    <button
                      key={channel.id}
                      type="button"
                      onClick={() => onOpenChannel(channel)}
                      className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition hover:bg-white/[0.04] yc-virtual-card"
                    >
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full yc-icon-ring text-sm font-semibold text-[var(--yc-text)]">
                        {channel.photoUrl ? (
                          <img src={channel.photoUrl} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                        ) : channel.title.slice(0, 1).toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] font-semibold text-[var(--yc-text)]">{channel.title}</span>
                        <span className="block truncate text-[12px] yc-muted">
                          {channel.videoCount ? `${channel.videoCount} vídeos` : channel.username ? `@${channel.username}` : 'Canal'}
                        </span>
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 yc-muted" />
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}

          <section className="space-y-2.5" aria-label="Fontes grátis">
            {sectionHeader('Fontes grátis', freeExpanded, () => setFreeExpanded((open) => !open), freeEntries.length > 4)}
            <div className="overflow-hidden rounded-[24px] yc-glass-panel yc-divide-y">
              {visibleFree.map((entry) => sourceRow(entry))}
            </div>
          </section>
        </>
      )}
    </div>
  );

  if (embedded) return content;

  return (
    <div className="min-h-screen pb-32">
      <header className="mx-auto flex max-w-2xl items-center justify-between gap-3 px-4 pt-safe sm:px-7">
        <div className="pt-3">
          <YuCineLogo size="md" />
          <h1 className="sr-only">Fontes</h1>
        </div>
        {(sourcesRefreshing || sourcesRefreshError || sourcesUpdatedAt > 0) && (
          <p className="pt-3 text-[11.5px] yc-muted" role="status">
            {sourcesRefreshing
              ? 'Atualizando…'
              : sourcesRefreshError
                ? 'Atualizando sozinho'
                : `Atualizadas às ${new Date(sourcesUpdatedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`}
          </p>
        )}
      </header>
      <main className="mx-auto max-w-2xl px-4 pt-4 sm:px-7">
        {content}
      </main>
    </div>
  );
};
