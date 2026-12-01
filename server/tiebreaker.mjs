import { randomInt } from 'node:crypto';
export const tiebreakerOptions = ['random', 'seed', 'seed_low', 'admin_pick', 'speed'];

export const automaticTieMethods = ['random', 'seed', 'seed_low', 'speed'];

export function matchupTieOverride(selection) {
  return typeof selection === 'number' ? 'song' : selection ?? null;
}

export function matchupTieOverrideExplanation(row) {
  const labels = {
    random: 'Random draw',
    speed: 'Speed',
    seed: 'Higher-ranked seed',
    seed_low: 'Lower-ranked seed',
    admin_vote: 'Admin vote'
  };
  if (row.tieOverride === 'song') {
    const song = Number(row.adminTieBreakEntryId) === Number(row.songAEntryId) ? row.songATitle
      : Number(row.adminTieBreakEntryId) === Number(row.songBEntryId) ? row.songBTitle : null;
    return song ? `The commissioner selected “${song}” to advance if this matchup is tied.` : null;
  }
  const label = labels[row.tieOverride];
  return label ? `The commissioner selected ${label} as the tiebreaker for this matchup.` : null;
}

export function validateSeedTiebreaker(option, seedingSize) {
  if (['seed','seed_low'].includes(option) && seedingSize == null) throw new Error('Select Use Seeds before choosing a seed tiebreaker.');
}

// Speed needs a recorded submission for every vote on both sides.
export function speedTie({songAEntryId, songBEntryId, votesForA, votesForB}, ballots) {
  const average = (entryId, expected) => {
    if (!expected) return null;
    const times = ballots.filter(ballot => Number(ballot.selectedEntryId) === Number(entryId) && ballot.elapsedMicros != null)
      .map(ballot => Number(ballot.elapsedMicros));
    if (times.length !== expected || times.some(time => !Number.isFinite(time) || time < 0)) return null;
    return times.reduce((sum, time) => sum + time, 0) / expected;
  };
  const averageA = average(songAEntryId, votesForA);
  const averageB = average(songBEntryId, votesForB);
  return {
    policy: averageA == null || averageB == null || averageA === averageB ? 'random' : 'speed',
    averageA,
    averageB
  };
}

export function isVoteless(votesForA, votesForB) {
  return votesForA === 0 && votesForB === 0;
}

export function resolveWinner({ votesForA, votesForB, songAEntryId, songBEntryId, tiebreakerOption, songASeed, songBSeed, averageA, averageB, adminPick = null }, draw = () => randomInt(2)) {
  if (votesForA !== votesForB) return votesForA > votesForB ? songAEntryId : songBEntryId;
  if (tiebreakerOption === 'random' || isVoteless(votesForA, votesForB)) return draw() === 0 ? songAEntryId : songBEntryId;
  if (tiebreakerOption === 'speed') return averageA < averageB ? songAEntryId : songBEntryId;
  if (['seed','seed_low'].includes(tiebreakerOption)) {
    // A higher-ranked seed has a lower number (#1 outranks #2).
    if (songASeed !== songBSeed) return (tiebreakerOption === 'seed' ? songASeed < songBSeed : songASeed > songBSeed) ? songAEntryId : songBEntryId;
    return draw() === 0 ? songAEntryId : songBEntryId;
  }
  return [songAEntryId, songBEntryId].includes(adminPick) ? adminPick : null;
}

// The system vote is recorded separately from participant votes.
export function randomTiebreakerVote(matchup, winnerEntryId) {
  return (matchup.tiebreakerOption === 'random' || isVoteless(matchup.votesForA, matchup.votesForB))
    && matchup.votesForA === matchup.votesForB
    ? winnerEntryId : null;
}

export function decidedTieMethod({winner, votesForA, votesForB, policy, songASeed, songBSeed}) {
  if (winner == null || votesForA !== votesForB) return null;
  if (isVoteless(votesForA, votesForB)) return 'random';
  return ['seed', 'seed_low'].includes(policy) && Number(songASeed) === Number(songBSeed) ? 'random' : policy;
}

export function matchupTieExplanation(row, ballots, defaultPolicy, inFinale) {
  if (row.winnerEntryId == null) return null;
  let method = row.tieBreakMethod;
  if (!method) {
    if (row.randomTiebreakerVoteEntryId != null) {
      method = row.adminTieBreakEntryId != null || (!inFinale && defaultPolicy === 'admin_pick') ? 'admin_pick' : 'random';
    } else {
      const count = entryId => ballots.filter(ballot => ballot.selectedEntryId === Number(entryId)).length;
      const a = Number(row.reportedVoteCountA ?? count(row.songAEntryId));
      const b = Number(row.reportedVoteCountB ?? count(row.songBEntryId));
      if (a !== b) return null;
      const winnerSeed = Number(row.winnerEntryId) === Number(row.songAEntryId) ? row.songASeed : row.songBSeed;
      const otherSeed = Number(row.winnerEntryId) === Number(row.songAEntryId) ? row.songBSeed : row.songASeed;
      method = a > 0 ? 'unknown' : null;
      if (!inFinale && winnerSeed != null && otherSeed != null) {
        if (defaultPolicy === 'seed' && Number(winnerSeed) < Number(otherSeed)) method = 'seed';
        if (defaultPolicy === 'seed_low' && Number(winnerSeed) > Number(otherSeed)) method = 'seed_low';
      }
    }
  }

  if (!method) return null;
  const descriptions = {
    random: 'A random draw decided the winner.',
    speed: `${row.winnerTitle || 'The winning song'}’s voters submitted their picks faster on average.`,
    seed: 'The higher-ranked seed won the tiebreaker.',
    seed_low: 'The lower-ranked seed won the tiebreaker.',
    admin_pick: 'The commissioner or admin decided the winner.',
    unknown: 'The tiebreaker method was not recorded.'
  };
  return `The participant votes were tied. ${descriptions[method] ?? descriptions.unknown}`;
}
