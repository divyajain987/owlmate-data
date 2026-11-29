import { Router } from 'express';
import { z } from 'zod';
import { requireScope, requireUser } from '../auth.js';
import { type Db, withTransaction } from '../db.js';
import type { EndUser } from '../service-auth.js';

const attemptBody = z.object({
  question_id: z.string().min(1),
  session_id: z.uuid().optional(),
  student_answer: z.string().max(10_000),
  marks_awarded: z.number().min(0),
  time_taken_s: z.number().int().min(0).optional(),
  ai_feedback: z.string().max(5_000).optional(),
});

const profileBody = z.object({
  name: z.string().max(120).optional(),
  email: z.email().optional(),
  grade: z.number().int().min(1).max(12).optional(),
  bot_persona: z.enum(['maa', 'strict_teacher', 'friendly_tutor']).optional(),
});

const studentId = z.uuid();

/** A student sees their own data, a parent sees their children's, an admin sees everyone's. */
async function canReadStudent(db: Db, user: EndUser, id: string): Promise<boolean> {
  if (user.role === 'admin' || user.id === id) return true;
  if (user.role !== 'parent') return false;
  const { rowCount } = await db.query('select 1 from profiles where id = $1 and parent_id = $2', [id, user.id]);
  return rowCount === 1;
}

export function studentsRouter(db: Db): Router {
  const router = Router();

  // Record a graded attempt for the calling student and update mastery in one transaction.
  router.post('/attempts', requireScope('attempts:write'), requireUser, async (req, res) => {
    const user = req.caller!.user!;
    if (user.role !== 'student') return res.status(403).json({ error: 'only students record attempts' });
    const body = attemptBody.parse(req.body);

    const result = await withTransaction(db, async (client) => {
      const question = await client.query(
        'select grade, subject, chapter_no, sub_topic, marks from questions where id = $1',
        [body.question_id],
      );
      if (question.rowCount === 0) return { status: 404 as const, body: { error: 'question not found' } };
      const q = question.rows[0];
      if (body.marks_awarded > q.marks) {
        return { status: 400 as const, body: { error: 'marks_awarded exceeds question marks' } };
      }

      await client.query(
        `insert into profiles (id, role) values ($1, $2) on conflict (id) do nothing`,
        [user.id, user.role],
      );
      const attempt = await client.query(
        `insert into attempts (student_id, question_id, session_id, student_answer, marks_awarded, max_marks,
           time_taken_s, ai_feedback)
         values ($1,$2,$3,$4,$5,$6,$7,$8)
         returning id, attempted_at`,
        [user.id, body.question_id, body.session_id ?? null, body.student_answer, body.marks_awarded, q.marks,
          body.time_taken_s ?? null, body.ai_feedback ?? null],
      );
      await client.query(
        `insert into mastery_scores (student_id, grade, subject, chapter_no, sub_topic,
           marks_awarded_total, marks_possible_total, attempts_count)
         values ($1,$2,$3,$4,$5,$6,$7,1)
         on conflict (student_id, grade, subject, chapter_no, sub_topic) do update set
           marks_awarded_total = mastery_scores.marks_awarded_total + excluded.marks_awarded_total,
           marks_possible_total = mastery_scores.marks_possible_total + excluded.marks_possible_total,
           attempts_count = mastery_scores.attempts_count + 1,
           last_updated = now()`,
        [user.id, q.grade, q.subject, q.chapter_no, q.sub_topic, body.marks_awarded, q.marks],
      );
      return { status: 201 as const, body: { ...attempt.rows[0], max_marks: q.marks } };
    });

    res.status(result.status).json(result.body);
  });

  // Mastery per sub-topic, weakest first.
  router.get('/students/:id/mastery', requireScope('progress:read'), requireUser, async (req, res) => {
    const id = studentId.parse(req.params.id);
    if (!(await canReadStudent(db, req.caller!.user!, id))) return res.status(403).json({ error: 'forbidden' });
    const { rows } = await db.query(
      `select grade, subject, chapter_no, sub_topic, attempts_count, last_updated,
              round(100 * marks_awarded_total / nullif(marks_possible_total, 0))::int as score_pct
         from mastery_scores where student_id = $1
        order by score_pct asc nulls first, attempts_count desc`,
      [id],
    );
    res.json({ student_id: id, mastery: rows });
  });

  router.get('/students/:id/attempts', requireScope('progress:read'), requireUser, async (req, res) => {
    const id = studentId.parse(req.params.id);
    if (!(await canReadStudent(db, req.caller!.user!, id))) return res.status(403).json({ error: 'forbidden' });
    const limit = z.coerce.number().int().min(1).max(200).default(50).parse(req.query.limit);
    const { rows } = await db.query(
      `select id, question_id, session_id, student_answer, marks_awarded, max_marks, time_taken_s,
              ai_feedback, attempted_at
         from attempts where student_id = $1 order by attempted_at desc limit $2`,
      [id, limit],
    );
    res.json({ student_id: id, attempts: rows });
  });

  // Create or update the caller's own profile. The role always comes from the verified token.
  router.put('/profiles/me', requireScope('profiles:write'), requireUser, async (req, res) => {
    const user = req.caller!.user!;
    const body = profileBody.parse(req.body);
    const { rows } = await db.query(
      `insert into profiles (id, role, name, email, grade, bot_persona)
       values ($1, $2, coalesce($3, ''), $4, $5, $6)
       on conflict (id) do update set
         role = excluded.role,
         name = coalesce($3, profiles.name),
         email = coalesce($4, profiles.email),
         grade = coalesce($5, profiles.grade),
         bot_persona = coalesce($6, profiles.bot_persona),
         updated_at = now()
       returning id, role, name, email, grade, bot_persona, parent_id`,
      [user.id, user.role, body.name ?? null, body.email ?? null, body.grade ?? null, body.bot_persona ?? null],
    );
    res.json(rows[0]);
  });

  return router;
}
