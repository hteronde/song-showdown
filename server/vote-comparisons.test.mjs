import assert from 'node:assert/strict';
import test from 'node:test';
import { compareVotes } from '../src/app/brackets/ui/vote-comparisons.ts';

function vote(matchupId, userId, entryId) {
    return {matchupId, userId, displayName: 'Voter ' + userId, song: {entryId}};
}

test('counts only shared matchups and keeps tied leaders', () => {
    const votes = [
        vote(1, 1, 10), vote(1, 2, 10), vote(1, 3, 10),
        vote(2, 1, 20), vote(2, 2, 21), vote(2, 4, 21),
        vote(3, 5, 10), vote(3, 2, 10)
    ];
    const result = compareVotes(votes, 1);
    assert.deepEqual(result.rows, [
        {displayName: 'Voter 2', agreed: 1, disagreed: 1, shared: 2},
        {displayName: 'Voter 3', agreed: 1, disagreed: 0, shared: 1},
        {displayName: 'Voter 4', agreed: 0, disagreed: 1, shared: 1}
    ]);
    assert.deepEqual(result.agreed.map(row => row.displayName), ['Voter 2', 'Voter 3']);
    assert.deepEqual(result.disagreed.map(row => row.displayName), ['Voter 2', 'Voter 4']);
    assert.deepEqual(compareVotes(votes, 3).disagreed, []);
    assert.deepEqual(compareVotes(votes, null).rows, []);
});

test('ranks by count even with different participation rates', () => {
    const votes = [
        vote(1, 1, 10), vote(1, 2, 10), vote(1, 3, 10),
        vote(2, 1, 20), vote(2, 2, 20),
        vote(3, 1, 30), vote(3, 2, 31)
    ];
    assert.deepEqual(compareVotes(votes, 1).agreed.map(row => row.displayName), ['Voter 2']);
    assert.deepEqual(compareVotes([vote(1, 1, 10)], 1).rows, []);
});
