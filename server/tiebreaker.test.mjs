import test from 'node:test';
import assert from 'node:assert/strict';
import { decidedTieMethod, matchupTieExplanation, resolveWinner, randomTiebreakerVote, validateSeedTiebreaker, speedTie } from './tiebreaker.mjs';
const tied={votesForA:2,votesForB:2,songAEntryId:10,songBEntryId:20,songASeed:1,songBSeed:2};
test('majority wins regardless of tiebreaker',()=>{
  assert.equal(resolveWinner({...tied,votesForA:3,tiebreakerOption:'admin_pick',adminPick:20}),10);
});
test('random ties allow either song to win',()=>{
  assert.equal(resolveWinner({...tied,tiebreakerOption:'random'},()=>0),10);
  assert.equal(resolveWinner({...tied,tiebreakerOption:'random'},()=>1),20);
});
test('higher-ranked seed wins and equal seeds use random selection',()=>{
  assert.equal(resolveWinner({...tied,tiebreakerOption:'seed'}),10);
  assert.equal(resolveWinner({...tied,songASeed:8,tiebreakerOption:'seed'}),20);
  assert.equal(resolveWinner({...tied,songASeed:2,tiebreakerOption:'seed'},()=>1),20);
});
test('admin pick requires one of the matchup songs',()=>{
  assert.equal(resolveWinner({...tied,tiebreakerOption:'admin_pick',adminPick:20}),20);
  assert.equal(resolveWinner({...tied,tiebreakerOption:'admin_pick'}),null);
  assert.equal(resolveWinner({...tied,tiebreakerOption:'admin_pick',adminPick:99}),null);
});

test('records one system vote for ties using the random policy', () => {
  assert.equal(randomTiebreakerVote({...tied,tiebreakerOption:'random'},10),10);
  assert.equal(randomTiebreakerVote({...tied,tiebreakerOption:'random'},20),20);
  assert.equal(randomTiebreakerVote({...tied,tiebreakerOption:'seed'},10),null);
  assert.equal(randomTiebreakerVote({...tied,tiebreakerOption:'random',votesForA:3},10),null);
  assert.equal(randomTiebreakerVote({...tied,tiebreakerOption:'random',votesForA:0,votesForB:0},null),null);
});

test('zero votes use a recorded random draw for every configured tiebreaker',()=>{
  const empty={...tied,votesForA:0,votesForB:0};
  for(const option of ['random','seed','seed_low','admin_pick','speed']) {
    const match={...empty,tiebreakerOption:option,adminPick:20};
    assert.equal(resolveWinner(match,()=>0),10);
    assert.equal(resolveWinner(match,()=>1),20);
    assert.equal(randomTiebreakerVote(match,20),20);
    assert.equal(decidedTieMethod({...empty,winner:20,policy:option}),'random');
  }
});

test('lower-ranked seed policy advances the larger seed number only on ties',()=>{
  assert.equal(resolveWinner({...tied,tiebreakerOption:'seed_low'}),20);
  assert.equal(resolveWinner({...tied,songASeed:4,tiebreakerOption:'seed_low'}),10);
  assert.equal(resolveWinner({...tied,votesForA:3,tiebreakerOption:'seed_low'}),10);
  assert.equal(resolveWinner({...tied,songASeed:2,tiebreakerOption:'seed_low'},()=>0),10);
  assert.equal(resolveWinner({...tied,songASeed:2,tiebreakerOption:'seed_low'},()=>1),20);
});

test('seed tiebreakers require Use Seeds while other policies remain available',()=>{
  for(const option of ['seed','seed_low']) {
    assert.throws(()=>validateSeedTiebreaker(option,null),/Select Use Seeds/);
    validateSeedTiebreaker(option,4);
  }
  for(const option of ['random','admin_pick'])validateSeedTiebreaker(option,null);
});

test('decided tiebreakers record the applied rule and equal seeds use a draw', () => {
  const tie = {winner: 10, votesForA: 1, votesForB: 1, songASeed: 1, songBSeed: 2};
  assert.equal(decidedTieMethod({...tie, policy: 'seed'}), 'seed');
  assert.equal(decidedTieMethod({...tie, policy: 'seed_low'}), 'seed_low');
  assert.equal(decidedTieMethod({...tie, policy: 'seed', songBSeed: 1}), 'random');
  assert.equal(decidedTieMethod({...tie, policy: 'admin_pick'}), 'admin_pick');
  assert.equal(decidedTieMethod({...tie, policy: 'admin_pick', votesForA: 2}), null);
});

test('matchup explanations prefer the saved rule and can recognize older tied results', () => {
  const match = {winnerEntryId: 10, songAEntryId: 10, songBEntryId: 20, songASeed: 1, songBSeed: 2};
  const tiedBallots = [{selectedEntryId: 10}, {selectedEntryId: 20}];
  assert.match(matchupTieExplanation({...match, tieBreakMethod: 'seed_low'}, [], 'random', true), /lower-ranked/);
  assert.equal(
    matchupTieExplanation({...match, tieBreakMethod: 'speed', winnerTitle: 'Schism'}, tiedBallots, 'speed', false),
    'The participant votes were tied. Schism’s voters submitted their picks faster on average.'
  );
  assert.match(matchupTieExplanation(match, tiedBallots, 'seed', false), /higher-ranked/);
  assert.match(matchupTieExplanation({...match, randomTiebreakerVoteEntryId: 10}, tiedBallots, 'admin_pick', false), /commissioner or admin/);
  assert.match(matchupTieExplanation(match, tiedBallots, 'random', true), /method was not recorded/);
  assert.equal(matchupTieExplanation(match, tiedBallots.slice(0, 1), 'seed', false), null);
});

test('speed compares average elapsed times and falls back for equal or incomplete timing', () => {
  const match = {songAEntryId:10, songBEntryId:20, votesForA:2, votesForB:2};
  const ballots = [[10,1],[10,19],[20,8],[20,10]].map(([selectedEntryId,elapsedMicros]) => ({selectedEntryId,elapsedMicros}));
  const timing = speedTie(match, ballots);
  assert.deepEqual(timing, {policy:'speed',averageA:10,averageB:9});
  assert.equal(resolveWinner({...match,...timing,tiebreakerOption:timing.policy}),20);
  assert.equal(resolveWinner({...match,...timing,tiebreakerOption:timing.policy,votesForA:3}),10);
  assert.equal(speedTie(match,ballots.slice(1)).policy,'random');
  assert.equal(speedTie({...match,votesForA:0,votesForB:0},[]).policy,'random');
  assert.equal(speedTie(match,ballots.map(ballot=>({...ballot,elapsedMicros:5}))).policy,'random');
});
