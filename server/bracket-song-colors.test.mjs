import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { bracketSongColors } from './bracket-song-colors.mjs';
import { extractCoverColors } from './cover-art-colors.mjs';

test('cover artwork shades are ranked by the area they occupy', async () => {
  const red = [160, 32, 32, 255];
  const blue = [34, 51, 187, 255];
  const transparent = [255, 255, 255, 0];
  const image = await sharp(Buffer.from([...red, ...red, ...blue, ...transparent]), {
    raw: { width: 4, height: 1, channels: 4 }
  }).resize(64, 16, { kernel: 'nearest' }).png().toBuffer();
  assert.deepEqual(await extractCoverColors(image), ['#a02020', '#2233bb']);
});

test('a distinct dominant shade is reserved before assigning secondary cover shades', () => {
  const songs = [
    { entryId: 1, album: 'A', albumCoverUrl: 'a' },
    { entryId: 2, album: 'B', albumCoverUrl: 'b' },
    { entryId: 3, album: 'C', albumCoverUrl: 'c' },
    { entryId: 4, album: 'B', albumCoverUrl: 'b' },
    { entryId: 5, album: 'D' },
    { entryId: 6, album: 'A', albumCoverUrl: 'a' }
  ];
  const covers = new Map([
    ['a', ['#a02020']],
    ['b', ['#a12020', '#2233bb', '#559933']],
    ['c', ['#2233bb']]
  ]);
  const colors = bracketSongColors(songs, covers);
  assert.deepEqual([...colors.values()].slice(0, 4), ['#a02020', '#559933', '#2233bb', '#559933']);
  assert.match(colors.get(5), /^#[0-9a-f]{6}$/);
  assert.equal(new Set(colors.values()).size, 4);
  assert.deepEqual(bracketSongColors([...songs].reverse(), covers), colors);
});

test('albums with more songs take priority when dominant cover colors collide', () => {
  const albums = [
    { album: 'First alphabetically', albumCoverUrl: 'a', count: 1 },
    { album: 'Two songs', albumCoverUrl: 'b', count: 2 },
    { album: 'Three songs', albumCoverUrl: 'c', count: 3 }
  ];
  const songs = albums.flatMap(({count, ...album}) => Array.from({length: count}, () => album))
    .map((album, index) => ({...album, entryId: index + 1}));
  const samples = new Map([
    ['a', ['#a02020', '#e6d093']],
    ['b', ['#a12020', '#2233bb']],
    ['c', ['#a22020', '#559933']]
  ]);
  const colors = bracketSongColors(songs, samples);
  assert.deepEqual([...colors.values()], ['#e6d093', '#2233bb', '#2233bb', '#a22020', '#a22020', '#a22020']);
  assert.deepEqual(bracketSongColors([...songs].reverse(), samples), colors);
});

test('a monochrome album keeps its cover shade when a similar dominant has alternatives', () => {
  const songs = [
    { entryId: 1, album: 'Revolver', albumCoverUrl: 'revolver' },
    { entryId: 2, album: 'White Album', albumCoverUrl: 'white' }
  ];
  const samples = new Map([
    ['revolver', ['#f9f9f9', '#b0b0b0']],
    ['white', ['#ffffff']]
  ]);
  const colors = bracketSongColors(songs, samples);
  assert.equal(colors.get(1), '#b0b0b0');
  assert.equal(colors.get(2), '#ffffff');
});

test('near-black shades need extra separation at bracket card size', () => {
  const songs = [
    { entryId: 1, album: 'The Bends', albumCoverUrl: 'bends' },
    { entryId: 2, album: 'The King of Limbs', albumCoverUrl: 'limbs' }
  ];
  const samples = new Map([
    ['bends', ['#020101', '#f9d2b0']],
    ['limbs', ['#111111', '#2f2e28', '#504a30']]
  ]);
  const colors = bracketSongColors(songs, samples);
  assert.equal(colors.get(1), '#020101');
  assert.equal(colors.get(2), '#504a30');
});

test('the deeper black stays when two dark covers have competing dominant shades', () => {
  const songs = [
    { entryId: 1, album: 'A Hard Days Night', albumCoverUrl: 'hard-days-night' },
    { entryId: 2, album: 'Single', albumCoverUrl: 'single' }
  ];
  const samples = new Map([
    ['hard-days-night', ['#2d292b', '#d0d1d3']],
    ['single', ['#010101', '#f9f9f9']]
  ]);
  const colors = bracketSongColors(songs, samples);
  assert.equal(colors.get(1), '#d0d1d3');
  assert.equal(colors.get(2), '#010101');
});

test('similar midtone grays use a more distinct shade from the cover', () => {
  const songs = [
    { entryId: 1, album: 'First', albumCoverUrl: 'first' },
    { entryId: 2, album: 'Second', albumCoverUrl: 'second' }
  ];
  const samples = new Map([
    ['first', ['#d0d1d3', '#2233bb']],
    ['second', ['#b0b0b0', '#0b4887']]
  ]);
  assert.deepEqual([...bracketSongColors(songs, samples).values()], ['#d0d1d3', '#0b4887']);
});

test('near-identical blacks yield to the more colorful cover alternative', () => {
  const songs = [
    { entryId: 1, album: 'Amnesiac', albumCoverUrl: 'amnesiac' },
    { entryId: 2, album: 'The Bends', albumCoverUrl: 'bends' }
  ];
  const samples = new Map([
    ['amnesiac', ['#010000', '#e32c2e']],
    ['bends', ['#020101', '#f9d2b0']]
  ]);
  assert.deepEqual([...bracketSongColors(songs, samples).values()], ['#e32c2e', '#020101']);
});
