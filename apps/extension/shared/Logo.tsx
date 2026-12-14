import { text } from './text/text';

const TICK = 'M27 16H69A7 7 0 0 1 76 23V28H53A7 7 0 0 0 53 42H69A7 7 0 0 1 76 49V73A7 7 0 0 1 69 80H27A7 7 0 0 1 20 73V68H43A7 7 0 0 0 43 54H27A7 7 0 0 1 20 47V23A7 7 0 0 1 27 16Z';

/** The logo mark (brand/logo-mark.svg). */
export const Logo = ({ size = 32 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 96 96" role="img" aria-label={text.common.logo} style={{ flex: 'none', display: 'block' }}>
    <rect width="96" height="96" rx="20" fill="#E5304F" />
    <path d={TICK} fill="#FFF1EC" />
  </svg>
);
