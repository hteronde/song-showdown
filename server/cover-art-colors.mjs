import { createHash } from 'node:crypto';
import { lookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import sharp from 'sharp';

const maxCoverBytes = 4 * 1024 * 1024;
const reservedNetworks = ['192.0.0.0/24', '192.88.99.0/24'].map(cidr => ipaddr.parseCIDR(cidr));

function isPublicIPv4(address) {
  if (isIP(address) !== 4) return false;
  const ip = ipaddr.parse(address);
  return ip.range() === 'unicast' && !reservedNetworks.some(network => ip.match(network));
}

function publicLookup(host, options, callback) {
  lookup(host, { family: 4 }, (error, address) => {
    if (error) return callback(error);
    if (!isPublicIPv4(address)) return callback(new Error('Cover host is not public'));
    callback(null, address, 4);
  });
}

async function fetchCover(value, signal, redirects = 0) {
  const url = new URL(value);
  const transport = { 'https:': https, 'http:': http }[url.protocol];
  if (!transport || url.port || url.username || url.password || redirects > 3 ||
      url.hostname.startsWith('[') || (isIP(url.hostname) && !isPublicIPv4(url.hostname))) {
    throw new Error('Unsupported cover URL');
  }

  const response = await new Promise((resolve, reject) => {
    transport.get(url, { lookup: publicLookup, family: 4, autoSelectFamily: false, agent: false, signal,
      headers: { 'User-Agent': 'Song Showdown/1.0 (public album artwork color sampling)' }
    }, resolve)
      .on('error', reject);
  });
  if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
    response.destroy();
    return fetchCover(new URL(response.headers.location, url), signal, redirects + 1);
  }
  if (response.statusCode !== 200 || Number(response.headers['content-length']) > maxCoverBytes) {
    response.destroy();
    throw new Error('Invalid cover response');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > maxCoverBytes) throw new Error('Cover image too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function isRaster(bytes) {
  return bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ||
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6)) ||
    (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') ||
    ['ftypavif', 'ftypavis'].includes(bytes.toString('ascii', 4, 12));
}

export async function extractCoverColors(bytes) {
  if (!isRaster(bytes)) return [];
  const pixels = await sharp(bytes, { limitInputPixels: 20_000_000 })
    .resize(64, 64, { fit: 'inside' }).toColourspace('srgb').ensureAlpha().raw().toBuffer();
  const buckets = new Map();
  let visible = 0;
  for (let offset = 0; offset < pixels.length; offset += 4) {
    if (pixels[offset + 3] < 128) continue;
    const [r, g, b] = pixels.subarray(offset, offset + 3);
    const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
    const bucket = buckets.get(key) ?? { count: 0, r: 0, g: 0, b: 0 };
    bucket.count++;
    bucket.r += r;
    bucket.g += g;
    bucket.b += b;
    buckets.set(key, bucket);
    visible++;
  }
  return [...buckets.values()].sort((a, b) => b.count - a.count)
    .filter((bucket, index) => index === 0 || bucket.count >= visible * 0.01)
    .map(({ count, r, g, b }) => '#' + [r, g, b]
      .map(channel => Math.round(channel / count).toString(16).padStart(2, '0')).join(''));
}

export function coverKey(url) {
  return createHash('sha256').update(url).digest('hex');
}

async function readSamples(pool, keys) {
  const [rows] = await pool.execute(
    `SELECT cover_key, colors FROM album_cover_color_samples
     WHERE cover_key IN (${keys.map(() => '?').join(',')})
       AND (expires_at IS NULL OR expires_at > NOW(6))`, keys);
  return new Map(rows.map(row => [row.cover_key, row.colors]));
}

export async function loadCoverColors(pool, urls) {
  const covers = new Map([...new Set(urls.filter(Boolean))].map(url => [coverKey(url), url]));
  if (!covers.size) return new Map();

  const keys = [...covers.keys()];
  let samples;
  try {
    samples = await readSamples(pool, keys);
  } catch (error) {
    if (error.code === 'ER_NO_SUCH_TABLE') return new Map();
    throw error;
  }

  const missing = keys.filter(key => !samples.has(key));
  if (missing.length) {
    const deadline = AbortSignal.timeout(7_000);
    const loaded = [];
    for (let start = 0; start < missing.length; start += 16) {
      const batch = await Promise.all(missing.slice(start, start + 16).map(async key => {
        try {
          const signal = AbortSignal.any([deadline, AbortSignal.timeout(2_500)]);
          return [key, await extractCoverColors(await fetchCover(covers.get(key), signal))];
        } catch {
          return [key, []];
        }
      }));
      loaded.push(...batch);
    }
    await pool.execute(
      `INSERT INTO album_cover_color_samples (cover_key, colors, expires_at)
       VALUES ${loaded.map(([, colors]) => colors.length ? '(?,?,NULL)' : '(?,?,DATE_ADD(NOW(6), INTERVAL 1 HOUR))').join(',')}
       ON DUPLICATE KEY UPDATE colors=IF(expires_at <= NOW(6), VALUES(colors), colors),
         expires_at=IF(expires_at <= NOW(6), VALUES(expires_at), expires_at)`,
      loaded.flatMap(([key, colors]) => [key, JSON.stringify(colors)]));
    samples = await readSamples(pool, keys);
  }
  return new Map([...samples].map(([key, colors]) => [covers.get(key), colors]));
}
