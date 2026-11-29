import { Router } from 'express';
import { z } from 'zod';
import { requireScope } from '../auth.js';
import { type Db, withTransaction } from '../db.js';

const PUBLIC_COLUMNS = `id, grade, subject, chapter_no, chapter_title, sub_topic, type, difficulty,
  bloom_level, stem, options, marks, ncert_ref, tags`;

const FULL_COLUMNS = `${PUBLIC_COLUMNS}, correct_answer, marking_rubric, explanation, source, status`;

const LIVE_STATUSES = ['curated', 'ai_reviewed', 'featured'];

const listQuery = z.object({
  grade: z.coerce.number().int().min(1).max(12),
  subject: z.string().min(1).max(40),
  chapter: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const questionInput = z.object({
  id: z.string().regex(/^g\d+-[a-z]+-ch\d+-[a-z]+-\d+$/),
  grade: z.number().int().min(1).max(12),
  subject: z.string().min(1),
  chapter_no: z.number().int().min(1),
  chapter_title: z.string().optional(),
  sub_topic: z.string().min(1),
  type: z.enum(['mcq', 'short', 'long', 'true_false', 'fill_blank', 'match', 'diagram', 'source_based']),
  difficulty: z.enum(['easy', 'medium', 'hard']),
  bloom_level: z.enum(['remember', 'understand', 'apply', 'analyse', 'evaluate', 'create']),
  stem: z.string().min(10),
  options: z.array(z.object({ key: z.string().max(1), text: z.string() })).optional(),
  correct_answer: z.union([z.string(), z.array(z.string())]),
  marking_rubric: z.array(z.object({ point: z.string(), marks: z.number().min(0.5) })).optional(),
  explanation: z.string().min(10),
  marks: z.number().min(0.5).max(10),
  source: z.enum(['curated', 'ai_reviewed', 'featured']).default('curated'),
  status: z.enum(['curated', 'pending_review', 'ai_reviewed', 'featured', 'under_review', 'retired']).optional(),
  ncert_ref: z.string().optional(),
  tags: z.array(z.string()).default([]),
  created_at: z.string().optional(),
  contributor: z.string().optional(),
});

const upsertBody = z.object({ questions: z.array(questionInput).min(1).max(500) });

export function questionsRouter(db: Db): Router {
  const router = Router();

  // Questions without answers: safe to show a student before they attempt.
  router.get('/questions', requireScope('questions:read'), async (req, res) => {
    const q = listQuery.parse(req.query);
    const { rows } = await db.query(
      `select ${PUBLIC_COLUMNS} from questions
        where grade = $1 and subject = $2 and ($3::int is null or chapter_no = $3)
          and status = any($4)
        order by chapter_no, id
        limit $5`,
      [q.grade, q.subject, q.chapter ?? null, LIVE_STATUSES, q.limit],
    );
    res.json({ questions: rows });
  });

  // Full question including answer and rubric: for grading only.
  router.get('/questions/:id/full', requireScope('questions:read_answers'), async (req, res) => {
    const { rows } = await db.query(`select ${FULL_COLUMNS} from questions where id = $1`, [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'question not found' });
    res.json(rows[0]);
  });

  // Bulk upsert from the question bank sync job.
  router.put('/questions', requireScope('questions:write'), async (req, res) => {
    const { questions } = upsertBody.parse(req.body);
    await withTransaction(db, async (client) => {
      for (const q of questions) {
        await client.query(
          `insert into questions (id, grade, subject, chapter_no, chapter_title, sub_topic, type, difficulty,
             bloom_level, stem, options, correct_answer, marking_rubric, explanation, marks, source, status,
             ncert_ref, tags, contributor, created_at)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
           on conflict (id) do update set
             grade = excluded.grade, subject = excluded.subject, chapter_no = excluded.chapter_no,
             chapter_title = excluded.chapter_title, sub_topic = excluded.sub_topic, type = excluded.type,
             difficulty = excluded.difficulty, bloom_level = excluded.bloom_level, stem = excluded.stem,
             options = excluded.options, correct_answer = excluded.correct_answer,
             marking_rubric = excluded.marking_rubric, explanation = excluded.explanation,
             marks = excluded.marks, source = excluded.source, status = excluded.status,
             ncert_ref = excluded.ncert_ref, tags = excluded.tags, contributor = excluded.contributor,
             created_at = excluded.created_at, updated_at = now()`,
          [
            q.id, q.grade, q.subject, q.chapter_no, q.chapter_title ?? null, q.sub_topic, q.type, q.difficulty,
            q.bloom_level, q.stem, q.options ? JSON.stringify(q.options) : null, JSON.stringify(q.correct_answer),
            q.marking_rubric ? JSON.stringify(q.marking_rubric) : null, q.explanation, q.marks, q.source,
            q.status ?? q.source, q.ncert_ref ?? null, q.tags, q.contributor ?? null, q.created_at ?? null,
          ],
        );
      }
    });
    res.json({ upserted: questions.length });
  });

  return router;
}
