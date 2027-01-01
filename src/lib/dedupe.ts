import { cleanSeriesName, normalizeSeriesKey, parseCleanMediaTitle, parseEpisodeMetadata, parseExplicitEpisodeMetadata } from '../../shared/titleParser';
import type { SeriesOverride, VideoItem, VideoSourceOption } from '../../shared/types';
import { cleanEpisodeLabel, episodeDisplayTitle, workDisplayTitle } from '../../shared/displayTitle';
export { episodeDisplayTitle };
import { officialPtTitle } from '../../shared/ptTitles';
import { isCodeJunkTitle, isKnownTooShortSource, isRealSourceWork, isTelegramChannelItem, isWorkTitle } from '../../shared/workFilter';
import { getCachedSeriesPoster, getCachedWebName, getCachedWebPoster, prefetchSeriesPoster, prefetchWebPoster, prettyMediaTitle } from './webPoster';

// Canal do Telegram (vídeo do canal ou link do Drive postado nele):
// só aparece com 10 minutos ou mais. Outras fontes: mínimo de 2 min.
// Duracao 0 = desconhecida (ex.: Drive sem metadados) e continua aparecendo.
export const MIN_VIDEO_DURATION_SEC = 120;
export const TELEGRAM_CHANNEL_MIN_DURATION_SEC = 600;

// Copia alternativa so toca se for a mesma posicao exata (temporada e
// episodio) do episodio escolhido. Alternativa antiga sem posicao
// guardada continua valendo (nao da para provar que e outra), mas
// alternativa com posicao diferente nunca entra: era assim que tocar
// T2 EP1 carregava a fonte da T1 com o rotulo da T2.
export function alternativeMatchesEpisode(
  item: { seasonNumber?: number; episodeNumber?: number },
  alt: { seasonNumber?: number; episodeNumber?: number },
): boolean {
  if (item.episodeNumber === undefined || alt.episodeNumber === undefined) return true;
  return alt.episodeNumber === item.episodeNumber
    && (alt.seasonNumber ?? 1) === (item.seasonNumber ?? 1);
}

export function isKnownTooShortDuration(
  duration?: number,
  item?: { source?: string; telegramKind?: string; messageId?: number } | null
): boolean {
  return isKnownTooShortSource({ ...(item || {}), duration });
}

// Identidade YouTube de um item recebido (Home/busca/listas/fila): o
// mesmo youtubeVideoId é o mesmo vídeo, mesmo com título, canal ou
// videoKey diferentes. O id pode vir no campo próprio, na URL oficial,
// no embed, na videoKey youtube_<id>, na fonte vinculada ou numa fonte
// alternativa. Card de série (com episódios) não herda o id de um
// episódio: a identidade dele é a série, e os episódios deduplicam
// dentro da própria lista.
export interface YouTubeIdentifiable {
  videoKey?: string;
  source?: string;
  youtubeVideoId?: string;
  youtubeUrl?: string;
  streamUrl?: string;
  officialEmbedUrl?: string;
  officialSourceName?: string;
  channelId?: string;
  episodes?: unknown[];
  linkedSource?: YouTubeIdentifiable | null;
  alternatives?: YouTubeIdentifiable[];
}

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;

function youtubeIdFromUrl(value?: string): string {
  if (!value) return '';
  const match = value.match(
    /(?:youtube(?:-nocookie)?\.com\/(?:embed|shorts|live|v)\/|youtu\.be\/)([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/
  ) || (/youtube(?:-nocookie)?\.com\//.test(value)
    ? value.match(/[?&]v=([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/)
    : null);
  return match ? match[1] : '';
}

export function youtubeVideoIdsOf(item: YouTubeIdentifiable | null | undefined, depth = 0): string[] {
  if (!item || depth > 3 || item.episodes?.length) return [];
  const ids = new Set<string>();
  if (item.youtubeVideoId && YOUTUBE_ID_RE.test(item.youtubeVideoId)) ids.add(item.youtubeVideoId);
  for (const url of [item.youtubeUrl, item.streamUrl, item.officialEmbedUrl]) {
    const id = youtubeIdFromUrl(url);
    if (id) ids.add(id);
  }
  const keyMatch = (item.videoKey || '').match(/(?:^|[_-])youtube[_-]([A-Za-z0-9_-]{11})(?=$|[_-])/i);
  if (keyMatch) ids.add(keyMatch[1]);
  for (const id of youtubeVideoIdsOf(item.linkedSource, depth + 1)) ids.add(id);
  for (const alternative of item.alternatives || []) {
    for (const id of youtubeVideoIdsOf(alternative, depth + 1)) ids.add(id);
  }
  return [...ids];
}

export function youtubeVideoIdOf(item: YouTubeIdentifiable | null | undefined): string {
  return youtubeVideoIdsOf(item)[0] || '';
}

// Item cuja fonte é o YouTube (não obra do catálogo vinculada a ele):
// só aparece em Fontes > YouTube, nunca como fonte normal da
// Home/busca geral.
export function isYouTubeSourceItem(item: YouTubeIdentifiable | null | undefined): boolean {
  if (!item) return false;
  if (item.source === 'youtube') return true;
  // Obra do catálogo vinculada a um vídeo do YouTube continua sendo
  // obra do catálogo; só o item-fonte do YouTube fica fora.
  if (item.source === 'catalog') return false;
  return item.officialSourceName === 'YouTube'
    || (item.channelId === 'youtube' && Boolean(youtubeVideoIdOf(item)));
}

export function withoutYouTubeSourceItems<T extends YouTubeIdentifiable>(items: T[]): T[] {
  return items.filter((item) => !isYouTubeSourceItem(item));
}

// Deduplica uma lista recebida pelo youtubeVideoId (título diferente
// não importa) e pela videoKey exata, mantendo a primeira posição.
// preferVideoKey mantém o item atual da fila no lugar da cópia dele.
export function dedupeByYouTubeVideoId<T extends YouTubeIdentifiable>(
  items: T[],
  preferVideoKey?: string
): T[] {
  const out: T[] = [];
  const slotByKey = new Map<string, number>();
  for (const item of items) {
    const keys = [
      ...(item.videoKey ? [`video:${item.videoKey}`] : []),
      ...youtubeVideoIdsOf(item).map((id) => `youtube:${id}`),
    ];
    const existingSlot = keys
      .map((key) => slotByKey.get(key))
      .find((slot) => slot !== undefined);
    if (existingSlot !== undefined) {
      if (preferVideoKey && item.videoKey === preferVideoKey) {
        out[existingSlot] = item;
        keys.forEach((key) => slotByKey.set(key, existingSlot));
      }
      continue;
    }
    const slot = out.length;
    keys.forEach((key) => slotByKey.set(key, slot));
    out.push(item);
  }
  return out;
}

// Um vídeo só de 1h e tanto nunca é série de um episódio: é filme e
// vincula como filme. Só vale quando a contagem é conhecida (um item
// ou um episódio distinto); série com vários episódios longos continua.
export function isSingleLongMovie(item: VideoItem): boolean {
  if (!item || item.kindOverride === 'series') return false;
  if (item.episodes?.length) {
    const distinct = new Set(item.episodes.map((e) =>
      e.episodeNumber !== undefined ? `${e.seasonNumber ?? 1}x${e.episodeNumber}` : e.videoKey));
    return distinct.size === 1 && item.episodes.some((e) => e.duration >= 60 * 60);
  }
  return Boolean(item.episodeNumber !== undefined || item.seriesKey || item.folderName)
    && item.duration >= 60 * 60;
}

export function asSingleLongMovie(item: VideoItem): VideoItem {
  if (!isSingleLongMovie(item)) return item;
  const only = item.episodes?.length ? item.episodes[0] : item;
  return {
    ...only,
    title: item.titleIsCustom ? item.title : (item.seriesTitle && item.seriesTitle !== item.channelName ? item.seriesTitle : only.title),
    titleIsCustom: item.titleIsCustom || only.titleIsCustom,
    posterUrl: item.posterIsCustom ? item.posterUrl : only.posterUrl || item.posterUrl,
    posterIsCustom: item.posterIsCustom || only.posterIsCustom,
    year: item.year || only.year,
    duration: only.duration || item.duration,
    catalogKind: 'movie' as const,
    kindOverride: item.kindOverride === 'movie' ? 'movie' as const : only.kindOverride,
    seriesTitle: undefined, seriesKey: undefined, seasonNumber: undefined,
    episodeNumber: undefined, episodeTitle: undefined, folderName: undefined,
    isNovelinha: false, episodes: undefined,
  };
}

export function longEnoughVideo(item: VideoItem): boolean {
  if (item.episodes?.length) return item.episodes.some(longEnoughVideo);
  return !isKnownTooShortDuration(item.duration, item);
}

export function isDisplayableSourceItem(item: VideoItem): boolean {
  if (!item) return false;
  if (item.episodes?.length) return item.episodes.some(isDisplayableSourceItem);
  if (item.source === 'catalog' && !(item.videoKey || '').includes('_fonte_')) {
    return Boolean(workDisplayTitle(item));
  }
  return isRealSourceWork(enrichEpisodeItem(item));
}

function displayCopy(item: VideoItem): VideoItem {
  const title = workDisplayTitle(item);
  return {
    ...item,
    ...(title ? { title } : {}),
    rawTitle: item.rawTitle && !isCodeJunkTitle(item.rawTitle) ? item.rawTitle : undefined,
    folderName: item.folderName && !isCodeJunkTitle(item.folderName) ? item.folderName : undefined,
    posterSearchTitle: item.posterSearchTitle && !isCodeJunkTitle(item.posterSearchTitle)
      ? item.posterSearchTitle : title || undefined,
    seriesTitle: item.seriesTitle && !isCodeJunkTitle(item.seriesTitle)
      ? item.seriesTitle : (item.episodeNumber && title ? title : undefined),
    description: item.description && !isCodeJunkTitle(item.description) ? item.description : undefined,
  };
}

export interface WithoutTooShortOptions {
  // Fileiras da fonte/canal: card de catalogo cuja unica fonte conhecida
  // e curta tambem nao aparece ali.
  requireVisibleSource?: boolean;
  // Home/busca/listas: obra do catalogo com duracao conhecida menor que
  // 2 minutos tambem fica fora da exibicao.
  hideShortCatalog?: boolean;
  // Tela do canal: todos os vídeos reais do canal aparecem (mesmo nome
  // confuso, com lápis para editar), exceto os conhecidos com <10 min.
  channelAll?: boolean;
}

// Esconde sem apagar: serie com episodios curtos e longos mostra so os
// longos; serie so de episodios curtos some inteira da tela. A fonte e a
// associacao originais continuam guardadas fora desta copia de exibicao.
// Exatamente 120s aparece; duracao desconhecida (0) tambem aparece.
export function withoutTooShortVideos(
  items: VideoItem[],
  options: WithoutTooShortOptions = {}
): VideoItem[] {
  const out: VideoItem[] = [];
  for (const rawItem of items) {
    // Serie antiga salva/cacheada: temporada/episodio sao relidos do
    // nome do arquivo/legenda/pasta aqui, na exibicao e no play, sem
    // depender de a fonte ser buscada de novo.
    const item = enrichEpisodeItem(displayCopy(rawItem));
    const alternatives = item.alternatives?.filter((alt) => alternativeMatchesEpisode(item, alt) && !isKnownTooShortDuration(alt.duration, alt) && isRealSourceWork({ ...item, ...alt, title: item.title, rawTitle: item.rawTitle, seriesTitle: item.seriesTitle, folderName: item.folderName, seasonNumber: alt.seasonNumber ?? item.seasonNumber, episodeNumber: alt.episodeNumber ?? item.episodeNumber }));
    const visibleAlternative = alternatives?.[0];
    const linkedSource = item.linkedSource
      ? withoutTooShortVideos([item.linkedSource], { requireVisibleSource: true, channelAll: options.channelAll })[0]
      : undefined;
    const sourceOnlyCard = (item.videoKey || '').includes('_fonte_');
    const genuineCatalog = (item.source === 'catalog' || item.catalogOnly) && !sourceOnlyCard;
    // Card cujo nome salvo é código lixo e nenhum outro campo/fonte
    // guarda o nome real não aparece em Home/busca/fonte/detalhe/listas.
    const channelItem = Boolean(options.channelAll
      && (isTelegramChannelItem(item) || isTelegramChannelItem(linkedSource)
        || item.episodes?.some((episode) => isTelegramChannelItem(episode))));
    if (!channelItem && !workDisplayTitle(item) && !item.episodes?.length && !linkedSource) continue;
    // Purga de exibição: fonte que não é vídeo real de filme/série não
    // aparece em Home/busca/detalhe/listas, mesmo vinda de cache antigo.
    // Catálogo genuíno continua, só perde a fonte aleatória vinculada.
    if (!channelItem && !genuineCatalog && !item.episodes?.length && !isDisplayableSourceItem(item)) continue;
    const itemTooShort = isKnownTooShortDuration(item.duration, item);

    if (item.episodes?.length) {
      const episodes = withoutTooShortVideos(item.episodes, options);
      if (episodes.length) {
        const title = workDisplayTitle(item) || workDisplayTitle(episodes[0])
          || (linkedSource ? workDisplayTitle(linkedSource) : '')
          || (channelItem ? item.title || episodes[0].title || 'Vídeo' : '');
        if (!title) continue;
        out.push({
          ...item,
          title,
          episodes,
          alternatives,
          linkedSource,
          hasSource: Boolean(linkedSource || episodes.length || visibleAlternative),
        });
      } else if (genuineCatalog && !options.requireVisibleSource
        && !(options.hideShortCatalog && itemTooShort)) {
        // Obra da biblioteca continua; so a fonte curta fica oculta.
        out.push({ ...item, episodes: undefined, alternatives, linkedSource: undefined, hasSource: false, streamUrl: '' });
      }
      continue;
    }

    const hasVisibleSource = Boolean(
      linkedSource
      || visibleAlternative
      || (item.source !== 'catalog' && !itemTooShort)
      || (item.hasSource && item.streamUrl && !itemTooShort && !item.linkedSource)
    );
    if (options.requireVisibleSource && !hasVisibleSource) continue;

    if (itemTooShort && !visibleAlternative) {
      if (genuineCatalog && !options.hideShortCatalog) {
        out.push({ ...item, alternatives, linkedSource: undefined, hasSource: false, streamUrl: '' });
      }
      continue;
    }

    // Primaria curta com outra fonte longa/desconhecida da mesma obra:
    // mostra a obra ja apontando para a fonte que pode aparecer/tocar.
    const useAlternative = itemTooShort && visibleAlternative;
    out.push({
      ...item,
      title: workDisplayTitle(item) || (linkedSource ? workDisplayTitle(linkedSource) : '') || item.title || 'Vídeo',
      ...(useAlternative ? {
        ...(genuineCatalog ? {} : {
          videoKey: visibleAlternative.videoKey,
          source: visibleAlternative.source,
          channelId: visibleAlternative.channelId,
          channelName: visibleAlternative.channelName,
          channelPhotoUrl: visibleAlternative.channelPhotoUrl,
          telegramKind: visibleAlternative.telegramKind,
        }),
        streamUrl: visibleAlternative.streamUrl,
        duration: visibleAlternative.duration,
        sizeBytes: visibleAlternative.sizeBytes,
        audioType: visibleAlternative.audioType || item.audioType,
      } : {}),
      alternatives,
      linkedSource,
      // Fonte vinculada purgada (código/sem nome/curta) não deixa play
      // escondido no card do catálogo.
      ...(genuineCatalog && item.linkedSource && !linkedSource && !visibleAlternative
        ? { streamUrl: '' } : {}),
      hasSource: item.linkedSource || visibleAlternative
        ? Boolean(linkedSource || visibleAlternative)
        : item.hasSource,
    });
  }
  // Lista recebida: mesmo youtubeVideoId com títulos diferentes é um
  // vídeo só, em qualquer tela que monte a exibição por aqui.
  return dedupeByYouTubeVideoId(out);
}

// Nome/capa que a pessoa escolheu para a serie (conta + aparelho).
// A identidade da serie nao muda ao renomear: o override e pelo id original.
let seriesOverrides = new Map<string, SeriesOverride>();
const overrideMapKey = (id: string, channelId?: string) => `${channelId || ''}\u0000${id}`;
try {
  const raw = JSON.parse(localStorage.getItem('yucine-series-overrides') || '[]');
  if (Array.isArray(raw)) seriesOverrides = new Map(raw.filter((o) => o && o.id).map((o) => [overrideMapKey(String(o.id), o.channelId), o]));
} catch { /* sem overrides locais */ }

export function setSeriesOverrides(list: SeriesOverride[] | undefined): void {
  seriesOverrides = new Map((list || []).filter((o) => o && o.id).map((o) => [overrideMapKey(o.id, o.channelId), o]));
}

export function getSeriesOverride(id: string, channelId?: string): SeriesOverride | undefined {
  return (channelId ? seriesOverrides.get(overrideMapKey(id, channelId)) : undefined)
    || seriesOverrides.get(overrideMapKey(id));
}

export function getAllSeriesOverrides(): SeriesOverride[] {
  return [...seriesOverrides.values()];
}

// Episodio solto editado na mao: override pelo video, titulo completo
// ("Sereia temporada 1 episodio 1") diz serie/temporada/episodio e funde
// com a serie de mesmo nome que ja existe.
export function episodeOverrideId(videoKey: string): string {
  return `episode:${videoKey}`;
}

export function getEpisodeOverrideTitle(videoKey: string): string | undefined {
  return getSeriesOverride(episodeOverrideId(videoKey))?.title;
}

export function parseManualEpisodeTitle(title: string) {
  const parsed = parseEpisodeMetadata(title || '');
  if (!parsed.seriesTitle || !parsed.seriesKey || !parsed.episodeNumber) return null;
  return { ...parsed, seasonNumber: parsed.seasonNumber ?? 1 };
}

// "Sereia temporada 2" editado na mao: nome da serie e "Sereia", a
// temporada 2 e so a posicao dela dentro da serie fundida.
export function seriesBaseTitle(title: string): string {
  return cleanSeriesName(title || '').title || (title || '').trim();
}

export function seriesBaseKey(title: string): string {
  return normalizeSeriesKey(seriesBaseTitle(title));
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
  const manualOverride = getSeriesOverride(episodeOverrideId(item.videoKey), item.channelId);
  const manualTitle = manualOverride?.title && !isCodeJunkTitle(manualOverride.title) ? manualOverride.title : undefined;
  const manual = manualTitle ? parseManualEpisodeTitle(manualTitle) : null;
  const manualPoster = manualOverride?.posterUrl
    ? { posterUrl: manualOverride.posterUrl, posterIsCustom: true }
    : {};
  if (manual?.seriesTitle && manual.seriesKey) {
    return {
      ...item,
      ...manualPoster,
      titleIsCustom: true,
      title: manual.seriesTitle,
      seriesTitle: manual.seriesTitle,
      seriesKey: manual.seriesKey,
      seasonNumber: manual.seasonNumber,
      episodeNumber: manual.episodeNumber,
      episodeTitle: manual.episodeTitle || item.episodeTitle,
    };
  }
  if (manualOverride?.kind === 'movie') {
    // Botaozinho mudou para filme: sai da serie, vira filme solto (e pode
    // fundir com filme de mesmo nome). Nome editado continua mandando.
    return {
      ...item, ...manualPoster, kindOverride: 'movie' as const,
      ...(manualTitle ? { title: manualTitle, titleIsCustom: true } : {}),
      seriesTitle: undefined, seriesKey: undefined, seasonNumber: undefined,
      episodeNumber: undefined, episodeTitle: undefined, folderName: undefined,
      isNovelinha: false,
    };
  }
  if (manualOverride?.kind === 'series') {
    // Botaozinho mudou para serie: entra como episodio 1 da serie do nome
    // (renomear para o nome de outra serie funde com ela).
    const name = manualTitle ? seriesBaseTitle(manualTitle) : (item.seriesTitle || item.title);
    const parsedName = manualTitle ? parseManualEpisodeTitle(manualTitle) : null;
    return {
      ...item, ...manualPoster, kindOverride: 'series' as const, titleIsCustom: Boolean(manualTitle),
      title: name, seriesTitle: name,
      seriesKey: parsedName?.seriesKey || normalizeSeriesKey(name),
      seasonNumber: parsedName?.seasonNumber ?? item.seasonNumber ?? 1,
      episodeNumber: parsedName?.episodeNumber ?? item.episodeNumber ?? 1,
    };
  }
  if (manualTitle || manualOverride?.posterUrl) {
    // Filme editado na mao: nome e capa novos valem em todo lugar.
    return { ...item, ...manualPoster, ...(manualTitle ? { title: manualTitle, titleIsCustom: true } : {}) };
  }
  // Serie antiga (salva, cache, snapshot de servidor anterior): a
  // posicao e relida dos nomes que a fonte guardou. Marcador explicito
  // no nome do arquivo/legenda (S02E01, T2 EP1, Temporada 2 Episodio 1)
  // manda sobre temporada/episodio gravados errados; pasta de temporada
  // ("Show Temporada 2" com arquivo "EP1.mp4") manda sobre o T1 padrao.
  // Edicao manual acima continua mandando sobre tudo isto.
  const parsed = parseCleanMediaTitle(item.rawTitle || item.title, item.description || '');
  const explicitCandidates = [item.rawTitle, item.title, item.folderName, item.description]
    .filter((value): value is string => Boolean(value))
    .map((value) => parseExplicitEpisodeMetadata(value));
  const explicit = explicitCandidates.find((entry) => entry.episodeNumber !== undefined);
  const folderClean = item.folderName ? cleanSeriesName(item.folderName) : undefined;
  const folderSeason = folderClean?.seasonNumber;
  const episodeNumber = explicit?.episodeNumber ?? item.episodeNumber ?? parsed.episodeNumber;
  if (episodeNumber === undefined) {
    // Pasta de temporada sem episodio conhecido ainda identifica a serie
    // naquela temporada (episodio ganha numero ao agrupar).
    if (folderSeason !== undefined && folderClean?.title && isWorkTitle(folderClean.title)) {
      return {
        ...item,
        seriesTitle: folderClean.title,
        seriesKey: normalizeSeriesKey(folderClean.title),
        seasonNumber: folderSeason,
      };
    }
    return item;
  }
  const seasonNumber = (explicit?.seasonExplicit ? explicit.seasonNumber : undefined)
    ?? folderSeason
    ?? (parsed.seasonExplicit ? parsed.seasonNumber : undefined)
    ?? item.seasonNumber
    ?? parsed.seasonNumber
    ?? 1;
  const namedTitle = explicit?.seriesTitle
    || parsed.seriesTitle
    || (folderClean?.title && isWorkTitle(folderClean.title) ? folderClean.title : undefined)
    || (item.seriesTitle && item.seriesTitle !== item.channelName ? item.seriesTitle : undefined);
  const episodeTitle = explicit?.episodeTitle || parsed.episodeTitle || item.episodeTitle;
  if (namedTitle) {
    // Varias series no mesmo canal: o nome na legenda vincula cada uma.
    return {
      ...item,
      episodeNumber,
      seasonNumber,
      episodeTitle,
      seriesTitle: namedTitle,
      seriesKey: (explicit?.seriesTitle ? explicit.seriesKey : undefined)
        || parsed.seriesKey
        || (!item.seriesKey?.startsWith('canal_') ? item.seriesKey : undefined)
        || normalizeSeriesKey(namedTitle),
    };
  }
  // Só canal do Telegram (ou link Drive postado nele) empresta o nome
  // do canal como série. Drive pessoal/site: "S01E01.mkv" sem nome de
  // série não vira episódio da série "Google Drive" junto de tudo.
  if (!isTelegramChannelItem(item)) {
    return { ...item, episodeNumber, seasonNumber, episodeTitle, seriesTitle: undefined, seriesKey: undefined };
  }
  // Legenda so com episodio (13x1, 13x2): identidade e canal+temporada,
  // nunca o episodio. Chave antiga canal_<id> e normalizada para ca.
  return {
    ...item,
    episodeNumber,
    seasonNumber,
    episodeTitle,
    seriesTitle: item.channelName,
    seriesKey: channelSeriesKey(item.channelId),
  };
}

export function groupDuplicateVideos(items: VideoItem[], preserveTooShort = false, channelAll = false): VideoItem[] {
  const groups = new Map<string, VideoItem[]>();

  const expanded: VideoItem[] = [];
  const expand = (item: VideoItem) => {
    if (item.episodes?.length) item.episodes.forEach(expand);
    else if ((channelAll
        ? !isKnownTooShortDuration(item.duration, item)
          && (isDisplayableSourceItem(item) || isTelegramChannelItem(item))
        : (preserveTooShort || !isKnownTooShortDuration(item.duration, item))
          && isDisplayableSourceItem(item))) expanded.push(item);
  };
  items.forEach(expand);
  for (const rawItem of expanded) {
    const item = enrichEpisodeItem(rawItem);
    // Drive: cada arquivo e um video; titulo generico igual nao pode
    // agrupar arquivos diferentes num card so. Episodios distintos tambem.
    // Grupo renomeado para outra temporada ("Sereia temporada 2") nao e
    // copia do episodio de mesmo numero da temporada 1: nao colapsa aqui,
    // a fusao de series junta depois ja na temporada certa.
    const itemOverride = item.seriesKey ? overrideForSeriesKey(item.seriesKey, [item.channelId]) : undefined;
    const overrideHint = itemOverride?.title ? cleanSeriesName(itemOverride.title).seasonNumber : undefined;
    const overrideTag = itemOverride?.title
      ? `:ov:${seriesBaseKey(itemOverride.title)}${overrideHint ? `:t${overrideHint}` : ''}`
      : '';
    // Mesmo youtubeVideoId é o mesmo vídeo mesmo com títulos
    // diferentes: agrupa pelo id antes de qualquer título/arquivo.
    const youtubeId = youtubeVideoIdOf(item);
    // Drive com nome de obra de verdade funde com a mesma obra de outra
    // fonte (cópias viram alternativas, um card só). Só título
    // genérico/código fica isolado por arquivo, para arquivos
    // diferentes com o mesmo nome lixo não virarem um card só.
    const driveWorkTitle = item.source === 'drive'
      && (isWorkTitle(item.seriesTitle) || isWorkTitle(item.title) || isWorkTitle(item.rawTitle));
    const key = youtubeId
      ? `youtube:${youtubeId}`
      : item.source === 'drive' && !driveWorkTitle
        ? `drive:${item.videoKey}`
        : `${normalizeMediaKey(item.seriesTitle && item.episodeNumber !== undefined ? item.seriesTitle : (item.rawTitle || item.title), item.year)}${item.episodeNumber !== undefined ? `:s${item.seasonNumber ?? 1}e${item.episodeNumber}` : ''}${overrideTag}`;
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
      if (!isDisplayableSourceItem(v)) continue;
      const chKey = `${v.channelId}:${v.videoKey}`;
      // Mesmo vídeo do YouTube não vira duas fontes alternativas.
      const altYoutubeId = youtubeVideoIdOf(v);
      const ytKey = altYoutubeId ? `youtube:${altYoutubeId}` : '';
      if (seenChannels.has(chKey) || (ytKey && seenChannels.has(ytKey))) continue;
      seenChannels.add(chKey);
      if (ytKey) seenChannels.add(ytKey);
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
        audioType: v.audioType, mimeType: v.mimeType,
        seasonNumber: v.seasonNumber, episodeNumber: v.episodeNumber,
        youtubeVideoId: v.youtubeVideoId || altYoutubeId || undefined,
        youtubeUrl: v.youtubeUrl,
        officialEmbedUrl: v.officialEmbedUrl,
        officialSourceName: v.officialSourceName,
      });
    }

    const bestPoster = primary.posterUrl || sorted.find((s) => s.posterUrl)?.posterUrl || '';
    const bestDuration = primary.duration || sorted.find((s) => s.duration > 0)?.duration || 0;

    output.push({
      ...primary,
      posterUrl: bestPoster,
      duration: bestDuration,
      alternatives: preserveTooShort && !channelAll
        ? alternatives
        : alternatives.filter((alt) => !isKnownTooShortDuration(alt.duration, alt)),
    });
  }

  return groupSeriesVideos(output, preserveTooShort, channelAll);
}

export function episodeLabel(v: VideoItem): string {
  // Nome bruto da fonte nunca aparece: só "T1 EP1" limpo.
  if (v.episodeNumber !== undefined) return cleanEpisodeLabel(v.seasonNumber, v.episodeNumber);
  return v.title;
}

// Identidade da serie pelo nome limpo: pasta "Show Dublado Temporada 1" e
// "Show Temporada 2" sao a mesma serie, venham da pasta/canal que vierem.
export function canonicalSeriesTitle(item: VideoItem): string {
  const candidates = [
    item.folderName, item.seriesTitle, item.title, item.rawTitle,
    item.posterSearchTitle, (item.description || '').split('\n')[0],
  ];
  for (const candidate of candidates) {
    if (!candidate || isCodeJunkTitle(candidate)) continue;
    const clean = cleanSeriesName(candidate).title;
    if (clean && (item.titleIsCustom || clean === item.channelName || isWorkTitle(clean))) return clean;
  }
  return '';
}

export function canonicalSeriesKey(item: VideoItem): string {
  const enriched = enrichEpisodeItem(item);
  // Serie vinculada ao canal (legenda so com episodio): canal+temporada.
  if (enriched.seriesKey?.startsWith('canal_')) {
    return channelSeriesKey(enriched.channelId);
  }
  return normalizeSeriesKey(canonicalSeriesTitle(enriched));
}

function overrideForSeriesKey(key: string, channelIds: string[] = []): SeriesOverride | undefined {
  if (key.startsWith('episode:')) return undefined;
  const scoped = channelIds
    .map((channelId) => seriesOverrides.get(overrideMapKey(key, channelId)))
    .filter((o): o is SeriesOverride => Boolean(o))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
  if (scoped) return scoped;
  const direct = seriesOverrides.get(overrideMapKey(key));
  if (direct) return direct;
  // Override salvo com a chave antiga canal_<id> (sem temporada).
  if (key.startsWith('canal_')) {
    return [...seriesOverrides.values()]
      .filter((o) => o.id.replace(/_t\d+$/, '') === key && (!o.channelId || channelIds.includes(o.channelId)))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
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
    title: item.folderName && /^\d+$/.test((item.title || '').trim()) ? clean.title : item.title,
    seriesTitle: clean.title,
    seriesKey: normalizeSeriesKey(clean.title),
    folderName: item.folderName ? clean.title : item.folderName,
    year: item.year || clean.year,
    audioType: item.audioType || clean.audioType,
    seasonNumber: item.folderName ? (clean.seasonNumber ?? item.seasonNumber) : (item.seasonNumber ?? clean.seasonNumber),
  };
}

function sortEpisodes(items: VideoItem[]): VideoItem[] {
  return [...items].sort((a, b) => {
    const sa = a.seasonNumber ?? 1;
    const sb = b.seasonNumber ?? 1;
    if (sa !== sb) return sa - sb;
    const ea = a.episodeNumber ?? 0;
    const eb = b.episodeNumber ?? 0;
    if (ea !== eb) return ea - eb;
    return (a.date || 0) - (b.date || 0);
  });
}

// Mesmo episodio em pastas/canais diferentes vira um episodio so, com as
// outras copias como fontes alternativas no player.
function dedupeEpisodes(items: VideoItem[]): VideoItem[] {
  const byEpisode = new Map<string, VideoItem[]>();
  for (const item of items) {
    // Mesmo youtubeVideoId é o mesmo episódio/vídeo, título ou número
    // de episódio diferente não duplica.
    const youtubeId = youtubeVideoIdOf(item);
    const key = youtubeId
      ? `youtube:${youtubeId}`
      : `${item.seasonNumber ?? 1}x${item.episodeNumber ?? item.videoKey}`;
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
        if (!alternativeMatchesEpisode(primary, alt)) continue;
        const altYoutubeId = youtubeVideoIdOf(alt);
        const altYtKey = altYoutubeId ? `youtube:${altYoutubeId}` : '';
        if (seen.has(alt.videoKey) || (altYtKey && seen.has(altYtKey))) continue;
        seen.add(alt.videoKey);
        if (altYtKey) seen.add(altYtKey);
        alternatives.push(alt);
      }
      const vYoutubeId = youtubeVideoIdOf(v);
      const vYtKey = vYoutubeId ? `youtube:${vYoutubeId}` : '';
      if (!seen.has(v.videoKey) && !(vYtKey && seen.has(vYtKey))) {
        seen.add(v.videoKey);
        if (vYtKey) seen.add(vYtKey);
        alternatives.push({
          videoKey: v.videoKey, source: v.source, channelId: v.channelId,
          channelName: v.channelName, channelPhotoUrl: v.channelPhotoUrl,
          posterUrl: v.posterUrl || primary.posterUrl, streamUrl: v.streamUrl,
          duration: v.duration || primary.duration, sizeBytes: v.sizeBytes,
          telegramKind: v.telegramKind, audioType: v.audioType, mimeType: v.mimeType,
          seasonNumber: v.seasonNumber, episodeNumber: v.episodeNumber,
          youtubeVideoId: v.youtubeVideoId || vYoutubeId || undefined,
          youtubeUrl: v.youtubeUrl,
          officialEmbedUrl: v.officialEmbedUrl,
          officialSourceName: v.officialSourceName,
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
// nome limpo da serie. Canal inteiro de uma serie so (legenda so com
// temporada/episodio) tambem e um card so, com todas as temporadas dentro,
// sem limite. Tocar no card abre a lista de episodios ordenados.
export function groupSeriesVideos(items: VideoItem[], preserveTooShort = false, channelAll = false): VideoItem[] {
  interface SeriesGroup {
    key: string;
    year: string;
    index: number;
    items: VideoItem[];
    // Preenchidos na fusao: nome que a pessoa editou e temporada pedida nele.
    seasonHint?: number;
    merged?: boolean;
    mergedTitle?: string;
    mergedPoster?: string;
  }
  const groups: SeriesGroup[] = [];
  const placed: Array<{ index: number; item: VideoItem }> = [];

  const episodePairs = (group: SeriesGroup) => new Set(
    group.items.filter((i) => i.episodeNumber !== undefined).map((i) => `${i.seasonNumber ?? 1}x${i.episodeNumber}`)
  );

  const addCandidate = (rawItem: VideoItem, index: number) => {
    const item = normalizeSeriesItem(enrichEpisodeItem(rawItem));
    const title = canonicalSeriesTitle(item);
    const key = canonicalSeriesKey(item);
    if (!key || title.length < 2 || (item.episodeNumber === undefined && !item.folderName)) {
      placed.push({ index, item });
      return;
    }
    // Mesmo nome: ano diferente nao separa as temporadas (a ultima costuma
    // vir com outro ano na legenda). So separa se for remake de verdade:
    // anos diferentes E mesmos temporada/episodio dos dois lados.
    let group = groups.find((g) => {
      if (g.key !== key) return false;
      if (!g.year || !item.year || g.year === item.year) return true;
      if (item.episodeNumber === undefined) return true;
      return !episodePairs(g).has(`${item.seasonNumber ?? 1}x${item.episodeNumber}`);
    });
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
      else if ((channelAll
          ? !isKnownTooShortDuration(entry.duration, entry)
            && (isDisplayableSourceItem(enrichEpisodeItem(entry)) || isTelegramChannelItem(entry))
          : (preserveTooShort || !isKnownTooShortDuration(entry.duration, entry))
            && isDisplayableSourceItem(enrichEpisodeItem(entry)))) addCandidate(entry, index);
    };
    flatten(item);
  });

  // ---- Fusao de grupos que sao a mesma serie ----
  const groupOverride = (group: SeriesGroup) => overrideForSeriesKey(group.key, [...channelsOf(group)]);
  const effectiveTitle = (group: SeriesGroup) => {
    const overrideTitle = groupOverride(group)?.title?.trim();
    return overrideTitle && !isCodeJunkTitle(overrideTitle)
      ? overrideTitle : canonicalSeriesTitle(group.items[0]);
  };
  const seasonsOf = (group: SeriesGroup) =>
    new Set(group.items.map((i) => i.seasonNumber ?? 1));
  const channelsOf = (group: SeriesGroup) =>
    new Set(group.items.map((i) => i.channelId));
  const complementarySeasons = (a: SeriesGroup, b: SeriesGroup) => {
    const sa = seasonsOf(a);
    return [...seasonsOf(b)].every((season) => !sa.has(season));
  };

  const mergeInto = (target: SeriesGroup, source: SeriesGroup) => {
    const sourceOverride = groupOverride(source);
    // Nome/capa editados do lado que entra nao se perdem na fusao.
    if (sourceOverride?.title && !groupOverride(target)?.title) {
      target.mergedTitle = seriesBaseTitle(sourceOverride.title);
    }
    if (sourceOverride?.posterUrl && !groupOverride(target)?.posterUrl && !target.mergedPoster) {
      target.mergedPoster = sourceOverride.posterUrl;
    }
    if (source.mergedTitle && !target.mergedTitle) target.mergedTitle = source.mergedTitle;
    if (source.mergedPoster && !target.mergedPoster) target.mergedPoster = source.mergedPoster;
    if (sourceOverride?.title) {
      const clean = cleanSeriesName(sourceOverride.title);
      if (clean.seasonNumber) source.seasonHint = clean.seasonNumber;
    }
    // Temporada pedida no nome editado ("Sereia temporada 2"): se o grupo
    // inteiro e de uma temporada so, ela vira a temporada pedida.
    if (source.seasonHint && seasonsOf(source).size <= 1) {
      source.items = source.items.map((i) => ({ ...i, seasonNumber: source.seasonHint }));
    }
    target.items.push(...source.items);
    target.index = Math.min(target.index, source.index);
    if (!target.year && source.year) target.year = source.year;
    target.merged = true;
    groups.splice(groups.indexOf(source), 1);
  };

  // 1) Nome editado na mao funde: "Sereia" + "Sereia temporada 2" viram uma
  // serie so (temporada 1 e 2). Vale tambem canal renomeado para o nome de
  // uma serie que ja existe em outro canal/pasta.
  let mergedAny = true;
  while (mergedAny) {
    mergedAny = false;
    for (let i = 0; i < groups.length && !mergedAny; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        const a = groups[i];
        const b = groups[j];
        const aEdited = Boolean(groupOverride(a)?.title);
        const bEdited = Boolean(groupOverride(b)?.title);
        if (!aEdited && !bEdited) continue;
        const baseA = seriesBaseKey(effectiveTitle(a));
        const baseB = seriesBaseKey(effectiveTitle(b));
        if (!baseA || baseA !== baseB) continue;
        // Quem nao tem temporada no nome editado fica como base (temporada
        // dela continua); quem tem, entra na temporada pedida.
        const hintA = aEdited ? cleanSeriesName(effectiveTitle(a)).seasonNumber : undefined;
        const hintB = bEdited ? cleanSeriesName(effectiveTitle(b)).seasonNumber : undefined;
        const [target, source] = hintA && !hintB ? [b, a] : [a, b];
        source.seasonHint = target === a ? hintB : hintA;
        mergeInto(target, source);
        mergedAny = true;
        break;
      }
    }
  }

  // 2) Canal inteiro de uma serie so: temporadas com legenda so de
  // temporada/episodio (grupo do canal) e a temporada em que a legenda traz
  // o nome da serie sao a mesma serie, se o canal so tem essa serie nomeada.
  for (const channelGroup of [...groups]) {
    if (!channelGroup.key.startsWith('canal_')) continue;
    const channelIds = channelsOf(channelGroup);
    const named = groups.filter(
      (g) => g !== channelGroup && !g.key.startsWith('canal_') &&
        [...channelsOf(g)].some((id) => channelIds.has(id))
    );
    const channelEdited = groupOverride(channelGroup)?.title;
    if (named.length === 1 && (!channelEdited || seriesBaseKey(channelEdited) === seriesBaseKey(effectiveTitle(named[0])))) {
      mergeInto(named[0], channelGroup);
    }
  }

  // 3) Mesmo canal, nome comecando igual e temporadas que se completam
  // ("Sereia" T1-T4 + "Sereia: O Retorno" T5): uma serie so. Temporada
  // repetida dos dois lados nao funde (pode ser outra serie/spin-off).
  mergedAny = true;
  while (mergedAny) {
    mergedAny = false;
    for (let i = 0; i < groups.length && !mergedAny; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        const a = groups[i];
        const b = groups[j];
        if (a.key.startsWith('canal_') || b.key.startsWith('canal_')) continue;
        const wordsA = seriesBaseKey(effectiveTitle(a)).split('_').filter(Boolean);
        const wordsB = seriesBaseKey(effectiveTitle(b)).split('_').filter(Boolean);
        if (!wordsA.length || !wordsB.length || wordsA[0] !== wordsB[0]) continue;
        const [shorter, longer] = wordsA.length <= wordsB.length ? [wordsA, wordsB] : [wordsB, wordsA];
        if (!shorter.every((word, at) => longer[at] === word)) continue;
        const sharedChannel = [...channelsOf(a)].some((id) => channelsOf(b).has(id));
        if (!sharedChannel || !complementarySeasons(a, b)) continue;
        mergeInto(wordsA.length <= wordsB.length ? a : b, wordsA.length <= wordsB.length ? b : a);
        mergedAny = true;
        break;
      }
    }
  }

  for (const group of groups) {
    const ownOverride = groupOverride(group);
    if (ownOverride?.title) {
      const hint = cleanSeriesName(ownOverride.title).seasonNumber;
      if (hint && seasonsOf(group).size <= 1) {
        group.items = group.items.map((i) => ({ ...i, seasonNumber: hint }));
      }
    }
    // Episodio sem numero (pasta antiga) ganha numero pela ordem da temporada.
    const sorted = sortEpisodes(group.items);
    const nextBySeason = new Map<number, number>();
    for (const ep of sorted) {
      const season = ep.seasonNumber ?? 1;
      if (ep.episodeNumber !== undefined) {
        nextBySeason.set(season, Math.max(nextBySeason.get(season) || 0, ep.episodeNumber));
      }
    }
    const numbered = sorted.map((ep) => {
      if (ep.episodeNumber !== undefined) return ep;
      const season = ep.seasonNumber ?? 1;
      const next = (nextBySeason.get(season) || 0) + 1;
      nextBySeason.set(season, next);
      return { ...ep, seasonNumber: season, episodeNumber: next };
    });
    const episodes = dedupeEpisodes(numbered);
    // Episodio com temporada (13x1, Temporada 13 Ep 1) e serie mesmo se so
    // um episodio carregou nesta lista: nao sai como filme.
    // Nenhum episodio reconhecido fica solto como filme, mesmo se so um
    // carregou nesta lista (ingles S01E02/Season 1 Episode 2 inclusive).
    const explicitSeries = episodes.some((e) => e.episodeNumber !== undefined);
    // Um episodio so de 1h e tanto nao e serie: e filme (salva como
    // filme), a nao ser que a pessoa tenha mudado para serie na mao.
    const singleLongMovie = episodes.length === 1 && episodes[0].duration >= 60 * 60
      && episodes[0].kindOverride !== 'series'
      && groupOverride(group)?.kind !== 'series';
    if (singleLongMovie || (episodes.length < 2 && !explicitSeries)) {
      episodes.forEach((item) => placed.push({
        index: group.index,
        item: singleLongMovie
          ? { ...item, seriesTitle: undefined, seriesKey: undefined, seasonNumber: undefined, episodeNumber: undefined, episodeTitle: undefined, folderName: undefined, isNovelinha: false }
          : item,
      }));
      continue;
    }
    const first = episodes[0];
    const override = groupOverride(group);
    // Nome exibido nunca carrega "temporada N": isso e posicao, nao nome.
    let title = seriesBaseTitle(group.mergedTitle || effectiveTitle(group)) || canonicalSeriesTitle(first);
    if (!group.mergedTitle && !override?.title) title = officialPtTitle(title);
    const key = group.merged ? (seriesBaseKey(title) || group.key) : group.key;
    // Editar a serie ja fundida salva pelo nome fundido: vale nas proximas.
    const mergedOverride = key !== group.key ? overrideForSeriesKey(key, [...channelsOf(group)]) : undefined;
    if (mergedOverride?.title && !isCodeJunkTitle(mergedOverride.title)) title = seriesBaseTitle(mergedOverride.title) || title;
    const customPoster = override?.posterUrl || mergedOverride?.posterUrl || group.mergedPoster || '';
    // Capa: manual da pessoa manda; senao pesquisa o nome na internet e
    // cola o link da capa em tudo, sem distinguir nem analisar. Vale ate
    // para serie com nome do canal. Nao achou: silencio, fica a miniatura.
    const searchableTitle = title;
    const manualTitle = Boolean(override?.title || mergedOverride?.title || group.mergedTitle);
    const webPoster = searchableTitle && !customPoster
      ? getCachedSeriesPoster(searchableTitle, group.year || first.year)
      : '';
    // Pesquisa mesmo com capa manual: o nome bonito vem da mesma pesquisa
    // (a capa manual continua mandando e nao e trocada).
    if (searchableTitle && !manualTitle && (!webPoster || !getCachedWebName(searchableTitle, group.year || first.year, true).name)) {
      prefetchSeriesPoster(searchableTitle, group.year || first.year);
    }
    placed.push({
      index: group.index,
      item: {
        ...first,
        videoKey: `serie_${key.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
        title,
        rawTitle: title,
        seriesTitle: title,
        seriesKey: key,
        folderName: episodes.some((e) => e.folderName) ? title : first.folderName,
        year: group.year || first.year,
        audioType: first.audioType || episodes.find((e) => e.audioType)?.audioType,
        posterUrl: customPoster || webPoster || episodes.find((e) => e.posterUrl)?.posterUrl || first.posterUrl,
        posterIsCustom: Boolean(customPoster),
        titleIsCustom: manualTitle,
        posterSearchTitle: searchableTitle || undefined,
        duration: 0,
        // Card da série não é o vídeo do primeiro episódio.
        youtubeVideoId: undefined,
        youtubeUrl: undefined,
        episodeNumber: undefined,
        seasonNumber: undefined,
        // Episodio nao tem capa automatica propria: todos mostram a
        // mesma capa normal da serie (manual, do catalogo ou a primeira
        // capa normal da fonte), nunca uma capa diferente por episodio.
        episodes: episodes.map((e) => ({
          ...e,
          seriesKey: key,
          seriesTitle: title,
          posterSearchTitle: title,
          posterUrl: customPoster || webPoster || episodes.find((ep) => ep.posterUrl)?.posterUrl || first.posterUrl || e.posterUrl,
          posterIsCustom: Boolean(customPoster),
        })),
      },
    });
  }

  return dedupeByYouTubeVideoId(
    placed.sort((a, b) => a.index - b.index).map((p) => applyAutoArt(p.item))
  );
}

// Nome automatico bonito + capa automatica, sem tocar no que a pessoa
// editou na mao: nome exibido vira o nome certinho achado na pesquisa da
// capa (so o nome, ano separado embaixo); sem nome achado ainda, o nome
// ja nasce limpo, sem arroba, hashtag, qualidade nem excesso.
export function applyAutoArt(rawItem: VideoItem): VideoItem {
  const item = asSingleLongMovie(rawItem);
  // Item do catalogo ja nasce com capa e nome certos.
  if (item.source === 'catalog') return item;
  const isSeries = item.kindOverride
    ? item.kindOverride === 'series'
    : Boolean(item.episodes?.length || item.episodeNumber !== undefined || item.seriesKey);
  const searchTitle = workDisplayTitle(item)
    || [item.posterSearchTitle, item.seriesTitle, item.title].find((candidate) => candidate && !isCodeJunkTitle(candidate)) || '';
  if (!searchTitle) return item;
  const cached = item.posterIsCustom ? '' : getCachedWebPoster(searchTitle, item.year, isSeries);
  const webName = item.titleIsCustom ? { name: '', year: '' } : getCachedWebName(searchTitle, item.year, isSeries);
  if (!item.titleIsCustom && (!cached && !item.posterIsCustom || !webName.name)) {
    prefetchWebPoster(searchTitle, item.year, isSeries);
  }
  const pretty = item.titleIsCustom && !isCodeJunkTitle(item.title)
    ? { title: item.title, year: item.year }
    : prettyNameFor(searchTitle, item.title, item.year, webName);
  const displayTitle = item.titleIsCustom && !isCodeJunkTitle(pretty.title) ? pretty.title : officialPtTitle(pretty.title);
  return {
    ...item,
    title: displayTitle,
    year: pretty.year,
    ...(isSeries ? { seriesTitle: displayTitle } : {}),
    posterSearchTitle: searchTitle,
    posterUrl: cached || item.posterUrl,
    // Mesmo nome bonito e a mesma capa normal da serie em todos os
    // episodios: nada de capa automatica diferente por episodio.
    episodes: item.episodes?.length
      ? item.episodes.map((e) => ({
          ...e,
          ...(item.titleIsCustom ? {} : { seriesTitle: displayTitle }),
          posterUrl: cached || item.posterUrl || e.posterUrl,
          posterIsCustom: Boolean(item.posterIsCustom),
          posterSearchTitle: searchTitle,
        }))
      : item.episodes,
  };
}

const NAME_STOPWORDS = new Set(['a', 'o', 'e', 'de', 'da', 'do', 'das', 'dos', 'em', 'no', 'na', 'um', 'uma', 'the', 'of', 'and', 'in', 'on', 'to', 'filme', 'serie', 'série']);
function nameWords(text: string): string[] {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !NAME_STOPWORDS.has(w));
}

// Nome achado so entra se for a mesma obra (palavra em comum com o nome
// pesquisado); nome de outra obra nao troca o nome da pessoa. Sem nome
// achado, fica o nome limpo da legenda, so nome e ano.
function prettyNameFor(
  searchTitle: string,
  currentTitle: string,
  currentYear: string,
  webName: { name: string; year: string }
): { title: string; year: string } {
  const local = prettyMediaTitle(searchTitle) || prettyMediaTitle(currentTitle)
    || (isCodeJunkTitle(currentTitle) ? searchTitle : currentTitle);
  const official = webName.name ? prettyMediaTitle(webName.name) : '';
  if (official.length >= 2) {
    const searched = new Set(nameWords(searchTitle));
    const sameWork = nameWords(official).some((w) => searched.has(w));
    if (sameWork) return { title: official, year: webName.year || currentYear };
  }
  return { title: local, year: currentYear };
}
