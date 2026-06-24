import { get, escapeHtml, copyToClipboard, encodeData, decodeData } from './utils.js';
import { setupDragAndDrop, refreshListsForCard } from './dragdrop.js';

// Dependencies injected by script.js to avoid circular imports.
// Call initGuest({ sb, state, showToast, switchView, subscribeToSession }) before DOMContentLoaded.
let deps = {};
export function initGuest(d) { deps = d; }

export let isGuestMode = false;
let guestSession = null;   // { factions, mode, sid, sessionName, gameTitle, ... }
let guestPlayerId = null;  // UUID of this player's session_players row
let guestPick = { id: 'guest', name: '', preferences: [], bans: [], noPreference: false };


// --- URL Parsing ---

export function parseGuestMode() {
    const hash = location.hash;
    if (!hash || hash === '#') return null;

    const resultsMatch = hash.match(/results=([^&]+)/);
    if (resultsMatch) return { type: 'results', data: resultsMatch[1] };

    const inviteMatch = hash.match(/^#invite=([^&]+)/);
    if (inviteMatch) return { type: 'anon-closed', payload: inviteMatch[1] };

    const joinMatch = hash.match(/^#join=([^&]+)/);
    if (joinMatch) return { type: 'anon-open', sid: joinMatch[1] };

    const ptMatch = hash.match(/pt=([^&]+)/);
    const sidMatch = hash.match(/sid=([^&]+)/);
    if (ptMatch && sidMatch) return { type: 'verified', pt: ptMatch[1], sid: sidMatch[1] };

    return null;
}


// --- Guest Mode Entry ---

export async function enterGuestMode(guestInfo) {
    isGuestMode = true;
    document.body.classList.add('guest-mode');

    if (guestInfo.type === 'anon-closed') {
        let payload;
        try { payload = decodeData(guestInfo.payload); } catch { deps.showToast('error', 'Invalid Link', 'This invite link is not valid.'); return; }
        if (!payload || !Array.isArray(payload.f)) { deps.showToast('error', 'Invalid Link', 'Invite data is malformed.'); return; }
        enterAnonClosedGuestMode(payload);
    } else if (guestInfo.type === 'anon-open') {
        await enterAnonOpenGuestMode(guestInfo.sid);
    } else if (guestInfo.type === 'verified') {
        await enterVerifiedGuestMode(guestInfo.sid, guestInfo.pt);
    }
}

function enterAnonClosedGuestMode(payload) {
    guestSession = { factions: payload.f, roster: payload.r, sid: payload.sid, mode: 'anon-closed', sessionName: payload.s, gameTitle: payload.gm };
    deps.state.factions = [...payload.f];

    _showGuestBanner(payload.s, payload.gm);

    get('anon-closed-form').style.display = 'block';
    get('open-anon-join-form').style.display = 'none';
    get('verified-flow').style.display = 'none';

    const select = get('guest-name-select');
    select.innerHTML = '<option value="">— Select your name —</option>';
    payload.r.forEach(name => {
        const opt = document.createElement('option');
        opt.value = name;
        opt.textContent = name;
        select.appendChild(opt);
    });

    setupDragAndDrop(get('guest-available'), get('guest-preference'), get('guest-banned'), guestPick);

    if (payload.sid && deps.sb) deps.subscribeToSession(payload.sid);

    deps.switchView('view-guest');
    renderGuestPicks();
}

async function enterAnonOpenGuestMode(sid) {
    if (!deps.sb) { deps.showToast('error', 'Error', 'Supabase not configured.'); return; }

    const { data: session, error } = await deps.sb.from('sessions').select('session_name, game_title, factions, max_players, status').eq('id', sid).single();
    if (error || !session) { deps.showToast('error', 'Invalid Link', 'Session not found.'); return; }

    if (session.status !== 'collecting') {
        get('join-full-state').querySelector('p').textContent = 'This session has ended.';
        get('join-full-state').style.display = 'block';
        get('open-anon-join-form').querySelector('.join-fields').style.display = 'none';
        deps.switchView('view-guest');
        return;
    }

    guestSession = { factions: session.factions || [], sid, mode: 'anon-open', sessionName: session.session_name, gameTitle: session.game_title, maxPlayers: session.max_players || null };
    deps.state.factions = [...guestSession.factions];

    _showGuestBanner(session.session_name, session.game_title);

    if (guestSession.maxPlayers) {
        const { count } = await deps.sb.from('session_players').select('*', { count: 'exact', head: true }).eq('session_id', sid);
        if ((count || 0) >= session.max_players) {
            get('join-full-state').style.display = 'block';
            get('open-anon-join-form').querySelector('.join-fields').style.display = 'none';
            deps.switchView('view-guest');
            return;
        }
    }

    get('anon-closed-form').style.display = 'none';
    get('open-anon-join-form').style.display = 'block';
    get('verified-flow').style.display = 'none';

    setupDragAndDrop(get('guest-available'), get('guest-preference'), get('guest-banned'), guestPick);
    deps.subscribeToSession(sid);

    deps.switchView('view-guest');
}

async function enterVerifiedGuestMode(sid, pt) {
    if (!deps.sb) { deps.showToast('error', 'Error', 'Supabase not configured.'); return; }

    const { data: tokenRow, error } = await deps.sb.from('player_tokens').select('player_name, email').eq('token', pt).single();
    if (error || !tokenRow) { deps.showToast('error', 'Invalid Link', 'This invite link is not valid or has expired.'); return; }

    const { data: session } = await deps.sb.from('sessions').select('session_name, game_title, factions, status').eq('id', sid).single();
    if (!session) { deps.showToast('error', 'Error', 'Session not found.'); return; }

    guestSession = { factions: session.factions || [], sid, mode: 'verified', pt, playerName: tokenRow.player_name, email: tokenRow.email };
    deps.state.factions = [...guestSession.factions];
    guestPick.name = tokenRow.player_name;

    _showGuestBanner(session.session_name, session.game_title);

    get('anon-closed-form').style.display = 'none';
    get('open-anon-join-form').style.display = 'none';
    get('verified-flow').style.display = 'block';
    get('verified-player-name').textContent = tokenRow.player_name;
    get('verified-email-display').textContent = tokenRow.email;

    await _requestOtp(pt);

    setupDragAndDrop(get('guest-available'), get('guest-preference'), get('guest-banned'), guestPick);
    deps.subscribeToSession(sid);

    deps.switchView('view-guest');
}

async function _requestOtp(pt) {
    if (!deps.sb) return;
    try {
        await fetch(`${SUPABASE_URL}/functions/v1/send-email`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${SUPABASE_ANON_KEY}` },
            body: JSON.stringify({ type: 'otp', token: pt })
        });
        deps.showToast('info', 'Code Sent', 'Check your email for a verification code.');
    } catch { deps.showToast('error', 'Error', 'Could not send verification code.'); }
}

export function resendOtp() { _requestOtp(guestSession?.pt); }

export async function verifyOtp() {
    const code = get('otp-input').value.trim();
    if (!code) { deps.showToast('error', 'Enter Code', 'Please enter the verification code.'); return; }
    if (!deps.sb || !guestSession) return;

    const { data, error } = await deps.sb.rpc('verify_otp', { p_token: guestSession.pt, p_otp: code });
    if (error || !data?.success) {
        deps.showToast('error', 'Invalid Code', data?.error || 'Invalid or expired code.');
        return;
    }

    const { data: row } = await deps.sb.from('session_players').select('*').eq('session_id', guestSession.sid).eq('name', guestSession.playerName).single();
    if (row) guestPlayerId = row.id;

    get('verified-flow').style.display = 'none';
    get('guest-pick-area').style.display = 'block';
    guestPick.name = guestSession.playerName;
    renderGuestPicks();
    deps.showToast('success', 'Verified', 'You can now submit your picks.');
}

export async function joinOpenSession() {
    const name = get('open-anon-name').value.trim();
    const email = get('open-anon-email').value.trim();

    if (!name) { deps.showToast('error', 'Enter Your Name', 'Please enter your name to join.'); return; }
    if (!deps.sb || !guestSession) return;

    if (guestSession.maxPlayers) {
        const { count } = await deps.sb.from('session_players').select('*', { count: 'exact', head: true }).eq('session_id', guestSession.sid);
        if ((count || 0) >= guestSession.maxPlayers) {
            get('join-full-state').style.display = 'block';
            get('open-anon-join-form').querySelector('.join-fields').style.display = 'none';
            return;
        }
    }

    const { data, error } = await deps.sb.from('session_players').insert({
        session_id: guestSession.sid, name, email: email || null
    }).select().single();

    if (error) {
        if (error.code === '23505') {
            const { data: existing } = await deps.sb.from('session_players').select('*').eq('session_id', guestSession.sid).eq('name', name).single();
            if (existing) {
                guestPlayerId = existing.id;
                guestPick = { id: existing.id, name: existing.name, preferences: existing.preferences || [], bans: existing.bans || [], noPreference: existing.no_preference || false };
                get('open-anon-join-form').style.display = 'none';
                get('guest-pick-area').style.display = 'block';
                renderGuestPicks();
                deps.showToast('info', 'Resumed', 'Found your previous picks.');
                return;
            }
            deps.showToast('error', 'Name Taken', 'That name is already taken. Try a different one.');
        } else {
            deps.showToast('error', 'Error', 'Could not join session.');
        }
        return;
    }

    guestPlayerId = data.id;
    guestPick = { id: data.id, name, preferences: [], bans: [], noPreference: false };

    get('open-anon-join-form').style.display = 'none';
    get('guest-pick-area').style.display = 'block';
    renderGuestPicks();
}

function _showGuestBanner(sessionName, gameTitle) {
    const banner = get('guest-banner');
    const sName = (sessionName || '').trim();
    const gTitle = (gameTitle || '').trim();
    if (sName || gTitle) {
        get('guest-session-name').textContent = sName;
        get('guest-game-title').textContent = gTitle ? `🎲 ${gTitle}` : '';
        banner.style.display = 'block';
    } else {
        banner.style.display = 'none';
    }
}

export function onGuestNameChange() {
    const name = get('guest-name-select').value;
    if (!name) return;
    guestPick.name = name;
    guestPick.preferences = [];
    guestPick.bans = [];
    guestPick.noPreference = false;
    get('guest-no-preference').checked = false;
    get('guest-code-output').style.display = 'none';
    renderGuestPicks();

    if (deps.sb && guestSession?.sid) {
        deps.sb.from('session_players').select('*').eq('session_id', guestSession.sid).eq('name', name).single()
            .then(({ data }) => {
                if (data) {
                    guestPlayerId = data.id;
                    guestPick.preferences = data.preferences || [];
                    guestPick.bans = data.bans || [];
                    guestPick.noPreference = data.no_preference || false;
                    get('guest-no-preference').checked = guestPick.noPreference;
                    renderGuestPicks();
                } else {
                    guestPlayerId = null;
                }
            });
    }

    get('guest-pick-area').style.display = 'block';
    get('guest-submitted-state').style.display = 'none';
    get('guest-pick-area').querySelector('.actions').style.display = '';
}

export function onGuestNoPreferenceChange() {
    guestPick.noPreference = get('guest-no-preference').checked;
}

function renderGuestPicks() {
    const area = get('guest-pick-area');
    if (!guestPick.name) { area.style.display = 'none'; return; }
    area.style.display = 'block';
    get('guest-no-preference').checked = !!guestPick.noPreference;
    refreshListsForCard(guestPick, get('guest-available'), get('guest-preference'), get('guest-banned'), guestSession.factions);
}

export async function submitPicks() {
    if (!guestPick.name) { deps.showToast('error', 'Pick Your Name', 'Select your name first.'); return; }

    const now = new Date().toISOString();

    if (deps.sb && guestPlayerId) {
        const { error } = await deps.sb.from('session_players').update({
            preferences: guestPick.preferences,
            bans: guestPick.bans,
            no_preference: guestPick.noPreference,
            submitted_at: now
        }).eq('id', guestPlayerId);

        if (error) { deps.showToast('error', 'Submission Failed', 'Could not reach server — try again.'); return; }

        get('guest-submitted-state').style.display = 'block';
        get('guest-pick-area').querySelector('.actions').style.display = 'none';
        deps.showToast('success', 'Picks Submitted', 'The organizer will see your picks automatically.');
        return;
    }

    await copyMyPicks();
}

export function resubmitPicks() {
    get('guest-submitted-state').style.display = 'none';
    get('guest-pick-area').querySelector('.actions').style.display = '';
}

export async function copyMyPicks(existingPayload) {
    if (!guestPick.name) { deps.showToast('error', 'Pick Your Name', 'Select your name first.'); return; }
    const payload = existingPayload || { v: 1, n: guestPick.name, p: guestPick.preferences, b: guestPick.bans, u: guestPick.noPreference };
    const code = encodeData(payload);
    const output = get('guest-code-output');
    const textArea = get('guest-code-text');
    textArea.value = code;
    output.style.display = 'block';
    const ok = await copyToClipboard(code);
    if (ok) deps.showToast('success', 'Picks Copied', 'Paste the code back to your organizer.');
    else { textArea.focus(); textArea.select(); deps.showToast('info', 'Copy Manually', 'Press Ctrl/Cmd+C to copy.'); }
}
