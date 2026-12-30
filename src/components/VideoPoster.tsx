import React, { useEffect, useState } from 'react';
import cinemaBackdrop from '../assets/images/yucine_cinema_backdrop_1798662223314.jpg';
import { isSafeMediaUrl, posterGradientFor } from '../lib/format';

interface VideoPosterProps {
  src?: string;
  title: string;
  channelName?: string;
  year?: string;
  aspect?: 'video' | 'poster' | 'hero';
  className?: string;
  priority?: boolean;
}

export const VideoPoster: React.FC<VideoPosterProps> = ({
  src,
  title,
  channelName,
  year,
  aspect = 'video',
  className = '',
  priority = false,
}) => {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setLoaded(false);
    setFailed(false);
  }, [src]);

  const usable = Boolean(src && isSafeMediaUrl(src) && !failed);
  const aspectClass = aspect === 'poster' ? 'aspect-[2/3]' : aspect === 'hero' ? 'aspect-[16/10]' : 'aspect-video';

  return (
    <div
      className={`relative overflow-hidden ${aspectClass} ${className}`}
      style={{ background: posterGradientFor(title || channelName || 'yucine') }}
    >
      {/* Always display crisp title backdrop while loading or when no external poster exists */}
      {(!usable || !loaded) && (
        <div className="absolute inset-0 flex flex-col justify-end p-3 select-none">
          <img
            src={cinemaBackdrop}
            alt=""
            aria-hidden="true"
            className="absolute inset-0 h-full w-full object-cover opacity-35 mix-blend-screen"
          />
          <div className="relative z-10">
            <p className="font-display text-white font-semibold leading-tight line-clamp-2 text-[13px] sm:text-sm drop-shadow">
              {title}
            </p>
            {(channelName || year) && (
              <p className="mt-1 text-[11px] text-white/70 truncate">
                {[channelName, year].filter(Boolean).join(' · ')}
              </p>
            )}
          </div>
        </div>
      )}

      {usable && (
        <img
          src={src}
          alt={title}
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${
            loaded ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}
    </div>
  );
};
