import type { DB } from './db';
import type { CardItem, ListItem } from './shared/boardState';

// Builds the small "summary" objects that are sent to everyone watching a board.

export function loadCard(db: DB, cardId: string): { boardId: string; archived: boolean; card: CardItem } | null {
  const row = db
    .prepare(
      `SELECT id, list_id, board_id, title, issue_type, priority, story_points,
              sprint_id, position, due_at, rev, archived_at FROM cards WHERE id = ?`,
    )
    .get(cardId) as any;
  if (!row) return null;
  const ids = (sql: string) => (db.prepare(sql).all(cardId) as any[]).map((r) => r.v as string);
  const checklist = db
    .prepare('SELECT COUNT(*) AS total, COALESCE(SUM(done), 0) AS done FROM checklist_items WHERE card_id = ?')
    .get(cardId) as { total: number; done: number };
  const comments = db.prepare('SELECT COUNT(*) AS n FROM comments WHERE card_id = ?').get(cardId) as { n: number };
  return {
    boardId: row.board_id,
    archived: row.archived_at !== null,
    card: {
      id: row.id,
      listId: row.list_id,
      title: row.title,
      issueType: row.issue_type,
      priority: row.priority,
      storyPoints: row.story_points,
      sprintId: row.sprint_id,
      position: row.position,
      dueAt: row.due_at,
      rev: row.rev,
      assigneeIds: ids('SELECT user_id AS v FROM card_assignees WHERE card_id = ? ORDER BY user_id'),
      labelIds: ids('SELECT label_id AS v FROM card_labels WHERE card_id = ? ORDER BY label_id'),
      checklist: { done: checklist.done, total: checklist.total },
      commentCount: comments.n,
    },
  };
}

export function loadList(db: DB, listId: string): { boardId: string; list: ListItem } | null {
  const row = db.prepare('SELECT id, board_id, name, position FROM lists WHERE id = ?').get(listId) as any;
  return row ? { boardId: row.board_id, list: { id: row.id, name: row.name, position: row.position } } : null;
}
