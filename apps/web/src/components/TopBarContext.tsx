import React, { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';

export interface TopBarContextValue {
  leftSlot: HTMLDivElement | null;
  rightSlot: HTMLDivElement | null;
  setLeftSlot: (node: HTMLDivElement | null) => void;
  setRightSlot: (node: HTMLDivElement | null) => void;
  activePortalCount: number;
  registerPortal: () => () => void;
}

const TopBarContext = createContext<TopBarContextValue | null>(null);

export function TopBarProvider({ children }: { children: React.ReactNode }) {
  const [leftSlot, setLeftSlot] = useState<HTMLDivElement | null>(null);
  const [rightSlot, setRightSlot] = useState<HTMLDivElement | null>(null);
  const [activePortalCount, setActivePortalCount] = useState(0);

  const registerPortal = useCallback(() => {
    setActivePortalCount((c) => c + 1);
    return () => {
      setActivePortalCount((c) => Math.max(0, c - 1));
    };
  }, []);

  const value = useMemo<TopBarContextValue>(
    () => ({
      leftSlot,
      rightSlot,
      setLeftSlot,
      setRightSlot,
      activePortalCount,
      registerPortal
    }),
    [leftSlot, rightSlot, activePortalCount, registerPortal]
  );

  return <TopBarContext.Provider value={value}>{children}</TopBarContext.Provider>;
}

export function useTopBarContext(): TopBarContextValue | null {
  return useContext(TopBarContext);
}

export interface TopBarPortalProps {
  left?: React.ReactNode;
  right?: React.ReactNode;
}

export function TopBarPortal({ left, right }: TopBarPortalProps) {
  const ctx = useContext(TopBarContext);

  useLayoutEffect(() => {
    if (!ctx) return;
    return ctx.registerPortal();
  }, [ctx]);

  if (!ctx) {
    // Standalone fallback header when pages are rendered outside AppShell (e.g. unit tests)
    return (
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-line bg-bg px-3 md:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2">{left}</div>
        <div className="flex shrink-0 items-center gap-1.5">{right}</div>
      </header>
    );
  }

  return (
    <>
      {left && ctx.leftSlot ? createPortal(left, ctx.leftSlot) : null}
      {right && ctx.rightSlot ? createPortal(right, ctx.rightSlot) : null}
    </>
  );
}
