import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Shuffle, Trash2 } from 'lucide-react';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

export interface EmojiOption {
  emoji: string;
  name: string;
  keywords: string;
}

interface EmojiCategory {
  id: string;
  label: string;
  items: EmojiOption[];
}

export const EMOJI_CATEGORIES: readonly EmojiCategory[] = [
  {
    id: 'popular',
    label: 'Phổ biến',
    items: [
      { emoji: '📄', name: 'Tài liệu', keywords: 'tai lieu doc page document' },
      { emoji: '📝', name: 'Ghi chú', keywords: 'ghi chu note memo write' },
      { emoji: '📌', name: 'Ghim', keywords: 'ghim pin important' },
      { emoji: '⭐', name: 'Ngôi sao', keywords: 'ngoi sao star favorite' },
      { emoji: '🔥', name: 'Nổi bật', keywords: 'noi bat fire hot sprint' },
      { emoji: '🚀', name: 'Tên lửa', keywords: 'ten lua rocket launch ship' },
      { emoji: '💡', name: 'Ý tưởng', keywords: 'y tuong idea bulb' },
      { emoji: '✅', name: 'Hoàn thành', keywords: 'hoan thanh done check' },
      { emoji: '🎯', name: 'Mục tiêu', keywords: 'muc tieu target goal okr' },
      { emoji: '📚', name: 'Sách kiến thức', keywords: 'sach kien thuc wiki docs book' },
      { emoji: '🛠️', name: 'Công cụ', keywords: 'cong cu tool build' },
      { emoji: '✨', name: 'Lấp lánh', keywords: 'lap lanh sparkle new polish' }
    ]
  },
  {
    id: 'work',
    label: 'Công việc & Kế hoạch',
    items: [
      { emoji: '📋', name: 'Bảng việc', keywords: 'bang viec clipboard checklist' },
      { emoji: '📊', name: 'Biểu đồ cột', keywords: 'bieu do cot chart metrics' },
      { emoji: '📈', name: 'Tăng trưởng', keywords: 'tang truong growth trend' },
      { emoji: '📉', name: 'Giảm sút', keywords: 'giam sut chart down' },
      { emoji: '🗓️', name: 'Lịch trình', keywords: 'lich trinh calendar schedule' },
      { emoji: '⏰', name: 'Hạn chót', keywords: 'han chot deadline clock time' },
      { emoji: '🧭', name: 'La bàn', keywords: 'la ban compass roadmap' },
      { emoji: '🧩', name: 'Mảnh ghép', keywords: 'manh ghep puzzle module' },
      { emoji: '🗂️', name: 'Hồ sơ', keywords: 'ho so folder index' },
      { emoji: '📁', name: 'Thư mục', keywords: 'thu muc folder directory' },
      { emoji: '🔖', name: 'Đánh dấu', keywords: 'danh dau bookmark' },
      { emoji: '🏷️', name: 'Nhãn', keywords: 'nhan tag label' }
    ]
  },
  {
    id: 'tech',
    label: 'Kỹ thuật & Sản phẩm',
    items: [
      { emoji: '💻', name: 'Máy tính', keywords: 'may tinh laptop dev code' },
      { emoji: '🖥️', name: 'Màn hình', keywords: 'man hinh desktop monitor' },
      { emoji: '⚙️', name: 'Cài đặt', keywords: 'cai dat gear settings config' },
      { emoji: '🔧', name: 'Cờ lê', keywords: 'co le wrench fix' },
      { emoji: '🧪', name: 'Thử nghiệm', keywords: 'thu nghiem test lab qa' },
      { emoji: '🐛', name: 'Lỗi phần mềm', keywords: 'loi phan mem bug issue' },
      { emoji: '🔒', name: 'Khóa bảo mật', keywords: 'khoa bao mat lock security' },
      { emoji: '🛡️', name: 'Lá chắn', keywords: 'la chan shield protect' },
      { emoji: '🌐', name: 'Toàn cầu', keywords: 'toan cau globe web api' },
      { emoji: '📡', name: 'Kết nối', keywords: 'ket noi signal realtime ws' },
      { emoji: '🗄️', name: 'Cơ sở dữ liệu', keywords: 'co so du lieu database storage' },
      { emoji: '🤖', name: 'Trợ lý AI', keywords: 'tro ly ai robot agent mcp' }
    ]
  },
  {
    id: 'status',
    label: 'Trạng thái & Cảnh báo',
    items: [
      { emoji: '🟢', name: 'Chấm xanh lá', keywords: 'xanh la green ok active' },
      { emoji: '🟡', name: 'Chấm vàng', keywords: 'vang yellow pending' },
      { emoji: '🟠', name: 'Chấm cam', keywords: 'cam orange progress' },
      { emoji: '🔴', name: 'Chấm đỏ', keywords: 'do red blocked urgent' },
      { emoji: '🟣', name: 'Chấm tím', keywords: 'tim purple review' },
      { emoji: '⚠️', name: 'Cảnh báo', keywords: 'canh bao warning alert' },
      { emoji: '❗', name: 'Chú ý', keywords: 'chu y exclamation critical' },
      { emoji: '💬', name: 'Thảo luận', keywords: 'thao luan comment chat' },
      { emoji: '📢', name: 'Thông báo', keywords: 'thong bao announce' },
      { emoji: '🔔', name: 'Chuông', keywords: 'chuong bell notification' },
      { emoji: '🏆', name: 'Cúp chiến thắng', keywords: 'cup chien thang trophy milestone' },
      { emoji: '🎉', name: 'Chúc mừng', keywords: 'chuc mung party release' }
    ]
  },
  {
    id: 'creative',
    label: 'Sáng tạo & Thiết kế',
    items: [
      { emoji: '🎨', name: 'Bảng màu', keywords: 'bang mau design ui art' },
      { emoji: '✏️', name: 'Bút chì', keywords: 'but chi pencil edit' },
      { emoji: '📐', name: 'Thước kẻ', keywords: 'thuoc ke spec layout' },
      { emoji: '🧠', name: 'Não bộ', keywords: 'nao bo brain brainstorm' },
      { emoji: '🪄', name: 'Đũa thần', keywords: 'dua than magic polish' },
      { emoji: '🌈', name: 'Cầu vồng', keywords: 'cau vong rainbow color' },
      { emoji: '📷', name: 'Máy ảnh', keywords: 'may anh camera photo' },
      { emoji: '🎬', name: 'Phim ảnh', keywords: 'phim anh video demo' },
      { emoji: '🎵', name: 'Âm nhạc', keywords: 'am nhac music audio' },
      { emoji: '📖', name: 'Sách mở', keywords: 'sach mo handbook guide' },
      { emoji: '🗺️', name: 'Bản đồ', keywords: 'ban do map architecture' },
      { emoji: '🏛️', name: 'Kiến trúc', keywords: 'kien truc pillar governance' }
    ]
  },
  {
    id: 'people',
    label: 'Đội nhóm & Biểu cảm',
    items: [
      { emoji: '👥', name: 'Đội nhóm', keywords: 'doi nhom team members' },
      { emoji: '👤', name: 'Thành viên', keywords: 'thanh vien user person' },
      { emoji: '👋', name: 'Xin chào', keywords: 'xin chao wave welcome' },
      { emoji: '👍', name: 'Đồng ý', keywords: 'dong y thumbs up approve' },
      { emoji: '🙌', name: 'Hoan hô', keywords: 'hoan ho celebrate' },
      { emoji: '🤝', name: 'Hợp tác', keywords: 'hop tac handshake partner' },
      { emoji: '❤️', name: 'Trái tim đỏ', keywords: 'trai tim heart love' },
      { emoji: '💙', name: 'Trái tim xanh', keywords: 'trai tim xanh blue heart' },
      { emoji: '💚', name: 'Trái tim lá', keywords: 'trai tim la green heart' },
      { emoji: '🌟', name: 'Sao sáng', keywords: 'sao sang highlight' },
      { emoji: '⚡', name: 'Tia sét', keywords: 'tia set fast lightning' },
      { emoji: '☕', name: 'Cà phê', keywords: 'ca phe coffee standup' }
    ]
  }
];

export const DEFAULT_QUICK_EMOJIS: readonly string[] = [
  '📄',
  '📝',
  '🚀',
  '💡',
  '🎯',
  '📋',
  '⚙️',
  '🔥'
];

const ALL_EMOJIS: readonly EmojiOption[] = EMOJI_CATEGORIES.flatMap((c) => c.items);

function normalizeSearch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

export interface EmojiIconPickerProps {
  open: boolean;
  value: string | null;
  onSelect: (emoji: string | null) => void;
  onClose: () => void;
  triggerRef?: React.RefObject<HTMLElement | null>;
  align?: 'left' | 'right';
  className?: string;
}

export function EmojiIconPicker({
  open,
  value,
  onSelect,
  onClose,
  triggerRef,
  align = 'left',
  className = ''
}: EmojiIconPickerProps) {
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (containerRef.current?.contains(target)) return;
      if (triggerRef?.current?.contains(target)) return;
      onClose();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (event.defaultPrevented || useWorkspaceStore.getState().commandPaletteOpen) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open, onClose, triggerRef]);

  const filteredCategories = useMemo(() => {
    const q = normalizeSearch(query);
    if (!q) return EMOJI_CATEGORIES;
    return EMOJI_CATEGORIES.map((category) => ({
      ...category,
      items: category.items.filter((item) => {
        const haystack = normalizeSearch(`${item.name} ${item.keywords} ${item.emoji}`);
        return haystack.includes(q);
      })
    })).filter((category) => category.items.length > 0);
  }, [query]);

  if (!open) return null;

  const handleRandom = () => {
    const pool = ALL_EMOJIS.filter((item) => item.emoji !== value);
    const chosen = pool[Math.floor(Math.random() * pool.length)] ?? ALL_EMOJIS[0]!;
    onSelect(chosen.emoji);
    onClose();
  };

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-label="Chọn biểu tượng"
      className={`absolute top-full z-50 mt-1.5 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-line bg-bg p-2.5 shadow-xl ${
        align === 'right' ? 'right-0' : 'left-0'
      } ${className}`}
    >
      <div className="mb-2 flex items-center gap-1.5">
        <input
          ref={inputRef}
          type="text"
          aria-label="Tìm biểu tượng"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Tìm biểu tượng..."
          className="h-8 min-w-0 flex-1 rounded-md border border-line bg-surface px-2.5 text-xs text-ink placeholder:text-muted focus:border-accent focus:bg-bg focus:outline-none"
        />
        <button
          type="button"
          title="Ngẫu nhiên"
          aria-label="Ngẫu nhiên"
          onClick={handleRandom}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line bg-surface text-muted hover:bg-surface-hover hover:text-ink"
        >
          <Shuffle className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        {value && (
          <button
            type="button"
            title="Gỡ biểu tượng"
            aria-label="Gỡ biểu tượng"
            onClick={() => {
              onSelect(null);
              onClose();
            }}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-line bg-surface px-2 text-xs text-muted hover:border-danger/30 hover:bg-danger-soft hover:text-danger"
          >
            <Trash2 className="h-3 w-3" aria-hidden="true" />
            <span>Gỡ</span>
          </button>
        )}
      </div>

      <div className="max-h-60 space-y-2.5 overflow-y-auto pr-0.5">
        {filteredCategories.length === 0 ? (
          <p className="py-4 text-center text-xs text-muted">Không tìm thấy biểu tượng phù hợp.</p>
        ) : (
          filteredCategories.map((category) => (
            <div key={category.id}>
              <div className="mb-1 px-1 text-[11px] font-medium text-muted">{category.label}</div>
              <div className="grid grid-cols-8 gap-0.5">
                {category.items.map((item) => {
                  const selected = value === item.emoji;
                  return (
                    <button
                      key={`${category.id}-${item.emoji}`}
                      type="button"
                      aria-label={item.name}
                      title={item.name}
                      onClick={() => {
                        onSelect(item.emoji);
                        onClose();
                      }}
                      className={`inline-flex h-8 w-8 items-center justify-center rounded-md text-lg leading-none transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-accent ${
                        selected ? 'bg-accent-soft ring-1 ring-accent' : ''
                      }`}
                    >
                      {item.emoji}
                    </button>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
