export interface CoverGradientPreset {
  id: string;
  label: string;
  css: string;
}

export const COVER_GRADIENT_PRESETS: readonly CoverGradientPreset[] = [
  {
    id: 'gradient:ocean-blue',
    label: 'Đại dương',
    css: 'linear-gradient(135deg, #2383e2 0%, #38bdf8 55%, #818cf8 100%)'
  },
  {
    id: 'gradient:warm-stone',
    label: 'Đá ấm',
    css: 'linear-gradient(135deg, #d6d3cb 0%, #e7e5df 50%, #c8c3b8 100%)'
  },
  {
    id: 'gradient:sunset-amber',
    label: 'Hoàng hôn',
    css: 'linear-gradient(135deg, #f59e0b 0%, #fb7185 55%, #f97316 100%)'
  },
  {
    id: 'gradient:forest-emerald',
    label: 'Rừng xanh',
    css: 'linear-gradient(135deg, #059669 0%, #34d399 55%, #0d9488 100%)'
  },
  {
    id: 'gradient:lavender-dusk',
    label: 'Oải hương',
    css: 'linear-gradient(135deg, #6366f1 0%, #a855f7 55%, #ec4899 100%)'
  },
  {
    id: 'gradient:rose-blush',
    label: 'Hồng phấn',
    css: 'linear-gradient(135deg, #f43f5e 0%, #fb923c 55%, #fda4af 100%)'
  },
  {
    id: 'gradient:midnight-slate',
    label: 'Đêm sâu',
    css: 'linear-gradient(135deg, #1e293b 0%, #334155 55%, #475569 100%)'
  },
  {
    id: 'gradient:aurora-mint',
    label: 'Cực quang',
    css: 'linear-gradient(135deg, #0ea5e9 0%, #2dd4bf 55%, #a7f3d0 100%)'
  }
];

export const DEFAULT_COVER_PRESET_ID = COVER_GRADIENT_PRESETS[0]!.id;

export function findCoverPreset(coverImage: string | null | undefined): CoverGradientPreset | null {
  const trimmed = coverImage?.trim();
  if (!trimmed || !trimmed.startsWith('gradient:')) return null;
  return (
    COVER_GRADIENT_PRESETS.find((preset) => preset.id === trimmed) ??
    COVER_GRADIENT_PRESETS[1]!
  );
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    if (typeof document !== 'undefined') {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', 'true');
      textarea.style.position = 'fixed';
      textarea.style.left = '-9999px';
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand('copy');
      document.body.removeChild(textarea);
      return copied;
    }
  } catch {
    return false;
  }
  return false;
}
