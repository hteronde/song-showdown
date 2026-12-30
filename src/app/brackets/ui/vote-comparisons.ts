interface Pick {
    matchupId: number;
    userId: number;
    displayName: string;
    song: {entryId: number | null};
}

interface Comparison {
    displayName: string;
    agreed: number;
    disagreed: number;
    shared: number;
}

export function compareVotes(votes: readonly Pick[], userId: number | null) {
    const picks = new Map<number, number>();
    for (const vote of votes) {
        if (vote.userId === userId && vote.song.entryId != null) picks.set(vote.matchupId, vote.song.entryId);
    }

    const peers = new Map<number, Comparison>();
    for (const {matchupId, userId: peerId, displayName, song} of votes) {
        const pick = picks.get(matchupId);
        if (pick == null || peerId === userId || song.entryId == null) continue;
        const peer = peers.get(peerId) ?? {displayName, agreed: 0, disagreed: 0, shared: 0};
        peer.shared++;
        if (pick === song.entryId) peer.agreed++;
        else peer.disagreed++;
        peers.set(peerId, peer);
    }

    const rows = [...peers.values()].sort((a, b) => b.agreed - a.agreed || a.displayName.localeCompare(b.displayName));
    function leaders(field: 'agreed' | 'disagreed') {
        const highest = rows.reduce((max, row) => Math.max(max, row[field]), 0);
        return highest ? rows.filter(row => row[field] === highest) : [];
    }
    return {rows, agreed: leaders('agreed'), disagreed: leaders('disagreed')};
}
