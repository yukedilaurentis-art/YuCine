// Vinculo entre a biblioteca (catalogo de filmes e series) e a fonte da
// pessoa (Telegram/Drive): cada coisa do Telegram e reconhecida e entra
// dentro do filme/serie certo da biblioteca, sem duplicar o card. A fonte
// so serve para assistir dentro dele.
//
// O reconhecimento usa tudo que identifica a obra: nome original da
// legenda/pasta, nome editado na mao (pessoal ou global de outro usuario),
// capa editada, ano e filme/serie. Canal sem nome na legenda ("13x1",
// "13x2") entra pelo nome que a pessoa editou: renomeou para "Sereia", o
// card do Telegram vincula na serie Sereia da biblioteca e vira a fonte
// dela. Editar nome/capa no card da biblioteca tambem vincula, porque o
// nome original continua guardado para casar com a fonte.
import { cleanSeriesName, parseCleanMediaTitle, parseEpisodeMetadata } from '../../shared/titleParser';
import type { MediaKind, SeriesOverride, VideoItem } from '../../shared/types';
import { cleanPtOverview, looksPortuguese, officialPtTitle, registerPtTitleAlias, titleAliases } from '../../shared/ptTitles';
import { alternativeMatchesEpisode, asSingleLongMovie, enrichEpisodeItem, getAllSeriesOverrides, isDisplayableSourceItem, isSingleLongMovie, normalizeMediaKey, parseManualEpisodeTitle, seriesBaseTitle } from './dedupe';
import { isCodeJunkTitle, isKnownTooShortSource, isWorkTitle } from '../../shared/workFilter';
import { cleanWorkTitle } from '../../shared/titleParser';

export function mediaKindOf(item: VideoItem): MediaKind {
  if (item.kindOverride) return item.kindOverride;
  // Um vídeo só de 1h e tanto é filme, mesmo vindo de pasta/episódio.
  if (item.source !== 'catalog' && isSingleLongMovie(item)) return 'movie';
  if (item.catalogKind) return item.catalogKind;
  if (item.episodes?.length || item.episodeNumber !== undefined || item.seriesKey || item.isNovelinha) return 'series';
  return 'movie';
}

// YouTube só vive dentro da fonte oficial em Fontes. Item de YouTube
// (ou card cuja fonte vinculada/episódios são YouTube) nunca entra
// como fonte do catálogo normal, da Home ou da busca geral; ele só é
// mantido quando a pessoa abre o card explicitamente dentro da fonte.
export function isYouTubeSourceItem(item: VideoItem | null | undefined): boolean {
  if (!item) return false;
  if (item.source === 'youtube' || item.youtubeVideoId) return true;
  if (item.linkedSource && isYouTubeSourceItem(item.linkedSource)) return true;
  const episodes = item.episodes || [];
  return episodes.length > 0 && episodes.every((episode) => isYouTubeSourceItem(episode));
}

export function withoutYouTubeSourceItems(items: VideoItem[]): VideoItem[] {
  return (items || []).filter((item) => !isYouTubeSourceItem(item));
}

// Identidade de um vídeo de fonte oficial: ID do YouTube ou embed,
// nunca o título (o mesmo vídeo volta com nomes diferentes).
export function sourceVideoIdentity(item: VideoItem): string {
  return item.youtubeVideoId
    || (item.officialEmbedUrl ? item.officialEmbedUrl.split('?')[0] : '')
    || item.videoKey;
}

function baseTitleOf(item: VideoItem): string {
  const candidates = item.source === 'catalog'
    ? [item.posterSearchTitle, item.title, item.rawTitle]
    : [
        item.seriesTitle && item.seriesTitle !== item.channelName ? item.seriesTitle : '',
        item.title, item.folderName, item.rawTitle, item.posterSearchTitle,
        (item.description || '').split('\n')[0] || '', item.seriesTitle,
      ];
  return candidates.find((candidate) => candidate && !isCodeJunkTitle(candidate)
    && (item.titleIsCustom || item.source === 'catalog' || isWorkTitle(cleanWorkTitle(candidate)))) || '';
}

function hasSpecificSourceIdentity(item: VideoItem, overrides: SeriesOverride[]): boolean {
  if (isDisplayableSourceItem(item)) return true;
  if (isKnownTooShortSource(item)) return false;
  return overridesFor(item, overrides).some((override) =>
    Boolean(override.title && !isCodeJunkTitle(override.title) && isWorkTitle(cleanWorkTitle(override.title))));
}

export function canonicalCatalogKey(item: VideoItem): string {
  if (item.catalogKey) return item.catalogKey;
  const kind = mediaKindOf(item);
  const title = seriesBaseTitle(baseTitleOf(item)) || baseTitleOf(item);
  return `catalog_${kind}_${normalizeMediaKey(title, item.year || '')}`.slice(0, 120);
}

const GENERIC_ALIASES = new Set([
  'video', 'filme', 'filmes', 'serie', 'series', 'temporada', 'episodio',
  'canal', 'dublado', 'legendado', 'completo', 'completa', 'assistir', 'qualidade', 'hd', 'fullhd', '4k', '720p', '1080p', 'online', 'gratis', 'filme', 'serie', 'temporada', 'episodio',
  'download', 'novelinha', 'dorama', 'anime', 'catalogo', 'hd', 'full_hd',
]);
const ARTICLE_WORDS = new Set(['o', 'a', 'os', 'as', 'um', 'uma', 'the']);
const TOKEN_STOPWORDS = new Set([
  ...ARTICLE_WORDS, 'de', 'da', 'do', 'das', 'dos', 'em', 'no', 'na', 'e',
  'the', 'of', 'and', 'in', 'on', 'to', 'filme', 'serie', 'temporada',
  'episodio', 'dublado', 'legendado', 'completo', 'completa',
]);

const aliasKeyCache = new Map<string, string>();
function aliasKey(raw: string): string {
  const text = (raw || '').trim();
  if (!text) return '';
  const cached = aliasKeyCache.get(text);
  if (cached !== undefined) return cached;
  const manual = parseManualEpisodeTitle(text);
  // Explícito só: "Filme Parte 2"/"Esqueceram de Mim 2" é continuação,
  // não episódio da obra base; o alias guarda o número/parte.
  const parsed = parseEpisodeMetadata(text, true);
  const candidate = manual?.seriesTitle
    || parsed.seriesTitle
    || cleanSeriesName(text).title
    || parseCleanMediaTitle(text).cleanTitle
    || text;
  const key = normalizeMediaKey(candidate, '');
  const words = key.split('_').filter(Boolean);
  while (words.length > 1 && ARTICLE_WORDS.has(words[0])) words.shift();
  const clean = words.join('_');
  const result = clean.length < 2 || GENERIC_ALIASES.has(clean) ? '' : clean;
  if (aliasKeyCache.size > 6000) aliasKeyCache.clear();
  aliasKeyCache.set(text, result);
  return result;
}

function aliasVariants(raw: string): string[] {
  // Só o título inteiro. Pedaço antes dos dois-pontos ("Harry Potter" de
  // "Harry Potter e a Pedra Filosofal") casava com qualquer filme da
  // franquia e trazia fonte aleatória para o card errado.
  const full = aliasKey(raw);
  return full ? [full] : [];
}

function posterKey(url?: string): string {
  const value = (url || '').trim();
  if (!value) return '';
  if (value.startsWith('data:image/')) return value;
  return value.split('?')[0].replace(/\/+$/, '').toLowerCase();
}

interface Prepared {
  item: VideoItem;
  kind: MediaKind;
  aliases: Set<string>;
  customAliases: Set<string>;
  channelAliases: Set<string>;
  years: Set<string>;
  posters: Set<string>;
  customPosters: Set<string>;
  catalogKey: string;
}

function overridesFor(item: VideoItem, overrides: SeriesOverride[]): SeriesOverride[] {
  const episodeKeys = new Set([
    item.videoKey,
    ...(item.episodes || []).map((episode) => episode.videoKey),
    ...(item.linkedSource ? [item.linkedSource.videoKey, ...(item.linkedSource.episodes || []).map((e) => e.videoKey)] : []),
  ]);
  const channels = new Set([
    item.channelId,
    ...(item.episodes || []).map((episode) => episode.channelId),
    ...(item.linkedSource ? [item.linkedSource.channelId, ...(item.linkedSource.episodes || []).map((e) => e.channelId)] : []),
  ].filter(Boolean));
  return overrides.filter((override) => {
    if (item.source === 'catalog') {
      return override.channelId === 'catalogo'
        && (override.id === `episode:${item.videoKey}` || override.id === `episode:${canonicalCatalogKey(item)}`);
    }
    const identityMatches = Boolean(
      (item.seriesKey && override.id === item.seriesKey)
      || [...episodeKeys].some((key) => override.id === `episode:${key}`)
      || (item.seriesKey?.startsWith('canal_') && override.id.replace(/_t\d+$/, '') === item.seriesKey)
    );
    if (!identityMatches) return false;
    return !override.channelId || channels.has(override.channelId);
  });
}

const prepareCache = new WeakMap<VideoItem, WeakMap<SeriesOverride[], Prepared>>();
function prepare(item: VideoItem, overrides: SeriesOverride[]): Prepared {
  const byOverrides = prepareCache.get(item);
  const cached = byOverrides?.get(overrides);
  if (cached) return cached;
  const prepared = prepareUncached(item, overrides);
  if (byOverrides) byOverrides.set(overrides, prepared);
  else prepareCache.set(item, new WeakMap([[overrides, prepared]]));
  return prepared;
}

function prepareUncached(item: VideoItem, overrides: SeriesOverride[]): Prepared {
  const aliases = new Set<string>();
  const customAliases = new Set<string>();
  const channelAliases = new Set<string>();
  const years = new Set<string>();
  const posters = new Set<string>();
  const customPosters = new Set<string>();
  const itemOverrides = overridesFor(item, overrides);
  const kind = itemOverrides.find((override) => override.kind)?.kind || mediaKindOf(item);

  const addAlias = (raw?: string, custom = false, channel = false) => {
    if (!raw || isCodeJunkTitle(raw)) return;
    const year = parseCleanMediaTitle(raw).year || cleanSeriesName(raw).year;
    if (year) years.add(year);
    for (const alias of titleAliases(raw)) {
      for (const key of aliasVariants(alias)) {
        aliases.add(key);
        if (custom) customAliases.add(key);
        if (channel) channelAliases.add(key);
      }
    }
  };
  const addPoster = (url?: string, custom = false) => {
    const key = posterKey(url);
    if (!key) return;
    posters.add(key);
    if (custom) customPosters.add(key);
  };

  addAlias(item.title, Boolean(item.titleIsCustom));
  addAlias(item.seriesTitle, Boolean(item.titleIsCustom));
  addAlias(item.posterSearchTitle, Boolean(item.titleIsCustom && item.source !== 'catalog'));
  addAlias(item.rawTitle);
  addAlias(item.folderName);
  if (item.description) {
    const firstLine = item.description.split('\n')[0]?.trim() || '';
    if (firstLine.length >= 2 && firstLine.length <= 90) addAlias(firstLine);
  }
  // Canal de uma serie so sem nome na legenda: o nome do canal e o unico
  // nome que existe ate a pessoa editar. Vale como pista fraca; nome
  // editado (acima, custom) e que manda no vinculo.
  if (item.channelName && (item.seriesTitle === item.channelName || item.title === item.channelName)) {
    addAlias(item.channelName, false, true);
  }
  for (const episode of item.episodes || []) {
    addAlias(episode.seriesTitle, Boolean(item.titleIsCustom));
    addAlias(episode.rawTitle);
    addAlias(episode.folderName);
    if (episode.year) years.add(episode.year);
  }
  if (item.year) years.add(item.year);
  addPoster(item.posterUrl, Boolean(item.posterIsCustom));
  for (const override of itemOverrides) {
    addAlias(override.title, true);
    addPoster(override.posterUrl, true);
  }

  return {
    item,
    kind,
    aliases,
    customAliases,
    channelAliases,
    years,
    posters,
    customPosters,
    catalogKey: canonicalCatalogKey(item),
  };
}

function tokenSet(alias: string): Set<string> {
  return new Set(alias.split('_').filter((word) => (word.length >= 2 || /^\d$/.test(word)) && !TOKEN_STOPWORDS.has(word)));
}

// Continuação: alias que é o outro + número/romano/parte N. "Esqueceram
// de Mim 2" e "Filme Parte 2" nunca vinculam no card base.
function isSequelAlias(longer: string, shorter: string): boolean {
  if (!longer.startsWith(`${shorter}_`)) return false;
  const rest = longer.slice(shorter.length + 1).split('_').filter(Boolean);
  if (rest.length === 1) return /^\d+$/.test(rest[0]) || /^[ivxlcdm]+$/.test(rest[0]);
  if (rest.length === 2) {
    return ['parte', 'part', 'capitulo', 'chapter', 'volume', 'vol'].includes(rest[0])
      && (/^\d+$/.test(rest[1]) || /^[ivxlcdm]+$/.test(rest[1]));
  }
  return false;
}

function scorePair(catalog: Prepared, source: Prepared): number {
  const catalogItem = catalog.item;
  const sourceItem = source.item;
  const sourceKeys = new Set([
    sourceItem.videoKey,
    ...(sourceItem.episodes || []).map((episode) => episode.videoKey),
  ]);
  const catalogSourceKeys = new Set([
    catalogItem.linkedSource?.videoKey || '',
    ...(catalogItem.linkedSource?.episodes || []).map((episode) => episode.videoKey),
    ...(catalogItem.episodes || []).map((episode) => episode.videoKey),
  ].filter(Boolean));
  if ([...sourceKeys].some((key) => catalogSourceKeys.has(key))) return 1000;
  if (sourceItem.catalogKey && sourceItem.catalogKey === catalog.catalogKey) return 1000;
  if (catalogItem.catalogKey && catalogItem.catalogKey === source.catalogKey) return 1000;

  const exact = [...catalog.aliases].filter((alias) => source.aliases.has(alias));
  const customExact = exact.some((alias) => catalog.customAliases.has(alias) || source.customAliases.has(alias));
  const channelOnlyExact = exact.length > 0
    && exact.every((alias) => source.channelAliases.has(alias) && !source.customAliases.has(alias));
  const posterExact = [...catalog.posters].some((poster) => source.posters.has(poster));
  const customPosterExact = [...catalog.customPosters].some((poster) => source.posters.has(poster))
    || [...source.customPosters].some((poster) => catalog.posters.has(poster));

  // Título principal de um é continuação do outro: não vincula, mesmo
  // se algum alias secundário (pasta/raw) casar com a base. Nome/capa
  // editados pela pessoa continuam podendo identificar a obra.
  const catalogPrimary = aliasKey(baseTitleOf(catalogItem));
  const sourcePrimary = aliasKey(baseTitleOf(sourceItem));
  const sequelMismatch = Boolean(catalogPrimary && sourcePrimary
    && catalogPrimary !== sourcePrimary
    && (isSequelAlias(sourcePrimary, catalogPrimary)
      || isSequelAlias(catalogPrimary, sourcePrimary)));
  if (sequelMismatch && !customExact && !customPosterExact) return 0;

  let score = 0;
  if (exact.length) score = Math.max(score, channelOnlyExact ? 78 : 100);
  if (customExact) score += 45;
  if (posterExact) score += customPosterExact ? 85 : 45;

  if (!exact.length) {
    for (const catalogAlias of catalog.aliases) {
      for (const sourceAlias of source.aliases) {
        const [shorter, longer] = catalogAlias.length <= sourceAlias.length
          ? [catalogAlias, sourceAlias]
          : [sourceAlias, catalogAlias];
        // Prefixo só casa quando o resto é genérico (temporada, parte,
        // número). "Harry Potter" não casa com "Harry Potter e a Câmara
        // Secreta": resto com palavra de verdade é outra obra.
        const remainder = longer.startsWith(`${shorter}_`)
          ? longer.slice(shorter.length + 1).split('_').filter(Boolean)
          : [];
        // Resto genérico só de temporada/episódio de série. Parte/
        // capítulo/volume + número e número pelado são continuação:
        // "Filme Parte 2" não casa com "Filme".
        const seasonRemainder = remainder.length > 0
          && catalog.kind === 'series' && source.kind === 'series'
          && remainder.every((word) =>
            TOKEN_STOPWORDS.has(word)
            || ['temporada', 'episodio', 'season', 'episode'].includes(word)
            || (remainder.length > 1 && /^\d+$/.test(word)));
        const genericRemainder = seasonRemainder
          || (remainder.length > 0 && remainder.every((word) => TOKEN_STOPWORDS.has(word)));
        if (genericRemainder && (shorter.split('_').length >= 2 || shorter.length >= 6)) {
          score = Math.max(score, 74);
        }
        if (isSequelAlias(catalogAlias, sourceAlias)
          || isSequelAlias(sourceAlias, catalogAlias)) continue;
        const a = tokenSet(catalogAlias);
        const b = tokenSet(sourceAlias);
        if (a.size >= 2 && b.size >= 2) {
          const common = [...a].filter((word) => b.has(word)).length;
          const jaccard = common / new Set([...a, ...b]).size;
          if (common >= 3 && jaccard >= 0.85) score = Math.max(score, 68 + Math.round(jaccard * 18));
        }
      }
    }
  }

  if (score <= 0) return 0;
  // Nome idêntico vincula mesmo com tipo/ano divergentes no metadado:
  // catálogo diz série e a fonte é um filme longo só (ou o contrário),
  // ano da legenda é o da temporada/upload e não o da estreia. Era isso
  // que deixava fonte Telegram/Drive com o mesmo nome fora do card.
  // A divergência só penaliza: se outra cópia casa ano e tipo certos,
  // ela ganha a fonte na competição (remake certo vence). Nome só do
  // canal continua fraco e não passa por cima de tipo/ano.
  const exactName = exact.length > 0 && !channelOnlyExact;
  const exactPrimary = Boolean(catalogPrimary && catalogPrimary === sourcePrimary && !channelOnlyExact);
  const kindMismatch = catalog.kind !== source.kind;
  if (kindMismatch && !customExact && !customPosterExact && !exactName) return 0;
  if (kindMismatch) score -= 18;

  const bothYears = catalog.years.size > 0 && source.years.size > 0;
  const sameYear = [...catalog.years].some((year) => source.years.has(year));
  if (bothYears && sameYear) score += 18;
  else if (bothYears && !sameYear) {
    // Ano próximo (estreia/temporada/upload) ou série com temporada de
    // outro ano: nome idêntico vincula. Ano muito distante de filme é
    // remake de mesmo nome e continua fora.
    const yearDiff = Math.min(...[...catalog.years].flatMap((catalogYear) =>
      [...source.years].map((sourceYear) => Math.abs(Number(catalogYear) - Number(sourceYear)))));
    const exactYearOk = exactName
      && (yearDiff <= 2 || catalog.kind === 'series' || source.kind === 'series');
    if (!customExact && !customPosterExact && !exactYearOk) return 0;
    score -= customExact || customPosterExact ? 4 : exactPrimary ? 12 : 20;
  } else {
    score += 4;
  }
  if (catalog.kind === 'series' && source.kind === 'series' && sourceItem.episodes?.length) score += 8;
  // Cópia com título brasileiro vence a cópia em inglês como card da
  // obra: o nome exibido nasce em português em qualquer tela.
  if (catalogItem.titleLanguage === 'pt') score += 6;
  return score;
}

interface Assignment {
  byCatalog: Map<number, number[]>;
  bySource: Map<number, number>;
}

function assignSources(catalogs: VideoItem[], sources: VideoItem[], overrides: SeriesOverride[]): Assignment {
  const preparedCatalogs = catalogs.map((item) => prepare(item, overrides));
  const preparedSources = sources.map((item) => prepare(item, overrides));
  const sourceIndex = new Map<string, Set<number>>();
  const addIndex = (key: string, index: number) => {
    if (!key) return;
    const set = sourceIndex.get(key) || new Set<number>();
    set.add(index);
    sourceIndex.set(key, set);
  };
  preparedSources.forEach((prepared, index) => {
    prepared.aliases.forEach((alias) => {
      addIndex(`alias:${alias}`, index);
      tokenSet(alias).forEach((token) => addIndex(`token:${token}`, index));
    });
    prepared.posters.forEach((poster) => addIndex(`poster:${poster}`, index));
    addIndex(`catalog:${prepared.catalogKey}`, index);
    if (prepared.item.catalogKey) addIndex(`catalog:${prepared.item.catalogKey}`, index);
    addIndex(`video:${prepared.item.videoKey}`, index);
    (prepared.item.episodes || []).forEach((episode) => addIndex(`video:${episode.videoKey}`, index));
  });

  const scores = new Map<string, number>();
  preparedCatalogs.forEach((catalog, catalogIndex) => {
    const candidates = new Set<number>();
    catalog.aliases.forEach((alias) => {
      sourceIndex.get(`alias:${alias}`)?.forEach((index) => candidates.add(index));
    });
    // Token comum ("filme", "numero", "amor") ligava cada card a centenas
    // de fontes. Fuzzy só por token raro e só sem casamento exato.
    if (!candidates.size) {
      const rareLimit = Math.max(8, Math.floor(preparedSources.length * 0.02));
      const tokenPostings: Array<Set<number>> = [];
      catalog.aliases.forEach((alias) => {
        tokenSet(alias).forEach((token) => {
          const posting = sourceIndex.get(`token:${token}`);
          if (posting && posting.size <= rareLimit) tokenPostings.push(posting);
        });
      });
      tokenPostings.sort((a, b) => a.size - b.size);
      for (const posting of tokenPostings) {
        posting.forEach((index) => candidates.add(index));
        if (candidates.size >= 80) break;
      }
    }
    catalog.posters.forEach((poster) => sourceIndex.get(`poster:${poster}`)?.forEach((index) => candidates.add(index)));
    sourceIndex.get(`catalog:${catalog.catalogKey}`)?.forEach((index) => candidates.add(index));
    (catalog.item.episodes || []).forEach((episode) =>
      sourceIndex.get(`video:${episode.videoKey}`)?.forEach((index) => candidates.add(index)));
    if (catalog.item.linkedSource) {
      sourceIndex.get(`video:${catalog.item.linkedSource.videoKey}`)?.forEach((index) => candidates.add(index));
    }
    for (const sourceIndexAt of candidates) {
      const score = scorePair(catalog, preparedSources[sourceIndexAt]);
      if (score >= 70) scores.set(`${catalogIndex}:${sourceIndexAt}`, score);
    }
  });

  // Cada fonte entra numa obra so: a de maior pontuacao. A mesma obra pode
  // receber varias fontes (canais diferentes) e elas se juntam no card.
  const bySource = new Map<number, number>();
  const bestBySource = new Map<number, number>();
  for (const [pair, score] of scores) {
    const [catalogIndex, sourceIndexAt] = pair.split(':').map(Number);
    if (score > (bestBySource.get(sourceIndexAt) || 0)) {
      bestBySource.set(sourceIndexAt, score);
      bySource.set(sourceIndexAt, catalogIndex);
    }
  }
  // A mesma obra chega em cópias (Apple BR em português, TVmaze em
  // inglês, Wikidata, gênero...). A fonte entra em TODAS as cópias da
  // obra vencedora, não só na cópia que ganhou a competição: era isso
  // que deixava o card principal/resto sem fonte mesmo com nome
  // idêntico, enquanto outra cópia escondida ficava com ela. Cópia de
  // outro ano que não casa com o ano da fonte (remake) fica fora.
  const externalIdOf = (item: VideoItem): string => {
    const match = (item.videoKey || '')
      .match(/^catalog_(movie|series)_(apple|itunes|tmdb|wikidata|tvmaze|anilist)_([A-Za-z0-9]+)$/);
    return match ? `${match[1]}:${match[2]}:${match[3]}` : '';
  };
  const duplicateOfWinner = (winner: Prepared, candidate: Prepared): boolean => {
    // Mesmo ID estável (Apple BR PT x Apple US EN) é a mesma obra mesmo
    // sem palavra em comum entre os títulos.
    const sameExternalId = Boolean(externalIdOf(winner.item))
      && externalIdOf(winner.item) === externalIdOf(candidate.item);
    const sharedAlias = [...candidate.aliases].some((alias) => winner.aliases.has(alias));
    if (!sharedAlias && !sameExternalId) return false;
    const winnerPrimary = aliasKey(baseTitleOf(winner.item));
    const candidatePrimary = aliasKey(baseTitleOf(candidate.item));
    const samePrimary = Boolean(winnerPrimary && winnerPrimary === candidatePrimary);
    if (candidate.kind !== winner.kind && !samePrimary) return false;
    const yearCompatible = (a: Set<string>, b: Set<string>) =>
      !a.size || !b.size || [...a].some((year) => b.has(year));
    // Cópia do mesmo ano da vencedora (ou sem ano) é a mesma obra;
    // cópia de outro ano é remake e só ganha fonte própria.
    return yearCompatible(candidate.years, winner.years);
  };
  const byCatalog = new Map<number, number[]>();
  const addToCatalog = (catalogIndex: number, sourceIndexAt: number) => {
    const list = byCatalog.get(catalogIndex) || [];
    if (!list.includes(sourceIndexAt)) list.push(sourceIndexAt);
    byCatalog.set(catalogIndex, list);
  };
  // Índice de cópias por alias/ID externo: cópia PT que não casou com a
  // fonte EN pelo nome ainda recebe a fonte por ser a mesma obra da
  // cópia vencedora, sem varrer o catálogo inteiro por fonte.
  const catalogIndexByAlias = new Map<string, Set<number>>();
  preparedCatalogs.forEach((prepared, index) => {
    const keys = [...prepared.aliases].map((alias) => `alias:${alias}`);
    const externalId = externalIdOf(prepared.item);
    if (externalId) keys.push(`external:${externalId}`);
    for (const key of keys) {
      const set = catalogIndexByAlias.get(key) || new Set<number>();
      set.add(index);
      catalogIndexByAlias.set(key, set);
    }
  });
  for (const [sourceIndexAt, catalogIndex] of bySource) {
    addToCatalog(catalogIndex, sourceIndexAt);
    const winner = preparedCatalogs[catalogIndex];
    const candidateIndexes = new Set<number>();
    for (const alias of winner.aliases) {
      catalogIndexByAlias.get(`alias:${alias}`)?.forEach((index) => candidateIndexes.add(index));
    }
    const winnerExternalId = externalIdOf(winner.item);
    if (winnerExternalId) {
      catalogIndexByAlias.get(`external:${winnerExternalId}`)
        ?.forEach((index) => candidateIndexes.add(index));
    }
    for (const candidateIndex of candidateIndexes) {
      if (candidateIndex === catalogIndex) continue;
      const candidate = preparedCatalogs[candidateIndex];
      if (!duplicateOfWinner(winner, candidate)) continue;
      // Cópias PT/EN da mesma obra ensinam o par na hora: a cópia EN
      // já nasce com título brasileiro nesta mesma passada.
      const ptSide = [winner.item, candidate.item]
        .find((item) => item.titleLanguage === 'pt' || looksPortuguese(item.title));
      const originalSide = [winner.item, candidate.item]
        .find((item) => item !== ptSide && !looksPortuguese(item.title));
      if (ptSide && originalSide && !ptSide.titleIsCustom && !originalSide.titleIsCustom) {
        registerPtTitleAlias(cleanWorkTitle(originalSide.title) || originalSide.title, ptSide.title);
      }
      addToCatalog(candidateIndex, sourceIndexAt);
    }
  }
  return { byCatalog, bySource };
}

function alternativeOf(item: VideoItem, primary: VideoItem) {
  return {
    videoKey: item.videoKey,
    source: item.source,
    channelId: item.channelId,
    channelName: item.channelName,
    channelPhotoUrl: item.channelPhotoUrl,
    posterUrl: item.posterUrl || primary.posterUrl,
    streamUrl: item.streamUrl,
    duration: item.duration || primary.duration,
    sizeBytes: item.sizeBytes,
    telegramKind: item.telegramKind,
    audioType: item.audioType, mimeType: item.mimeType,
    seasonNumber: item.seasonNumber, episodeNumber: item.episodeNumber,
    youtubeVideoId: item.youtubeVideoId,
    youtubeUrl: item.youtubeUrl,
    officialEmbedUrl: item.officialEmbedUrl,
    officialSourceName: item.officialSourceName,
  };
}

// Varias fontes da mesma obra (canais diferentes, temporadas separadas)
// viram uma fonte so dentro do card: episodios juntados e ordenados,
// copias do mesmo episodio como alternativas no player.
export function mergeSourceCards(sources: VideoItem[]): VideoItem | null {
  const list = sources.filter(Boolean).map(asSingleLongMovie).filter(isDisplayableSourceItem);
  if (!list.length) return null;
  if (list.length === 1) {
    const only = list[0];
    return only.episodes?.length
      ? { ...only, episodes: only.episodes.map((episode) => enrichEpisodeItem(episode)) }
      : enrichEpisodeItem(only);
  }
  const kind = list.some((item) => mediaKindOf(item) === 'series') ? 'series' : 'movie';
  const primary = [...list].sort((a, b) =>
    Number(Boolean(b.titleIsCustom)) - Number(Boolean(a.titleIsCustom))
    || (b.episodes?.length || 0) - (a.episodes?.length || 0)
    || Number(Boolean(b.posterIsCustom)) - Number(Boolean(a.posterIsCustom))
    || Number(Boolean(b.posterUrl)) - Number(Boolean(a.posterUrl))
    || (b.duration || 0) - (a.duration || 0))[0];
  const customTitle = list.find((item) => item.titleIsCustom)?.title;
  const customPoster = list.find((item) => item.posterIsCustom && item.posterUrl)?.posterUrl;

  if (kind === 'movie') {
    const seen = new Set<string>();
    const alternatives = [];
    for (const item of list) {
      for (const alt of item.alternatives || []) {
        const identity = alt.youtubeVideoId
          || (alt.officialEmbedUrl ? alt.officialEmbedUrl.split('?')[0] : '')
          || alt.videoKey;
        if (!seen.has(identity)) { seen.add(identity); alternatives.push(alt); }
      }
      if (!seen.has(sourceVideoIdentity(item))) {
        seen.add(sourceVideoIdentity(item));
        alternatives.push(alternativeOf(item, primary));
      }
    }
    return {
      ...primary,
      title: customTitle || primary.title,
      titleIsCustom: Boolean(customTitle),
      posterUrl: customPoster || primary.posterUrl || list.find((item) => item.posterUrl)?.posterUrl || '',
      posterIsCustom: Boolean(customPoster),
      duration: primary.duration || list.find((item) => item.duration > 0)?.duration || 0,
      alternatives,
    };
  }

  // Serie antiga: posicao relida do nome antes de juntar, para copia
  // da T2 gravada como T1 nao cair no grupo da T1 e tocar no lugar dela.
  const rawEpisodes = list.flatMap((item) => item.episodes?.length ? item.episodes : [item])
    .map((episode) => enrichEpisodeItem(episode));
  const byEpisode = new Map<string, VideoItem[]>();
  for (const episode of rawEpisodes) {
    const key = episode.episodeNumber !== undefined
      ? `${episode.seasonNumber ?? 1}x${episode.episodeNumber}`
      : `video:${episode.videoKey}`;
    const group = byEpisode.get(key) || [];
    group.push(episode);
    byEpisode.set(key, group);
  }
  const episodes = [...byEpisode.values()].map((group) => {
    const sorted = [...group].sort((a, b) =>
      Number(Boolean(b.posterUrl)) - Number(Boolean(a.posterUrl)) || (b.duration || 0) - (a.duration || 0));
    const first = sorted[0];
    if (sorted.length === 1) return first;
    const seen = new Set<string>();
    const alternatives = [];
    for (const item of sorted) {
      for (const alt of item.alternatives || []) {
        if (!alternativeMatchesEpisode(first, alt)) continue;
        const identity = alt.youtubeVideoId
          || (alt.officialEmbedUrl ? alt.officialEmbedUrl.split('?')[0] : '')
          || alt.videoKey;
        if (!seen.has(identity)) { seen.add(identity); alternatives.push(alt); }
      }
      if (!seen.has(sourceVideoIdentity(item))) {
        seen.add(sourceVideoIdentity(item));
        alternatives.push(alternativeOf(item, first));
      }
    }
    return { ...first, alternatives };
  }).sort((a, b) =>
    (a.seasonNumber ?? 1) - (b.seasonNumber ?? 1)
    || (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0)
    || (a.date || 0) - (b.date || 0));

  return {
    ...primary,
    title: customTitle || primary.title,
    seriesTitle: customTitle || primary.seriesTitle || primary.title,
    titleIsCustom: Boolean(customTitle),
    posterUrl: customPoster || primary.posterUrl || episodes.find((episode) => episode.posterUrl)?.posterUrl || '',
    posterIsCustom: Boolean(customPoster),
    duration: 0,
    episodeNumber: undefined,
    seasonNumber: undefined,
    episodes,
  };
}

export function linkedSourceOf(item: VideoItem): VideoItem | null {
  if (item.linkedSource) {
    return item.episodes?.length && !item.linkedSource.episodes?.length
      ? { ...item.linkedSource, episodes: item.episodes }
      : item.linkedSource;
  }
  if (item.source !== 'catalog') return item;
  if (item.episodes?.length) {
    const first = item.episodes[0];
    return {
      ...first,
      videoKey: item.seriesKey ? `serie_${item.seriesKey.replace(/[^a-zA-Z0-9_-]/g, '_')}` : first.videoKey,
      title: item.title,
      seriesTitle: item.title,
      seriesKey: item.seriesKey || first.seriesKey,
      posterUrl: item.posterUrl || first.posterUrl,
      posterIsCustom: item.posterIsCustom,
      duration: 0,
      episodeNumber: undefined,
      seasonNumber: undefined,
      episodes: item.episodes,
    };
  }
  if (item.streamUrl) {
    return {
      ...item,
      source: item.alternatives?.[0]?.source || 'telegram',
      channelId: item.alternatives?.[0]?.channelId || item.channelId,
      channelName: item.alternatives?.[0]?.channelName || item.channelName,
      catalogOnly: undefined,
      catalogKind: undefined,
      linkedSource: undefined,
    };
  }
  return null;
}

function applyCatalogOverrides(item: VideoItem, overrides: SeriesOverride[]): VideoItem {
  const override = overridesFor(item, overrides)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
  if (!override) return item;
  return {
    ...item,
    ...(override.title ? { title: seriesBaseTitle(override.title) || override.title, titleIsCustom: true } : {}),
    ...(override.posterUrl ? { posterUrl: override.posterUrl, posterIsCustom: true } : {}),
    ...(override.kind ? { catalogKind: override.kind, kindOverride: override.kind } : {}),
  };
}

export interface LinkCatalogOptions {
  // Só dentro da fonte oficial (Fontes) o card explícito de YouTube
  // mantém a fonte; catálogo normal/Home/busca geral nunca.
  allowYouTubeSource?: boolean;
}

export function linkCatalogCard(
  catalog: VideoItem,
  sources: VideoItem[],
  overrides: SeriesOverride[] = getAllSeriesOverrides(),
  options: LinkCatalogOptions = {},
): VideoItem {
  const withOverrides = applyCatalogOverrides(catalog, overrides);
  const implicit = linkedSourceOf(catalog);
  const usableSources = (sources.length ? sources : implicit ? [implicit] : [])
    .filter((source) => options.allowYouTubeSource || !isYouTubeSourceItem(source))
    .filter((source) => hasSpecificSourceIdentity(source, overrides));
  const merged = mergeSourceCards(usableSources);
  const catalogKey = canonicalCatalogKey(withOverrides);
  if (!merged) {
    return { ...withOverrides, catalogKey, hasSource: false, linkedSource: undefined };
  }
  // Fonte com episódios manda no tipo: catálogo chamando de filme não
  // pode esconder os episódios da série vinculada pelo mesmo nome.
  const kind = withOverrides.kindOverride
    || (merged.kindOverride && merged.kindOverride !== withOverrides.catalogKind ? merged.kindOverride : undefined)
    || (merged.episodes?.length ? 'series' as const : undefined)
    || withOverrides.catalogKind
    || mediaKindOf(merged);
  // Título brasileiro de qualquer lado vence o original: metadado PT do
  // catálogo ou nome em português da própria fonte Telegram/Drive
  // (fonte não traz titleLanguage, então vale o nome parecer PT).
  const catalogPtTitle = withOverrides.titleLanguage === 'pt' || looksPortuguese(withOverrides.title);
  const mergedPtTitle = merged.titleLanguage === 'pt' || looksPortuguese(merged.title);
  const rawTitle = withOverrides.titleIsCustom
    ? withOverrides.title
    : merged.titleIsCustom
      ? merged.title
      : catalogPtTitle
        ? withOverrides.title
        : mergedPtTitle
          ? merged.title
          : withOverrides.title;
  const specificRawTitle = rawTitle && !isCodeJunkTitle(rawTitle) ? rawTitle
    : [withOverrides.title, merged.title, merged.rawTitle, merged.folderName, merged.posterSearchTitle]
      .find((candidate) => candidate && !isCodeJunkTitle(candidate) && isWorkTitle(cleanWorkTitle(candidate))) || rawTitle;
  const title = (withOverrides.titleIsCustom || merged.titleIsCustom) && !isCodeJunkTitle(specificRawTitle)
    ? specificRawTitle
    : officialPtTitle(cleanWorkTitle(specificRawTitle) || specificRawTitle);
  // Vínculo confirmado entre nome PT e nome original ensina o par:
  // cópia em inglês em outra tela passa a mostrar/vincular em PT.
  if (!withOverrides.titleIsCustom && !merged.titleIsCustom && looksPortuguese(title)) {
    for (const original of [merged.title, merged.seriesTitle, withOverrides.title, withOverrides.rawTitle]) {
      const clean = cleanWorkTitle(original || '');
      if (clean && clean !== title && !looksPortuguese(clean) && isWorkTitle(clean)) {
        registerPtTitleAlias(clean, title);
        break;
      }
    }
  }
  const titleLanguage = looksPortuguese(title) || catalogPtTitle || mergedPtTitle
    ? 'pt' as const
    : withOverrides.titleLanguage;
  const posterUrl = withOverrides.posterIsCustom
    ? withOverrides.posterUrl
    : merged.posterIsCustom
      ? merged.posterUrl
      : withOverrides.posterUrl || merged.posterUrl;
  const posterIsCustom = Boolean(
    (withOverrides.posterIsCustom && withOverrides.posterUrl)
    || (!withOverrides.posterIsCustom && merged.posterIsCustom && merged.posterUrl)
  );
  const episodes = kind === 'series'
    ? (merged.episodes?.length ? merged.episodes : [merged]).map((episode) => ({
        ...episode,
        seriesTitle: title,
        posterUrl,
        posterIsCustom,
        posterSearchTitle: withOverrides.posterSearchTitle && !isCodeJunkTitle(withOverrides.posterSearchTitle) ? withOverrides.posterSearchTitle : title,
      }))
    : undefined;
  const linkedSource = kind === 'series' && episodes
    ? { ...merged, title, seriesTitle: title, posterUrl, posterIsCustom, episodes }
    : merged.titleIsCustom ? merged : { ...merged, title, titleLanguage };
  return {
    ...withOverrides,
    catalogKey,
    catalogKind: kind,
    ...(kind !== withOverrides.catalogKind ? { kindOverride: kind } : {}),
    catalogOnly: true,
    hasSource: true,
    linkedSource,
    title,
    titleLanguage,
    titleIsCustom: Boolean(withOverrides.titleIsCustom || merged.titleIsCustom),
    posterUrl,
    posterIsCustom,
    posterSearchTitle: withOverrides.posterSearchTitle && !isCodeJunkTitle(withOverrides.posterSearchTitle) ? withOverrides.posterSearchTitle : title,
    year: withOverrides.year || merged.year,
    genre: withOverrides.genre || merged.genre,
    overview: cleanPtOverview(withOverrides.overview || merged.description || '', title, withOverrides.rawTitle || withOverrides.posterSearchTitle || '') || undefined,
    audioType: withOverrides.audioType || merged.audioType,
    duration: kind === 'movie' ? (withOverrides.duration || merged.duration) : withOverrides.duration,
    streamUrl: kind === 'movie' ? merged.streamUrl : '',
    alternatives: kind === 'movie' ? merged.alternatives : withOverrides.alternatives,
    episodes,
    seriesTitle: kind === 'series' ? title : withOverrides.seriesTitle,
    seriesKey: kind === 'series' ? (merged.seriesKey || withOverrides.seriesKey) : withOverrides.seriesKey,
  };
}

// Obra que so existe na fonte tambem vira card da biblioteca: mesmo
// formato, com a fonte dentro para assistir. Nada fica solto no Telegram.
export function wrapSourceAsCatalog(rawSource: VideoItem, overrides: SeriesOverride[] = getAllSeriesOverrides()): VideoItem {
  const source = asSingleLongMovie(rawSource);
  const kind = mediaKindOf(source);
  const rawDisplayTitle = baseTitleOf(source) || source.title;
  const title = source.titleIsCustom && !isCodeJunkTitle(rawDisplayTitle)
    ? rawDisplayTitle : officialPtTitle(cleanWorkTitle(rawDisplayTitle) || rawDisplayTitle);
  const catalogKey = canonicalCatalogKey({ ...source, title });
  const wrapped: VideoItem = {
    ...source,
    videoKey: `catalog_${kind}_fonte_${normalizeMediaKey(title, source.year)}`,
    source: 'catalog',
    channelId: 'catalogo',
    channelName: 'Catálogo',
    title,
    seriesTitle: kind === 'series' ? title : source.seriesTitle,
    catalogKind: kind,
    catalogOnly: true,
    catalogKey,
    hasSource: true,
    linkedSource: source,
    posterSearchTitle: source.posterSearchTitle && !isCodeJunkTitle(source.posterSearchTitle) ? source.posterSearchTitle : title,
    overview: cleanPtOverview(source.description || '', title, source.rawTitle || source.posterSearchTitle || '') || undefined,
    streamUrl: kind === 'movie' ? source.streamUrl : '',
    episodes: kind === 'series' ? (source.episodes?.length ? source.episodes : [source]) : undefined,
  };
  return linkCatalogCard(wrapped, [source], overrides, { allowYouTubeSource: true });
}

export function linkCatalogItems(
  catalogs: VideoItem[],
  sources: VideoItem[],
  overrides: SeriesOverride[] = getAllSeriesOverrides()
): VideoItem[] {
  // A mesma obra pode vir de varios lugares do catalogo (Apple, Wikidata,
  // TVmaze) com chaves diferentes: vincula uma vez e todas as copias
  // mostram a mesma fonte, sem uma ficar "Trailer" e outra "Na sua fonte".
  const representatives: VideoItem[] = [];
  const representativeIndex = new Map<string, number>();
  const groupOf = catalogs.map((catalog) => {
    const key = canonicalCatalogKey(catalog);
    let index = representativeIndex.get(key);
    if (index === undefined) {
      index = representatives.length;
      representativeIndex.set(key, index);
      representatives.push(catalog);
    } else if (!representatives[index].posterUrl && catalog.posterUrl) {
      representatives[index] = catalog;
    }
    return index;
  });
  // Catálogo normal (Home/busca/detalhe): YouTube nunca é fonte aqui,
  // mesmo se um item antigo dele aparecer no pool.
  const usableSources = withoutYouTubeSourceItems(sources)
    .filter((source) => hasSpecificSourceIdentity(source, overrides));
  const assignment = assignSources(representatives, usableSources, overrides);
  return catalogs.map((catalog, index) => {
    const assigned = (assignment.byCatalog.get(groupOf[index]) || []).map((sourceIndex) => usableSources[sourceIndex]);
    return linkCatalogCard(catalog, assigned, overrides);
  });
}

// Lista vinda da fonte (Home, canal, busca) vira lista da biblioteca:
// quem casa com o catalogo entra no card dele; quem nao casa vira card
// proprio com a fonte dentro. Um card por obra, sem duplicar.
export function linkSourceItems(
  sources: VideoItem[],
  catalogs: VideoItem[],
  overrides: SeriesOverride[] = getAllSeriesOverrides(),
  options: LinkCatalogOptions = { allowYouTubeSource: true }
): VideoItem[] {
  const usableSources = sources
    .filter((source) => options.allowYouTubeSource || !isYouTubeSourceItem(source))
    .filter((source) => hasSpecificSourceIdentity(source, overrides));
  const assignment = assignSources(catalogs, usableSources, overrides);
  const emittedCatalogs = new Set<number>();
  const out: VideoItem[] = [];
  usableSources.forEach((source, sourceIndex) => {
    const catalogIndex = assignment.bySource.get(sourceIndex);
    if (catalogIndex === undefined) {
      out.push(wrapSourceAsCatalog(source, overrides));
      return;
    }
    if (emittedCatalogs.has(catalogIndex)) return;
    emittedCatalogs.add(catalogIndex);
    const assigned = (assignment.byCatalog.get(catalogIndex) || []).map((index) => usableSources[index]);
    out.push(linkCatalogCard(catalogs[catalogIndex], assigned, overrides, options));
  });
  return out;
}

export function findSourceForCatalog(
  catalog: VideoItem,
  sources: VideoItem[],
  overrides: SeriesOverride[] = getAllSeriesOverrides()
): VideoItem | null {
  const linked = linkCatalogItems([catalog], sources, overrides)[0];
  return linked.linkedSource || null;
}

export function sameWork(a: VideoItem, b: VideoItem, overrides: SeriesOverride[] = getAllSeriesOverrides()): boolean {
  if (a.videoKey && a.videoKey === b.videoKey) return true;
  const externalId = (item: VideoItem) => {
    const match = (item.videoKey || '')
      .match(/^catalog_(movie|series)_(apple|itunes|tmdb|wikidata|tvmaze|anilist)_([A-Za-z0-9]+)$/);
    return match ? `${match[1]}:${match[2]}:${match[3]}` : '';
  };
  if (externalId(a) && externalId(a) === externalId(b)) return true;
  const aCatalogKey = a.catalogKey || (a.source === 'catalog' ? canonicalCatalogKey(a) : '');
  const bCatalogKey = b.catalogKey || (b.source === 'catalog' ? canonicalCatalogKey(b) : '');
  if (aCatalogKey && bCatalogKey && aCatalogKey === bCatalogKey) return true;
  const aKeys = new Set([
    a.videoKey,
    ...(a.episodes || []).map((episode) => episode.videoKey),
    ...(a.linkedSource ? [a.linkedSource.videoKey, ...(a.linkedSource.episodes || []).map((e) => e.videoKey)] : []),
  ]);
  if (aKeys.has(b.videoKey)
    || (b.episodes || []).some((episode) => aKeys.has(episode.videoKey))
    || (b.linkedSource && aKeys.has(b.linkedSource.videoKey))) return true;
  return scorePair(prepare(a, overrides), prepare(b, overrides)) >= 70
    || scorePair(prepare(b, overrides), prepare(a, overrides)) >= 70;
}

// Termos para procurar a obra na fonte: nome da biblioteca, nome original
// (antes da edicao) e nome editado. Canal sem nome na legenda nao volta
// por esses termos; quem resolve e o canal da edicao, abaixo.
export function catalogSearchTerms(item: VideoItem, overrides: SeriesOverride[] = getAllSeriesOverrides()): string[] {
  const terms = new Set<string>();
  const add = (raw?: string) => {
    if (!raw || isCodeJunkTitle(raw)) return;
    const title = seriesBaseTitle(raw) || raw.trim();
    if (title.length >= 2) titleAliases(title).forEach((alias) => terms.add(alias));
  };
  add(item.title);
  add(item.posterSearchTitle);
  add(item.rawTitle);
  add(item.seriesTitle);
  // Nome que a fonte usa (PT ou original) também procura: título
  // brasileiro no catálogo acha a fonte com nome em inglês e o contrário.
  add(item.linkedSource?.title);
  add(item.linkedSource?.rawTitle);
  add(item.linkedSource?.seriesTitle);
  for (const override of overridesFor(item, overrides)) add(override.title);
  return [...terms];
}

// Edicao feita num canal (nome/capa) aponta o canal onde a fonte mora,
// mesmo quando a legenda nao tem nome nenhum para pesquisar.
export function overrideChannelsForCatalog(
  item: VideoItem,
  overrides: SeriesOverride[] = getAllSeriesOverrides()
): Array<{ channelId: string; title?: string }> {
  const catalog = prepare(item, overrides);
  const out = new Map<string, { channelId: string; title?: string }>();
  for (const override of overrides) {
    if (!override.channelId || override.channelId === 'catalogo') continue;
    const titleMatches = Boolean(override.title)
      && aliasVariants(override.title || '').some((alias) => catalog.aliases.has(alias));
    const posterMatches = Boolean(override.posterUrl) && catalog.posters.has(posterKey(override.posterUrl));
    if (titleMatches || posterMatches) {
      out.set(override.channelId, { channelId: override.channelId, title: override.title });
    }
  }
  return [...out.values()];
}

export function sourceCardsFromLibraryItems(items: VideoItem[]): VideoItem[] {
  const out: VideoItem[] = [];
  for (const item of items) {
    const source = linkedSourceOf(item);
    if (source && source.source !== 'catalog' && isDisplayableSourceItem(source)) out.push(source);
    else if (item.source !== 'catalog' && isDisplayableSourceItem(item)) out.push(item);
  }
  return out;
}

export function catalogCardsFromLibraryItems(items: VideoItem[]): VideoItem[] {
  return items
    .filter((item) => item.source === 'catalog' && !(item.videoKey || '').includes('_fonte_'))
    .map((item) => ({
      ...item,
      hasSource: false,
      linkedSource: undefined,
      episodes: undefined,
      streamUrl: '',
    }));
}
