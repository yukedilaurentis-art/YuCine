import { cleanSeriesName, normalizeSeriesKey, parseCleanMediaTitle } from '../../shared/titleParser';
import type { SeriesOverride, VideoItem, VideoSourceOption } from '../../shared/types';

// Nome/capa que a pessoa escolheu para a serie (conta + aparelho).
// A identidade da serie nao muda ao renomear: o override e pelo id original.
let seriesOverrides = new Map<string, SeriesOverride>();
try {
  const raw = JSON.parse(localStorage.getItem('yucine-series-overrides') || '[]');
  if (Array.isArray(raw)) seriesOverrides = new Map(raw.filter((o) => o && o.id).map((o) => [String(o.id), o]));
} catch { /* sem overrides locais */ }

export function setSeriesOverrides(list: SeriesOverride[] | undefined): void {
  seriesOverrides = new Map((list || []).filter((o) => o && o.id).map((o) => [o.id, o]));
}

export function getSeriesOverride(id: string): SeriesOverride | undefined {
  return seriesOverrides.get(id);
}

function scoreOption(v: VideoItem): number {
  let score = 0;
  if (v.posterUrl) score += 500;
  if (v.duration > 60) score += 200;
  if (v.source === 'telegram') score += 50;
  if (v.sizeBytes > 0) score += Math.min(100, Math.round(v.sizeBytes / (50 * 1024 * 1024)));
  return score;
}

export function normalizeMediaKey(title: string, year = ''): string {
  const parsed = parseCleanMediaTitle(title);
  const y = year || parsed.year;
  return `${parsed.cleanTitle
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')}${y ? `_${y}` : ''}`.slice(0, 120) || 'video';
}

// Item antigo (snapshot/servidor anterior) com legenda so "13x1" ou
// "Temporada 13 Ep 1": reconhece temporada/episodio aqui e vincula a
// serie do canal, para nao sair como filme solto.
export function channelSeriesKey(channelId: string, _seasonNumber?: number): string {
  // Canal so com legenda de episodio = uma serie so (nome do canal,
  // mutavel); temporadas ficam dentro dela, nao viram series separadas.
  return `canal_${String(channelId || '').replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

export function enrichEpisodeItem(item: VideoItem): VideoItem {
  if (item.episodes?.length) return item;
  const parsed = parseCleanMediaTitle(item.rawTitle || item.title, item.description || '');
  const episodeNumber = item.episodeNumber || parsed.episodeNumber;
  if (!episodeNumber) return item;
  const seasonNumber = item.seasonNumber || parsed.seasonNumber || 1;
  const namedTitle = parsed.seriesTitle || (item.seriesTitle && item.seriesTitle !== item.channelName ? item.seriesTitle : undefined);
  if (namedTitle) {
    // Varias series no mesmo canal: o nome na legenda vincula cada uma.
    return {
      ...item,
      episodeNumber,
      seasonNumber,
      episodeTitle: item.episodeTitle || parsed.episodeTitle,
      seriesTitle: namedTitle,
      seriesKey: parsed.seriesKey || (!item.seriesKey?.startsWith('canal_') ? item.seriesKey : undefined) || normalizeSeriesKey(namedTitle),
    };
  }
  if (item.source !== 'telegram' && item.source !== 'drive') {
    return { ...item, episodeNumber, seasonNumber };
  }
  // Legenda so com episodio (13x1, 13x2): identidade e canal+temporada,
  // nunca o episodio. Chave antiga canal_<id> e normalizada para ca.
  return {
    ...item,
    episodeNumber,
    seasonNumber,
    episodeTitle: item.episodeTitle || parsed.episodeTitle,
    seriesTitle: item.channelName,
    seriesKey: channelSeriesKey(item.channelId),
  };
}

export function groupDuplicateVideos(items: VideoItem[]): VideoItem[] {
  const groups = new Map<string, VideoItem[]>();

  const expanded: VideoItem[] = [];
  const expand = (item: VideoItem) => {
    if (item.episodes?.length) item.episodes.forEach(expand);
    else expanded.push(item);
  };
  items.forEach(expand);
  for (const rawItem of expanded) {
    const item = enrichEpisodeItem(rawItem);
    // Drive: cada arquivo e um video; titulo generico igual nao pode
    // agrupar arquivos diferentes num card so. Episodios distintos tambem.
    const key = item.source === 'drive'
      ? `drive:${item.videoKey}`
      : `${normalizeMediaKey(item.rawTitle || item.title, item.year)}${item.episodeNumber ? `:s${item.seasonNumber || 1}e${item.episodeNumber}` : ''}`;
    const list = groups.get(key) || [];
    list.push(item);
    groups.set(key, list);
  }

  const output: VideoItem[] = [];
  for (const [, list] of groups) {
    const sorted = [...list].sort((a, b) => scoreOption(b) - scoreOption(a));
    const primary = sorted[0];

    // Deduplicate identical channel entries while keeping all unique channels as switchable alternatives
    const seenChannels = new Set<string>();
    const alternatives: VideoSourceOption[] = [];
    for (const v of sorted) {
      const chKey = `${v.channelId}:${v.videoKey}`;
      if (seenChannels.has(chKey)) continue;
      seenChannels.add(chKey);
      alternatives.push({
        videoKey: v.videoKey,
        source: v.source,
        channelId: v.channelId,
        channelName: v.channelName,
        channelPhotoUrl: v.channelPhotoUrl,
        posterUrl: v.posterUrl || primary.posterUrl,
        streamUrl: v.streamUrl,
        duration: v.duration || primary.duration,
        sizeBytes: v.sizeBytes,
        telegramKind: v.telegramKind,
        audioType: v.audioType,
      });
    }

    const bestPoster = primary.posterUrl || sorted.find((s) => s.posterUrl)?.posterUrl || '';
    const bestDuration = primary.duration || sorted.find((s) => s.duration > 0)?.duration || 0;

    output.push({
      ...primary,
      posterUrl: bestPoster,
      duration: bestDuration,
      alternatives,
    });
  }

  return groupSeriesVideos(output);
}

export function episodeLabel(v: VideoItem): string {
  // Nome do episodio fica como esta na legenda ("13x1", "Temporada 13 Ep 1").
  const raw = (v.rawTitle || '').trim();
  if (raw && raw.length <= 40 && /^(?:temporada|season|temp|t|s)?\.?\s*\d{1,2}\s*x\s*\d{1,4}$|^(?:temporada|season|temp|t)\.?\s*\d{1,2}\b[\s._\-–—:|]*(?:ep(?:is[oó]dio)?|cap(?:[ií]tulo)?|e)\.?\s*[-:#]?\s*\d{1,4}$|^(?:ep(?:is[oó]dio)?|cap(?:[ií]tulo)?|parte?)\.?\s*[-:#]?\s*\d{1,4}(?:\s*(?:da|de)\s*(?:temporada|season|temp|t)\.?\s*\d{1,2})?$/i.test(raw)) {
    return raw;
  }
  if (v.episodeNumber) {
    const base = v.seasonNumber && v.seasonNumber > 1
      ? `T${v.seasonNumber} · Episódio ${v.episodeNumber}`
      : `Episódio ${v.episodeNumber}`;
    return v.episodeTitle ? `${base} · ${v.episodeTitle}` : base;
  }
  return v.title;
}

// Identidade da serie pelo nome limpo: pasta "Show Dublado Temporada 1" e
// "Show Temporada 2" sao a mesma serie, venham da pasta/canal que vierem.
export function canonicalSeriesTitle(item: VideoItem): string {
  const raw = item.folderName || item.seriesTitle || item.title || '';
  return cleanSeriesName(raw).title || raw.trim();
}

export function canonicalSeriesKey(item: VideoItem): string {
  const enriched = enrichEpisodeItem(item);
  // Serie vinculada ao canal (legenda so com episodio): canal+temporada.
  if (enriched.seriesKey?.startsWith('canal_')) {
    return channelSeriesKey(enriched.channelId);
  }
  return normalizeSeriesKey(canonicalSeriesTitle(enriched));
}

function overrideForSeriesKey(key: string): SeriesOverride | undefined {
  const direct = seriesOverrides.get(key);
  if (direct) return direct;
  // Override salvo com a chave antiga canal_<id> (sem temporada).
  if (key.startsWith('canal_')) {
    return seriesOverrides.get(key.replace(/_t\d+$/, ''))
      || [...seriesOverrides.values()].find((o) => o.id.replace(/_t\d+$/, '') === key);
  }
  return undefined;
}

function normalizeSeriesItem(item: VideoItem): VideoItem {
  if (!item.episodeNumber && !item.folderName && !item.seriesTitle) return item;
  if (item.seriesKey?.startsWith('canal_') || item.seriesTitle === item.channelName) return enrichEpisodeItem(item);
  const clean = cleanSeriesName(item.folderName || item.seriesTitle || item.title || '');
  if (clean.title.length < 2) return item;
  return {
    ...item,
    // Arquivo "01.mp4" numa pasta de serie: card mostra o nome da serie.
    title: item.folderName && /^\d+$/.test(item.title.trim()) ? clean.title : item.title,
    seriesTitle: clean.title,
    seriesKey: normalizeSeriesKey(clean.title),
    folderName: item.folderName ? clean.title : item.folderName,
    year: item.year || clean.year,
    audioType: item.audioType || clean.audioType,
    seasonNumber: item.seasonNumber || clean.seasonNumber,
  };
}

function sortEpisodes(items: VideoItem[]): VideoItem[] {
  return [...items].sort((a, b) => {
    const sa = a.seasonNumber || 1;
    const sb = b.seasonNumber || 1;
    if (sa !== sb) return sa - sb;
    const ea = a.episodeNumber || 0;
    const eb = b.episodeNumber || 0;
    if (ea !== eb) return ea - eb;
    return (a.date || 0) - (b.date || 0);
  });
}

// Mesmo episodio em pastas/canais diferentes vira um episodio so, com as
// outras copias como fontes alternativas no player.
function dedupeEpisodes(items: VideoItem[]): VideoItem[] {
  const byEpisode = new Map<string, VideoItem[]>();
  for (const item of items) {
    const key = `${item.seasonNumber || 1}x${item.episodeNumber || item.videoKey}`;
    const list = byEpisode.get(key) || [];
    list.push(item);
    byEpisode.set(key, list);
  }
  const out: VideoItem[] = [];
  for (const list of byEpisode.values()) {
    const sorted = [...list].sort((a, b) => scoreOption(b) - scoreOption(a));
    const primary = sorted[0];
    if (sorted.length === 1) { out.push(primary); continue; }
    const seen = new Set<string>();
    const alternatives: VideoSourceOption[] = [];
    for (const v of sorted) {
      for (const alt of v.alternatives || []) {
        if (seen.has(alt.videoKey)) continue;
        seen.add(alt.videoKey);
        alternatives.push(alt);
      }
      if (!seen.has(v.videoKey)) {
        seen.add(v.videoKey);
        alternatives.push({
          videoKey: v.videoKey, source: v.source, channelId: v.channelId,
          channelName: v.channelName, channelPhotoUrl: v.channelPhotoUrl,
          posterUrl: v.posterUrl || primary.posterUrl, streamUrl: v.streamUrl,
          duration: v.duration || primary.duration, sizeBytes: v.sizeBytes,
          telegramKind: v.telegramKind, audioType: v.audioType,
        });
      }
    }
    out.push({
      ...primary,
      posterUrl: primary.posterUrl || sorted.find((v) => v.posterUrl)?.posterUrl || '',
      duration: primary.duration || sorted.find((v) => v.duration > 0)?.duration || 0,
      alternatives,
    });
  }
  return sortEpisodes(out);
}

// Serie vira um card so na home e nos resultados: episodios (13x1, 13x2...),
// pastas do Drive por temporada e copias em canais diferentes agrupam pelo
// nome limpo da serie. Tocar no card abre a lista de episodios ordenados.
export function groupSeriesVideos(items: VideoItem[]): VideoItem[] {
  interface SeriesGroup { key: string; year: string; index: number; items: VideoItem[] }
  const groups: SeriesGroup[] = [];
  const placed: Array<{ index: number; item: VideoItem }> = [];

  const addCandidate = (rawItem: VideoItem, index: number) => {
    const item = normalizeSeriesItem(enrichEpisodeItem(rawItem));
    const title = canonicalSeriesTitle(item);
    const key = canonicalSeriesKey(item);
    if (!key || title.length < 2 || (!item.episodeNumber && !item.folderName)) {
      placed.push({ index, item });
      return;
    }
    // Mesmo nome com anos diferentes sao series diferentes (remake); ano
    // faltando numa pasta nao separa a serie.
    let group = groups.find((g) => g.key === key && (!g.year || !item.year || g.year === item.year));
    if (!group) {
      group = { key, year: item.year || '', index, items: [] };
      groups.push(group);
    }
    if (!group.year && item.year) group.year = item.year;
    group.items.push(item);
  };

  items.forEach((item, index) => {
    // Card ja agrupado (snapshot com 1 ep, temporada separada): achata
    // recursivamente e reagrupa; episodio solto dentro nao vira serie nova.
    const flatten = (entry: VideoItem) => {
      if (entry.episodes?.length) entry.episodes.forEach(flatten);
      else addCandidate(entry, index);
    };
    flatten(item);
  });

  for (const group of groups) {
    // Episodio sem numero (pasta antiga) ganha numero pela ordem da temporada.
    const sorted = sortEpisodes(group.items);
    const nextBySeason = new Map<number, number>();
    for (const ep of sorted) {
      const season = ep.seasonNumber || 1;
      if (ep.episodeNumber) {
        nextBySeason.set(season, Math.max(nextBySeason.get(season) || 0, ep.episodeNumber));
      }
    }
    const numbered = sorted.map((ep) => {
      if (ep.episodeNumber) return ep;
      const season = ep.seasonNumber || 1;
      const next = (nextBySeason.get(season) || 0) + 1;
      nextBySeason.set(season, next);
      return { ...ep, seasonNumber: season, episodeNumber: next };
    });
    const episodes = dedupeEpisodes(numbered);
    // Episodio com temporada (13x1, Temporada 13 Ep 1) e serie mesmo se so
    // um episodio carregou nesta lista: nao sai como filme.
    const explicitSeries = group.key.startsWith('canal_') || episodes.some((e) => (e.seasonNumber || 0) >= 1 && e.episodeNumber && /\d+\s*x\s*\d+|temporada|season|\b[st]\s*\d{1,2}\s*[ex]\s*\d+/i.test(e.rawTitle || e.title || ''));
    if (episodes.length < 2 && !explicitSeries) {
      episodes.forEach((item) => placed.push({ index: group.index, item }));
      continue;
    }
    const first = episodes[0];
    const override = overrideForSeriesKey(group.key);
    const title = override?.title?.trim() || canonicalSeriesTitle(first);
    placed.push({
      index: group.index,
      item: {
        ...first,
        title,
        rawTitle: title,
        seriesTitle: title,
        seriesKey: group.key,
        folderName: episodes.some((e) => e.folderName) ? title : first.folderName,
        year: group.year || first.year,
        audioType: first.audioType || episodes.find((e) => e.audioType)?.audioType,
        posterUrl: override?.posterUrl || episodes.find((e) => e.posterUrl)?.posterUrl || first.posterUrl,
        posterIsCustom: Boolean(override?.posterUrl),
        duration: 0,
        episodeNumber: undefined,
        seasonNumber: undefined,
        episodes: episodes.map((e) => ({ ...e, seriesKey: group.key, seriesTitle: title, ...(override?.posterUrl ? { posterUrl: override.posterUrl, posterIsCustom: true } : {}) })),
      },
    });
  }

  return placed.sort((a, b) => a.index - b.index).map((p) => p.item);
}
