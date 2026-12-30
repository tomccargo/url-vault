import { describe, it, expect } from 'vitest'
import { isAllowedBookmarkUrl } from '@core/data/url-policy'

describe('isAllowedBookmarkUrl', () => {
  it.each([
    'https://example.com',
    'http://example.com/path?q=1#frag',
    'HTTPS://EXAMPLE.COM',
    'https://user@host.test:8443/x',
    'http://127.0.0.1:3000',
    'https://例え.jp/パス',
  ])('accepts %s', (url) => {
    expect(isAllowedBookmarkUrl(url)).toBe(true)
  })

  it.each([
    'javascript:alert(1)',
    ' javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'data:text/html;base64,PGI+',
    'file:///C:/secret.txt',
    'chrome://settings',
    'chrome-extension://abc/page.html',
    'moz-extension://abc/page.html',
    'about:blank',
    'ftp://example.com',
    'blob:https://example.com/uuid',
    'example.com',
    '//example.com',
    'https://',
    '',
    '   ',
  ])('rejects %j', (url) => {
    expect(isAllowedBookmarkUrl(url)).toBe(false)
  })

  it('rejects non-strings', () => {
    expect(isAllowedBookmarkUrl(undefined as unknown as string)).toBe(false)
    expect(isAllowedBookmarkUrl(42 as unknown as string)).toBe(false)
  })
})
