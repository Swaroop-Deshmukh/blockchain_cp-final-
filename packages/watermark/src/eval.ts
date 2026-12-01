import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import os from 'node:os';
import { randomBytes } from '@paperguard/crypto';
import type { ExamPaper } from './schema.js';
import { traceLeak } from './tracer.js';
import { createSeededRng } from './tardos.js';
import { generateExamVariants, renderVariantText, stripZeroWidth } from './variant.js';

export type EvalScenarioName =
  | 'full_copy'
  | 'unicode_stripped'
  | 'retyped'
  | 're_sorted'
  | 'fully_shuffled'
  | 'partial_5'
  | 'partial_8'
  | 'partial_12'
  | 'partial_20'
  | 'colluders_2'
  | 'colluders_3'
  | 'rewrite_30pct'
  | 'synonym_normalised';

export interface ScenarioStats {
  scenario: EvalScenarioName;
  trials: number;
  top1HitRate: number;
  anyGuiltyFlaggedRate: number;
  allGuiltyFlaggedRate: number;
  falseAccusationRate: number;
  avgTopGuiltyScore: number;
  avgZeroWidthMatched: number;
  avgQuestionOrderCorr: number;
  avgOptionOrderMatches: number;
  avgTardosNormScore: number;
  durationMs: number;
}

const SYNONYM_POOL: Array<[string, string, string]> = [
  ['v0', 'calculate', 'compute'],
  ['v1', 'determine', 'find'],
  ['v2', 'particle', 'object'],
  ['v3', 'velocity', 'speed'],
  ['v4', 'constant', 'uniform'],
  ['v5', 'observe', 'measure'],
  ['v6', 'approximate', 'estimate'],
  ['v7', 'system', 'apparatus'],
  ['v8', 'interval', 'duration'],
  ['v9', 'magnitude', 'amplitude'],
  ['v10', 'substance', 'compound'],
  ['v11', 'indicate', 'demonstrate'],
];

const TOPIC_WORDS = [
  'thermodynamics',
  'electrostatics',
  'kinematics',
  'diffraction',
  'oscillation',
  'capacitance',
  'momentum',
  'refraction',
  'equilibrium',
  'magnetism',
  'conductance',
  'viscosity',
  'gravitation',
  'enthalpy',
  'resonance',
  'polarization',
  'induction',
  'radiation',
  'potential',
  'trajectory',
];

const NAMES_A = ['Aarav', 'Bhavna', 'Chirag', 'Diya', 'Eshan', 'Farah'];
const NAMES_B = ['Gaurav', 'Hema', 'Ishaan', 'Jaya', 'Karan', 'Leela'];
const MATERIALS_A = ['copper', 'quartz', 'cobalt', 'graphite', 'nickel', 'ceramic'];
const MATERIALS_B = ['silicon', 'bismuth', 'bronze', 'titanium', 'granite', 'basalt'];

export function buildEvaluationPaper(questionCount = 40): ExamPaper {
  const synonymAllowlist: Record<string, string[]> = {};
  for (const [key, w0, w1] of SYNONYM_POOL) {
    synonymAllowlist[key] = [w0, w1];
  }

  // Create per-question distinct synonym pairs as well so each question has 4 clean slots
  const questionsSec1 = [];
  const questionsSec2 = [];

  for (let i = 0; i < questionCount; i++) {
    const sA = SYNONYM_POOL[i % SYNONYM_POOL.length]![0];
    const sB = SYNONYM_POOL[(i + 3) % SYNONYM_POOL.length]![0];
    const sC = SYNONYM_POOL[(i + 7) % SYNONYM_POOL.length]![0];
    const topic1 = TOPIC_WORDS[i % TOPIC_WORDS.length]!;
    const topic2 = TOPIC_WORDS[(i + 5) % TOPIC_WORDS.length]!;
    // Answer-affecting numbers remain 100% FIXED across every contentCase & variant to guarantee equal difficulty.
    const fixedVal = 12 + (i % 17);
    const personA = NAMES_A[i % NAMES_A.length]!;
    const personB = NAMES_B[i % NAMES_B.length]!;
    const matA = MATERIALS_A[i % MATERIALS_A.length]!;
    const matB = MATERIALS_B[i % MATERIALS_B.length]!;
    const unit0 = i % 2 === 0 ? 'scalars' : 'vectors';
    const unit1 = i % 2 === 0 ? 'phasors' : 'tensors';

    const contentCases = [];
    for (let pBit = 0; pBit < 2; pBit++) {
      for (let mBit = 0; mBit < 2; mBit++) {
        for (let uBit = 0; uBit < 2; uBit++) {
          contentCases.push({
            id: `case_${uBit}${mBit}${pBit}`,
            substitutions: {
              person: pBit === 0 ? personA : personB,
              material: mBit === 0 ? matA : matB,
              unit: uBit === 0 ? unit0 : unit1,
            },
            correctOptionId: 'A',
          });
        }
      }
    }

    const q = {
      id: `Q${String(i + 1).padStart(2, '0')}`,
      stem: `In ${topic1} module ${i + 1}, {{person}} examines a {{material}} sample and uses a {{syn:${sA}}} step to {{syn:${sB}}} the ${topic2} state of a {{syn:${sC}}} with parameter ${fixedVal} {{unit}} during lab trial ${100 + i}.`,
      options: [
        { id: 'A', text: `Result alpha ${fixedVal * 2} units for ${topic1}` },
        { id: 'B', text: `Result beta ${fixedVal * 3} units for ${topic2}` },
        { id: 'C', text: `Result gamma ${fixedVal + 5} units invariant` },
        { id: 'D', text: `Result delta ${fixedVal + 9} units baseline` },
      ],
      correctOptionId: 'A',
      contentCases,
      marks: 1,
    };

    if (i < questionCount / 2) questionsSec1.push(q);
    else questionsSec2.push(q);
  }

  return {
    examId: 'eval-2026-100c',
    title: 'PaperGuard Forensic Evaluation Paper',
    version: '1.0.0',
    synonymAllowlist,
    sections: [
      { id: 'sec-1', title: 'Section I', questions: questionsSec1 },
      { id: 'sec-2', title: 'Section II', questions: questionsSec2 },
    ],
  };
}

function renderBlocksFromQuestions(
  questions: Array<{ stem: string; options: Array<{ text: string }> }>,
): string {
  const labels = ['A', 'B', 'C', 'D'];
  return questions
    .map((q, idx) => {
      const opts = q.options.map((o, oi) => `  (${labels[oi]}) ${o.text}`).join('\n');
      return `Q${idx + 1}. ${q.stem}\n${opts}`;
    })
    .join('\n');
}

function flattenVariantQuestions(
  variant: ReturnType<typeof generateExamVariants>['variants'][number],
) {
  return variant.sections.flatMap((s) => s.questions);
}

function applyScenarioAttack(
  scenario: EvalScenarioName,
  variants: ReturnType<typeof generateExamVariants>['variants'],
  rngSeed: Uint8Array,
): string {
  const rng = createSeededRng(rngSeed, `attack:${scenario}`);
  const primary = variants[0]!;
  const allQs = flattenVariantQuestions(primary);

  switch (scenario) {
    case 'full_copy':
      return primary.renderedText;

    case 'unicode_stripped':
      return stripZeroWidth(primary.renderedText);

    case 'retyped': {
      // Strip zero-width, change Q1./(A) formatting to 1) / A. and normalize spaces
      const clean = stripZeroWidth(renderVariantText(primary.sections));
      return clean
        .replace(/^## .+$/gm, '')
        .replace(/^Q(\d+)\.\s+/gm, '$1) ')
        .replace(/^\s+\(([A-F])\)\s+/gm, '$1. ')
        .replace(/\s{2,}/g, ' ')
        .replace(/\n\s*/g, '\n');
    }

    case 're_sorted': {
      // Strip zero-width + sort questions alphabetically by stem + sort options alphabetically
      const sorted = allQs
        .map((q) => ({
          stem: stripZeroWidth(q.stem),
          options: q.options
            .map((o) => ({ text: stripZeroWidth(o.text) }))
            .sort((a, b) => a.text.localeCompare(b.text)),
        }))
        .sort((a, b) => a.stem.localeCompare(b.stem));
      return renderBlocksFromQuestions(sorted);
    }

    case 'fully_shuffled': {
      // Strip zero-width + randomly shuffle questions + randomly shuffle options
      const pool = allQs.map((q) => {
        const opts = q.options.map((o) => ({ text: stripZeroWidth(o.text) }));
        for (let i = opts.length - 1; i > 0; i--) {
          const j = rng.nextInt(i + 1);
          [opts[i], opts[j]] = [opts[j]!, opts[i]!];
        }
        return { stem: stripZeroWidth(q.stem), options: opts };
      });
      for (let i = pool.length - 1; i > 0; i--) {
        const j = rng.nextInt(i + 1);
        [pool[i], pool[j]] = [pool[j]!, pool[i]!];
      }
      return renderBlocksFromQuestions(pool);
    }

    case 'partial_5':
    case 'partial_8':
    case 'partial_12':
    case 'partial_20': {
      const k =
        scenario === 'partial_5'
          ? 5
          : scenario === 'partial_8'
            ? 8
            : scenario === 'partial_12'
              ? 12
              : 20;
      const pool = allQs.slice();
      for (let i = pool.length - 1; i > 0; i--) {
        const j = rng.nextInt(i + 1);
        [pool[i], pool[j]] = [pool[j]!, pool[i]!];
      }
      const subset = pool.slice(0, k).map((q) => ({
        stem: stripZeroWidth(q.stem),
        options: q.options.map((o) => ({ text: stripZeroWidth(o.text) })),
      }));
      return renderBlocksFromQuestions(subset);
    }

    case 'colluders_2':
    case 'colluders_3': {
      // Colluders each hold a different variant, strip ZW, shuffle order, and pick each question from a random colluder
      const byId = variants.map((v) => {
        const map = new Map<string, (typeof allQs)[number]>();
        for (const q of flattenVariantQuestions(v)) map.set(q.id, q);
        return map;
      });
      const qIds = Array.from(byId[0]!.keys());
      for (let i = qIds.length - 1; i > 0; i--) {
        const j = rng.nextInt(i + 1);
        [qIds[i], qIds[j]] = [qIds[j]!, qIds[i]!];
      }
      const mixed = qIds.map((qid) => {
        const picker = rng.nextInt(variants.length);
        const q = byId[picker]!.get(qid)!;
        const opts = q.options.map((o) => ({ text: stripZeroWidth(o.text) }));
        for (let i = opts.length - 1; i > 0; i--) {
          const j = rng.nextInt(i + 1);
          [opts[i], opts[j]] = [opts[j]!, opts[i]!];
        }
        return { stem: stripZeroWidth(q.stem), options: opts };
      });
      return renderBlocksFromQuestions(mixed);
    }

    case 'rewrite_30pct': {
      const rewritten = allQs.map((q) => {
        const words = stripZeroWidth(q.stem).split(/\s+/);
        const outWords = words.map((w) => (rng.nextFloat() < 0.3 ? 'paraphrased' : w));
        const opts = q.options.map((o) => {
          const ow = stripZeroWidth(o.text).split(/\s+/);
          return {
            text: ow.map((w) => (rng.nextFloat() < 0.3 ? 'altered' : w)).join(' '),
          };
        });
        return { stem: outWords.join(' '), options: opts };
      });
      return renderBlocksFromQuestions(rewritten);
    }

    case 'synonym_normalised': {
      // Attacker strips zero-width chars, shuffles question & option order, AND normalizes EVERY synonym word1 -> canonical word0.
      // Only the content-level mark layer (names & numeric parameter substitutions from contentCases) remains!
      const synMap = new Map<string, string>();
      for (const [, w0, w1] of SYNONYM_POOL) {
        synMap.set(w1.toLowerCase(), w0);
      }
      const normalizeSynonyms = (txt: string): string =>
        stripZeroWidth(txt)
          .split(/(\b[a-zA-Z]+\b)/)
          .map((tok) => synMap.get(tok.toLowerCase()) ?? tok)
          .join('');

      const pool = allQs.map((q) => {
        const opts = q.options.map((o) => ({ text: normalizeSynonyms(o.text) }));
        for (let i = opts.length - 1; i > 0; i--) {
          const j = rng.nextInt(i + 1);
          [opts[i], opts[j]] = [opts[j]!, opts[i]!];
        }
        return { stem: normalizeSynonyms(q.stem), options: opts };
      });
      for (let i = pool.length - 1; i > 0; i--) {
        const j = rng.nextInt(i + 1);
        [pool[i], pool[j]] = [pool[j]!, pool[i]!];
      }
      return renderBlocksFromQuestions(pool);
    }
  }
}

export const ALL_SCENARIOS: EvalScenarioName[] = [
  'full_copy',
  'unicode_stripped',
  'retyped',
  're_sorted',
  'fully_shuffled',
  'partial_5',
  'partial_8',
  'partial_12',
  'partial_20',
  'colluders_2',
  'colluders_3',
  'rewrite_30pct',
  'synonym_normalised',
];

export function evaluateScenario(
  scenario: EvalScenarioName,
  trialsPerScenario = 1000,
  centreCount = 100,
): ScenarioStats {
  const paper = buildEvaluationPaper(40);
  const centreIds = Array.from(
    { length: centreCount },
    (_, i) => `C-${String(i).padStart(3, '0')}`,
  );

  const t0 = Date.now();
  let top1Hits = 0;
  let anyGuiltyFlagged = 0;
  let allGuiltyFlagged = 0;
  let trialsWithFalseAccusation = 0;
  let sumTopScore = 0;
  let sumZw = 0;
  let sumQOrder = 0;
  let sumOptMatch = 0;
  let sumTardos = 0;

  const colluderCount = scenario === 'colluders_2' ? 2 : scenario === 'colluders_3' ? 3 : 1;

  for (let trial = 0; trial < trialsPerScenario; trial++) {
    const seed = randomBytes(32);
    const pickRng = createSeededRng(seed, `pick:${scenario}:${trial}`);
    const guiltyIndices: number[] = [];
    while (guiltyIndices.length < colluderCount) {
      const cand = pickRng.nextInt(centreCount);
      if (!guiltyIndices.includes(cand)) guiltyIndices.push(cand);
    }

    const { variants, tracingReference } = generateExamVariants(paper, {
      masterSeed: seed,
      centreIds,
      assumedColluders: 3,
      codeLength: 160,
      renderCentreIndices: guiltyIndices,
    });

    const leakedText = applyScenarioAttack(scenario, variants, seed);
    const trace = traceLeak(leakedText, tracingReference);

    const guiltySet = new Set(guiltyIndices);
    const top1 = trace.rankedSuspects[0]!;
    if (guiltySet.has(top1.centreIndex)) top1Hits++;

    const flaggedIds = new Set(trace.flaggedSuspects.map((s) => s.centreIndex));
    const guiltyFlaggedCount = guiltyIndices.filter((g) => flaggedIds.has(g)).length;
    if (guiltyFlaggedCount > 0) anyGuiltyFlagged++;
    if (guiltyFlaggedCount === guiltyIndices.length) allGuiltyFlagged++;
    const innocentFlagged = trace.flaggedSuspects.some((s) => !guiltySet.has(s.centreIndex));
    if (innocentFlagged) trialsWithFalseAccusation++;

    const topGuilty = trace.rankedSuspects.find((s) => guiltySet.has(s.centreIndex))!;
    sumTopScore += topGuilty.score;
    sumZw += topGuilty.layers.zeroWidthMatchedBits;
    sumQOrder += topGuilty.layers.questionOrderCorrelation;
    sumOptMatch += topGuilty.layers.optionOrderMatches;
    sumTardos += topGuilty.layers.tardosNormalizedScore;
  }

  return {
    scenario,
    trials: trialsPerScenario,
    top1HitRate: top1Hits / trialsPerScenario,
    anyGuiltyFlaggedRate: anyGuiltyFlagged / trialsPerScenario,
    allGuiltyFlaggedRate: allGuiltyFlagged / trialsPerScenario,
    falseAccusationRate: trialsWithFalseAccusation / trialsPerScenario,
    avgTopGuiltyScore: sumTopScore / trialsPerScenario,
    avgZeroWidthMatched: sumZw / trialsPerScenario,
    avgQuestionOrderCorr: sumQOrder / trialsPerScenario,
    avgOptionOrderMatches: sumOptMatch / trialsPerScenario,
    avgTardosNormScore: sumTardos / trialsPerScenario,
    durationMs: Date.now() - t0,
  };
}

export function runTracingEvaluation(trialsPerScenario = 1000, centreCount = 100): ScenarioStats[] {
  return ALL_SCENARIOS.map((s) => evaluateScenario(s, trialsPerScenario, centreCount));
}

async function runParallelEvaluation(
  trialsPerScenario = 1000,
  centreCount = 100,
): Promise<ScenarioStats[]> {
  const maxWorkers = Math.max(1, Math.min(ALL_SCENARIOS.length, os.cpus().length));
  const queue = [...ALL_SCENARIOS];
  const results = new Map<EvalScenarioName, ScenarioStats>();
  const scriptUrl = new URL(import.meta.url);

  const workerLoop = async () => {
    while (queue.length > 0) {
      const scenario = queue.shift();
      if (!scenario) break;
      const stat = await new Promise<ScenarioStats>((resolve, reject) => {
        const w = new Worker(scriptUrl, {
          workerData: { scenario, trialsPerScenario, centreCount },
        });
        w.on('message', resolve);
        w.on('error', reject);
        w.on('exit', (code) => {
          if (code !== 0) reject(new Error(`Worker exited with code ${code}`));
        });
      });
      results.set(scenario, stat);
    }
  };

  await Promise.all(Array.from({ length: maxWorkers }, () => workerLoop()));
  return ALL_SCENARIOS.map((s) => results.get(s)!);
}

if (!isMainThread && workerData) {
  const { scenario, trialsPerScenario, centreCount } = workerData as {
    scenario: EvalScenarioName;
    trialsPerScenario: number;
    centreCount: number;
  };
  const stat = evaluateScenario(scenario, trialsPerScenario, centreCount);
  parentPort?.postMessage(stat);
} else {
  const isDirectRun =
    typeof process !== 'undefined' &&
    process.argv[1] &&
    (process.argv[1].endsWith('eval.js') || process.argv[1].endsWith('eval.ts'));

  if (isDirectRun) {
    const trialsArg = process.argv.find((a) => a.startsWith('--trials='));
    const trials = trialsArg ? Number(trialsArg.split('=')[1]) : 1000;
    runParallelEvaluation(trials, 100).then((stats) => {
      console.log(JSON.stringify(stats, null, 2));
    });
  }
}
