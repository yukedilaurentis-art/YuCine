export type ThemeMode = 'oled-pro' | 'light';

export type AccentColor = 'purple' | 'pink' | 'blue' | 'orange' | 'green' | 'red';

export const ACCENT_COLORS: Record<AccentColor, { hex: string; rgb: string }> = {
  purple: { hex: '#9333ea', rgb: '147 51 234' },
  pink: { hex: '#db2777', rgb: '219 39 119' },
  blue: { hex: '#2563eb', rgb: '37 99 235' },
  orange: { hex: '#d97706', rgb: '217 119 6' },
  green: { hex: '#059669', rgb: '5 150 105' },
  red: { hex: '#dc2626', rgb: '220 38 38' },
};

export type VideoSource = 'telegram' | 'drive' | 'website' | 'youtube' | 'archive' | 'wikimedia' | 'mec' | 'nasa' | 'pexels' | 'pixabay' | 'catalog';

export type MediaKind = 'movie' | 'series';

export type AudioType = 'Dublado' | 'Legendado';

export type TelegramSourceKind = 'channel' | 'group' | 'saved';

export interface TelegramSourcePrefs {
  channels: boolean;
  groups: boolean;
  saved: boolean;
}

export const DEFAULT_TELEGRAM_SOURCES: TelegramSourcePrefs = {
  channels: true,
  groups: false,
  saved: false,
};

export interface VideoSourceOption {
  videoKey: string;
  source: VideoSource;
  channelId: string;
  channelName: string;
  channelPhotoUrl?: string;
  posterUrl: string;
  streamUrl: string;
  duration: number;
  sizeBytes: number;
  telegramKind?: TelegramSourceKind;
  audioType?: AudioType;
  mimeType?: string;
  // Posicao exata desta copia: fonte alternativa de outra temporada/
  // episodio nunca toca no lugar do episodio escolhido.
  seasonNumber?: number;
  episodeNumber?: number;
  youtubeVideoId?: string;
  youtubeUrl?: string;
  // Fonte oficial gratuita (Dailymotion/PeerTube): reprodução só pelo
  // embed oficial público, igual ao YouTube; nada hospedado/extraído.
  officialEmbedUrl?: string;
  officialSourceName?: string;
}

export interface VideoItem {
  videoKey: string;
  source: VideoSource;
  title: string;
  rawTitle?: string;
  description?: string;
  channelId: string;
  channelName: string;
  channelPhotoUrl?: string;
  posterUrl: string;
  backdropUrl?: string;
  // Logo oficial transparente do filme/série (arte do título), quando
  // a fonte de metadado traz; sem ela a tela usa logo tipográfica.
  logoUrl?: string;
  rating?: number;
  streamUrl: string;
  duration: number;
  sizeBytes: number;
  year: string;
  date?: number;
  mimeType?: string;
  messageId?: number;
  telegramKind?: TelegramSourceKind;
  audioType?: AudioType;
  seriesTitle?: string;
  seriesKey?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  episodeTitle?: string;
  isNovelinha?: boolean;
  folderName?: string;
  posterIsCustom?: boolean;
  // Catalogo publico (filmes e series do mundo): sem fonte, toca o trailer;
  // com fonte da pessoa (Telegram/Drive), assiste normal, sem restricao.
  catalogKind?: MediaKind;
  catalogOnly?: boolean;
  trailerUrl?: string;
  overview?: string;
  genre?: string;
  // Popularidade interna do catálogo (gráficos, sitelinks, nota e posição
  // nas fontes públicas). Só ordena Lançamentos/Novidades/busca; não é
  // texto para mostrar na tela.
  popularity?: number;
  // Filme ou serie mudado na mao pelo botaozinho de editar.
  kindOverride?: MediaKind;
  // Resultado do catalogo que a pessoa ja tem na fonte: mesmo card, sem
  // duplicar; a fonte so serve para assistir dentro da tela dele.
  hasSource?: boolean;
  // Identidade estavel da obra na biblioteca (filme/serie + nome + ano),
  // igual mesmo quando o catalogo traz a mesma obra de lugares diferentes.
  catalogKey?: string;
  // Fonte vinculada a este card da biblioteca: Telegram/Drive reconhecido
  // pelo nome original, nome editado, capa editada, ano e tipo. E daqui
  // que sai o Assistir; o card continua sendo um so.
  linkedSource?: VideoItem;
  // Nome que a pessoa editou na mao: nome automatico nunca troca.
  titleIsCustom?: boolean;
  // Link que a pessoa importou de PDF/arquivo/site: vídeo real provado
  // aparece mesmo sem título no documento; título vem do arquivo/catálogo.
  documentLink?: boolean;
  provenVideo?: boolean;
  officialPageUrl?: string;
  // YouTube: reprodução só pelo embed oficial; o YuCine não hospeda
  // nem extrai o stream do vídeo.
  youtubeVideoId?: string;
  youtubeUrl?: string;
  // Fonte oficial gratuita (Dailymotion/PeerTube): streamUrl é o embed
  // oficial público (officialEmbedUrl, o mesmo), source fica 'website'
  // e channelId/channelName dizem a fonte ('dailymotion'/'peertube').
  officialEmbedUrl?: string;
  officialSourceName?: string;
  // Título de exibição já é o oficial brasileiro (metadado PT-BR),
  // ou ainda é o original interno aguardando metadado PT-BR.
  titleLanguage?: 'pt' | 'original';
  // Nome limpo da serie para pesquisar a capa real na internet ao agrupar.
  posterSearchTitle?: string;
  // Card de serie: episodios ordenados dentro de um card so.
  episodes?: VideoItem[];
  qualities?: { label: string; url: string }[];
  subtitleUrl?: string;
  alternatives?: VideoSourceOption[];
}

export interface ChannelItem {
  id: string;
  title: string;
  username?: string;
  participantsCount?: number;
  videoCount?: number;
  photoUrl?: string;
  source: VideoSource;
  kind?: TelegramSourceKind;
}

export interface TelegramStatus {
  configured: boolean;
  connected: boolean;
  phoneMasked?: string;
  accountName?: string;
  username?: string;
  connectedAt?: string;
  needsPassword?: boolean;
}

export interface HiddenChannel {
  id: string;
  title: string;
  photoUrl?: string;
  source: VideoSource;
}

export interface SeriesOverride {
  id: string;
  // Canal em que a edicao vale para todos; sem canal = edicao antiga da conta.
  channelId?: string;
  title?: string;
  posterUrl?: string;
  // Mudou de serie para filme (ou o contrario) na mao.
  kind?: MediaKind;
  updatedAt?: number;
}

// Intenção escolhida ao adicionar um site:
// - internal (Fonte interna): o servidor lê os vídeos reais, o catálogo
//   carrega no YuCine e o play é no player do YuCine. Se não carregar,
//   continua interna procurando de novo; NUNCA vira navegador sozinha.
// - external (Fonte de fora): sempre navegador interno do YuCine
//   (iframe direto quando o site permite; proxy do servidor quando
//   ele bloqueia frame). O servidor não varre nem extrai nada dela.
// O navegador interno só existe para Fonte de fora escolhida e para os
// sites oficiais gratuitos (que também são Fonte de fora).
export type SourceOpenMode = 'internal' | 'external';

// Site oficial gratuito sem API/embed público de catálogo: abre como
// Fonte de fora, sem fingir catálogo/busca internos. mode 'iframe' =
// abre direto no navegador interno; 'external' = frame bloqueado
// (X-Frame-Options/CSP), abre pelo proxy do servidor no mesmo
// navegador interno, sem tela de bloqueio.
export interface OfficialFreeSiteSource {
  id: string;
  title: string;
  url: string;
  host: string;
  aliases: string[];
  mode: 'iframe' | 'external';
  note: string;
  subtitle: string;
}

// Fonte adicionada pela pessoa colando a URL de um site. Os itens já
// vêm lidos pelo servidor e só servem para liberar o Assistir dentro do
// card do catálogo; não viram resultado de busca nem fileira da Home.
export interface DriveIndexEntry {
  url: string;
  id: string;
  kind: 'file' | 'folder';
  title: string;
  context: string;
  pageUrl: string;
  foundAt: number;
}

export interface WebSource {
  id: string;
  title: string;
  url: string;
  host: string;
  // Um PDF importado é uma fonte só: todos os links/vídeos dele ficam
  // dentro desta fonte, nunca cada link vira uma fonte diferente.
  sourceKind?: 'website' | 'pdf' | 'pdf-file' | 'youtube';
  // Intenção escolhida (ver SourceOpenMode). Ausente = internal, que é
  // o comportamento de toda fonte antiga. Fonte external também leva
  // id com prefixo web_ext_ para a intenção sobreviver à normalização
  // e à sincronização, que não guardam este campo.
  openMode?: SourceOpenMode;
  pdfLinkCount?: number;
  items: VideoItem[];
  // Índice leve de todos os links Drive encontrados no site. Só URL,
  // título/contexto e tipo; o conteúdo resolve sob demanda ao assistir.
  driveIndex?: DriveIndexEntry[];
  driveLinkCount?: number;
  // Contagem exibida de links: somente links do Drive. Vídeo de servidor
  // externo/site nunca entra nesta contagem.
  linkCount?: number;
  driveIndexUpdatedAt?: number;
  driveIndexComplete?: boolean;
  addedAt: number;
  updatedAt: number;
}

export interface UserPreferences {
  hiddenChannels: HiddenChannel[];
  // Arquivos do Drive pessoal ocultados pela pessoa (aleatório/não
  // filme): ids do Drive, na conta, sobrevivem a reinstalar.
  hiddenDriveFiles?: string[];
  favoriteSources?: string[];
  webSources: WebSource[];
  telegramSources: TelegramSourcePrefs;
  seriesOverrides: SeriesOverride[];
  theme: ThemeMode;
  // Quando o tema foi escolhido (ms). Decide aparelho x conta sem o
  // padrão de um aparelho novo apagar a escolha salva na conta.
  themeUpdatedAt?: number;
  accentColor: AccentColor;
  autoNextEpisode: boolean;
  defaultSpeed: number;
  defaultQuality: string;
  wifiOnlyDownloads: boolean;
}

export interface WatchProgress {
  videoKey: string;
  source: VideoSource;
  title: string;
  channelId: string;
  channelName: string;
  posterUrl: string;
  streamUrl: string;
  positionSec: number;
  durationSec: number;
  completed: boolean;
  year: string;
  // Episódio: nome limpo da série + temporada/episódio para exibir
  // "Luzia T1 EP1" sem vazar o nome bruto da fonte.
  seriesTitle?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  updatedAt: number;
}

export interface UserWatchList {
  listId: string;
  name: string;
  items: VideoItem[];
}

export interface UserRatingRecord {
  ratingKey: string;
  title: string;
  stars: number;
  comment?: string;
}
