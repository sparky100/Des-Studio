import fs from 'node:fs';
import { describe, test, expect, beforeAll } from 'vitest';
import { extractImportedModelPayload } from '../../src/ui/shared/utils.js';
import { validateModel } from '../../src/engine/validation.js';
import { buildEngine } from '../../src/engine/index.js';

const envelope = JSON.parse(
  fs.readFileSync(new URL('../../examples/santa-workshop.json', import.meta.url), 'utf8')
);
const imported = extractImportedModelPayload(envelope);

const REPLICATIONS = 20;
const SEED_BASE = 100;

function runVariant(mutate) {
  const model = JSON.parse(JSON.stringify(imported));
  mutate?.(model);
  return Array.from({ length: REPLICATIONS }, (_, i) =>
    buildEngine(model, SEED_BASE + i, 60, 480, null, 50000, 5000, false, undefined, {
      collectTrace: false,
      entityDetail: false,
    }).runAll()
  );
}

function setRework(model, rework) {
  const paintDone = model.bEvents.find((b) => b.id === 'b_paint_done');
  paintDone.probabilisticRouting = [
    { probability: Math.round((1 - rework) * 10000) / 10000, queueName: null },
    { probability: rework, queueName: 'Paint Queue' },
  ];
}

function meanOf(runs, key) {
  return runs.reduce((sum, run) => sum + run.summary[key], 0) / runs.length;
}

describe("Santa's Workshop - The Rework Loop example", () => {
  test('imports as a clean, valid model with no errors or warnings', () => {
    expect(imported.name).toBe("Santa's Workshop - The Rework Loop (Imported)");
    expect(imported.entityTypes.map((et) => et.icon)).toEqual(['box', 'elf', 'painter']);
    expect(imported.experimentDefaults.replications).toBe(20);
    expect(validateModel(imported)).toEqual({ errors: [], warnings: [] });
  });

  test('Paint Done releases the painter and routes failed paint back to Paint Queue', () => {
    const paintDone = imported.bEvents.find((b) => b.id === 'b_paint_done');
    expect(paintDone.effect).toEqual(['RELEASE(Painter)']);
    expect(paintDone.probabilisticRouting).toEqual([
      { probability: 0.8, queueName: null },
      { probability: 0.2, queueName: 'Paint Queue' },
    ]);
  });

  describe('options with the same seeds', () => {
    let baseline;
    let thirdToyMaker;
    let secondPainter;
    let qualityFix;

    beforeAll(() => {
      baseline = runVariant();
      thirdToyMaker = runVariant((m) => {
        m.entityTypes.find((e) => e.name === 'Toy Maker').count = 3;
      });
      secondPainter = runVariant((m) => {
        m.entityTypes.find((e) => e.name === 'Painter').count = 2;
      });
      qualityFix = runVariant((m) => setRework(m, 0.05));
    });

    test('the rework loop actually sends paint jobs back through the painter', () => {
      const counts = baseline[0].snap.eventCounts;
      expect(counts['b_paint_done']).toBeGreaterThan(counts['route-exit:b_paint_done'] ?? 0);
      expect(baseline[0].summary.outcomes['route-exit:b_paint_done'].count).toBeGreaterThan(0);
    });

    test('baseline and a third toy maker miss both goals', () => {
      expect(meanOf(baseline, 'avgWait')).toBeGreaterThan(4);
      expect(meanOf(baseline, 'avgSojourn')).toBeGreaterThan(9);
      expect(meanOf(thirdToyMaker, 'avgWait')).toBeGreaterThan(4);
      expect(meanOf(thirdToyMaker, 'avgSojourn')).toBeGreaterThan(9);
    });

    test('cutting rework to 5% meets both goals with the existing staff', () => {
      expect(meanOf(qualityFix, 'avgWait')).toBeLessThan(4);
      expect(meanOf(qualityFix, 'avgSojourn')).toBeLessThan(9);
    });

    test('a second painter clears the wait while two toy makers remain busy', () => {
      expect(meanOf(secondPainter, 'avgWait')).toBeLessThan(1);
      expect(meanOf(secondPainter, 'avgSojourn')).toBeLessThan(9);
      expect(meanOf(secondPainter, 'avgWait')).toBeLessThan(meanOf(qualityFix, 'avgWait'));
    });
  });
});
