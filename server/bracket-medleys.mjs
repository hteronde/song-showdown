export function serializeMedley(tracks) {
  if (tracks == null || (Array.isArray(tracks) && tracks.length === 0)) return null;
  const invalid = () => Object.assign(new Error('Enter 2–32 medley track titles, each up to 200 characters, with valid optional links.'), {status:400});
  if (!Array.isArray(tracks) || tracks.length < 2 || tracks.length > 32) throw invalid();
  const normalized = tracks.map(track => {
    const title = typeof track === 'string' ? track : track?.title;
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 200) throw invalid();
    if (typeof track === 'string') return title.trim();
    const { artist = '', spotifyUrl = '', youtubeUrl = '' } = track;
    if (typeof artist !== 'string' || artist.trim().length > 160) throw invalid();
    for (const url of [spotifyUrl, youtubeUrl]) {
      if (typeof url !== 'string' || url.length > 2048 || (url.trim() && !/^https?:\/\/[^\s]+$/i.test(url.trim()))) throw invalid();
    }
    return {title:title.trim(),artist:artist.trim(),spotifyUrl:spotifyUrl.trim(),youtubeUrl:youtubeUrl.trim()};
  });
  return JSON.stringify(normalized);
}

export async function saveMedley(connection, bracketId, entryId, tracks) {
  if (tracks === undefined) return;
  await connection.execute('UPDATE bracket_songs SET medley_tracks=? WHERE bracket_id=? AND bracket_song_id=?',
    [serializeMedley(tracks),bracketId,entryId]);
}
