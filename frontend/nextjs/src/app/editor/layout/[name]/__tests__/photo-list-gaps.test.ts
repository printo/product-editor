import { hasGap, reportPhotoListGap, resetPhotoListGapReport, withoutGaps } from '../photo-list-gaps';
import { reportClientError } from '@/lib/client-error-report';

jest.mock('@/lib/client-error-report', () => ({ reportClientError: jest.fn() }));

const photo = (name: string) => new File(['x'], name, { type: 'image/jpeg' });

describe('empty slots in the photo list', () => {
  beforeEach(() => {
    resetPhotoListGapReport();
    (reportClientError as jest.Mock).mockClear();
  });

  it('sees a slot that was never set, not only one set to nothing', () => {
    const sparse = [photo('a.jpg')];
    sparse[2] = photo('c.jpg');
    expect(hasGap(sparse)).toBe(true);
    expect(hasGap([photo('a.jpg'), undefined])).toBe(true);
    expect(hasGap([photo('a.jpg'), photo('b.jpg')])).toBe(false);
    expect(withoutGaps(sparse).map(f => f.name)).toEqual(['a.jpg', 'c.jpg']);
  });

  it('reports once a page, with where, the positions and the stack', () => {
    const sparse = [photo('a.jpg')];
    sparse[2] = photo('c.jpg');
    reportPhotoListGap('written', sparse, 'at swapCards (chunk.js:1:2)');
    reportPhotoListGap('add photos', sparse);
    expect(reportClientError).toHaveBeenCalledTimes(1);
    expect(reportClientError).toHaveBeenCalledWith({
      kind: 'photo-list-gap',
      level: 'warning',
      message: 'Photo list had an empty slot (written): position 1 of 3',
      stack: 'at swapCards (chunk.js:1:2)',
    });
  });
});
