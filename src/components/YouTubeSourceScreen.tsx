import React from 'react';
import type { SeriesOverride, VideoItem } from '../../shared/types';
import { OfficialSourceScreen } from './OfficialSourceScreen';

// YouTube é fonte interna: catálogo com busca e paginação dentro do
// YuCine, nunca navegador.
export const YouTubeSourceScreen: React.FC<{
  catalogItems?: VideoItem[];
  seriesOverrides?: SeriesOverride[];
  onBack: () => void;
  onPlay: (video: VideoItem, queue?: VideoItem[]) => void;
}> = (props) => <OfficialSourceScreen source="youtube" {...props} />;
