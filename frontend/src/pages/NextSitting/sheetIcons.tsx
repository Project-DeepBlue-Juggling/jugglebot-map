import type { ReactNode } from 'react';

/** Small inline icons for the Sitting sheet (16-unit grid, stroke = currentColor). */
function Svg({ children, size = 13 }: { children: ReactNode; size?: number | undefined }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="inline-block shrink-0"
    >
      {children}
    </svg>
  );
}
type P = { size?: number | undefined };

export const TerminalIcon = (p: P) => (
  <Svg {...p}>
    <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
    <path d="M4.5 6l2.5 2-2.5 2M8.5 10.5h3" />
  </Svg>
);
export const GuiIcon = (p: P) => (
  <Svg {...p}>
    <rect x="1.5" y="2" width="13" height="9" rx="1.5" />
    <path d="M6 14h4M8 11v3" />
  </Svg>
);
export const HandIcon = (p: P) => (
  <Svg {...p}>
    <path d="M5 8V3.5a1 1 0 012 0V7M7 7V2.5a1 1 0 012 0V7M9 7V3.5a1 1 0 012 0V8M11 8V5.5a1 1 0 012 0V10a4.5 4.5 0 01-4.5 4.5H8A4 4 0 014.5 12.5L3 9.5a1 1 0 011.6-1.1L5 9" />
  </Svg>
);
export const PlayIcon = (p: P) => (
  <Svg {...p}>
    <path d="M4.5 3l8 5-8 5z" />
  </Svg>
);
export const EyeIcon = (p: P) => (
  <Svg {...p}>
    <path d="M1 8s2.5-4.5 7-4.5S15 8 15 8s-2.5 4.5-7 4.5S1 8 1 8z" />
    <circle cx="8" cy="8" r="2" />
  </Svg>
);
export const WarnIcon = (p: P) => (
  <Svg {...p}>
    <path d="M8 2L14.5 13.5h-13z" />
    <path d="M8 6.5v3.5M8 11.8v.2" />
  </Svg>
);
export const PencilIcon = (p: P) => (
  <Svg {...p}>
    <path d="M10.5 2.5l3 3-8 8H2.5v-3z" />
  </Svg>
);
export const WrenchIcon = (p: P) => (
  <Svg {...p}>
    <path d="M9.5 6.5a3.5 3.5 0 004.5-4.2L11.8 4.5 10 3.7 9.2 1.9 11.4 0A3.5 3.5 0 007 4.5L1.5 10a1.6 1.6 0 002.4 2.3L9.5 6.5z" />
  </Svg>
);
export const UndoIcon = (p: P) => (
  <Svg {...p}>
    <path d="M3 6h6.5a3.5 3.5 0 010 7H6M3 6l3-3M3 6l3 3" />
  </Svg>
);
export const CheckIcon = (p: P) => (
  <Svg {...p}>
    <path d="M3 8.5l3.2 3.2L13 4.5" strokeWidth="2" />
  </Svg>
);
export const BangIcon = (p: P) => (
  <Svg {...p}>
    <path d="M8 3v6.5M8 12.6v.2" strokeWidth="2.2" />
  </Svg>
);
export const DashIcon = (p: P) => (
  <Svg {...p}>
    <path d="M3.5 8h9" strokeWidth="2" />
  </Svg>
);
export const CopyIcon = (p: P) => (
  <Svg {...p}>
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.2" />
    <path d="M10.5 5.5v-2a1 1 0 00-1-1h-6a1 1 0 00-1 1v6a1 1 0 001 1h2" />
  </Svg>
);

export function WhereIcon({ k, size }: { k: string; size?: number | undefined }) {
  if (k === 'terminal1' || k === 'terminal2') return <TerminalIcon size={size} />;
  if (k === 'gui') return <GuiIcon size={size} />;
  if (k === 'hands') return <HandIcon size={size} />;
  return null;
}
