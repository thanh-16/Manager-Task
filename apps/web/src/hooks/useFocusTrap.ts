import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  'object',
  'embed',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])'
].join(',');

// Lightweight global focus history so modals containing React 19 <input autoFocus>
// (which commits focus before useEffect runs) can still restore focus to the triggering element
// without mutating React refs during the render phase.
let focusHistoryInstalled = false;
const recentFocusedElements: HTMLElement[] = [];

function ensureFocusHistoryListener(): void {
  if (focusHistoryInstalled || typeof document === 'undefined') return;
  focusHistoryInstalled = true;
  document.addEventListener(
    'focusin',
    (ev) => {
      const target = ev.target;
      if (!(target instanceof HTMLElement)) return;
      if (recentFocusedElements[recentFocusedElements.length - 1] === target) return;
      recentFocusedElements.push(target);
      if (recentFocusedElements.length > 8) {
        recentFocusedElements.shift();
      }
    },
    true
  );
}

function findPreviousExternalFocus(container: HTMLElement | null): HTMLElement | null {
  if (typeof document !== 'undefined') {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && (!container || !container.contains(active))) {
      return active;
    }
  }
  for (let i = recentFocusedElements.length - 1; i >= 0; i -= 1) {
    const candidate = recentFocusedElements[i];
    if (candidate && candidate.isConnected && (!container || !container.contains(candidate))) {
      return candidate;
    }
  }
  return null;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return candidates.filter((el) => {
    if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') {
      return false;
    }
    if (el.tabIndex < 0) return false;
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') {
        return false;
      }
    }
    return true;
  });
}

export interface UseFocusTrapOptions {
  isOpen: boolean;
  onEscape?: () => void;
  ignoreEscapeWhen?: () => boolean;
  captureEscape?: boolean;
  autoFocus?: boolean;
}

/**
 * Reusable WCAG 2.1 AA focus trap for dialogs & drawers (React 19 & StrictMode safe):
 * - Traps Tab / Shift+Tab inside the container while open
 * - Optionally closes on Escape (respecting defaultPrevented and top-most guards)
 * - Prioritizes [autofocus] / [data-autofocus] inputs before generic first focusable controls
 * - Restores focus to the previously active external element when closed or unmounted
 */
export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  options: UseFocusTrapOptions
): void {
  const { isOpen, onEscape, ignoreEscapeWhen, captureEscape = false, autoFocus = true } = options;

  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;
  const ignoreEscapeWhenRef = useRef(ignoreEscapeWhen);
  ignoreEscapeWhenRef.current = ignoreEscapeWhen;
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    ensureFocusHistoryListener();
  }, []);

  useEffect(() => {
    if (!isOpen) return;

    const container = containerRef.current;
    if (!previousFocusRef.current || !previousFocusRef.current.isConnected) {
      previousFocusRef.current = findPreviousExternalFocus(container);
    }

    if (autoFocus && container && !container.contains(document.activeElement)) {
      const preferred = container.querySelector<HTMLElement>('[autofocus], [data-autofocus]');
      if (preferred && !preferred.hasAttribute('disabled')) {
        preferred.focus();
      } else {
        const focusables = getFocusableElements(container);
        if (focusables.length > 0) {
          focusables[0]!.focus();
        } else {
          if (!container.hasAttribute('tabindex')) {
            container.setAttribute('tabindex', '-1');
          }
          container.focus();
        }
      }
    }

    function handleKeyDown(e: KeyboardEvent) {
      const el = containerRef.current;
      if (!el) return;

      if (e.key === 'Escape' && onEscapeRef.current) {
        if (e.defaultPrevented || ignoreEscapeWhenRef.current?.()) {
          return;
        }
        e.preventDefault();
        if (captureEscape) {
          e.stopImmediatePropagation();
          e.stopPropagation();
        }
        onEscapeRef.current();
        return;
      }

      if (e.key !== 'Tab') return;
      if (ignoreEscapeWhenRef.current?.()) return;

      const focusables = getFocusableElements(el);
      if (focusables.length === 0) {
        e.preventDefault();
        el.focus();
        return;
      }

      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement as HTMLElement | null;

      if (e.shiftKey) {
        if (!active || active === first || !el.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (!active || active === last || !el.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown, { capture: captureEscape });
    return () => {
      window.removeEventListener('keydown', handleKeyDown, { capture: captureEscape });
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected && typeof prev.focus === 'function') {
        prev.focus();
      }
    };
  }, [isOpen, containerRef, captureEscape, autoFocus]);
}
