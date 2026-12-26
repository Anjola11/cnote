function getSiteUrl(): string {
  const raw = process.env.VITE_SITE_URL || process.env.NEXT_PUBLIC_SITE_URL || 'https://www.usecnote.xyz';
  return raw.replace(/\/+$/, '');
}

function getApiBaseUrl(): string {
  const raw = process.env.VITE_API_URL || process.env.NEXT_PUBLIC_API_URL || 'https://www.usecnote.xyz/api/v1';
  const cleanUrl = raw.replace(/\/+$/, '');
  return cleanUrl.endsWith('/api/v1') ? cleanUrl : `${cleanUrl}/api/v1`;
}

function getRequestOrigin(req: any, fallbackSiteUrl: string): string {
  const headers = req?.headers || {};
  const protoRaw = headers['x-forwarded-proto'];
  const hostRaw = headers['x-forwarded-host'] || headers['host'];
  const proto = (Array.isArray(protoRaw) ? protoRaw[0] : protoRaw) || 'https';
  const host = Array.isArray(hostRaw) ? hostRaw[0] : hostRaw;
  if (!host) return fallbackSiteUrl;
  return `${proto}://${host}`.replace(/\/+$/, '');
}

async function fetchIndexHtml(origin: string): Promise<string | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetch(`${origin}/index.html`, {
      signal: controller.signal,
      headers: { Accept: 'text/html' },
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

function injectMetaIntoHtml(templateHtml: string, metaTagsHtml: string): string {
  const stripped = templateHtml
    .replace(/<title>[\s\S]*?<\/title>/gi, '')
    .replace(/<meta\s+name="(?:description|robots)"[^>]*\/?>/gi, '')
    .replace(/<link\s+rel="canonical"[^>]*\/?>/gi, '')
    .replace(/<meta\s+property="og:[^"]*"[^>]*\/?>/gi, '')
    .replace(/<meta\s+name="twitter:[^"]*"[^>]*\/?>/gi, '');

  return stripped.replace(/<\/head>/i, () => `  ${metaTagsHtml.trim()}\n</head>`);
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function escapeJsonLd(jsonObj: any): string {
  return JSON.stringify(jsonObj).replace(/</g, '\\u003c');
}

export default async function handler(req: any, res: any) {
  const SITE_URL = getSiteUrl();
  const API_URL = getApiBaseUrl();
  const origin = getRequestOrigin(req, SITE_URL);

  const query = req.query || {};
  const type = query.type;
  const shareToken = query.shareToken;
  const formId = query.id;

  const itemType = Array.isArray(type) ? type[0] : type;
  const token = Array.isArray(shareToken) ? shareToken[0] : shareToken;
  const id = Array.isArray(formId) ? formId[0] : formId;

  let statusCode = 200;
  let title = 'Cnote - Write freely. Think clearly.';
  let description = 'A private, beautiful space for the code you write, the verses that move you, and the thoughts you want to keep.';
  let canonicalUrl = `${SITE_URL}/`;
  let ogImage = `${SITE_URL}/og-image.png`;
  let ogType = 'website';
  let jsonLdData: any = null;
  let isNoIndex = false;
  let apiSucceeded = false;

  const indexHtmlPromise = fetchIndexHtml(origin);

  let indexHtml: string | null = null;

  if (itemType === 'note' && token) {
    canonicalUrl = `${SITE_URL}/public/note/${token}`;
    ogImage = `${SITE_URL}/og-image.png`;
    ogType = 'article';
    // Shared notes are intentionally unlisted / excluded from search indexing
    isNoIndex = true;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2500);

    try {
      const [apiRes, html] = await Promise.all([
        fetch(`${API_URL}/public/seo/note/${encodeURIComponent(token)}`, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        }),
        indexHtmlPromise,
      ]);
      indexHtml = html;

      if (apiRes.status === 404) {
        statusCode = 404;
        title = `Note Not Found | Cnote`;
        description = `The requested note was not found or is no longer shared publicly on Cnote.`;
      } else if (apiRes.ok) {
        const body = await apiRes.json();
        const data = body.data;
        if (data) {
          apiSucceeded = true;
          const rawTitle = data.title || 'Untitled Note';
          title = `${rawTitle} | Cnote`;
          description = data.description || description;
        }
      }
    } catch {
      title = `Shared Note | Cnote`;
      indexHtml = await indexHtmlPromise;
    } finally {
      clearTimeout(timeoutId);
    }
  } else if (itemType === 'form' && id) {
    canonicalUrl = `${SITE_URL}/public/forms/${id}`;
    ogImage = `${SITE_URL}/og-image.png`;
    // STRICT UNCONDITIONAL NOINDEX FOR ALL FORMS
    isNoIndex = true;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2500);

    try {
      const [apiRes, html] = await Promise.all([
        fetch(`${API_URL}/public/seo/form/${encodeURIComponent(id)}`, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        }),
        indexHtmlPromise,
      ]);
      indexHtml = html;

      if (apiRes.status === 404) {
        statusCode = 404;
        title = `Form Not Found | Cnote`;
        description = `The requested form was not found or is no longer accepting responses.`;
      } else if (apiRes.ok) {
        const body = await apiRes.json();
        const data = body.data;
        if (data) {
          apiSucceeded = true;
          const rawTitle = data.title || 'Untitled Form';
          title = `${rawTitle} | Cnote`;
          description = data.description || 'Fill out this form on Cnote.';

          if (data.logo_url) {
            ogImage = data.logo_url;
          }
        }
      }
    } catch {
      title = `Shared Form | Cnote`;
      indexHtml = await indexHtmlPromise;
    } finally {
      clearTimeout(timeoutId);
    }
  } else {
    indexHtml = await indexHtmlPromise;
  }

  const safeTitle = escapeHtml(title);
  const safeDescription = escapeHtml(description);
  const safeCanonical = escapeHtml(canonicalUrl);
  const safeOgImage = escapeHtml(ogImage);
  const robotsDirective = isNoIndex ? 'noindex, nofollow' : 'index, follow';

  let metaTagsHtml = `
  <title>${safeTitle}</title>
  <meta name="description" content="${safeDescription}" />
  <meta name="robots" content="${robotsDirective}" />
  <link rel="canonical" href="${safeCanonical}" />
  <meta property="og:title" content="${safeTitle}" />
  <meta property="og:description" content="${safeDescription}" />
  <meta property="og:url" content="${safeCanonical}" />
  <meta property="og:site_name" content="Cnote" />
  <meta property="og:type" content="${ogType}" />
  <meta property="og:image" content="${safeOgImage}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${safeTitle}" />
  <meta name="twitter:description" content="${safeDescription}" />
  <meta name="twitter:image" content="${safeOgImage}" />
`;

  if (jsonLdData) {
    metaTagsHtml += `\n  <script type="application/ld+json">${escapeJsonLd(jsonLdData)}</script>`;
  }

  const hasHead = Boolean(indexHtml && /<\/head>/i.test(indexHtml));
  const finalHtml = hasHead
    ? injectMetaIntoHtml(indexHtml!, metaTagsHtml)
    : `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  ${metaTagsHtml.trim()}
</head>
<body>
  <div id="root"></div>
</body>
</html>`;

  const shouldCache = statusCode === 200 && apiSucceeded && hasHead;

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader(
    'Cache-Control',
    shouldCache ? 'public, s-maxage=300, stale-while-revalidate=86400' : 'no-store'
  );
  if (isNoIndex) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  }

  if (res.status && typeof res.status === 'function') {
    res.status(statusCode);
  } else {
    res.statusCode = statusCode;
  }

  if (res.send && typeof res.send === 'function') {
    return res.send(finalHtml);
  }
  return res.end(finalHtml);
}
