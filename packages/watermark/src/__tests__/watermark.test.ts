import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { randomBytes } from '@paperguard/crypto';
import { buildEvaluationPaper, evaluateScenario } from '../eval.js';
import {
  encryptTracingReference,
  generateExamVariants,
  stripZeroWidth,
  traceLeak,
  validateExamPaper,
  withDecryptedTracingReference,
  type ExamPaper,
} from '../index.js';

function makeSamplePaper(): ExamPaper {
  return buildEvaluationPaper(40);
}

describe('packages/watermark', () => {
  it('validates exam paper schema and rejects invalid papers', () => {
    const paper = makeSamplePaper();
    expect(() => validateExamPaper(paper)).not.toThrow();

    // Reject duplicate question IDs
    const dupPaper = structuredClone(paper);
    dupPaper.sections[1]!.questions[0]!.id = dupPaper.sections[0]!.questions[0]!.id;
    expect(() => validateExamPaper(dupPaper)).toThrow();

    // Reject undeclared synonym slot
    const badSynPaper = structuredClone(paper);
    badSynPaper.sections[0]!.questions[0]!.synonymSlots = ['not_in_allowlist'];
    expect(() => validateExamPaper(badSynPaper)).toThrow();

    // Reject >2 sections
    const threeSec = structuredClone(paper);
    threeSec.sections.push({
      id: 'sec-3',
      title: 'Section III',
      questions: [structuredClone(paper.sections[0]!.questions[0]!)],
    });
    threeSec.sections[2]!.questions[0]!.id = 'Q999';
    expect(() => validateExamPaper(threeSec)).toThrow();
  });

  it('100 centres produce 100 distinct variants with verified answer keys and allowlist-only synonym swaps', () => {
    const paper = makeSamplePaper();
    const masterSeed = randomBytes(32);
    const centreIds = Array.from({ length: 100 }, (_, i) => `CENTRE-${i + 1}`);

    const { variants, tracingReference } = generateExamVariants(paper, {
      masterSeed,
      centreIds,
      seatsPerCentre: ['SEAT-01', 'SEAT-02'],
      assumedColluders: 3,
      codeLength: 160,
    });

    expect(variants.length).toBe(100);
    const uniqueRendered = new Set(variants.map((v) => v.renderedText));
    const uniqueStripped = new Set(variants.map((v) => stripZeroWidth(v.renderedText)));
    expect(uniqueRendered.size).toBe(100);
    expect(uniqueStripped.size).toBe(100);

    // Build set of all allowlist alternatives
    const allowedWordsBySlot = new Map<string, Set<string>>();
    for (const [k, list] of Object.entries(paper.synonymAllowlist)) {
      allowedWordsBySlot.set(k, new Set(list));
    }

    for (const v of variants) {
      // Every synonym swap must come strictly from the allowlist
      for (const sb of v.synonymBits) {
        expect(allowedWordsBySlot.get(sb.key)?.has(sb.chosenWord)).toBe(true);
      }

      // Every question in answerKey must match the rendered option and correct content case
      for (const sec of v.sections) {
        for (const q of sec.questions) {
          const entry = v.answerKey[q.id];
          expect(entry).toBeDefined();
          expect(entry!.correctOptionId).toBe(q.correctOptionId);
          expect(entry!.correctOptionIndex).toBe(q.correctOptionIndex);
          expect(q.options[q.correctOptionIndex]?.id).toBe(q.correctOptionId);
          expect(q.options[q.correctOptionIndex]?.text).toBe(entry!.correctOptionText);
        }
      }

      // Distinct seat marks derived per centre
      expect(v.seatMarks.length).toBe(2);
      expect(v.seatMarks[0]!.seatCodewordHex).not.toBe(v.seatMarks[1]!.seatCodewordHex);
    }

    expect(tracingReference.centreSignatures.length).toBe(100);
  });

  it('encrypts tracing reference and decrypts/zeroises in memory only', async () => {
    const paper = makeSamplePaper();
    const masterSeed = randomBytes(32);
    const refKey = randomBytes(32);
    const centreIds = Array.from({ length: 10 }, (_, i) => `C-${i}`);

    const { variants, tracingReference } = generateExamVariants(paper, {
      masterSeed,
      centreIds,
      assumedColluders: 2,
      codeLength: 120,
    });

    const encrypted = encryptTracingReference(tracingReference, refKey);
    expect(JSON.stringify(encrypted)).not.toContain('CENTRE');
    expect(JSON.stringify(encrypted)).not.toContain('codewords');

    let capturedCodewordRef: number[] | null = null;
    const result = await withDecryptedTracingReference(encrypted, refKey, (ref) => {
      capturedCodewordRef = ref.codebook.codewords[3]!;
      return traceLeak(stripZeroWidth(variants[3]!.renderedText), ref);
    });

    expect(result.rankedSuspects[0]!.centreIndex).toBe(3);
    // Codewords must be zeroised in memory after callback completes
    expect(capturedCodewordRef!.every((b) => b === 0)).toBe(true);

    // Wrong key fails
    await expect(
      withDecryptedTracingReference(encrypted, randomBytes(32), () => undefined),
    ).rejects.toThrow();
  });

  it('fast-check property: arbitrary seeds preserve answer-key correctness and allowlist swaps', () => {
    const paper = buildEvaluationPaper(10);
    const centreIds = ['C1', 'C2', 'C3', 'C4', 'C5'];

    fc.assert(
      fc.property(fc.uint8Array({ minLength: 32, maxLength: 32 }), (seed) => {
        const { variants } = generateExamVariants(paper, {
          masterSeed: seed,
          centreIds,
          assumedColluders: 2,
          codeLength: 40,
        });
        for (const v of variants) {
          for (const sec of v.sections) {
            for (const q of sec.questions) {
              const keyEntry = v.answerKey[q.id]!;
              expect(q.options[keyEntry.correctOptionIndex]?.id).toBe(keyEntry.correctOptionId);
            }
          }
        }
      }),
      { numRuns: 25 },
    );
  });

  it('traces synonym_normalised + order-shuffled leaks reliably via multi-bit content-level marks', () => {
    const stat = evaluateScenario('synonym_normalised', 30, 50);
    expect(stat.top1HitRate).toBeGreaterThanOrEqual(0.9);
    expect(stat.anyGuiltyFlaggedRate).toBeGreaterThanOrEqual(0.8);
    expect(stat.falseAccusationRate).toBeLessThanOrEqual(0.05);
  });

  it('rejects contentCases that alter answer-affecting numbers or change correctOptionId', () => {
    const base = makeSamplePaper();
    const numericChange = structuredClone(base);
    numericChange.sections[0]!.questions[0]!.contentCases = [
      { id: 'c0', substitutions: { val: '12' }, correctOptionId: 'A' },
      { id: 'c1', substitutions: { val: '45' }, correctOptionId: 'A' },
    ];
    expect(() => validateExamPaper(numericChange)).toThrow(/numeric digits/i);

    const answerFlip = structuredClone(base);
    answerFlip.sections[0]!.questions[0]!.contentCases![1]!.correctOptionId = 'B';
    expect(() => validateExamPaper(answerFlip)).toThrow(/must match question correctOptionId/i);

    const optNumAlter = structuredClone(base);
    optNumAlter.sections[0]!.questions[0]!.contentCases![0]!.optionOverrides = {
      A: 'Result alpha 999 units',
    };
    expect(() => validateExamPaper(optNumAlter)).toThrow(/altered numeric values/i);
  });

  it('verifies every variant preserves exact numbers, identical correct option identity, and equal difficulty across 100 centres', () => {
    const paper = makeSamplePaper();
    const origById = new Map(paper.sections.flatMap((s) => s.questions).map((q) => [q.id, q]));
    const { variants } = generateExamVariants(paper, {
      masterSeed: randomBytes(32),
      centreIds: Array.from({ length: 100 }, (_, i) => `CTR-${i}`),
      assumedColluders: 3,
      codeLength: 160,
    });

    for (const v of variants) {
      let earned = 0;
      let total = 0;
      for (const sec of v.sections) {
        for (const renderedQ of sec.questions) {
          const origQ = origById.get(renderedQ.id)!;
          // Numbers in question stem and options remain identical across every variant
          const origStemNums = (origQ.stem.replace(/\{\{[^}]+\}\}/g, '').match(/\d+/g) ?? []).join(
            ',',
          );
          const renStemNums = (stripZeroWidth(renderedQ.stem).match(/\d+/g) ?? []).join(',');
          expect(renStemNums).toBe(origStemNums);

          const keyEntry = v.answerKey[renderedQ.id]!;
          expect(keyEntry.correctOptionId).toBe(origQ.correctOptionId);
          expect(renderedQ.correctOptionId).toBe(origQ.correctOptionId);
          const origCorrect = origQ.options.find((o) => o.id === origQ.correctOptionId)!;
          const renCorrect = renderedQ.options[renderedQ.correctOptionIndex]!;
          expect(renCorrect.id).toBe(origQ.correctOptionId);
          expect(stripZeroWidth(renCorrect.text)).toContain(
            origCorrect.text.match(/\d+/)?.[0] ?? origCorrect.text,
          );

          total += renderedQ.marks;
          if (renCorrect.id === keyEntry.correctOptionId) earned += renderedQ.marks;
        }
      }
      expect(earned).toBe(total);
    }
  });
});
