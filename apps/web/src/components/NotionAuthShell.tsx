import React from 'react';
import { Globe } from 'lucide-react';

export interface TeamDeskCubeMarkProps {
  size?: number;
  className?: string;
}

/**
 * Monochrome beveled document cube. Colors are bound to semantic theme tokens
 * (`stroke: currentColor` from `text-ink`, face fill from `fill-bg`) so the mark
 * stays crisp on both `:root` (light) and `:root[data-theme="dark"]`.
 */
export function TeamDeskCubeMark({ size = 38, className = '' }: TeamDeskCubeMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      data-testid="teamdesk-cube-mark"
      className={`text-ink ${className}`.trim()}
    >
      <path
        d="M7.5 8.8L29.2 6.8C30.4 6.7 31.4 7.3 32.1 8.1L34.3 10.6C34.7 11.1 35 11.8 35 12.5V31.4C35 32.8 33.9 34 32.5 34.1L11.6 35.6C10.5 35.7 9.5 35.2 8.8 34.4L5.8 30.8C5.3 30.2 5 29.4 5 28.6V11.4C5 10 6.1 8.9 7.5 8.8Z"
        className="fill-bg"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinejoin="round"
      />
      <path d="M10 12.4L33.8 10.8" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
      <path d="M10 12.4L6 9.9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M10 12.4V34.8" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
      {/* Crisp geometric TD monogram */}
      <path
        d="M13.6 18.8H21.2M17.4 18.8V28.4"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M23.4 18.8H26.4C28.8 18.8 30.4 20.5 30.4 23.6C30.4 26.7 28.8 28.4 26.4 28.4H23.4V18.8Z"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export interface NotionAuthShellProps {
  headline: string;
  subtitle: string;
  children: React.ReactNode;
  footerNote?: string;
}

export function NotionAuthShell({
  headline,
  subtitle,
  children,
  footerNote = 'Bằng việc tiếp tục, bạn xác nhận tuân thủ Quy định bảo mật nội bộ và Chính sách quyền riêng tư của TeamDesk Workspace.'
}: NotionAuthShellProps) {
  return (
    <div
      data-testid="notion-auth-shell"
      className="flex min-h-full w-full flex-col justify-between overflow-x-hidden bg-bg text-ink"
    >
      {/* Minimal Notion-style top brand bar */}
      <header className="flex h-14 w-full shrink-0 items-center justify-between px-5 sm:px-6">
        <div className="inline-flex select-none items-center gap-2">
          <TeamDeskCubeMark size={24} />
          <span className="text-[14px] font-semibold tracking-[-0.015em] text-ink">TeamDesk</span>
        </div>
      </header>

      {/* Centered narrow auth column — theme canvas, zero outer card box */}
      <main className="flex flex-1 flex-col items-center justify-center px-4 py-6 sm:py-8">
        <div className="mx-auto w-full max-w-[360px]">
          <div className="mb-6 flex flex-col items-center text-center">
            <TeamDeskCubeMark size={38} className="mb-4" />
            <h1 className="text-[22px] font-semibold leading-[28px] tracking-[-0.02em] text-ink">
              {headline}
            </h1>
            <h2 className="mt-0.5 text-[22px] font-semibold leading-[28px] tracking-[-0.02em] text-[var(--color-placeholder)]">
              {subtitle}
            </h2>
          </div>

          {children}

          <p className="mt-6 text-center text-[11px] leading-[16px] text-muted">{footerNote}</p>
        </div>
      </main>

      {/* Subtle Notion-style bottom locale & self-hosted strip */}
      <footer className="flex w-full shrink-0 items-center justify-center px-4 pb-5 pt-2">
        <div className="inline-flex items-center gap-1.5 text-[12px] text-muted">
          <Globe className="h-3.5 w-3.5 text-muted" strokeWidth={1.6} aria-hidden="true" />
          <span>Tiếng Việt · TeamDesk Self-Hosted</span>
        </div>
      </footer>
    </div>
  );
}
