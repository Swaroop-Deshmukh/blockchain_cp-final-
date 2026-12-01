import { sha256, utf8ToBytes } from '@paperguard/crypto';
import type { ExamPaper, Question } from './schema.js';
import { validateExamPaper } from './schema.js';
import type { TardosCodebook } from './tardos.js';
import { createSeededRng, deriveSeatCodeword, generateTardosCodebook } from './tardos.js';

export const ZW_ZERO = '\u200B';
export const ZW_ONE = '\u200C';
export const ZW_DELIM = '\u200D';

export interface RenderedQuestion {
  id: string;
  stem: string;
  options: Array<{ id: string; text: string }>;
  correctOptionId: string;
  correctOptionIndex: number;
  marks: number;
}

export interface RenderedSection {
  id: string;
  title: string;
  questions: RenderedQuestion[];
}

export interface AnswerKeyEntry {
  questionId: string;
  sectionId: string;
  correctOptionId: string;
  correctOptionIndex: number;
  correctOptionText: string;
}

export interface SeatMarkRecord {
  seatId: string;
  seatCodewordHex: string;
  zeroWidthPayload: string;
}

export interface CentreVariant {
  centreIndex: number;
  centreId: string;
  sections: RenderedSection[];
  answerKey: Record<string, AnswerKeyEntry>;
  renderedText: string;
  questionOrderBySection: Record<string, string[]>;
  optionOrderByQuestion: Record<string, string[]>;
  synonymBits: Array<{ slotId: string; key: string; bit: 0 | 1; chosenWord: string }>;
  contentBits: Array<{ questionId: string; caseId: string; bit: 0 | 1 }>;
  zeroWidthTagHex: string;
  seatMarks: SeatMarkRecord[];
}

export interface QuestionSlotMap {
  questionId: string;
  sectionId: string;
  canonicalTokens: string[];
  synonymBitPositions: Array<{ bitIndex: number; key: string; word0: string; word1: string }>;
  contentBitPosition?: {
    bitIndex: number;
    case0Tokens: string[];
    case1Tokens: string[];
  };
  contentBitPositions?: Array<{
    bitIndex: number;
    case0Tokens: string[];
    case1Tokens: string[];
  }>;
  optionTextsById: Record<string, string[]>;
}

export interface CentreSignature {
  centreIndex: number;
  centreId: string;
  zeroWidthTagBits: number[];
  questionOrderBySection: Record<string, string[]>;
  optionOrderByQuestion: Record<string, string[]>;
  seatCodewordDigests: Record<string, string>;
}

export interface SeatCodewordEntry {
  centreId: string;
  seatId: string;
  codewordDigest: string;
}

export interface TracingReference {
  version: 1;
  examId: string;
  paper: ExamPaper;
  codebook: {
    centreCount: number;
    assumedColluders: number;
    codeLength: number;
    biases: number[];
    codewords: number[][];
    threshold: number;
  };
  slotMaps: QuestionSlotMap[];
  centreSignatures: CentreSignature[];
  seatCodewordTable?: SeatCodewordEntry[];
}

export function encodeZeroWidthBits(bits: readonly number[]): string {
  let body = '';
  for (const b of bits) {
    body += b === 1 ? ZW_ONE : ZW_ZERO;
  }
  return `${ZW_DELIM}${body}${ZW_DELIM}`;
}

export function extractZeroWidthBitBlocks(text: string): number[][] {
  const blocks: number[][] = [];
  const regex = new RegExp(`${ZW_DELIM}([${ZW_ZERO}${ZW_ONE}]+)${ZW_DELIM}`, 'g');
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const raw = match[1] ?? '';
    const bits: number[] = [];
    for (const ch of raw) {
      bits.push(ch === ZW_ONE ? 1 : 0);
    }
    blocks.push(bits);
  }
  return blocks;
}

export function stripZeroWidth(text: string): string {
  return text.replace(/(?:\u200B|\u200C|\u200D|\uFEFF)/g, '');
}

function deterministicShuffle<T>(items: readonly T[], seed: Uint8Array, context: string): T[] {
  const rng = createSeededRng(seed, context);
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = rng.nextInt(i + 1);
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

function applyTemplateSubstitutions(text: string, subs: Record<string, string>): string {
  return text.replace(/\{\{([a-zA-Z0-9_.-]+)\}\}/g, (full, key: string) => {
    const val = subs[key];
    return val !== undefined ? val : full;
  });
}

function applyAllowlistedSynonyms(
  text: string,
  allowlist: Record<string, string[]>,
  question: Question,
  chooseBit: (key: string) => { bit: 0 | 1; chosen: string },
): string {
  let out = text;

  // Replace explicit {{syn:key}} placeholders strictly from allowlist
  out = out.replace(/\{\{syn:([a-zA-Z0-9_.-]+)\}\}/g, (_full, key: string) => {
    const choices = allowlist[key];
    if (!choices || choices.length === 0) {
      throw new Error(`Synonym key "${key}" missing from paper synonymAllowlist`);
    }
    const { chosen } = chooseBit(key);
    if (!choices.includes(chosen)) {
      throw new Error(`Chosen synonym "${chosen}" is not in allowlist for "${key}"`);
    }
    return chosen;
  });

  // Also replace declared question.synonymSlots matching choices[0] word boundaries
  if (question.synonymSlots) {
    for (const key of question.synonymSlots) {
      const choices = allowlist[key];
      if (!choices || choices.length === 0) {
        throw new Error(`Synonym slot "${key}" missing from paper synonymAllowlist`);
      }
      const baseWord = choices[0]!;
      const escaped = baseWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`\\b${escaped}\\b`);
      if (regex.test(out)) {
        const { chosen } = chooseBit(key);
        if (!choices.includes(chosen)) {
          throw new Error(`Chosen synonym "${chosen}" is not in allowlist for "${key}"`);
        }
        out = out.replace(regex, chosen);
      }
    }
  }

  return out;
}

function buildZeroWidthTagBits(centreIndex: number, codeword: Uint8Array): number[] {
  // 10-bit centreIndex + first 22 bits of Tardos codeword = 32 bits
  const bits: number[] = [];
  for (let i = 9; i >= 0; i--) {
    bits.push((centreIndex >> i) & 1);
  }
  for (let i = 0; i < 22; i++) {
    bits.push(codeword[i % codeword.length] ?? 0);
  }
  return bits;
}

function tokenizeCanonical(text: string): string[] {
  return stripZeroWidth(text)
    .replace(/\{\{[^}]+\}\}/g, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3);
}

function injectZeroWidthIntoStem(stem: string, zwPayload: string): string {
  const spaceIdx = stem.indexOf(' ');
  if (spaceIdx === -1) {
    return `${stem}${zwPayload}`;
  }
  return `${stem.slice(0, spaceIdx)}${zwPayload}${stem.slice(spaceIdx)}`;
}

export function injectSeatMarkIntoSection(
  section: RenderedSection,
  zeroWidthPayload: string,
): RenderedSection {
  if (!zeroWidthPayload || section.questions.length === 0) return section;
  return {
    ...section,
    questions: section.questions.map((q, idx) =>
      idx === 0 ? { ...q, stem: `${q.stem}${zeroWidthPayload}` } : q,
    ),
  };
}

export function renderVariantText(sections: readonly RenderedSection[]): string {
  const lines: string[] = [];
  for (const sec of sections) {
    lines.push(`## ${sec.title}`);
    for (let i = 0; i < sec.questions.length; i++) {
      const q = sec.questions[i]!;
      lines.push(`Q${i + 1}. ${q.stem}`);
      const labels = ['A', 'B', 'C', 'D', 'E', 'F'];
      for (let o = 0; o < q.options.length; o++) {
        const label = labels[o] ?? String(o + 1);
        lines.push(`  (${label}) ${q.options[o]!.text}`);
      }
    }
  }
  return lines.join('\n');
}

export interface GenerateVariantsOptions {
  masterSeed: Uint8Array;
  centreIds: string[];
  seatsPerCentre?: string[];
  assumedColluders?: number;
  codeLength?: number;
  renderCentreIndices?: number[];
}

export interface GenerateVariantsResult {
  codebook: TardosCodebook;
  variants: CentreVariant[];
  tracingReference: TracingReference;
}

/**
 * Generates per-centre watermarked exam variants (all 5 layers) with verified per-variant answer keys
 * and builds the TracingReference used for post-exam leak forensics.
 */
export function generateExamVariants(
  inputPaper: ExamPaper,
  options: GenerateVariantsOptions,
): GenerateVariantsResult {
  const paper = validateExamPaper(inputPaper);
  if (options.centreIds.length < 2) {
    throw new RangeError('Need at least 2 centres for variant watermarking');
  }

  const codebook = generateTardosCodebook(options.masterSeed, {
    centreCount: options.centreIds.length,
    assumedColluders: options.assumedColluders ?? 3,
    codeLength: options.codeLength,
  });

  // Build deterministic canonical slot map across the unshuffled paper
  const slotMaps: QuestionSlotMap[] = [];
  let globalBitCursor = 0;
  const questionSlotById = new Map<string, QuestionSlotMap>();

  for (const section of paper.sections) {
    for (const q of section.questions) {
      const synonymBitPositions: QuestionSlotMap['synonymBitPositions'] = [];

      // Discover all synonym placeholders + declared synonymSlots in deterministic order
      const foundKeys: string[] = [];
      const placeholderMatches = [
        ...q.stem.matchAll(/\{\{syn:([a-zA-Z0-9_.-]+)\}\}/g),
        ...q.options.flatMap((o) => [...o.text.matchAll(/\{\{syn:([a-zA-Z0-9_.-]+)\}\}/g)]),
      ];
      for (const m of placeholderMatches) {
        const k = m[1]!;
        if (!foundKeys.includes(k)) foundKeys.push(k);
      }
      if (q.synonymSlots) {
        for (const k of q.synonymSlots) {
          if (!foundKeys.includes(k)) foundKeys.push(k);
        }
      }

      for (const key of foundKeys) {
        const choices = paper.synonymAllowlist[key]!;
        const word0 = choices[0]!;
        const word1 = choices[1 % choices.length]!;
        synonymBitPositions.push({
          bitIndex: globalBitCursor % codebook.codeLength,
          key,
          word0,
          word1,
        });
        globalBitCursor++;
      }

      let contentBitPosition: QuestionSlotMap['contentBitPosition'];
      const contentBitPositions: NonNullable<QuestionSlotMap['contentBitPositions']> = [];
      if (q.contentCases && q.contentCases.length >= 2) {
        const bitsPerQuestion = q.contentCases.length >= 8 ? 3 : q.contentCases.length >= 4 ? 2 : 1;
        const powCases = q.contentCases.slice(0, 1 << bitsPerQuestion);

        for (let bitPos = 0; bitPos < bitsPerQuestion; bitPos++) {
          const group0 = powCases.filter((_, idx) => ((idx >> bitPos) & 1) === 0);
          const group1 = powCases.filter((_, idx) => ((idx >> bitPos) & 1) === 1);
          const valSets0 = group0.map(
            (c) => new Set(Object.values(c.substitutions).map((v) => v.toLowerCase())),
          );
          const valSets1 = group1.map(
            (c) => new Set(Object.values(c.substitutions).map((v) => v.toLowerCase())),
          );
          const union0 = new Set(valSets0.flatMap((s) => [...s]));
          const union1 = new Set(valSets1.flatMap((s) => [...s]));

          const case0Tokens = [...union0].filter(
            (tok) => valSets0.every((s) => s.has(tok)) && !union1.has(tok),
          );
          const case1Tokens = [...union1].filter(
            (tok) => valSets1.every((s) => s.has(tok)) && !union0.has(tok),
          );

          if (case0Tokens.length > 0 && case1Tokens.length > 0) {
            contentBitPositions.push({
              bitIndex: globalBitCursor % codebook.codeLength,
              case0Tokens,
              case1Tokens,
            });
            globalBitCursor++;
          }
        }
        contentBitPosition = contentBitPositions[0];
      }

      const optionTextsById: Record<string, string[]> = {};
      for (const opt of q.options) {
        const variantsForOpt = new Set<string>();
        variantsForOpt.add(stripZeroWidth(opt.text).toLowerCase());
        if (q.contentCases) {
          for (const cc of q.contentCases) {
            const rawOpt = cc.optionOverrides?.[opt.id] ?? opt.text;
            variantsForOpt.add(applyTemplateSubstitutions(rawOpt, cc.substitutions).toLowerCase());
          }
        }
        optionTextsById[opt.id] = [...variantsForOpt];
      }

      const slotMap: QuestionSlotMap = {
        questionId: q.id,
        sectionId: section.id,
        canonicalTokens: tokenizeCanonical(q.stem),
        synonymBitPositions,
        contentBitPosition,
        contentBitPositions,
        optionTextsById,
      };
      slotMaps.push(slotMap);
      questionSlotById.set(q.id, slotMap);
    }
  }

  const variants: CentreVariant[] = [];
  const centreSignatures: CentreSignature[] = [];
  const seatCodewordTable: SeatCodewordEntry[] = [];
  const renderSet = options.renderCentreIndices ? new Set(options.renderCentreIndices) : null;

  for (let centreIndex = 0; centreIndex < options.centreIds.length; centreIndex++) {
    const centreId = options.centreIds[centreIndex]!;
    const cw = codebook.codewords[centreIndex]!;
    const zwBits = buildZeroWidthTagBits(centreIndex, cw);
    const shouldRender = renderSet === null || renderSet.has(centreIndex);

    if (!shouldRender) {
      const questionOrderBySection: Record<string, string[]> = {};
      const optionOrderByQuestion: Record<string, string[]> = {};
      for (const section of paper.sections) {
        const shuffledIds = deterministicShuffle(
          section.questions.map((q) => q.id),
          options.masterSeed,
          `qord:${centreId}:${section.id}`,
        );
        questionOrderBySection[section.id] = shuffledIds;
        for (const q of section.questions) {
          optionOrderByQuestion[q.id] = deterministicShuffle(
            q.options.map((o) => o.id),
            options.masterSeed,
            `opt:${centreId}:${q.id}`,
          );
        }
      }
      centreSignatures.push({
        centreIndex,
        centreId,
        zeroWidthTagBits: zwBits,
        questionOrderBySection,
        optionOrderByQuestion,
        seatCodewordDigests: {},
      });
      continue;
    }

    const zwPayload = encodeZeroWidthBits(zwBits);
    const zwTagHex = Buffer.from(sha256(utf8ToBytes(zwBits.join(''))).subarray(0, 8)).toString(
      'hex',
    );

    const answerKey: Record<string, AnswerKeyEntry> = {};
    const questionOrderBySection: Record<string, string[]> = {};
    const optionOrderByQuestion: Record<string, string[]> = {};
    const synonymBits: CentreVariant['synonymBits'] = [];
    const contentBits: CentreVariant['contentBits'] = [];

    const renderedSections: RenderedSection[] = [];

    for (const section of paper.sections) {
      const shuffledQuestions = deterministicShuffle(
        section.questions,
        options.masterSeed,
        `qord:${centreId}:${section.id}`,
      );
      questionOrderBySection[section.id] = shuffledQuestions.map((q) => q.id);

      const renderedQuestions: RenderedQuestion[] = [];

      for (let qIdx = 0; qIdx < shuffledQuestions.length; qIdx++) {
        const q = shuffledQuestions[qIdx]!;
        const slotMap = questionSlotById.get(q.id)!;

        // Layer: Content-level number/name/unit changes (1..3 independent bits per question)
        let chosenCase = q.contentCases?.[0];
        const contentSlots =
          slotMap.contentBitPositions && slotMap.contentBitPositions.length > 0
            ? slotMap.contentBitPositions
            : slotMap.contentBitPosition
              ? [slotMap.contentBitPosition]
              : [];
        if (q.contentCases && q.contentCases.length >= 2 && contentSlots.length > 0) {
          let caseIdx = 0;
          for (let bp = 0; bp < contentSlots.length; bp++) {
            const bit = (cw[contentSlots[bp]!.bitIndex] ?? 0) as 0 | 1;
            if (bit === 1) caseIdx |= 1 << bp;
          }
          chosenCase = q.contentCases[caseIdx] ?? q.contentCases[0]!;
          contentBits.push({
            questionId: q.id,
            caseId: chosenCase.id,
            bit: (caseIdx & 1) as 0 | 1,
          });
        }

        const keyBitLookup = new Map<string, 0 | 1>();
        for (const sp of slotMap.synonymBitPositions) {
          keyBitLookup.set(sp.key, (cw[sp.bitIndex] ?? 0) as 0 | 1);
        }

        const chooseSynonym = (key: string): { bit: 0 | 1; chosen: string } => {
          const bit = keyBitLookup.get(key) ?? 0;
          const choices = paper.synonymAllowlist[key]!;
          const chosen = choices[bit % choices.length]!;
          synonymBits.push({ slotId: `${q.id}:${key}`, key, bit, chosenWord: chosen });
          return { bit, chosen };
        };

        let stem = q.stem;
        if (chosenCase) {
          stem = applyTemplateSubstitutions(stem, chosenCase.substitutions);
        }
        stem = applyAllowlistedSynonyms(stem, paper.synonymAllowlist, q, chooseSynonym);

        // Embed zero-width marker in stems
        stem = injectZeroWidthIntoStem(stem, zwPayload);

        const baseOptions = q.options.map((opt) => {
          let optText = chosenCase?.optionOverrides?.[opt.id] ?? opt.text;
          if (chosenCase) {
            optText = applyTemplateSubstitutions(optText, chosenCase.substitutions);
          }
          optText = applyAllowlistedSynonyms(optText, paper.synonymAllowlist, q, chooseSynonym);
          return { id: opt.id, text: optText };
        });

        const shuffledOptions = deterministicShuffle(
          baseOptions,
          options.masterSeed,
          `opt:${centreId}:${q.id}`,
        );
        optionOrderByQuestion[q.id] = shuffledOptions.map((o) => o.id);

        const correctOptionId = chosenCase?.correctOptionId ?? q.correctOptionId;
        const correctOptionIndex = shuffledOptions.findIndex((o) => o.id === correctOptionId);
        if (correctOptionIndex === -1) {
          throw new Error(`Resolved correctOptionId ${correctOptionId} missing in ${q.id}`);
        }

        answerKey[q.id] = {
          questionId: q.id,
          sectionId: section.id,
          correctOptionId,
          correctOptionIndex,
          correctOptionText: shuffledOptions[correctOptionIndex]!.text,
        };

        renderedQuestions.push({
          id: q.id,
          stem,
          options: shuffledOptions,
          correctOptionId,
          correctOptionIndex,
          marks: q.marks,
        });
      }

      renderedSections.push({
        id: section.id,
        title: section.title,
        questions: renderedQuestions,
      });
    }

    const seatMarks: SeatMarkRecord[] = [];
    const seatCodewordDigests: Record<string, string> = {};
    for (const seatId of options.seatsPerCentre ?? []) {
      const seatCw = deriveSeatCodeword(options.masterSeed, cw, centreId, seatId);
      const seatCwHex = Array.from(seatCw).join('');
      const digest = Buffer.from(sha256(seatCw).subarray(0, 8)).toString('hex');
      seatCodewordDigests[seatId] = digest;
      const leafDigestBytes = sha256(utf8ToBytes(seatCwHex));
      const leafDigestHex =
        '0x' +
        Array.from(leafDigestBytes)
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
      seatCodewordTable.push({ centreId, seatId, codewordDigest: leafDigestHex });
      seatMarks.push({
        seatId,
        seatCodewordHex: seatCwHex,
        zeroWidthPayload: encodeZeroWidthBits(Array.from(seatCw)),
      });
    }

    variants.push({
      centreIndex,
      centreId,
      sections: renderedSections,
      answerKey,
      renderedText: renderVariantText(renderedSections),
      questionOrderBySection,
      optionOrderByQuestion,
      synonymBits,
      contentBits,
      zeroWidthTagHex: zwTagHex,
      seatMarks,
    });

    centreSignatures.push({
      centreIndex,
      centreId,
      zeroWidthTagBits: zwBits,
      questionOrderBySection,
      optionOrderByQuestion,
      seatCodewordDigests,
    });
  }

  return {
    codebook,
    variants,
    tracingReference: {
      version: 1,
      examId: paper.examId,
      paper,
      codebook: {
        centreCount: codebook.centreCount,
        assumedColluders: codebook.assumedColluders,
        codeLength: codebook.codeLength,
        biases: codebook.biases,
        codewords: codebook.codewords.map((c) => Array.from(c)),
        threshold: codebook.threshold,
      },
      slotMaps,
      centreSignatures,
      seatCodewordTable,
    },
  };
}
