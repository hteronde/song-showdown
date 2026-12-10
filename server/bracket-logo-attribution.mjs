export function parseBracketLogoUrl(value) {
  if (value == null) return null;
  const url = typeof value === 'string' ? value.trim() : false;
  if (url === false || (url && (url.length > 2048 || !/^https?:\/\/[^\s]+$/i.test(url)))) {
    throw Object.assign(new Error('Enter a valid HTTP or HTTPS logo URL.'), {status:400});
  }
  return url || null;
}

function text(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) || null : null;
}

function httpsUrl(value, hostname) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && (!hostname || url.hostname === hostname)) {
      return url.href;
    }
  } catch {
    return null;
  }
  return null;
}

export function logoAttributionFor(logoUrl, attribution) {
  if (!logoUrl || attribution?.imageUrl !== logoUrl || !httpsUrl(logoUrl, 'upload.wikimedia.org')) return null;
  const sourceUrl = httpsUrl(attribution.sourceUrl, 'commons.wikimedia.org');
  if (!sourceUrl) return null;
  return {
    imageUrl: logoUrl,
    title: text(attribution.title, 255),
    sourceUrl,
    creator: text(attribution.creator, 2000),
    credit: text(attribution.credit, 2000),
    licenseName: text(attribution.licenseName, 255),
    licenseUrl: httpsUrl(attribution.licenseUrl)
  };
}

export async function saveBracketLogo(connection, bracketId, logoUrl, attribution) {
  if (attribution === undefined) {
    await connection.execute(
      'UPDATE brackets SET logo_attribution=IF(BINARY logo_url <=> BINARY ?,logo_attribution,NULL),logo_url=? WHERE bracket_id=?',
      [logoUrl, logoUrl, bracketId]
    );
    return;
  }
  const credit = logoAttributionFor(logoUrl, attribution);
  await connection.execute('UPDATE brackets SET logo_url=?,logo_attribution=? WHERE bracket_id=?',
    [logoUrl, credit ? JSON.stringify(credit) : null, bracketId]);
}
