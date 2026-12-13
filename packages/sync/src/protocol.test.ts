import { describe, expect, it } from 'vitest';
import {
  fileListRoute,
  fileRoute,
  formatRangeHeader,
  notebookRoute,
  parseErrorBody,
  parseFileListBody,
  parseRangeHeader,
  parseRoute,
  parseSizeBody,
} from './protocol';

const NOTEBOOK_ID = '0123456789abcdef';

describe('routes', () => {
  it('round-trips a notebook, its file list and a file', () => {
    expect(parseRoute(notebookRoute(NOTEBOOK_ID))).toEqual({
      kind: 'notebook',
      notebookId: NOTEBOOK_ID,
    });
    expect(parseRoute(fileListRoute(NOTEBOOK_ID))).toEqual({
      kind: 'file-list',
      notebookId: NOTEBOOK_ID,
    });
    expect(parseRoute(fileRoute(NOTEBOOK_ID, 'pages/abc/one.ilog'))).toEqual({
      kind: 'file',
      notebookId: NOTEBOOK_ID,
      path: 'pages/abc/one.ilog',
    });
  });

  it('percent-encodes each path segment and keeps the separators', () => {
    const route = fileRoute(NOTEBOOK_ID, 'odd name/100%?#.bin');
    expect(route).toBe(`/v1/notebooks/${NOTEBOOK_ID}/files/odd%20name/100%25%3F%23.bin`);
    expect(parseRoute(route)).toEqual({
      kind: 'file',
      notebookId: NOTEBOOK_ID,
      path: 'odd name/100%?#.bin',
    });
  });

  it('keeps dot segments and empty segments visible for the server to reject', () => {
    expect(parseRoute(`/v1/notebooks/${NOTEBOOK_ID}/files/a/../b`)).toEqual({
      kind: 'file',
      notebookId: NOTEBOOK_ID,
      path: 'a/../b',
    });
    expect(parseRoute(`/v1/notebooks/${NOTEBOOK_ID}/files/a//b`)).toEqual({
      kind: 'file',
      notebookId: NOTEBOOK_ID,
      path: 'a//b',
    });
  });

  it.each([
    '/',
    '/v1',
    '/v1/notebooks',
    '/v1/notebooks/',
    '/v2/notebooks/x',
    `/v1/notebooks/${NOTEBOOK_ID}/other`,
    `/v1/notebooks/${NOTEBOOK_ID}/files/bad%zzescape`,
    `/v1/notebooks/${NOTEBOOK_ID}/files/encoded%2Fslash`,
  ])('rejects %s', (urlPath) => {
    expect(parseRoute(urlPath)).toBeNull();
  });
});

describe('Range header', () => {
  it('formats nothing for the whole file', () => {
    expect(formatRangeHeader(undefined)).toBeNull();
    expect(formatRangeHeader({})).toBeNull();
    expect(formatRangeHeader({ offset: 0 })).toBeNull();
  });

  it('formats open and closed ranges and parses them back', () => {
    expect(formatRangeHeader({ offset: 10 })).toBe('bytes=10-');
    expect(formatRangeHeader({ offset: 10, length: 5 })).toBe('bytes=10-14');
    expect(formatRangeHeader({ length: 1 })).toBe('bytes=0-0');
    expect(parseRangeHeader('bytes=10-')).toEqual({ offset: 10 });
    expect(parseRangeHeader('bytes=10-14')).toEqual({ offset: 10, length: 5 });
    expect(parseRangeHeader(' bytes=0-0 ')).toEqual({ offset: 0, length: 1 });
  });

  it('refuses to format a zero-length range', () => {
    expect(() => formatRangeHeader({ offset: 3, length: 0 })).toThrow(RangeError);
  });

  it.each(['bytes=-5', 'bytes=5-2', 'bytes=0-1,4-5', 'items=0-1', 'bytes=a-b', '', 'bytes=1e3-'])(
    'does not parse %j',
    (header) => {
      expect(parseRangeHeader(header)).toBeNull();
    },
  );

  it('does not parse offsets beyond the safe integer range', () => {
    expect(parseRangeHeader('bytes=99999999999999999999-')).toBeNull();
    expect(parseRangeHeader('bytes=0-99999999999999999999')).toBeNull();
  });
});

describe('bodies', () => {
  it('accepts a well-formed listing and drops unknown keys', () => {
    expect(parseFileListBody([{ path: 'a', size: 0, extra: true }])).toEqual([
      { path: 'a', size: 0 },
    ]);
    expect(parseFileListBody([])).toEqual([]);
  });

  it.each([
    null,
    {},
    'text',
    [null],
    [{ path: 1, size: 1 }],
    [{ path: 'a', size: -1 }],
    [{ path: 'a', size: 1.5 }],
    [{ path: 'a' }],
  ])('rejects the listing %j', (body) => {
    expect(parseFileListBody(body)).toBeNull();
  });

  it('reads sizes and error messages, and nothing else', () => {
    expect(parseSizeBody({ size: 12 })).toBe(12);
    expect(parseSizeBody({ size: '12' })).toBeNull();
    expect(parseSizeBody({ size: Number.NaN })).toBeNull();
    expect(parseSizeBody(null)).toBeNull();
    expect(parseErrorBody({ error: 'no' })).toBe('no');
    expect(parseErrorBody({ error: 5 })).toBeNull();
    expect(parseErrorBody([])).toBeNull();
  });
});
