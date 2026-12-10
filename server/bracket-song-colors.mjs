import { loadCoverColors } from './cover-art-colors.mjs';

const channels = [24, 54, 86, 117, 148, 179, 211, 242];

function oklab([red, green, blue]) {
  const [r, g, b] = [red, green, blue].map(channel => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const l = Math.cbrt(0.4122214708*r + 0.5363325363*g + 0.0514459929*b);
  const m = Math.cbrt(0.2119034982*r + 0.6806995451*g + 0.1073969566*b);
  const s = Math.cbrt(0.0883024619*r + 0.2817188376*g + 0.6299787005*b);
  return [
    0.2104542553*l + 0.7936177850*m - 0.0040720468*s,
    1.9779984951*l - 2.4285922050*m + 0.4505937099*s,
    0.0259040371*l + 0.7827717662*m - 0.8086757660*s
  ];
}

function distance(a,b) {
  return Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
}

const minimumDistance = 0.10;
const darkMinimumDistance = 0.27;
const darkLightness = 0.36;
const darkPriorityBand = 0.05;
const blackLightness = 0.10;
const neutralChroma = 0.025;
const neutralMinimumDistance = 0.15;

const placeholder = oklab([242, 238, 230]);
const candidates = channels.flatMap(r => channels.flatMap(g => channels.map(b => {
  const lab = oklab([r,g,b]);
  return {
    fill: '#' + [r,g,b].map(channel=>channel.toString(16).padStart(2,'0')).join(''),
    lab, nearest: separation(lab, placeholder)
  };
})));

const normalize = value => value?.trim().toLowerCase() || '';
function albumKey(song) {
  const album = normalize(song.album), artist = normalize(song.artist);
  if (song.albumId != null) return JSON.stringify(['bracket album',String(song.albumId)]);
  if (album) return JSON.stringify(['album',album,song.albumCoverUrl || artist]);
  return song.albumCoverUrl ? JSON.stringify(['cover',song.albumCoverUrl]) : null;
}

function chroma([, a, b]) {
  return Math.hypot(a, b);
}

function separation(a, b) {
  const difference = distance(a, b);
  if (a[0] < darkLightness && b[0] < darkLightness) return difference / darkMinimumDistance;
  if (chroma(a) < neutralChroma && chroma(b) < neutralChroma) {
    return difference / neutralMinimumDistance;
  }
  return difference / minimumDistance;
}

function toLab(fill) {
  return oklab(fill.slice(1).match(/../g).map(channel => parseInt(channel, 16)));
}

export function bracketSongColors(songs, coverColors = new Map()) {
  const keys = songs.map(albumKey);
  const covers = new Map();
  const songCounts = new Map();
  songs.forEach((song, index) => {
    const key = keys[index];
    if (!key) return;
    songCounts.set(key, (songCounts.get(key) ?? 0) + 1);
    const url = song.albumCoverUrl || '';
    const existing = covers.get(key);
    if (existing === undefined || (url && (!existing || url < existing))) covers.set(key, url);
  });

  const bySongCount = (a, b) => songCounts.get(b) - songCounts.get(a);
  const albums = [...covers.keys()].sort().sort(bySongCount);
  const shadesByAlbum = new Map(albums.map(album => [
    album, (coverColors.get(covers.get(album)) ?? []).map(fill => ({ fill, lab: toLab(fill) }))
  ]));
  // An almost monochrome cover has fewer ways to resolve a dominant-color collision.
  const darkPriority = shades => {
    const lightness = shades[0]?.lab[0] ?? darkLightness;
    return lightness < darkLightness
      ? Math.floor(Math.max(lightness, blackLightness) / darkPriorityBand)
      : Infinity;
  };
  const alternateChroma = shades => {
    const alternate = shades.slice(1).find(({ lab }) => lab[0] >= darkLightness);
    return alternate ? chroma(alternate.lab) : 0;
  };
  const dominantOrder = [...albums].sort((a, b) => {
    const shadesA = shadesByAlbum.get(a);
    const shadesB = shadesByAlbum.get(b);
    const monochromePriority = Number(shadesB.length === 1) - Number(shadesA.length === 1);
    const priorityA = darkPriority(shadesA);
    const priorityB = darkPriority(shadesB);
    // Nearly identical dark dominants go to the cover with the less colorful alternative.
    return bySongCount(a, b) || monochromePriority || (priorityA === priorityB
      ? (Number.isFinite(priorityA) ? alternateChroma(shadesA) - alternateChroma(shadesB) : 0)
      : priorityA - priorityB);
  });
  const colors = new Map();
  const assigned = [];
  const assign = (album, fill, lab) => {
    colors.set(album, fill);
    assigned.push(lab);
  };

  // Reserve dominant colors in order of album representation before trying secondary shades.
  for (const skip of [0, 1]) {
    for (const album of skip ? albums : dominantOrder) {
      if (colors.has(album)) continue;
      const shades = shadesByAlbum.get(album);
      for (const { fill, lab } of skip ? shades.slice(1) : shades.slice(0, 1)) {
        if (assigned.some(existing => separation(lab, existing) < 1)) continue;
        assign(album, fill, lab);
        break;
      }
    }
  }

  const fallback = candidates.map(candidate => ({
    ...candidate,
    nearest: Math.min(candidate.nearest, ...assigned.map(lab => separation(candidate.lab, lab)))
  }));
  for (const album of albums) {
    if (colors.has(album)) continue;
    const farthest = fallback.reduce((winner, candidate, index) =>
      candidate.nearest > fallback[winner].nearest ? index : winner, 0);
    const artwork = shadesByAlbum.get(album)[0];
    let best = farthest;
    if (artwork) {
      // When no sampled shade fits, keep the replacement near the cover color.
      let closest = Infinity;
      fallback.forEach((candidate, index) => {
        if (candidate.nearest < 1) return;
        const difference = distance(candidate.lab, artwork.lab);
        if (difference >= closest) return;
        closest = difference;
        best = index;
      });
    }
    const [selected] = fallback.splice(best, 1);
    if (!selected || selected.nearest === 0) break;
    assign(album, selected.fill, selected.lab);
    for (const candidate of fallback) {
      candidate.nearest = Math.min(candidate.nearest, separation(candidate.lab, selected.lab));
    }
  }
  return new Map(songs.map((song, index) => [Number(song.entryId), colors.get(keys[index]) ?? null]));
}

export async function loadBracketSongColors(pool, songs) {
  const covers = await loadCoverColors(pool, songs.filter(song => albumKey(song)).map(song => song.albumCoverUrl));
  return bracketSongColors(songs, covers);
}

export async function loadBracketSongRoster(pool,bracketId) {
  const [rows] = await pool.execute(`SELECT bs.bracket_song_id AS entryId,s.title,s.artist,
      ba.bracket_album_id AS albumId,COALESCE(ba.title,s.album) AS album,
      CASE WHEN ba.bracket_album_id IS NOT NULL THEN COALESCE(ba.album_cover_url,s.album_cover_url) ELSE s.album_cover_url END AS albumCoverUrl
    FROM bracket_songs bs JOIN songs s ON s.song_id=bs.song_id
    LEFT JOIN bracket_albums ba ON ba.bracket_id=bs.bracket_id AND ba.bracket_album_id=bs.bracket_album_id
    WHERE bs.bracket_id=? ORDER BY bs.position,bs.bracket_song_id`,[bracketId]);
  return rows;
}
