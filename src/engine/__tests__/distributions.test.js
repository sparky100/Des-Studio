import { describe, test, expect } from 'vitest';
import { DISTRIBUTIONS, sample, sampleAttrs, mulberry32 } from '../distributions.js';

const rng = mulberry32(42);

describe('Fixed', () => {
  test('returns exactly the value param', () => {
    expect(sample('Fixed', { value: '7' }, rng)).toBe(7);
    expect(sample('Fixed', { value: '0' }, rng)).toBe(0);
    expect(sample('Fixed', { value: '3.5' }, rng)).toBe(3.5);
  });

  test('clamps negative value to 0', () => {
    expect(sample('Fixed', { value: '-1' }, rng)).toBe(0);
  });
});

describe('Uniform', () => {
  test('always returns value in [0, 10]', () => {
    for (let i = 0; i < 100; i++) {
      const v = sample('Uniform', { min: '0', max: '10' }, rng);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(10);
    }
  });

  test('mean of 1000 samples is near midpoint', () => {
    const samples = Array.from({ length: 1000 }, () =>
      sample('Uniform', { min: '0', max: '10' }, rng)
    );
    const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
    expect(mean).toBeGreaterThan(4);
    expect(mean).toBeLessThan(6);
  });
});

describe('Exponential', () => {
  test('mean of 1000 samples within 5% of 5.0', () => {
    const samples = Array.from({ length: 1000 }, () =>
      sample('Exponential', { mean: '5' }, rng)
    );
    const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
    expect(mean).toBeGreaterThan(5 * 0.95);
    expect(mean).toBeLessThan(5 * 1.05);
  });

  test('all values are non-negative', () => {
    for (let i = 0; i < 100; i++) {
      expect(sample('Exponential', { mean: '2' }, rng)).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('Normal', () => {
  test('mean of 1000 samples within 5% of 5.0', () => {
    const samples = Array.from({ length: 1000 }, () =>
      sample('Normal', { mean: '5', stddev: '1' }, rng)
    );
    const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
    expect(mean).toBeGreaterThan(5 * 0.95);
    expect(mean).toBeLessThan(5 * 1.05);
  });

  test('all values are >= 0 (clipped at 0)', () => {
    for (let i = 0; i < 200; i++) {
      expect(sample('Normal', { mean: '0', stddev: '5' }, rng)).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('Triangular', () => {
  test('all values in [0, 10]', () => {
    for (let i = 0; i < 100; i++) {
      const v = sample('Triangular', { min: '0', mode: '5', max: '10' }, rng);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(10);
    }
  });

  test('mean of 1000 samples near 5', () => {
    const samples = Array.from({ length: 1000 }, () =>
      sample('Triangular', { min: '0', mode: '5', max: '10' }, rng)
    );
    const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
    expect(mean).toBeGreaterThan(4.5);
    expect(mean).toBeLessThan(5.5);
  });
});

describe('Erlang', () => {
  test('all values >= 0', () => {
    for (let i = 0; i < 100; i++) {
      expect(sample('Erlang', { k: '2', mean: '4' }, rng)).toBeGreaterThanOrEqual(0);
    }
  });

  test('mean of 1000 samples within 10% of 4.0', () => {
    const samples = Array.from({ length: 1000 }, () =>
      sample('Erlang', { k: '2', mean: '4' }, rng)
    );
    const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
    expect(mean).toBeGreaterThan(4 * 0.9);
    expect(mean).toBeLessThan(4 * 1.1);
  });
});

describe('ServerAttr', () => {
  test('returns server attr value when serverAttrs provided', () => {
    const v = sample('ServerAttr', { attr: 'serviceTime' }, rng, { serviceTime: 7 });
    expect(v).toBe(7);
  });

  test('returns 1.0 when serverAttrs is null', () => {
    const v = sample('ServerAttr', { attr: 'serviceTime' }, rng, null);
    expect(v).toBe(1);
  });

  test('returns 1.0 when attr is missing from serverAttrs', () => {
    const v = sample('ServerAttr', { attr: 'missing' }, rng, { serviceTime: 5 });
    expect(v).toBe(1);
  });
});

describe('sampleAttrs', () => {
  test('array format returns object with all named attributes', () => {
    const result = sampleAttrs([
      { name: 'serviceTime', dist: 'Fixed', distParams: { value: '5' } },
      { name: 'priority',    dist: 'Fixed', distParams: { value: '2' } },
    ], mulberry32(99));
    expect(result.serviceTime).toBe(5);
    expect(result.priority).toBe(2);
  });

  test('string format "serviceTime=3" returns {serviceTime: 3}', () => {
    const result = sampleAttrs('serviceTime=3');
    expect(result).toEqual({ serviceTime: 3 });
  });

  test('string format with multiple pairs', () => {
    const result = sampleAttrs('a=1,b=2');
    expect(result.a).toBe(1);
    expect(result.b).toBe(2);
  });

  test('null returns {}', () => {
    expect(sampleAttrs(null)).toEqual({});
  });

  test('empty array returns {}', () => {
    expect(sampleAttrs([])).toEqual({});
  });

  test('array entry without name is skipped', () => {
    const result = sampleAttrs([{ name: '', dist: 'Fixed', distParams: { value: '1' } }]);
    expect(Object.keys(result).length).toBe(0);
  });
});

describe('explicit zero parameters are honoured, not replaced by defaults', () => {
  const rng = () => mulberry32(7);

  test('Triangular with mode 0 is right-skewed from the minimum', () => {
    const r = rng();
    const vals = Array.from({ length: 4000 }, () => sample('Triangular', { min: '0', mode: '0', max: '10' }, r));
    const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
    // Triangular(0,0,10) has mean 10/3; the old mode-0 -> 0.5 substitution gave ~5.2
    expect(mean).toBeGreaterThan(3.0);
    expect(mean).toBeLessThan(3.7);
  });

  test('Triangular with min == max returns the value, never NaN', () => {
    expect(sample('Triangular', { min: '4', mode: '4', max: '4' }, rng())).toBe(4);
  });

  test('Triangular mode outside [min, max] is clamped, never NaN', () => {
    const r = rng();
    for (let i = 0; i < 200; i++) {
      const v = sample('Triangular', { min: '1', mode: '99', max: '3' }, r);
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(1);
      expect(v).toBeLessThanOrEqual(3);
    }
  });

  test('Normal with stddev 0 is deterministic at its mean', () => {
    const r = rng();
    for (let i = 0; i < 20; i++) expect(sample('Normal', { mean: '5', stddev: '0' }, r)).toBe(5);
  });

  test('Normal survives a PRNG draw of exactly 0', () => {
    const v = sample('Normal', { mean: '5', stddev: '1' }, () => 0);
    expect(Number.isFinite(v)).toBe(true);
  });

  test('Lognormal with logStdDev 0 is deterministic', () => {
    const r = rng();
    expect(sample('Lognormal', { logMean: '1', logStdDev: '0' }, r)).toBeCloseTo(Math.E, 10);
  });

  test('Uniform with max 0 samples in [min, 0]', () => {
    const r = rng();
    for (let i = 0; i < 100; i++) {
      const v = sample('Uniform', { min: '-4', max: '0' }, r);
      expect(v).toBeGreaterThanOrEqual(-4);
      expect(v).toBeLessThanOrEqual(0);
    }
  });
});
