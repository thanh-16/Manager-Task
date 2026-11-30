export type TemplateKind = 'page' | 'task';

export type TemplateCategory = 'engineering' | 'product' | 'meetings' | 'operations' | 'general';

export interface WorkspaceTemplateDto {
  id: string;
  workspaceId: string | null;
  kind: TemplateKind;
  category: TemplateCategory;
  name: string;
  description: string;
  icon: string;
  defaultTitle: string;
  markdown: string;
  defaultStatusKey: string | null;
  defaultPriorityKey: string | null;
  isSystem: boolean;
  createdById: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export const BUILTIN_TEMPLATES: readonly WorkspaceTemplateDto[] = [
  {
    id: 'builtin-sprint-spec',
    workspaceId: null,
    kind: 'page',
    category: 'engineering',
    name: 'Đặc tả tính năng (Sprint Spec)',
    description: 'Khung đặc tả kỹ thuật đầy đủ mục tiêu, phạm vi, hợp đồng API và tiêu chí nghiệm thu.',
    icon: 'code',
    defaultTitle: 'Sprint Spec — [Tên tính năng]',
    markdown: [
      '# Đặc tả tính năng',
      '',
      '## 1. Bối cảnh & Mục tiêu',
      'Mô tả vấn đề nghiệp vụ cần giải quyết và chỉ số thành công đo được.',
      '',
      '## 2. Phạm vi triển khai',
      '- [ ] Luồng nghiệp vụ chính (Happy Path)',
      '- [ ] Xử lý lỗi & biên dữ liệu (Validation, RBAC, Concurrency)',
      '- [ ] Kiểm thử tự động (Unit / Integration / E2E)',
      '',
      '## 3. Hợp đồng API & Dữ liệu (3NF)',
      '- **Endpoint:** `POST /api/v1/...`',
      '- **Thay đổi CSDL:** Ghi rõ bảng, cột, khóa ngoại và chỉ mục cần thêm.',
      '',
      '> [!IMPORTANT] Khóa trang tài liệu (`is_locked`) sau khi Tech Lead và QA ký duyệt trước khi bắt đầu code.'
    ].join('\n'),
    defaultStatusKey: null,
    defaultPriorityKey: null,
    isSystem: true,
    createdById: null,
    createdAt: null,
    updatedAt: null
  },
  {
    id: 'builtin-meeting-notes',
    workspaceId: null,
    kind: 'page',
    category: 'meetings',
    name: 'Biên bản họp nhóm (Meeting Notes)',
    description: 'Ghi nhận thành phần tham dự, nội dung thảo luận, quyết định chốt và đầu việc phân công.',
    icon: 'book-open',
    defaultTitle: 'Biên bản họp — [Ngày / Chủ đề]',
    markdown: [
      '# Biên bản họp nhóm',
      '',
      '- **Thời gian:** YYYY-MM-DD',
      '- **Người chủ trì:** @Tên',
      '- **Thành phần tham dự:** Thành viên A, Thành viên B',
      '',
      '## 1. Nội dung trao đổi chính',
      '- Cập nhật tiến độ công việc hiện tại và các điểm nghẽn.',
      '- Rà soát rủi ro phát sinh trong tuần.',
      '',
      '## 2. Quyết định đã thống nhất',
      '- Ghi rõ quyết định cụ thể và lý do lựa chọn.',
      '',
      '## 3. Hành động tiếp theo (Action Items)',
      '- [ ] Đầu việc 1 — Người phụ trách — Hạn hoàn thành',
      '- [ ] Đầu việc 2 — Người phụ trách — Hạn hoàn thành'
    ].join('\n'),
    defaultStatusKey: null,
    defaultPriorityKey: null,
    isSystem: true,
    createdById: null,
    createdAt: null,
    updatedAt: null
  },
  {
    id: 'builtin-tech-rfc',
    workspaceId: null,
    kind: 'page',
    category: 'engineering',
    name: 'Đề xuất kiến trúc (RFC / ADR)',
    description: 'Mẫu chuẩn MADR để phân tích phương án kỹ thuật, trade-offs và phương án rollback.',
    icon: 'layers',
    defaultTitle: 'ADR — [Quyết định kiến trúc]',
    markdown: [
      '# Hồ sơ Quyết định Kiến trúc (ADR)',
      '',
      '- **Trạng thái:** Đang đề xuất (Proposed)',
      '- **Tác giả:** @Tên',
      '',
      '## 1. Vấn đề đặt ra',
      'Mô tả ràng buộc hiệu năng, bảo mật hoặc mở rộng thúc đẩy quyết định này.',
      '',
      '## 2. Các phương án xem xét',
      '- **Phương án A (Đề xuất):** Ưu điểm / Nhược điểm / Chi phí vận hành.',
      '- **Phương án B:** Ưu điểm / Nhược điểm.',
      '',
      '## 3. Hệ quả & Kế hoạch Rollback',
      '- Ảnh hưởng tới CSDL, API contract và pipeline CI/CD.',
      '- Cách hoàn tác an toàn nếu phát sinh sự cố trên production.'
    ].join('\n'),
    defaultStatusKey: null,
    defaultPriorityKey: null,
    isSystem: true,
    createdById: null,
    createdAt: null,
    updatedAt: null
  },
  {
    id: 'builtin-sprint-retro',
    workspaceId: null,
    kind: 'page',
    category: 'product',
    name: 'Tổng kết Sprint (Retrospective)',
    description: 'Nhìn lại điểm làm tốt, điểm cần cải thiện và hành động cải tiến cho Sprint tới.',
    icon: 'sparkles',
    defaultTitle: 'Sprint Retrospective — Sprint #[Số]',
    markdown: [
      '# Tổng kết Sprint',
      '',
      '## Điểm làm tốt (Keep)',
      '- Các thói quen, quy trình phối hợp mang lại kết quả tích cực.',
      '',
      '## Điểm cần cải thiện (Improve)',
      '- Các điểm nghẽn về review, kiểm thử hoặc giao tiếp cần tháo gỡ.',
      '',
      '## Hành động cam kết cho Sprint sau',
      '- [ ] Hành động cụ thể 1 (Người theo dõi)',
      '- [ ] Hành động cụ thể 2 (Người theo dõi)'
    ].join('\n'),
    defaultStatusKey: null,
    defaultPriorityKey: null,
    isSystem: true,
    createdById: null,
    createdAt: null,
    updatedAt: null
  },
  {
    id: 'builtin-bug-report',
    workspaceId: null,
    kind: 'task',
    category: 'engineering',
    name: 'Báo cáo lỗi (Bug Report)',
    description: 'Thẻ Task chuẩn báo lỗi gồm bước tái hiện, kết quả mong đợi, log lỗi và tiêu chí xác minh.',
    icon: 'shield',
    defaultTitle: '[Bug] Mô tả ngắn gọn lỗi',
    markdown: [
      '## Mô tả lỗi',
      'Tóm tắt hành vi sai và mức độ ảnh hưởng đến người dùng.',
      '',
      '## Các bước tái hiện',
      '1. Mở trang / gọi endpoint ...',
      '2. Nhập dữ liệu / thực hiện thao tác ...',
      '3. Quan sát lỗi xảy ra.',
      '',
      '## Kết quả thực tế vs Mong đợi',
      '- **Thực tế:** ...',
      '- **Mong đợi:** ...',
      '',
      '## Checklist nghiệm thu sau khi sửa',
      '- [ ] Đã xác định nguyên nhân gốc (Root Cause)',
      '- [ ] Đã viết test hồi quy (Regression Test)',
      '- [ ] Đã kiểm tra không ảnh hưởng tính năng liên quan'
    ].join('\n'),
    defaultStatusKey: 'todo',
    defaultPriorityKey: 'high',
    isSystem: true,
    createdById: null,
    createdAt: null,
    updatedAt: null
  },
  {
    id: 'builtin-feature-task',
    workspaceId: null,
    kind: 'task',
    category: 'product',
    name: 'Nhiệm vụ tính năng (Feature Task)',
    description: 'Thẻ Task triển khai tính năng có sẵn User Story, Acceptance Criteria và Checklist bàn giao.',
    icon: 'rocket',
    defaultTitle: '[Feature] Tên nhiệm vụ cần triển khai',
    markdown: [
      '## Mục tiêu nghiệp vụ',
      'Với vai trò là **[Vai trò]**, tôi muốn **[Hành động]** để **[Lợi ích]**.',
      '',
      '## Tiêu chí nghiệm thu (Acceptance Criteria)',
      '- [ ] Giao diện & API phản hồi đúng định dạng và phân quyền',
      '- [ ] Hỗ trợ đầy đủ Desktop & Mobile, không phát sinh lỗi Console',
      '- [ ] Đạt 100% kiểm thử tự động & cập nhật tài liệu liên quan'
    ].join('\n'),
    defaultStatusKey: 'backlog',
    defaultPriorityKey: 'medium',
    isSystem: true,
    createdById: null,
    createdAt: null,
    updatedAt: null
  }
];

export function getBuiltinTemplateById(id: string): WorkspaceTemplateDto | undefined {
  return BUILTIN_TEMPLATES.find((tpl) => tpl.id === id);
}
