import fs from 'fs';
import path from 'path';
import { arcAngles, arcLayout, clusterAdvances, pointOn, ringText, splitClusters } from '../arc-text';

type Case = {
  name: string; advances: number[]; radius: number; centerAngle: number; reading: 'cw' | 'ccw'; letterSpacing: number;
  expected: Array<{ theta: number; turn: number; x: number; y: number }>;
};
const fixture = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../../storage/parity-fixtures/arc-text.json'), 'utf8')) as {
  centre: [number, number]; cases: Case[];
};

describe('arc text placement: the shared fixture (the Python print is pinned to the same numbers)', () => {
  it.each(fixture.cases.map(c => [c.name, c] as const))('%s', (_name, c) => {
    const got = arcAngles(c.advances, c.radius, c.centerAngle, c.reading, c.letterSpacing);
    expect(got).toHaveLength(c.expected.length);
    got.forEach((g, i) => {
      const p = pointOn(fixture.centre[0], fixture.centre[1], c.radius, g.theta);
      expect(g.theta).toBeCloseTo(c.expected[i].theta, 6);
      expect(g.turn).toBeCloseTo(c.expected[i].turn, 6);
      expect(p.x).toBeCloseTo(c.expected[i].x, 6);
      expect(p.y).toBeCloseTo(c.expected[i].y, 6);
    });
  });
});

describe('arc text helpers', () => {
  it('puts a pair kern on the first letter', () => {
    // A: 10 wide, V: 10 wide, "AV" measures 16 together, so the pair kerns by -4.
    const widths: Record<string, number> = { A: 10, V: 10, AV: 16 };
    expect(clusterAdvances(['A', 'V'], t => widths[t])).toEqual([6, 10]);
  });

  it('keeps a letter with its accent as one unit', () => {
    expect(splitClusters('Ae\u0301B')).toEqual(['A', 'e\u0301', 'B']);
  });

  it('trims and drops the variation selectors', () => {
    expect(ringText('  Hi\uFE0F ')).toBe('Hi');
  });

  it('lays a ring out on the circle it was given', () => {
    const layout = arcLayout(
      { text: 'ABC', x: 50, y: 50, radius: 40, centerAngle: 0, reading: 'cw', letterSpacing: 0, fontSize: 20 },
      500, 500, t => t.length * 10,
    );
    expect(layout.radiusPx).toBe(200);
    for (const l of layout.letters) expect(Math.hypot(l.x - 250, l.y - 250)).toBeCloseTo(200, 6);
    expect(layout.letters[1].theta).toBeCloseTo(0, 9);
  });
});
