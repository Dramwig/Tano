import { isActionableTask, isPlanCompleted, withPlanStatus, type PlanObjectLike, type WorkspaceObject } from '@tano.page/protocol';

export function laneOf(task: PlanObjectLike) {
  if (!isActionableTask(task)) throw new Error('仅支持任务');
  if (isPlanCompleted(task)) return 'done';
  const status = String(task.properties?.status ?? '').trim().toLowerCase();
  const doing = status ? ['doing', 'in-progress', 'in_progress', '进行中'].includes(status)
    : task.properties?.kanbanLane === 'doing';
  return doing ? 'doing' : 'todo';
}

export function moveTask(task: WorkspaceObject, lane: unknown) {
  if (task.archived || !isActionableTask(task)) throw new Error('任务已不可用');
  if (lane !== 'todo' && lane !== 'doing' && lane !== 'done') throw new Error('移动目标无效');
  const status = String(task.properties.status ?? '');
  const chinese = ['待处理', '进行中', '已阻塞', '已完成'].includes(status);
  const next = withPlanStatus(task, chinese ? { todo: '待处理', doing: '进行中', done: '已完成' }[lane] : lane);
  delete next.properties.kanbanLane;
  return next;
}

export function newTask(title: unknown, lane: string) {
  if (typeof title !== 'string' || !title.trim() || title.length > 200) throw new Error('请输入 1–200 字的任务名称');
  return { type: 'event', name: title.trim(), description: '', archived: false,
    properties: { checkable: true, completed: false, status: lane === 'doing' ? 'doing' : 'todo' } };
}
