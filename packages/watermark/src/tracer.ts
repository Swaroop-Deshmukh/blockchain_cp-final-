import { scoreSymmetricTardos } from './tardos.js';
import type { QuestionSlotMap, TracingReference } from './variant.js';
import { extractZeroWidthBitBlocks, stripZeroWidth } from './variant.js';

export interface LayerMatchDetail {
  zeroWidthMatchedBits: number;
  zeroWidthTotalBits: number;
  questionOrderCorrelation: number;
  questionOrderPairsCompared: number;
  optionOrderMatches: number;
  optionOrderTotal: number;
  tardosNormalizedScore: number;
  tardosRawScore: number;
  tardosObservedBits: number;
  tardosMatchedBits: number;
}

export interface SuspectRanking {
  centreIndex: number;
  centreId: string;
  score: number;
  flagged: boolean;
  layers: LayerMatchDetail;
}

export interface TraceResult {
  rankedSuspects: SuspectRanking[];
  flaggedSuspects: SuspectRanking[];
  matchedQuestionsCount: number;
  extractedZeroWidthBlocks: number;
  observedTardosBitsCount: number;
  layersDetected: {
    zeroWidth: boolean;
    questionOrder: boolean;
    optionOrder: boolean;
    synonym: boolean;
    content: boolean;
  };
}

interface ParsedLeakedQuestion {
  stem: string;
  options: string[];
  rawBlock: string;
}

function parseLeakedQuestions(leakedText: string): ParsedLeakedQuestion[] {
  const lines = leakedText.split(/\r?\n/);
  const parsed: ParsedLeakedQuestion[] = [];
  let current: ParsedLeakedQuestion | null = null;

  for (const rawLine of lines) {
    const clean = stripZeroWidth(rawLine).trim();
    if (!clean) continue;

    // Match question lines like "Q1. ..." or "1) ..." or "1. ..."
    const qMatch = /^(?:Q\d+[.:]|\d+[.)])\s*(.+)$/i.exec(clean);
    if (qMatch) {
      if (current) parsed.push(current);
      current = { stem: qMatch[1]!, options: [], rawBlock: rawLine };
      continue;
    }

    // Match option lines like "(A) ..." or "A) ..." or "A. ..."
    const optMatch = /^\(?[A-F][).:]\s*(.+)$/i.exec(clean);
    if (optMatch && current) {
      current.options.push(optMatch[1]!);
      current.rawBlock += `\n${rawLine}`;
      continue;
    }

    if (current) {
      current.stem += ` ${clean}`;
      current.rawBlock += `\n${rawLine}`;
    }
  }
  if (current) parsed.push(current);

  // Fallback if leaked text wasn't formatted with Q-prefixes: split by blank lines or sentences
  if (parsed.length === 0) {
    const blocks = leakedText
      .split(/\n{2,}/)
      .map((b) => stripZeroWidth(b).trim())
      .filter((b) => b.length > 0);
    for (const b of blocks) {
      parsed.push({ stem: b, options: [], rawBlock: b });
    }
  }

  return parsed;
}

function tokenizeWords(text: string): Set<string> {
  return new Set(
    stripZeroWidth(text)
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3),
  );
}

function matchLeakedToCanonicalQuestions(
  leakedQuestions: readonly ParsedLeakedQuestion[],
  slotMaps: readonly QuestionSlotMap[],
): Array<{ leaked: ParsedLeakedQuestion; slotMap: QuestionSlotMap; similarity: number }> {
  const matches: Array<{
    leaked: ParsedLeakedQuestion;
    slotMap: QuestionSlotMap;
    similarity: number;
  }> = [];
  const usedQids = new Set<string>();

  for (const leaked of leakedQuestions) {
    const words = tokenizeWords(`${leaked.stem} ${leaked.options.join(' ')}`);
    let bestSlot: QuestionSlotMap | null = null;
    let bestScore = 0;

    for (const sm of slotMaps) {
      if (usedQids.has(sm.questionId)) continue;
      let hits = 0;
      for (const t of sm.canonicalTokens) {
        if (words.has(t)) hits++;
      }
      // Also credit matching any synonym / content token from this question
      for (const sp of sm.synonymBitPositions) {
        if (words.has(sp.word0.toLowerCase()) || words.has(sp.word1.toLowerCase())) {
          hits += 1;
        }
      }
      const denom = Math.max(1, sm.canonicalTokens.length);
      const sim = hits / denom;
      if (sim > bestScore) {
        bestScore = sim;
        bestSlot = sm;
      }
    }

    if (bestSlot && bestScore >= 0.25) {
      usedQids.add(bestSlot.questionId);
      matches.push({ leaked, slotMap: bestSlot, similarity: bestScore });
    }
  }

  return matches;
}

const regexCache = new Map<string, RegExp>();

function extractWordMatch(textLower: string, wordsSet: Set<string>, phrase: string): boolean {
  const p = phrase.toLowerCase();
  if (!p.includes(' ') && /^[a-z0-9]+$/.test(p)) {
    return wordsSet.has(p);
  }
  let rx = regexCache.get(p);
  if (!rx) {
    const escaped = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    rx = new RegExp(`\\b${escaped}\\b`);
    regexCache.set(p, rx);
  }
  return rx.test(textLower);
}

function computePairwiseOrderAgreement(
  observedSeq: readonly string[],
  referenceSeq: readonly string[],
): { correlation: number; pairsCompared: number } {
  const refPos = new Map<string, number>();
  referenceSeq.forEach((id, idx) => refPos.set(id, idx));

  const indices: number[] = [];
  for (const qid of observedSeq) {
    const pos = refPos.get(qid);
    if (pos !== undefined) indices.push(pos);
  }

  if (indices.length < 2) {
    return { correlation: 0, pairsCompared: 0 };
  }

  let concordant = 0;
  let discordant = 0;
  for (let i = 0; i < indices.length; i++) {
    for (let j = i + 1; j < indices.length; j++) {
      if (indices[i]! < indices[j]!) concordant++;
      else discordant++;
    }
  }

  const total = concordant + discordant;
  if (total === 0) return { correlation: 0, pairsCompared: 0 };
  return { correlation: (concordant - discordant) / total, pairsCompared: total };
}

function recoverOptionOrderIds(
  leakedOptions: readonly string[],
  slotMap: QuestionSlotMap,
): string[] | null {
  if (leakedOptions.length < 2) return null;
  const order: string[] = [];
  for (const optText of leakedOptions) {
    const optClean = stripZeroWidth(optText).toLowerCase().trim();
    const optWords = tokenizeWords(optClean);
    let matchedId: string | null = null;
    let bestOverlap = 0;

    for (const [optId, candidates] of Object.entries(slotMap.optionTextsById)) {
      for (const cand of candidates) {
        if (cand === optClean) {
          matchedId = optId;
          bestOverlap = 1;
          break;
        }
        const candWords = tokenizeWords(cand);
        let hits = 0;
        for (const w of candWords) {
          if (optWords.has(w)) hits++;
        }
        const sim = candWords.size > 0 ? hits / candWords.size : 0;
        if (sim > bestOverlap && sim >= 0.5) {
          bestOverlap = sim;
          matchedId = optId;
        }
      }
      if (bestOverlap === 1) break;
    }

    if (!matchedId || order.includes(matchedId)) return null;
    order.push(matchedId);
  }
  return order;
}

/**
 * Traces a leaked text against a decrypted TracingReference across all watermark layers:
 * zero-width encoding, question order, option order, allowlisted synonyms, and content tokens.
 * Returns ranked suspects with per-layer detail and an uncalibrated forensic score (not a probability).
 */
export function traceLeak(leakedText: string, reference: TracingReference): TraceResult {
  const zwBlocks = extractZeroWidthBitBlocks(leakedText);
  const leakedQuestions = parseLeakedQuestions(leakedText);
  const matchedQuestions = matchLeakedToCanonicalQuestions(leakedQuestions, reference.slotMaps);

  // Extract observed Tardos bits from surviving synonym & content slots
  const observedBits: Array<0 | 1 | null> = new Array(reference.codebook.codeLength).fill(null);
  let synonymHits = 0;
  let contentHits = 0;

  // Track majority votes per bitIndex in case multiple slots wrap to the same bitIndex
  const bitVotes = new Map<number, { ones: number; zeros: number }>();
  const recordBit = (bitIndex: number, bit: 0 | 1) => {
    const entry = bitVotes.get(bitIndex) ?? { ones: 0, zeros: 0 };
    if (bit === 1) entry.ones++;
    else entry.zeros++;
    bitVotes.set(bitIndex, entry);
  };

  // First pass: collect synonym votes separately so we detect adversarial mono-normalization
  // (e.g. an attacker replacing every synonym with canonical word0 would inject all-0 noise).
  const synonymBitEvents: Array<{ bitIndex: number; bit: 0 | 1 }> = [];
  let syn0Total = 0;
  let syn1Total = 0;
  const recoveredOptionOrders = new Map<string, string[]>();

  for (const { leaked, slotMap } of matchedQuestions) {
    const blockLower = stripZeroWidth(`${leaked.stem} ${leaked.options.join(' ')}`).toLowerCase();
    const blockWords = new Set(
      blockLower
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length > 0),
    );

    for (const sp of slotMap.synonymBitPositions) {
      const has0 = extractWordMatch(blockLower, blockWords, sp.word0);
      const has1 = extractWordMatch(blockLower, blockWords, sp.word1);
      if (has0 && !has1) {
        synonymBitEvents.push({ bitIndex: sp.bitIndex, bit: 0 });
        syn0Total++;
      } else if (has1 && !has0) {
        synonymBitEvents.push({ bitIndex: sp.bitIndex, bit: 1 });
        syn1Total++;
      }
    }

    const contentSlots =
      slotMap.contentBitPositions && slotMap.contentBitPositions.length > 0
        ? slotMap.contentBitPositions
        : slotMap.contentBitPosition
          ? [slotMap.contentBitPosition]
          : [];
    for (const cb of contentSlots) {
      const c0Match = cb.case0Tokens.some((tok) => extractWordMatch(blockLower, blockWords, tok));
      const c1Match = cb.case1Tokens.some((tok) => extractWordMatch(blockLower, blockWords, tok));
      if (c0Match && !c1Match) {
        recordBit(cb.bitIndex, 0);
        contentHits++;
      } else if (c1Match && !c0Match) {
        recordBit(cb.bitIndex, 1);
        contentHits++;
      }
    }

    const optOrder = recoverOptionOrderIds(leaked.options, slotMap);
    if (optOrder) {
      recoveredOptionOrders.set(slotMap.questionId, optOrder);
    }
  }

  const synonymChannelNormalized =
    syn0Total + syn1Total >= 8 && (syn0Total === 0 || syn1Total === 0);
  if (!synonymChannelNormalized) {
    for (const ev of synonymBitEvents) {
      recordBit(ev.bitIndex, ev.bit);
      synonymHits++;
    }
  }

  let observedTardosBitsCount = 0;
  for (const [bitIdx, votes] of bitVotes.entries()) {
    if (votes.ones > votes.zeros) {
      observedBits[bitIdx] = 1;
      observedTardosBitsCount++;
    } else if (votes.zeros > votes.ones) {
      observedBits[bitIdx] = 0;
      observedTardosBitsCount++;
    }
  }

  const observedSeqBySection = new Map<string, string[]>();
  for (const { slotMap } of matchedQuestions) {
    const arr = observedSeqBySection.get(slotMap.sectionId) ?? [];
    arr.push(slotMap.questionId);
    observedSeqBySection.set(slotMap.sectionId, arr);
  }

  // Flagging threshold scaled to observed bits (sqrt(m_obs) * z)
  const eps = 1e-3;
  const zCritical = Math.sqrt(2 * Math.log(reference.codebook.centreCount / eps));

  const rankings: SuspectRanking[] = reference.centreSignatures.map((sig, idx) => {
    const cw = Uint8Array.from(reference.codebook.codewords[idx]!);

    // 1. Zero-width matching (highest match among extracted ZW blocks)
    let zwBestMatched = 0;
    let zwTotalBits = 0;
    for (const block of zwBlocks) {
      const len = Math.min(block.length, sig.zeroWidthTagBits.length);
      if (len === 0) continue;
      let matched = 0;
      for (let b = 0; b < len; b++) {
        if (block[b] === sig.zeroWidthTagBits[b]) matched++;
      }
      if (matched > zwBestMatched) {
        zwBestMatched = matched;
        zwTotalBits = len;
      }
    }

    // 2. Question order correlation
    let totalPairs = 0;
    let weightedCorr = 0;
    for (const [secId, obsSeq] of observedSeqBySection.entries()) {
      const refSeq = sig.questionOrderBySection[secId] ?? [];
      const { correlation, pairsCompared } = computePairwiseOrderAgreement(obsSeq, refSeq);
      weightedCorr += correlation * pairsCompared;
      totalPairs += pairsCompared;
    }
    const questionOrderCorrelation = totalPairs > 0 ? weightedCorr / totalPairs : 0;

    // 3. Option order exact matches
    let optionOrderMatches = 0;
    let optionOrderTotal = 0;
    for (const [qid, obsOrder] of recoveredOptionOrders.entries()) {
      const refOrder = sig.optionOrderByQuestion[qid];
      if (!refOrder || refOrder.length !== obsOrder.length) continue;
      optionOrderTotal++;
      if (obsOrder.every((id, pos) => id === refOrder[pos])) {
        optionOrderMatches++;
      }
    }

    // 4. Symmetric Tardos score over synonym + content bits
    const tardos = scoreSymmetricTardos(observedBits, cw, reference.codebook.biases);

    // Combined multi-layer forensic score (not a calibrated probability)
    const zwFraction = zwTotalBits > 0 ? zwBestMatched / zwTotalBits : 0;
    const zwBonus = zwTotalBits > 0 && zwFraction >= 0.9 ? 6.0 * zwFraction : 0;
    const qOrderBonus = totalPairs > 0 ? 2.5 * Math.max(0, questionOrderCorrelation) : 0;
    const optBonus = optionOrderTotal > 0 ? 2.5 * (optionOrderMatches / optionOrderTotal) : 0;

    const score = tardos.normalizedScore + zwBonus + qOrderBonus + optBonus;
    const flagged =
      (tardos.observedCount >= 6 && tardos.normalizedScore >= zCritical) ||
      (zwTotalBits >= 24 && zwFraction >= 0.95) ||
      (optionOrderTotal >= 5 && optionOrderMatches / optionOrderTotal >= 0.8);

    return {
      centreIndex: sig.centreIndex,
      centreId: sig.centreId,
      score,
      flagged,
      layers: {
        zeroWidthMatchedBits: zwBestMatched,
        zeroWidthTotalBits: zwTotalBits,
        questionOrderCorrelation,
        questionOrderPairsCompared: totalPairs,
        optionOrderMatches,
        optionOrderTotal,
        tardosNormalizedScore: tardos.normalizedScore,
        tardosRawScore: tardos.rawScore,
        tardosObservedBits: tardos.observedCount,
        tardosMatchedBits: tardos.matchedBits,
      },
    };
  });

  rankings.sort((a, b) => b.score - a.score);

  const maxQOrder = Math.max(0, ...rankings.map((r) => r.layers.questionOrderCorrelation));
  const maxOptRate = Math.max(
    0,
    ...rankings.map((r) =>
      r.layers.optionOrderTotal > 0 ? r.layers.optionOrderMatches / r.layers.optionOrderTotal : 0,
    ),
  );

  return {
    rankedSuspects: rankings,
    flaggedSuspects: rankings.filter((r) => r.flagged),
    matchedQuestionsCount: matchedQuestions.length,
    extractedZeroWidthBlocks: zwBlocks.length,
    observedTardosBitsCount,
    layersDetected: {
      zeroWidth: zwBlocks.length > 0,
      questionOrder: maxQOrder > 0.3,
      optionOrder: maxOptRate > 0.35,
      synonym: synonymHits > 0,
      content: contentHits > 0,
    },
  };
}
