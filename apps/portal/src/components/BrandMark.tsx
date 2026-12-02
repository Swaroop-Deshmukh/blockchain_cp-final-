import * as React from 'react';

/**
 * PaperGuard mark: a shield (custody) carrying a mortarboard (education) over three linked blocks
 * (the chain). Filled with the security-hologram gradient.
 */
export function BrandMark({ size = 32, className }: { size?: number; className?: string }) {
  const id = React.useId().replace(/:/g, '');
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      className={className}
      role="img"
      aria-label="PaperGuard"
    >
      <defs>
        <linearGradient id={`holo-${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#3ee0ff" />
          <stop offset="35%" stopColor="#8a7dff" />
          <stop offset="65%" stopColor="#e27cff" />
          <stop offset="100%" stopColor="#6bffc2" />
        </linearGradient>
      </defs>
      <path
        d="M20 2.5 34.5 8v11.2c0 9.4-6.2 15.6-14.5 18.3C11.7 34.8 5.5 28.6 5.5 19.2V8L20 2.5Z"
        fill={`url(#holo-${id})`}
        opacity="0.95"
      />
      <path
        d="M20 5.6 31.6 10v9.2c0 7.7-4.9 12.9-11.6 15.3-6.7-2.4-11.6-7.6-11.6-15.3V10L20 5.6Z"
        fill="#0b1118"
      />
      {/* mortarboard */}
      <path d="M20 11.2 29 15l-9 3.8-9-3.8 9-3.8Z" fill="#ffffff" />
      <path
        d="M14.6 17.4v3.2c0 1.6 2.4 2.8 5.4 2.8s5.4-1.2 5.4-2.8v-3.2L20 19.7l-5.4-2.3Z"
        fill="#cfe9f5"
      />
      <path d="M28.2 15.4v4.8" stroke="#ffffff" strokeWidth="1.1" strokeLinecap="round" />
      {/* chain of blocks */}
      <rect x="12.2" y="25.4" width="4.2" height="4.2" rx="0.9" fill="#3ee0ff" />
      <rect x="17.9" y="25.4" width="4.2" height="4.2" rx="0.9" fill="#a593ff" />
      <rect x="23.6" y="25.4" width="4.2" height="4.2" rx="0.9" fill="#6bffc2" />
      <path d="M16.4 27.5h1.5M22.1 27.5h1.5" stroke="#e4f2f8" strokeWidth="0.9" />
    </svg>
  );
}
