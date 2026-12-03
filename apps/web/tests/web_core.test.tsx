import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { Badge, getInitials } from '../src/components/Badge';
import { KanbanBoard } from '../src/components/KanbanBoard';
import { LoginPage } from '../src/pages/LoginPage';

describe('TeamDesk Web Core Components', () => {
  it('renders Badge and computes clean user initials', () => {
    render(<Badge color="blue">In Progress</Badge>);
    expect(screen.getByText('In Progress')).toBeInTheDocument();
    expect(getInitials('Quang Thanh')).toBe('QT');
    expect(getInitials('Quang Thanh (Admin)')).toBe('QT');
    expect(getInitials('Admin')).toBe('AD');
    expect(getInitials('')).toBe('?');
  });

  it('renders LoginPage with role quick-fill helpers and fills credentials accurately', () => {
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>
    );

    expect(screen.getByRole('heading', { name: 'Nghĩ là làm.' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Đăng nhập vào tài khoản TeamDesk' })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Member' }));

    const emailInput = screen.getByLabelText('Email nội bộ') as HTMLInputElement;
    const passInput = screen.getByLabelText('Mật khẩu') as HTMLInputElement;
    expect(emailInput.value).toBe('member@teamdesk.local');
    expect(passInput.value).toBe('Member@123456');
  });

  it('renders KanbanBoard columns, groups cards accurately, and fires select/quick-create callbacks', async () => {
    const onSelect = vi.fn();
    const onQuickCreate = vi.fn().mockResolvedValue(undefined);
    const onMove = vi.fn();

    render(
      <KanbanBoard
        items={[
          {
            id: 'item-1',
            databaseId: 'db-1',
            pageId: 'page-1',
            title: 'Deploy Production Docker',
            icon: 'check-square',
            isLocked: false,
            pageRowVersion: 1,
            statusKey: 'todo',
            priorityKey: 'high',
            assigneeId: 'u-1',
            assignee: { id: 'u-1', displayName: 'Quang Thanh', email: 'admin@teamdesk.local' },
            dueDate: null,
            position: 'V0',
            rowVersion: 1,
            openCommentCount: 2,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          }
        ]}
        statusOptions={[
          { key: 'todo', label: 'Todo', color: 'blue' },
          { key: 'done', label: 'Done', color: 'emerald' }
        ]}
        priorityOptions={[{ key: 'high', label: 'High', color: 'amber' }]}
        canWrite={true}
        onSelectItem={onSelect}
        onQuickCreate={onQuickCreate}
        onMoveItem={onMove}
      />
    );

    expect(screen.getByText('Todo')).toBeInTheDocument();
    expect(screen.getByText('Done')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Deploy Production Docker'));
    expect(onSelect).toHaveBeenCalledWith('item-1');

    fireEvent.click(screen.getByLabelText('Thêm task vào cột Todo'));
    const input = screen.getByPlaceholderText('Nhập tiêu đề task...');
    fireEvent.change(input, { target: { value: 'New Quick Task' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => {
      expect(onQuickCreate).toHaveBeenCalledWith('New Quick Task', 'todo');
    });
  });
});
