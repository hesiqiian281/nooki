'use strict';

function addDesktopConsoleAuthHeader(details, requestHeaders, token, baseUrl, trustedWebContentsId) {
  const secret = String(token || '');
  if (!secret || !details || Number(details.webContentsId) !== Number(trustedWebContentsId)) {
    return requestHeaders;
  }

  try {
    const requestUrl = new URL(String(details.url || ''));
    const trustedOrigin = new URL(baseUrl).origin;
    if (requestUrl.origin !== trustedOrigin || !requestUrl.pathname.startsWith('/console/api/')) {
      return requestHeaders;
    }
  } catch {
    return requestHeaders;
  }

  const headers = { ...(requestHeaders || {}) };
  for (const name of Object.keys(headers)) {
    if (name.toLowerCase() === 'authorization') delete headers[name];
  }
  headers.Authorization = `Bearer ${secret}`;
  return headers;
}

module.exports = { addDesktopConsoleAuthHeader };
