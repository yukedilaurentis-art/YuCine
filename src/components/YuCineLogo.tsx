import React from 'react';
import appIcon from '../assets/images/yucine_app_icon_1798662221626.jpg';

interface YuCineLogoProps {
  size?: 'sm' | 'md' | 'lg' | 'xl';
  showWordmark?: boolean;
  wordmarkTone?: 'light' | 'auto';
  className?: string;
}

export const YuCineIcon: React.FC<{ size?: number; className?: string }> = ({ size = 32, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 64 64"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={`shrink-0 ${className}`}
    aria-hidden="true"
  >
    <defs>
      <linearGradient id="yc-grad-blue" x1="10" y1="8" x2="54" y2="54" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#38bdf8" />
        <stop offset="45%" stopColor="#3b82f6" />
        <stop offset="100%" stopColor="#7c3aed" />
      </linearGradient>
      <linearGradient id="yc-grad-purple" x1="16" y1="54" x2="56" y2="20" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#4f46e5" />
        <stop offset="55%" stopColor="#8b5cf6" />
        <stop offset="100%" stopColor="#c084fc" />
      </linearGradient>
    </defs>
    <path
      d="M14 14.5C14 10.6 18.2 8.2 21.6 10.2L49.5 26.8C52.8 28.8 52.8 33.6 49.5 35.6L21.6 52.2C18.2 54.2 14 51.8 14 47.9V14.5Z"
      stroke="url(#yc-grad-blue)"
      strokeWidth="6.5"
      strokeLinejoin="round"
    />
    <path
      d="M23 23L31 32.5L47 23.5"
      stroke="url(#yc-grad-purple)"
      strokeWidth="6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M31 32.5L23.5 49"
      stroke="url(#yc-grad-purple)"
      strokeWidth="6"
      strokeLinecap="round"
    />
  </svg>
);

export const YuCineLogo: React.FC<YuCineLogoProps> = ({
  size = 'md',
  showWordmark = true,
  wordmarkTone = 'auto',
  className = '',
}) => {
  const iconPx = size === 'xl' ? 76 : size === 'lg' ? 40 : size === 'md' ? 30 : 22;
  const textCls =
    size === 'xl'
      ? 'text-[38px] tracking-tight font-bold'
      : size === 'lg'
        ? 'text-[26px] tracking-tight font-bold'
        : size === 'md'
          ? 'text-[21px] tracking-tight font-bold'
          : 'text-[16px] tracking-tight font-bold';

  const yuColor = wordmarkTone === 'light' ? 'text-white' : 'text-[var(--yc-text)]';

  return (
    <div className={`inline-flex items-center gap-2 whitespace-nowrap shrink-0 select-none ${className}`}>
      {size === 'xl' ? (
        <img
          src={appIcon}
          alt="YuCine"
          className="h-24 w-24 rounded-[26px] object-cover shadow-2xl shadow-violet-950/60"
        />
      ) : (
        <div
          className="flex items-center justify-center rounded-xl overflow-hidden shadow-md shadow-violet-950/40 shrink-0"
          style={{ width: iconPx, height: iconPx }}
        >
          <img
            src={appIcon}
            alt="YuCine"
            className="h-full w-full object-cover"
          />
        </div>
      )}
      {showWordmark && (
        <span className={`font-display leading-none ${textCls}`}>
          <span className={yuColor}>Yu</span>
          <span className="bg-gradient-to-r from-blue-400 via-indigo-400 to-violet-500 bg-clip-text text-transparent">
            Cine
          </span>
        </span>
      )}
    </div>
  );
};
