export const SCORES = { rank1: 10, rank2: 7, rank3: 4, rank4: 2, rank5Plus: 1, neutral: 0, ban: -1000 };

export function getScore(player, faction) {
    if (player.bans.includes(faction)) return SCORES.ban;
    const rankIndex = player.preferences.indexOf(faction);
    if (player.noPreference) return rankIndex >= 0 ? 10 : SCORES.neutral;
    if (rankIndex === 0) return SCORES.rank1;
    if (rankIndex === 1) return SCORES.rank2;
    if (rankIndex === 2) return SCORES.rank3;
    if (rankIndex === 3) return SCORES.rank4;
    if (rankIndex >= 4) return SCORES.rank5Plus;
    return SCORES.neutral;
}

export function findOptimalAssignment(players, factions, mode) {
    let bestMetric = { primary: -Infinity, secondary: -Infinity };
    let bestAssignments = [];

    function solve(playerIndex, usedFactions, currentSum, currentMin, currentAssignment) {
        if (playerIndex === players.length) {
            const primary = mode === 'fairness' ? currentMin : currentSum;
            const secondary = mode === 'fairness' ? currentSum : currentMin;

            if (primary > bestMetric.primary) {
                bestMetric = { primary, secondary };
                bestAssignments = [{ ...currentAssignment }];
            } else if (primary === bestMetric.primary) {
                if (secondary > bestMetric.secondary) { bestMetric = { primary, secondary }; bestAssignments = [{ ...currentAssignment }]; }
                else if (secondary === bestMetric.secondary) bestAssignments.push({ ...currentAssignment });
            }
            return;
        }

        const player = players[playerIndex];
        if (mode === 'fairness' && currentMin < bestMetric.primary) return;

        let candidates = player.preferences.filter(f => !usedFactions.has(f));
        const neutrals = factions.filter(f => !usedFactions.has(f) && !player.preferences.includes(f) && !player.bans.includes(f));
        candidates = candidates.concat(neutrals);
        if (candidates.length === 0) {
            factions.forEach(f => { if (!usedFactions.has(f) && player.bans.includes(f)) candidates.push(f); });
        }
        if (candidates.length === 0) return;

        for (const faction of candidates) {
            const score = getScore(player, faction);
            if (mode === 'total') {
                const maxRemaining = (players.length - 1 - playerIndex) * SCORES.rank1;
                if (currentSum + score + maxRemaining < bestMetric.primary) continue;
            }
            usedFactions.add(faction);
            currentAssignment[player.id] = faction;
            solve(playerIndex + 1, usedFactions, currentSum + score, Math.min(currentMin, score), currentAssignment);
            delete currentAssignment[player.id];
            usedFactions.delete(faction);
        }
    }

    solve(0, new Set(), 0, Infinity, {});

    if (bestAssignments.length > 0) {
        const winner = bestAssignments[Math.floor(Math.random() * bestAssignments.length)];
        const finalSum = mode === 'fairness' ? bestMetric.secondary : bestMetric.primary;
        return { success: true, score: finalSum, assignment: winner, tieCount: bestAssignments.length };
    }
    return { success: false, score: -Infinity, assignment: null };
}
