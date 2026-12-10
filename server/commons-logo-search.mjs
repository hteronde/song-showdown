const commonsApi = 'https://commons.wikimedia.org/w/api.php';
const userAgent = 'SongShowdown/1.0 (https://thesongshowdown.com/)';

export class CommonsLogoSearchError extends Error {
  constructor(status, message, cause) {
    super(message, { cause });
    this.name = 'CommonsLogoSearchError';
    this.status = status;
  }
}

// Commons attribution fields can contain HTML. Return display text only.
function metadataText(value) {
  if (typeof value !== 'string') return null;
  return value.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim() || null;
}

function httpsUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export async function searchCommonsLogos(query, { fetchImpl = globalThis.fetch } = {}) {
  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrsearch: query,
    gsrnamespace: '6',
    gsrlimit: '8',
    prop: 'imageinfo',
    iiprop: 'url|mime|extmetadata',
    iiurlwidth: '400',
    iiextmetadatafilter: 'Artist|Credit|Attribution|LicenseShortName|LicenseUrl|AttributionRequired',
    format: 'json',
    formatversion: '2'
  });
  const url = new URL(commonsApi);
  url.search = params;
  const signal = AbortSignal.timeout(5000);

  let payload;
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { 'User-Agent': userAgent, Accept: 'application/json' },
      signal
    });
    if (response.status === 429) {
      throw new CommonsLogoSearchError(429, 'Wikimedia Commons is limiting searches. Try again in a moment.');
    }
    if (!response.ok) {
      throw new CommonsLogoSearchError(502, 'Wikimedia Commons could not complete the search.');
    }
    payload = await response.json();
  } catch (error) {
    if (error instanceof CommonsLogoSearchError) throw error;
    if (signal.aborted) throw new CommonsLogoSearchError(504, 'Wikimedia Commons search timed out.', error);
    throw new CommonsLogoSearchError(502, 'Could not read the Wikimedia Commons response.', error);
  }

  if (payload?.error) {
    throw new CommonsLogoSearchError(502, 'Wikimedia Commons returned a search error.', payload.error);
  }

  // MediaWiki can return pages out of search order. The generator adds an index.
  const pages = (payload?.query?.pages ?? []).toSorted(
    (a, b) => (a.index ?? Infinity) - (b.index ?? Infinity)
  );
  const results = [];
  for (const page of pages) {
    const image = page.imageinfo?.[0];
    const thumbnailUrl = httpsUrl(image?.thumburl);
    if (!image?.mime?.startsWith('image/') || !thumbnailUrl) continue;
    const metadata = image.extmetadata;
    results.push({
      title: page.title.replace(/^File:/, ''),
      thumbnailUrl,
      sourceUrl: httpsUrl(image.descriptionurl),
      creator: metadataText(metadata?.Artist?.value),
      credit: metadataText(metadata?.Attribution?.value) ?? metadataText(metadata?.Credit?.value),
      licenseName: metadataText(metadata?.LicenseShortName?.value),
      licenseUrl: httpsUrl(metadata?.LicenseUrl?.value)
    });
  }
  return results;
}
