import React from 'react';
import type { SeriesOverride, VideoItem } from '../../shared/types';
import { OfficialSourceScreen } from './OfficialSourceScreen';

// YouTube é uma das fontes oficiais fixas: mesma tela infinita das
// outras, sem login, sem remover e sem reler.
export const YouTubeSourceScreen: React.FC<{
  catalogItems?: VideoItem[];
  seriesOverrides?: SeriesOverride[];
  onBack: () => void;
  onPlay: (video: VideoItem, queue?: VideoItem[]) => void;
}> = (props) => <OfficialSourceScreen source="youtube" {...props} />;
