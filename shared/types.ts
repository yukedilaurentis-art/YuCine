export type ThemeMode = 'oled-blue' | 'black' | 'light';

export type VideoSource = 'telegram' | 'archive' | 'wikimedia' | 'mec' | 'nasa' | 'pexels' | 'pixabay';

export type AudioType = 'Dublado' | 'Legendado';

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
  audioType?: AudioType;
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
  streamUrl: string;
  duration: number;
  sizeBytes: number;
  year: string;
  date?: number;
  mimeType?: string;
  messageId?: number;
  audioType?: AudioType;
  seriesTitle?: string;
  seriesKey?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  isNovelinha?: boolean;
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

export interface UserPreferences {
  theme: ThemeMode;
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
}
