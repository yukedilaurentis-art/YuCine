import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileText,
  Globe,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import type { ChannelItem, TelegramStatus, VideoItem, WebSource } from '../../shared/types';
import { isRealSourceWork } from '../../shared/workFilter';
import { isKnownTooShortDuration } from '../lib/dedupe';
import { OFFICIAL_SOURCES, type OfficialSourceId, type OfficialSiteMode } from './OfficialSourceScreen';

export interface OfficialSiteTarget {
  title: string;
  url: string;
  subtitle: string;
  // iframe: tenta o site oficial dentro do YuCine (sem bloqueio de
  // frame na checagem) com fallback para abrir fora. external: frame
  // bloqueado, abre direto no site oficial, sem iframe e sem fingir
  // catálogo/reprodução no YuCine.
  mode?: OfficialSiteMode;
}

export interface OfficialFreeSiteSource extends OfficialSiteTarget {
  id: string;
  host: string;
  aliases: string[];
  mode: OfficialSiteMode;
  // Rótulo honesto além do modo: login/assinatura ou Brasil incerto.
  note: string;
}

const LOGIN_NOTE = 'Pode exigir login/assinatura';
const BRAZIL_NOTE = 'Disponibilidade no Brasil pode variar';

// Oficiais grátis tentadas todas, sem fingir: Viki/iQIYI/KOCOWA+
// tentam o site oficial dentro do YuCine (sem XFO/CSP bloqueando na
// checagem; iQIYI só allow-from file) com fallback fora. WeTV,
// AsianCrush, Plex, Filmzie, Rakuten TV, FilmRise, Tubi e Roku
// Channel bloqueiam frame (DENY/sameorigin/frame-ancestors self),
// então abrem fora, com login só no site oficial. Nenhuma ganha
// catálogo, busca ou paginação internos sem API/embed público real.
export const OFFICIAL_FREE_SITE_SOURCES: OfficialFreeSiteSource[] = [
  {
    id: 'pluto-tv', title: 'Pluto TV', url: 'https://pluto.tv/br/', host: 'pluto.tv',
    aliases: ['pluto', 'pluto tv', 'pluto.tv'], mode: 'iframe', note: 'sem conta',
    subtitle: 'Site oficial dentro do YuCine · sem conta',
  },
  {
    id: 'mercado-play', title: 'Mercado Play', url: 'https://play.mercadolivre.com.br/', host: 'play.mercadolivre.com.br',
    aliases: ['mercado livre play', 'mercadolivre', 'play.mercadolivre.com.br'], mode: 'iframe',
    note: `${LOGIN_NOTE} · login só na página oficial`,
    subtitle: `Site oficial dentro do YuCine · ${LOGIN_NOTE} · login só na página oficial`,
  },
  {
    id: 'rakuten-viki', title: 'Rakuten Viki', url: 'https://www.viki.com/', host: 'viki.com',
    aliases: ['viki', 'rakuten viki', 'viki.com'], mode: 'iframe', note: LOGIN_NOTE,
    subtitle: `Site oficial dentro do YuCine · ${LOGIN_NOTE}`,
  },
  {
    id: 'iqiyi', title: 'iQIYI', url: 'https://www.iq.com/', host: 'iq.com',
    aliases: ['iqiyi', 'i qiyi', 'aiqiyi', 'iq.com'], mode: 'iframe', note: LOGIN_NOTE,
    subtitle: `Site oficial dentro do YuCine · ${LOGIN_NOTE}`,
  },
  {
    id: 'kocowa', title: 'KOCOWA+', url: 'https://www.kocowa.com/', host: 'kocowa.com',
    aliases: ['kocowa', 'kocowa plus', 'kocowa.com'], mode: 'iframe', note: LOGIN_NOTE,
    subtitle: `Site oficial dentro do YuCine · ${LOGIN_NOTE}`,
  },
  {
    id: 'wetv', title: 'WeTV', url: 'https://wetv.vip/', host: 'wetv.vip',
    aliases: ['we tv', 'wetv', 'wetv.vip'], mode: 'external', note: LOGIN_NOTE,
    subtitle: `Abre no site oficial · ${LOGIN_NOTE}`,
  },
  {
    id: 'asiancrush', title: 'AsianCrush', url: 'https://www.asiancrush.com/', host: 'asiancrush.com',
    aliases: ['asian crush', 'asiancrush', 'asiancrush.com'], mode: 'external', note: LOGIN_NOTE,
    subtitle: `Abre no site oficial · ${LOGIN_NOTE}`,
  },
  {
    id: 'plex', title: 'Plex', url: 'https://watch.plex.tv/', host: 'watch.plex.tv',
    aliases: ['plex tv', 'watch plex', 'plex.tv', 'watch.plex.tv'], mode: 'external',
    note: `${LOGIN_NOTE} · login só na página oficial`,
    subtitle: `Abre no site oficial · ${LOGIN_NOTE} · login só na página oficial`,
  },
  {
    id: 'filmzie', title: 'Filmzie', url: 'https://filmzie.com/', host: 'filmzie.com',
    aliases: ['filmzie', 'filmzie.com'], mode: 'external', note: '',
    subtitle: 'Abre no site oficial',
  },
  {
    id: 'rakuten-tv', title: 'Rakuten TV', url: 'https://www.rakuten.tv/br', host: 'rakuten.tv',
    aliases: ['rakuten tv', 'rakuten.tv'], mode: 'external', note: LOGIN_NOTE,
    subtitle: `Abre no site oficial · ${LOGIN_NOTE}`,
  },
  {
    id: 'filmrise', title: 'FilmRise', url: 'https://filmrise.com/', host: 'filmrise.com',
    aliases: ['film rise', 'filmrise', 'filmrise.com'], mode: 'external', note: BRAZIL_NOTE,
    subtitle: `Abre no site oficial · ${BRAZIL_NOTE}`,
  },
  {
    id: 'tubi', title: 'Tubi', url: 'https://tubitv.com/', host: 'tubitv.com',
    aliases: ['tubi tv', 'tubi', 'tubitv.com'], mode: 'external', note: BRAZIL_NOTE,
    subtitle: `Abre no site oficial · ${BRAZIL_NOTE}`,
  },
  {
    id: 'roku-channel', title: 'Roku Channel', url: 'https://therokuchannel.roku.com/', host: 'therokuchannel.roku.com',
    aliases: ['roku', 'roku channel', 'the roku channel', 'therokuchannel.roku.com'], mode: 'external', note: BRAZIL_NOTE,
    subtitle: `Abre no site oficial · ${BRAZIL_NOTE}`,
  },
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
  // Dentro de Configurações > Fontes a mesma tela entra sem o topo
  // grande; no centro da navegação ela é a tela Fontes completa.
  embedded?: boolean;
  onOpenOfficialSource: (source: OfficialSourceId) => void;
  onOpenOfficialSite: (target: OfficialSiteTarget) => void;
  onOpenTelegram: () => void;
  onOpenWebSource: (source: WebSource) => void;
  onOpenChannel?: (channel: ChannelItem) => void;
  onPlay: (video: VideoItem, queue?: VideoItem[]) => void;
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
}

function normalized(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

// Busca de fonte por nome/variação/domínio: KOCOWA+, kocowa-plus,
// iq.com e we-tv casam com a mesma fonte, sem duplicar.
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

// Filmes encontrados numa fonte Drive/PDF: itens prontos ou links do
// índice leve, o que for maior, sem contar vídeo curto conhecido.
function foundCount(source: WebSource): number {
  const ready = visibleSourceItems(source).length;
  const links = Math.max(source.driveIndex?.length || 0, source.driveLinkCount || 0);
  return Math.max(ready, links);
}

const rowClass = 'flex w-full items-center gap-3.5 px-4 py-4 text-left hover:bg-white/[0.04] transition';
const iconClass = 'flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl yc-icon-ring text-[var(--yc-text)]';

// Tela Fontes (centro da navegação): catálogo embed oficial fixo sem
// login/remover (YouTube, Dailymotion, PeerTube), oficiais grátis de
// site (iframe quando permitido, fora quando o frame é bloqueado,
// sempre rotuladas), Telegram, sites adicionados e Drive/PDF só com
// a contagem, lista oculta que abre ao tocar. Busca nas fontes,
// adicionar fonte e importar PDF no mesmo lugar, sem duplicar com
// Configurações.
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
  // Um botão de filtro só, dentro da barra de pesquisa.
  const [sourceFilter, setSourceFilter] = useState<'all' | 'official' | 'mine' | 'sites'>('all');
  const SOURCE_FILTERS = [
    { id: 'all', label: 'Todas' },
    { id: 'official', label: 'Oficiais' },
    { id: 'mine', label: 'Minhas' },
    { id: 'sites', label: 'Sites' },
  ] as const;
  const [drivePdfOpen, setDrivePdfOpen] = useState(false);
  const [sourceUrl, setSourceUrl] = useState('');
  const [sourceBusy, setSourceBusy] = useState(false);
  const [sourceMsg, setSourceMsg] = useState<string | null>(null);
  const [pdfUrl, setPdfUrl] = useState('');
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfProgress, setPdfProgress] = useState('');
  const [pdfMsg, setPdfMsg] = useState<string | null>(null);
  const [refreshingId, setRefreshingId] = useState('');
  const pdfFileRef = React.useRef<HTMLInputElement | null>(null);

  const siteSources = webSources.filter((source) => !isPdfSource(source));
  const pdfSources = webSources.filter(isPdfSource);
  // Drive mora dentro de site/PDF: a contagem oculta junta os links
  // Drive de todas as fontes com os filmes dos PDFs importados.
  const drivePdfCount = webSources.reduce((total, source) => {
    const driveLinks = Math.max(source.driveIndex?.length || 0, source.driveLinkCount || 0);
    return total + (isPdfSource(source) ? Math.max(foundCount(source), driveLinks) : driveLinks);
  }, 0);
  const drivePdfSources = webSources.filter((source) =>
    isPdfSource(source) || Math.max(source.driveIndex?.length || 0, source.driveLinkCount || 0) > 0);

  // Busca da aba Fontes é diretório de fontes: filtra por
  // nome/variação/host as oficiais de catálogo e de site, Telegram e
  // sites/Drive/PDF já adicionados, cada uma com Conectar e o rótulo
  // honesto do que acontece ao tocar. Site/URL/domínio novo aparece
  // com Conectar, que usa o fluxo existente de adicionar fonte e abre
  // a fonte, sem duplicar e sem formulário de senha do YuCine. A
  // busca de obras continua separada, dentro de cada fonte de
  // catálogo; fonte de site não ganha busca interna fingida.
  const [connectingHost, setConnectingHost] = useState('');
  const [pendingOpenHost, setPendingOpenHost] = useState('');
  useEffect(() => {
    if (!pendingOpenHost) return;
    const found = webSources.find((source) =>
      normalized(source.host || '') === pendingOpenHost
      || normalized(source.url).includes(pendingOpenHost));
    if (found) {
      setPendingOpenHost('');
      setConnectingHost('');
      setQuery('');
      onOpenWebSource(found);
    }
  }, [onOpenWebSource, pendingOpenHost, webSources]);

  const directory = useMemo(() => {
    type Entry = {
      key: string;
      name: string;
      detail: string;
      host: string;
      aliases: string[];
      state: string;
      actionLabel: string;
      icon: 'play' | 'send' | 'globe' | 'file' | 'external';
      categories: Array<'official' | 'mine' | 'sites'>;
      open: () => void;
    };
    const entries: Entry[] = [
      ...OFFICIAL_SOURCES.map((official) => ({
        key: `official-${official.id}`,
        name: official.name,
        detail: 'Filmes e séries completos',
        host: official.host,
        aliases: official.aliases,
        state: 'Catálogo no YuCine',
        actionLabel: 'Conectar',
        icon: 'play' as const,
        categories: ['official' as const],
        open: () => onOpenOfficialSource(official.id),
      })),
      ...OFFICIAL_FREE_SITE_SOURCES.map((official) => ({
        key: `official-site-${official.id}`,
        name: official.title,
        detail: official.note,
        host: official.host,
        aliases: official.aliases,
        state: official.mode === 'iframe' ? 'Site oficial dentro do YuCine' : 'Abre no site oficial',
        actionLabel: 'Conectar',
        icon: official.mode === 'iframe' ? 'play' as const : 'external' as const,
        categories: ['official' as const, 'sites' as const],
        open: () => onOpenOfficialSite(official),
      })),
      {
        key: 'telegram',
        name: 'Telegram',
        detail: telegramStatus.connected ? 'Conta conectada' : 'Conectar sua conta',
        host: 'telegram.org',
        aliases: ['telegram'],
        state: telegramStatus.connected ? 'Conectado' : 'Não conectado',
        actionLabel: telegramStatus.connected ? 'Entrar' : 'Conectar',
        icon: 'send',
        categories: ['mine'],
        open: () => { if (!isGuest) onOpenTelegram(); },
      },
      ...webSources.map((source) => ({
        key: `web-${source.id}`,
        name: source.title,
        detail: isPdfSource(source)
          ? `${foundCount(source)} filmes encontrados`
          : source.host || source.url,
        host: source.host || '',
        aliases: [source.host || ''],
        state: 'Conectado',
        actionLabel: 'Entrar',
        icon: isPdfSource(source) ? 'file' as const : 'globe' as const,
        categories: isPdfSource(source) ? ['mine' as const] : ['mine' as const, 'sites' as const],
        open: () => onOpenWebSource(source),
      })),
    ];
    const clean = normalizedSearch(query.trim());
    const byFilter = sourceFilter === 'all'
      ? entries
      : entries.filter((entry) => entry.categories.includes(sourceFilter));
    if (!clean) return { entries: byFilter, newSite: null as null | { url: string; host: string } };
    const filtered = byFilter.filter((entry) => sourceDirectoryMatches(entry, clean));
    // Domínio/URL novo: só vira resultado se ainda não existe fonte
    // com esse host (não duplica) e não é uma oficial conhecida.
    const raw = query.trim();
    const looksLikeSite = !/\s/.test(raw)
      && (/^https?:\/\//i.test(raw) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(raw));
    let newSite: null | { url: string; host: string } = null;
    if (looksLikeSite) {
      const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
      try {
        const host = new URL(url).hostname.replace(/^www\./, '');
        const known = entries.some((entry) =>
          [entry.host, ...entry.aliases].some((knownHost) => {
            const cleanKnown = normalized(knownHost).replace(/^www\./, '');
            return cleanKnown === normalized(host)
              || normalized(host).endsWith(`.${cleanKnown}`)
              || cleanKnown.endsWith(`.${normalized(host)}`);
          }));
        if (!known && (sourceFilter === 'all' || sourceFilter === 'sites')) newSite = { url, host };
      } catch { /* texto livre não é site */ }
    }
    return { entries: filtered, newSite };
  }, [isGuest, onOpenOfficialSite, onOpenOfficialSource, onOpenTelegram, onOpenWebSource, query, sourceFilter, telegramStatus.connected, webSources]);

  const connectNewSite = async (site: { url: string; host: string }) => {
    if (!onAddWebSource || connectingHost) return;
    setConnectingHost(site.host);
    setPendingOpenHost(normalized(site.host));
    await onAddWebSource(site.url).catch(() => undefined);
    // A fonte nova entra em webSources e o efeito acima abre ela.
    window.setTimeout(() => {
      setConnectingHost((current) => current === site.host ? '' : current);
      setPendingOpenHost((current) => current === normalized(site.host) ? '' : current);
    }, 15000);
  };

  const handleAddSource = async (event: React.FormEvent) => {
    event.preventDefault();
    const url = sourceUrl.trim();
    if (!url || !onAddWebSource || sourceBusy) return;
    setSourceBusy(true);
    setSourceMsg(null);
    const res = await onAddWebSource(url);
    setSourceBusy(false);
    if (res.ok) setSourceUrl('');
    setSourceMsg(res.ok ? 'Fonte adicionada' : 'Fonte salva · procurando os vídeos sozinho');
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
      setPdfMsg(stats
        ? `${res.title || 'PDF'} entrou como uma fonte só · ${stats.mediaLinkCount} ${stats.mediaLinkCount === 1 ? 'link' : 'links'} de vídeo · ${stats.videoCount} ${stats.videoCount === 1 ? 'vídeo pronto' : 'vídeos prontos'}${stats.indexing ? ' · procurando o resto sozinho' : ''}`
        : 'PDF importado como uma fonte só');
    } else {
      setPdfMsg('Fonte salva · procurando os vídeos sozinho');
    }
  };

  const handleRefresh = async (source: WebSource) => {
    if (!onRefreshWebSource || refreshingId) return;
    setRefreshingId(source.id);
    const res = await onRefreshWebSource(source);
    setRefreshingId('');
    setSourceMsg(res.ok ? 'Fonte atualizada' : 'Procurando de novo sozinho');
  };

  const sourceRow = (source: WebSource) => {
    const hasVideos = visibleSourceItems(source).length > 0;
    const indexing = driveIndexingIds.has(source.id) || sourcesRefreshing;
    const links = Math.max(source.driveIndex?.length || 0, source.driveLinkCount || 0);
    return (
      <div key={source.id} className="flex items-center gap-2 px-2 py-2">
        <button
          type="button"
          onClick={() => onOpenWebSource(source)}
          className="flex min-w-0 flex-1 items-center gap-3.5 rounded-[20px] px-2 py-2 text-left transition hover:bg-white/[0.04]"
          aria-label={`Abrir fonte ${source.title}`}
        >
          <span className={iconClass}>
            {isPdfSource(source) ? <FileText className="h-5 w-5" /> : <Globe className="h-5 w-5" />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-semibold text-[var(--yc-text)]">{source.title}</span>
            <span className="block truncate text-[12.5px] yc-muted">
              <span className="font-semibold text-emerald-400">
                {hasVideos ? 'Tem vídeos' : 'Procurando vídeos'}
              </span>
              {links > 0 ? ` · ${links} ${links === 1 ? 'link' : 'links'}` : ''}
              {indexing && hasVideos ? ' · procurando mais…' : ''}
            </span>
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 yc-muted" />
        </button>
        <button
          type="button"
          aria-label={`Assistir no site ${source.title}`}
          title="Assistir no site"
          onClick={() => onOpenOfficialSite({
            title: source.title,
            url: source.url,
            subtitle: 'Site oficial da fonte · login só na página dele',
          })}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)]"
        >
          <ExternalLink className="h-4 w-4" />
        </button>
        {onRefreshWebSource && (
          <button
            type="button"
            aria-label={`Reler ${source.title}`}
            title="Reler fonte"
            disabled={refreshingId === source.id}
            onClick={() => void handleRefresh(source)}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)] disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${refreshingId === source.id ? 'animate-spin' : ''}`} />
          </button>
        )}
        {onRemoveWebSource && (
          <button
            type="button"
            aria-label={`Remover ${source.title}`}
            title="Remover fonte"
            onClick={() => onRemoveWebSource(source.id)}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-surface text-rose-400"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        )}
      </div>
    );
  };

  const searching = query.trim().length >= 1 || sourceFilter !== 'all';

  const content = (
    <div className="space-y-5">
      <div className="relative">
        <Search className="pointer-events-none absolute left-4 top-1/2 h-4.5 w-4.5 -translate-y-1/2 yc-muted" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Buscar fonte por nome ou site"
          aria-label="Buscar fonte por nome ou site"
          className="h-12 w-full rounded-full yc-surface pl-11 pr-[132px] text-[15px] text-[var(--yc-text)] placeholder:text-[var(--yc-text-muted)] focus:border-violet-500 focus:outline-none"
        />
        <button
          type="button"
          aria-label={`Filtro de fontes: ${SOURCE_FILTERS.find((filter) => filter.id === sourceFilter)?.label}. Toque para trocar`}
          onClick={() => {
            const index = SOURCE_FILTERS.findIndex((filter) => filter.id === sourceFilter);
            setSourceFilter(SOURCE_FILTERS[(index + 1) % SOURCE_FILTERS.length].id);
          }}
          className="absolute right-1.5 top-1/2 flex h-9 -translate-y-1/2 items-center gap-1.5 rounded-full bg-violet-500/25 px-3 text-[12.5px] font-semibold text-[var(--yc-text)] active:scale-95 transition"
        >
          <SlidersHorizontal className="h-4 w-4" />
          {SOURCE_FILTERS.find((filter) => filter.id === sourceFilter)?.label}
        </button>
      </div>

      {searching ? (
        <section className="space-y-3" aria-label="Fontes encontradas">
          <h2 className="font-display text-[17px] font-semibold text-[var(--yc-text)]">Fontes</h2>
          {directory.entries.length === 0 && !directory.newSite ? (
            <div className="rounded-[26px] yc-glass-panel px-5 py-10 text-center">
              <p className="text-[15px] font-semibold text-[var(--yc-text)]">Nenhuma fonte com esse nome</p>
              <p className="mt-1 text-[13px] yc-muted">
                Digite o site ou domínio para conectar uma fonte nova.
              </p>
            </div>
          ) : (
            <div className="overflow-hidden rounded-[26px] yc-glass-panel yc-divide-y">
              {directory.entries.map((entry) => (
                <div key={entry.key} className="flex items-center gap-3.5 px-4 py-4">
                  <span className={iconClass}>
                    {entry.icon === 'send' ? <Send className="h-5 w-5" />
                      : entry.icon === 'file' ? <FileText className="h-5 w-5" />
                        : entry.icon === 'globe' ? <Globe className="h-5 w-5" />
                          : entry.icon === 'external' ? <ExternalLink className="h-5 w-5" />
                            : <Play className="h-5 w-5 fill-current" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-semibold text-[var(--yc-text)]">{entry.name}</span>
                    <span className="block text-[12.5px] leading-snug yc-muted">
                      <span className={entry.state === 'Conectado' || entry.state === 'Catálogo no YuCine' ? 'font-semibold text-emerald-400' : 'font-semibold'}>{entry.state}</span>
                      {entry.detail ? ` · ${entry.detail}` : ''}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={entry.open}
                    className="flex h-10 shrink-0 items-center rounded-full bg-gradient-to-r from-blue-600 to-violet-600 px-4 text-[13.5px] font-semibold text-white active:scale-95 transition"
                  >
                    {entry.actionLabel}
                  </button>
                </div>
              ))}
              {directory.newSite && (
                <div className="flex items-center gap-3.5 px-4 py-4">
                  <span className={iconClass}>
                    <Globe className="h-5 w-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-semibold text-[var(--yc-text)]">{directory.newSite.host}</span>
                    <span className="block truncate text-[12.5px] yc-muted">
                      Site novo · Abre no site oficial dele, login só lá se precisar
                    </span>
                  </span>
                  <button
                    type="button"
                    disabled={!onAddWebSource || Boolean(connectingHost)}
                    onClick={() => void connectNewSite(directory.newSite!)}
                    className="flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 px-4 text-[13.5px] font-semibold text-white disabled:opacity-60 active:scale-95 transition"
                  >
                    {connectingHost === directory.newSite.host
                      ? <Loader2 className="h-4 w-4 animate-spin" />
                      : null}
                    Conectar
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      ) : (
        <>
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
              {OFFICIAL_SOURCES.map((official) => (
                <button
                  key={official.id}
                  type="button"
                  onClick={() => onOpenOfficialSource(official.id)}
                  className={rowClass}
                  aria-label={`Abrir fonte ${official.name}`}
                >
                  <span className={iconClass}>
                    <Play className="h-5 w-5 fill-current" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-semibold text-[var(--yc-text)]">{official.name}</span>
                    <span className="block text-[12.5px] leading-snug yc-muted">
                      <span className="font-semibold text-emerald-400">Catálogo no YuCine</span>
                      {' · Filmes e séries completos'}
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 yc-muted" />
                </button>
              ))}

              <button
                type="button"
                onClick={() => { if (!isGuest) onOpenTelegram(); }}
                className={rowClass}
              >
                <span className={iconClass}>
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

              {siteSources.map(sourceRow)}

              {(drivePdfCount > 0 || pdfSources.length > 0) && (
                <>
                  <button
                    type="button"
                    onClick={() => setDrivePdfOpen((open) => !open)}
                    aria-expanded={drivePdfOpen}
                    className={rowClass}
                  >
                    <span className={iconClass}>
                      <FileText className="h-5 w-5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-semibold text-[var(--yc-text)]">Drive e PDF</span>
                      <span className="block truncate text-[12.5px] yc-muted">
                        {drivePdfCount} {drivePdfCount === 1 ? 'filme encontrado' : 'filmes encontrados'}
                      </span>
                    </span>
                    <ChevronDown className={`h-4 w-4 shrink-0 yc-muted transition-transform ${drivePdfOpen ? 'rotate-180' : ''}`} />
                  </button>
                  {drivePdfOpen && drivePdfSources.map(sourceRow)}
                </>
              )}
            </div>
          </section>

          <section className="space-y-3">
            <h2 className="font-display text-[17px] font-semibold text-[var(--yc-text)]">Oficiais grátis</h2>
            <div className="overflow-hidden rounded-[26px] yc-glass-panel yc-divide-y">
              {OFFICIAL_FREE_SITE_SOURCES.map((official) => (
                <button
                  key={official.id}
                  type="button"
                  onClick={() => onOpenOfficialSite(official)}
                  className={rowClass}
                  aria-label={`Conectar ${official.title}: ${official.subtitle}`}
                >
                  <span className={iconClass}>
                    {official.mode === 'iframe'
                      ? <Play className="h-5 w-5" />
                      : <ExternalLink className="h-5 w-5" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-semibold text-[var(--yc-text)]">{official.title}</span>
                    <span className="block text-[12.5px] leading-snug yc-muted">{official.subtitle}</span>
                  </span>
                  {official.mode === 'iframe'
                    ? <ChevronRight className="h-4 w-4 shrink-0 yc-muted" />
                    : <ExternalLink className="h-4 w-4 shrink-0 yc-muted" />}
                </button>
              ))}
            </div>
          </section>

          {onAddWebSource && (
            <form onSubmit={handleAddSource} className="rounded-[26px] yc-glass-panel p-4 space-y-3">
              <p className="font-display text-[16px] font-semibold text-[var(--yc-text)]">Adicionar fonte</p>
              <input
                type="url"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={sourceUrl}
                onChange={(event) => setSourceUrl(event.target.value)}
                placeholder="https://site.com"
                className="h-12 w-full rounded-2xl yc-surface px-4 text-[15px] text-[var(--yc-text)] placeholder:text-[var(--yc-text-muted)] focus:outline-none focus:border-violet-500"
              />
              {sourceMsg && <p className="text-[13.5px] text-emerald-400" role="status">{sourceMsg}</p>}
              <button
                type="submit"
                disabled={sourceBusy || !sourceUrl.trim()}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 text-[15px] font-semibold text-white disabled:opacity-60"
              >
                {sourceBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                <span>{sourceBusy ? 'Procurando vídeos' : 'Adicionar fonte'}</span>
              </button>
            </form>
          )}

          {onImportPdf && (
            <div className="rounded-[26px] yc-glass-panel p-4 space-y-3">
              <div className="flex items-center gap-3">
                <span className={iconClass}>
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
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) void runPdfImport({ file });
                }}
              />
              <button
                type="button"
                disabled={pdfBusy}
                onClick={() => pdfFileRef.current?.click()}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 text-[15px] font-semibold text-white disabled:opacity-60"
              >
                {pdfBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
                <span>{pdfBusy ? (pdfProgress || 'Lendo o PDF…') : 'Escolher arquivo do aparelho'}</span>
              </button>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (pdfUrl.trim()) void runPdfImport({ url: pdfUrl.trim() });
                }}
                className="space-y-3"
              >
                <input
                  type="text"
                  inputMode="url"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={pdfUrl}
                  onChange={(event) => setPdfUrl(event.target.value)}
                  placeholder="Ou cole o link do PDF, arquivo ou site"
                  className="h-12 w-full rounded-2xl yc-surface px-4 text-[15px] text-[var(--yc-text)] placeholder:text-[var(--yc-text-muted)] focus:outline-none focus:border-violet-500"
                />
                <button
                  type="submit"
                  disabled={pdfBusy || !pdfUrl.trim()}
                  className="flex h-12 w-full items-center justify-center gap-2 rounded-full yc-surface text-[15px] font-semibold text-[var(--yc-text)] disabled:opacity-60"
                >
                  {pdfBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                  <span>{pdfBusy ? (pdfProgress || 'Lendo o PDF…') : 'Importar pelo link'}</span>
                </button>
              </form>
              {pdfMsg && <p className="text-[13.5px] text-emerald-400" role="status">{pdfMsg}</p>}
            </div>
          )}

          {channels.length > 0 && onOpenChannel && (
            <section className="space-y-3">
              <h2 className="font-display text-[17px] font-semibold text-[var(--yc-text)]">Seus canais</h2>
              <div className="overflow-hidden rounded-[26px] yc-glass-panel yc-divide-y">
                {channels.map((channel) => (
                  <button
                    key={channel.id}
                    type="button"
                    onClick={() => onOpenChannel(channel)}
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
            </section>
          )}
        </>
      )}
    </div>
  );

  if (embedded) return content;

  return (
    <div className="min-h-screen pb-36">
      <header className="px-4 sm:px-7 pt-safe">
        <h1 className="pt-5 font-display text-[40px] font-bold leading-none tracking-tight text-[var(--yc-text)]">
          Fontes
        </h1>
      </header>
      <main className="mx-auto max-w-2xl px-4 sm:px-7 pt-5">
        {content}
      </main>
    </div>
  );
};
