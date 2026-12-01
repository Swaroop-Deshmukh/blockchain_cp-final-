import { z } from 'zod';

export const SynonymSlotSchema = z.object({
  id: z.string().min(1),
  base: z.string().min(1),
  alternatives: z.array(z.string().min(1)).min(1),
});

export const ContentCaseSchema = z.object({
  id: z.string().min(1),
  substitutions: z.record(z.string(), z.string()),
  optionOverrides: z.record(z.string(), z.string()).optional(),
  correctOptionId: z.string().min(1).optional(),
});

export const QuestionOptionSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
});

export const QuestionSchema = z.object({
  id: z.string().min(1),
  stem: z.string().min(1),
  options: z.array(QuestionOptionSchema).min(2),
  correctOptionId: z.string().min(1),
  synonymSlots: z.array(z.string().min(1)).optional(),
  contentCases: z.array(ContentCaseSchema).optional(),
  marks: z.number().positive().default(1),
});

export const SectionSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  questions: z.array(QuestionSchema).min(1),
});

export const ExamPaperSchema = z
  .object({
    examId: z.string().min(1),
    title: z.string().min(1),
    version: z.string().min(1),
    synonymAllowlist: z.record(z.string(), z.array(z.string().min(1)).min(1)),
    sections: z.array(SectionSchema).min(1).max(2),
  })
  .superRefine((paper, ctx) => {
    const seenQuestionIds = new Set<string>();

    for (const [sIdx, section] of paper.sections.entries()) {
      for (const [qIdx, q] of section.questions.entries()) {
        if (seenQuestionIds.has(q.id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['sections', sIdx, 'questions', qIdx, 'id'],
            message: `Duplicate question id: ${q.id}`,
          });
        }
        seenQuestionIds.add(q.id);

        const optionIds = new Set(q.options.map((o) => o.id));
        if (optionIds.size !== q.options.length) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['sections', sIdx, 'questions', qIdx, 'options'],
            message: `Duplicate option ids in question ${q.id}`,
          });
        }
        if (!optionIds.has(q.correctOptionId)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['sections', sIdx, 'questions', qIdx, 'correctOptionId'],
            message: `correctOptionId ${q.correctOptionId} missing from options in question ${q.id}`,
          });
        }

        if (q.synonymSlots) {
          for (const slotKey of q.synonymSlots) {
            if (!paper.synonymAllowlist[slotKey]) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['sections', sIdx, 'questions', qIdx, 'synonymSlots'],
                message: `Synonym slot "${slotKey}" is not in synonymAllowlist`,
              });
            }
          }
        }

        if (q.contentCases) {
          for (const [cIdx, cCase] of q.contentCases.entries()) {
            if (cCase.correctOptionId && cCase.correctOptionId !== q.correctOptionId) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: [
                  'sections',
                  sIdx,
                  'questions',
                  qIdx,
                  'contentCases',
                  cIdx,
                  'correctOptionId',
                ],
                message: `contentCase correctOptionId (${cCase.correctOptionId}) must match question correctOptionId (${q.correctOptionId}) to preserve identical answer keys`,
              });
            } else if (cCase.correctOptionId && !optionIds.has(cCase.correctOptionId)) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: [
                  'sections',
                  sIdx,
                  'questions',
                  qIdx,
                  'contentCases',
                  cIdx,
                  'correctOptionId',
                ],
                message: `contentCase correctOptionId ${cCase.correctOptionId} missing in question ${q.id}`,
              });
            }
          }

          if (q.contentCases.length > 1) {
            const allKeys = new Set<string>();
            for (const cCase of q.contentCases) {
              for (const k of Object.keys(cCase.substitutions)) allKeys.add(k);
            }
            for (const key of allKeys) {
              const vals = q.contentCases.map((c) => c.substitutions[key] ?? '');
              const distinct = new Set(vals);
              if (distinct.size > 1 && vals.some((v) => /\d/.test(v))) {
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  path: ['sections', sIdx, 'questions', qIdx, 'contentCases'],
                  message: `contentCases key "${key}" contains numeric digits across variants; changing answer-affecting numbers is disallowed to preserve equal difficulty`,
                });
              }
            }

            const optOverrideKeys = new Set<string>();
            for (const cCase of q.contentCases) {
              if (cCase.optionOverrides) {
                for (const k of Object.keys(cCase.optionOverrides)) optOverrideKeys.add(k);
              }
            }
            for (const optId of optOverrideKeys) {
              const baseText = q.options.find((o) => o.id === optId)?.text ?? '';
              const baseNums = (baseText.match(/\d+(?:\.\d+)?/g) ?? []).join(',');
              for (const [cIdx, cCase] of q.contentCases.entries()) {
                const ov = cCase.optionOverrides?.[optId];
                if (ov !== undefined) {
                  const ovNums = (ov.match(/\d+(?:\.\d+)?/g) ?? []).join(',');
                  if (ovNums !== baseNums) {
                    ctx.addIssue({
                      code: z.ZodIssueCode.custom,
                      path: [
                        'sections',
                        sIdx,
                        'questions',
                        qIdx,
                        'contentCases',
                        cIdx,
                        'optionOverrides',
                      ],
                      message: `contentCase optionOverrides for ${optId} altered numeric values (${baseNums} -> ${ovNums})`,
                    });
                  }
                }
              }
            }
          }
        }
      }
    }
  });

export type QuestionOption = z.infer<typeof QuestionOptionSchema>;
export type ContentCase = z.infer<typeof ContentCaseSchema>;
export type Question = z.infer<typeof QuestionSchema>;
export type Section = z.infer<typeof SectionSchema>;
export type ExamPaper = z.infer<typeof ExamPaperSchema>;

export function validateExamPaper(input: unknown): ExamPaper {
  return ExamPaperSchema.parse(input);
}
