import type { ReactNode } from 'react';

// The line icons of the side panel. Each one sits beside words, or in a button with a label.

const Icon = ({ size = 20, className, children }: { size?: number; className?: string; children: ReactNode }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className ? `ico ${className}` : 'ico'}>
    {children}
  </svg>
);

export const CheckIcon = () => (
  <Icon size={22}>
    <path d="M5 13l4 4L19 7" />
  </Icon>
);
export const WarnIcon = () => (
  <Icon size={22}>
    <path d="M12 4l9 16H3zM12 10v4M12 17v.01" />
  </Icon>
);
export const CloseIcon = () => (
  <Icon size={18}>
    <path d="M6 6l12 12M18 6L6 18" />
  </Icon>
);
/** Points to what opens next; mirrored in a right-to-left language. */
export const NextIcon = () => (
  <Icon className="chev">
    <path d="M9 6l6 6-6 6" />
  </Icon>
);
export const BackIcon = () => (
  <Icon className="chev">
    <path d="M15 6l-6 6 6 6" />
  </Icon>
);
/** Down when closed, up when open. */
export const OpenIcon = ({ open }: { open: boolean }) => (
  <Icon size={18}>
    <path d={open ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'} />
  </Icon>
);
export const DotsIcon = () => (
  <Icon>
    <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="3.5" />
  </Icon>
);
