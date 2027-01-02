import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: toast }));

import { getCertificateViewUrl, viewCertificate } from '../certificateUtils';

const PATH = '/api/storage/course-certificate';
const params = (link: string) => Object.fromEntries(new URL(link).searchParams);

describe('getCertificateViewUrl', () => {
  it.each([`${PATH}?key=a%2Fb.png`, `https://app.example.test${PATH}?key=a%2Fb.png&mode=inline`])(
    'adds the view mode and the name to %s',
    link => {
      expect(params(getCertificateViewUrl(link, ' Python & SQL '))).toEqual({
        key: 'a/b.png',
        mode: 'view',
        name: 'Python & SQL',
      });
    }
  );

  it('keeps the host of an absolute link', () => {
    const link = `https://app.example.test${PATH}?key=a.png`;
    expect(new URL(getCertificateViewUrl(link, 'X')).origin).toBe('https://app.example.test');
  });

  it('leaves the name out when it is missing or blank', () => {
    expect(params(getCertificateViewUrl(`${PATH}?key=a.png`))).toEqual({ key: 'a.png', mode: 'view' });
    expect(params(getCertificateViewUrl(`${PATH}?key=a.png`, '  '))).toEqual({ key: 'a.png', mode: 'view' });
  });

  it.each([
    'https://www.coursera.org/verify/ABC',
    '/api/storage/document-access?key=a.pdf',
    'data:image/png;base64,AA==',
    'http://',
  ])('returns %s unchanged', link => {
    expect(getCertificateViewUrl(link, 'X')).toBe(link);
  });
});

describe('viewCertificate', () => {
  const open = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    open.mockReturnValue({});
    vi.stubGlobal('open', open);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('opens the certificate with its name', () => {
    viewCertificate(`${PATH}?key=a.png`, 'Maths');
    expect(params(open.mock.calls[0][0])).toEqual({ key: 'a.png', mode: 'view', name: 'Maths' });
    expect(open.mock.calls[0][1]).toBe('_blank');
  });

  it('opens a stored R2 link with its name', () => {
    viewCertificate('https://pub-1.r2.dev/certificates/a.png', 'Maths');
    expect(params(new URL(open.mock.calls[0][0], window.location.origin).toString())).toEqual({
      url: 'https://pub-1.r2.dev/certificates/a.png',
      mode: 'view',
      name: 'Maths',
    });
  });

  it('tells the learner when the popup is blocked', () => {
    open.mockReturnValue(null);
    viewCertificate(`${PATH}?key=a.png`, 'Maths');
    expect(toast.error).toHaveBeenCalledWith('Please allow popups for this site to view the certificate.');
  });
});
